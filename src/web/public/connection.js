import { AuthError, fetchState, isRestartError, isTransientError, openEventStream, pairWithCode } from './api.js';

const RECONNECT_DELAYS = [400, 700, 1000, 1500, 2500, 4000, 6000];
const OFFLINE_AFTER_FAILURES = 6;

export function extractFragmentCode() {
  const hash = window.location.hash;
  if (!hash || hash.length < 2) return null;
  const params = new URLSearchParams(hash.slice(1));
  const code = params.get('code')?.trim() || null;
  if (code) {
    params.delete('code');
    const rest = params.toString();
    history.replaceState(null, '', window.location.pathname + window.location.search + (rest ? `#${rest}` : ''));
  }
  return code;
}

export function createConnection({ store, onApplyState, onAuthDrop, onRender, onSoftSync }) {
  let sse = null, reconnectTimer = null;
  function stopStream() {
    clearTimeout(reconnectTimer); reconnectTimer = null;
    if (sse) { sse.close(); sse = null; }
  }
  function resetOnlineCounters() {
    store.connStatus = 'connected'; store.reconnectFailures = 0;
    store.reconnectAttempts = 0; store.reconnectRestarting = false; store.reconnectReason = '';
  }
  function enterAuthRequired(message = '') {
    stopStream();
    const hadSession = store.hasConnectedOnce || Boolean(store.state);
    onAuthDrop?.();
    store.state = null; store.activeModule = null; store.authRequired = true; store.authExpired = hadSession;
    store.authRecheckBusy = false; store.authRecheckFailed = ''; store.desktopFallbackPair = false;
    store.connStatus = 'connecting'; store.reconnectFailures = 0; store.reconnectAttempts = 0;
    store.reconnectRestarting = false; store.reconnectReason = ''; store.reconnectActionInterrupted = false;
    store.loadError = ''; store.localError = ''; store.localNotice = '';
    const default401 = !message || /请先在本机终端查看配对码|未配对或会话已失效/u.test(message);
    store.pairError = default401 ? '' : message;
    onRender();
  }
  function scheduleReconnect() {
    if (store.authRequired || reconnectTimer || navigator.onLine === false) return;
    const maxIdx = store.reconnectRestarting ? Math.min(4, RECONNECT_DELAYS.length - 1) : RECONNECT_DELAYS.length - 1;
    const wait = RECONNECT_DELAYS[Math.min(store.reconnectAttempts, maxIdx)];
    store.reconnectAttempts++;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; void syncAndReconnect(); }, wait);
  }
  function beginReconnect(error = null, { actionInterrupted = false, fromSync = false } = {}) {
    if (store.authRequired) return;
    stopStream();
    const restarting = isRestartError(error) || error?.status === 503;
    if (restarting) { store.reconnectRestarting = true; store.reconnectFailures = 0; }
    else if (fromSync) store.reconnectFailures++;
    if (actionInterrupted) store.reconnectActionInterrupted = true;
    const online = navigator.onLine !== false;
    if (!online) { store.connStatus = 'offline'; store.reconnectRestarting = false; }
    else if (restarting || store.reconnectFailures < OFFLINE_AFTER_FAILURES) store.connStatus = 'reconnecting';
    else store.connStatus = 'offline';
    if (restarting) {
      store.reconnectReason = actionInterrupted
        ? 'ORDO 正在安全重启，本次操作未提交；正在重连并同步最新状态（草稿已保留）。'
        : 'ORDO 正在安全重启，正在重连并同步最新状态（草稿已保留，不会重发消息）…';
    } else if (actionInterrupted) {
      store.reconnectReason = '连接暂时中断，正在重连…（本次操作未确认，草稿已保留，不会自动重发）';
    }
    if (!store.state) {
      store.loadError = restarting
        ? 'ORDO 正在安全重启，正在等待服务就绪并同步当前状态…'
        : (store.connStatus === 'reconnecting' ? '连接暂时中断，正在重连并同步最新状态，不会重发消息…' : (error?.message || '连接失败。'));
      onRender();
    } else onSoftSync();
    scheduleReconnect();
  }

  function startStream() {
    stopStream();
    if (store.authRequired) return;
    const stream = openEventStream({
      onOpen() {
        if (sse !== stream) return;
        resetOnlineCounters();
        onSoftSync();
      },
      onState(next) {
        if (sse !== stream) return;
        resetOnlineCounters();
        store.hasConnectedOnce = true;
        onApplyState(next);
      },
      onError() {
        if (sse !== stream) return;
        beginReconnect();
      },
    });
    sse = stream;
  }

  async function refreshStateNow() {
    try {
      const fresh = await fetchState();
      resetOnlineCounters();
      store.hasConnectedOnce = true;
      onApplyState(fresh);
      if (!sse) startStream();
    } catch (error) {
      if (error instanceof AuthError) enterAuthRequired(error.message);
      else if (isTransientError(error)) beginReconnect(error);
    }
  }

  async function syncAndReconnect({ quiet = false } = {}) {
    if (store.syncing || store.authRequired) return;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    store.syncing = true;
    const wasDisconnected = store.connStatus === 'reconnecting' || store.connStatus === 'offline';
    if (!quiet) {
      if (store.state) {
        store.connStatus = navigator.onLine !== false ? 'reconnecting' : 'offline';
        onSoftSync();
      } else {
        if (store.connStatus === 'offline' && navigator.onLine !== false) {
          store.connStatus = 'reconnecting'; store.reconnectFailures = 0; store.reconnectAttempts = 0;
        }
        onRender();
      }
    }
    try {
      const fresh = await fetchState();
      const hadInterrupted = store.reconnectActionInterrupted;
      resetOnlineCounters();
      store.hasConnectedOnce = true;
      store.reconnectActionInterrupted = false;
      store.loadError = '';
      if (wasDisconnected) {
        store.clearUploadedImageIds?.();
        if (hadInterrupted) {
          store.localError = '';
          store.localNotice = '已重新连接并同步最新状态；刚才未完成的操作未自动重发，草稿已保留。';
        }
      }
      onApplyState(fresh);
      startStream();
    } catch (error) {
      if (error instanceof AuthError) enterAuthRequired(error.message);
      else if (isTransientError(error)) beginReconnect(error, { fromSync: true });
      else {
        stopStream(); store.connStatus = 'offline';
        if (!store.state) store.loadError = error.message || '连接失败。';
        else store.localError = error.message || '同步状态失败。';
        onRender(); scheduleReconnect();
      }
    } finally {
      store.syncing = false;
      if (!store.state && !store.authRequired) onRender();
      else if (!store.authRequired && store.connStatus === 'reconnecting') onSoftSync();
    }
  }

  async function recheckAuth() {
    if (!store.authRequired || store.authRecheckBusy) return;
    store.authRecheckBusy = true; store.authRecheckFailed = ''; onRender();
    try {
      const fresh = await fetchState();
      store.authRequired = false; store.authExpired = false; store.authRecheckFailed = '';
      store.desktopFallbackPair = false; store.pairError = '';
      resetOnlineCounters(); store.hasConnectedOnce = true;
      onApplyState(fresh); startStream();
    } catch (error) {
      if (error instanceof AuthError) store.authRecheckFailed = '尚未检测到有效本机登录，请先双击桌面 ORDO 或运行 ordo 后再试。';
      else if (isRestartError(error) || error?.status === 503) store.authRecheckFailed = 'ORDO 正在安全重启，请稍等片刻再点重新检查。';
      else store.authRecheckFailed = error.message || '暂时无法连接到本机 ORDO 服务，请稍后再试。';
    } finally {
      store.authRecheckBusy = false;
      if (store.authRequired) onRender();
    }
  }

  async function submitPairCode(code) {
    if (store.pairBusy) return;
    store.pairBusy = true; store.pairError = ''; onRender();
    try {
      await pairWithCode(code);
      store.authRequired = false; store.authExpired = false; store.desktopFallbackPair = false; store.pairError = '';
      await syncAndReconnect();
    } catch (error) {
      store.authRequired = true; store.pairError = error.message || '配对码不正确，请重试。'; onRender();
    } finally {
      store.pairBusy = false;
      if (store.authRequired) onRender();
    }
  }

  return { stopStream, enterAuthRequired, beginReconnect, startStream, refreshStateNow, syncAndReconnect, recheckAuth, submitPairCode };
}
