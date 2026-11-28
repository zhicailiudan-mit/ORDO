import { el } from './detail-ui.js';

// Presentation hint only: selects local desktop vs remote 401 recovery copy.
// Authorization is always decided strictly by the server.
export function isLocalDesktopOrigin(loc = window.location) {
  if (loc?.protocol !== 'http:') return false;
  const host = String(loc?.hostname || '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function buildPairingForm({ error, note, busy, onSubmit }) {
  const frag = document.createDocumentFragment();
  if (error) {
    const err = el('p', 'panel-error', error);
    err.setAttribute('role', 'alert');
    frag.appendChild(err);
  } else if (note) {
    frag.appendChild(el('p', 'panel-note', note));
  }

  const form = el('form', 'pair-form');
  form.noValidate = true;

  const input = el('input', 'text-field');
  input.type = 'text';
  input.inputMode = 'numeric';
  input.pattern = '[0-9]*';
  input.maxLength = 12;
  input.placeholder = '输入 8 位配对码';
  input.autocomplete = 'one-time-code';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.disabled = busy;
  input.setAttribute('aria-label', '8 位配对码');

  const btn = el('button', 'btn btn-primary', busy ? '连接中…' : '确认连接');
  btn.type = 'submit';
  btn.disabled = busy;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = input.value.replace(/\s+/g, '');
    if (!code) return;
    onSubmit(code);
  });

  form.append(input, btn);
  frag.appendChild(form);
  return { frag, input };
}

function renderDesktopRecovery(container, { expired, recheckBusy, recheckFailed, onRecheck, onShowFallback }) {
  container.textContent = '';
  const box = el('section', 'panel-box panel-desktop-auth');
  box.dataset.authMode = 'desktop';

  const kicker = el('p', 'panel-kicker', '本机工作台 · 需要重新授权');
  const title = el('h1', 'panel-title', expired ? '本机登录状态已失效' : '请从本机打开 ORDO');
  const desc = el('p', 'panel-desc', expired
    ? '当前标签页的旧凭据已失效（例如版本升级或会话轮换后）。本地地址不会自动放行，也无需输入手机配对码。'
    : '当前浏览器尚未完成本机授权。出于安全原因，直接访问本地地址不会自动登录，也无需输入手机配对码。');

  const steps = el('ol', 'auth-steps');
  const step1 = el('li', 'auth-step');
  step1.append(el('span', 'auth-step-num', '01'), el('span', 'auth-step-text', '双击桌面上的 ORDO 图标重新进入'));

  const step2 = el('li', 'auth-step');
  const step2Text = el('span', 'auth-step-text');
  step2Text.append(
    document.createTextNode('或在电脑终端运行 '),
    el('code', 'auth-cmd', 'ordo'),
    document.createTextNode(' 命令恢复工作台'),
  );
  step2.append(el('span', 'auth-step-num', '02'), step2Text);
  steps.append(step1, step2);

  box.append(kicker, title, desc, steps);

  if (recheckFailed) {
    const note = el('p', 'panel-note', recheckFailed);
    note.setAttribute('role', 'status');
    box.appendChild(note);
  }

  const actions = el('div', 'panel-actions');
  const recheckBtn = el('button', 'btn btn-primary', recheckBusy ? '检查中…' : '重新检查登录');
  recheckBtn.type = 'button';
  recheckBtn.disabled = recheckBusy;
  recheckBtn.dataset.authAction = 'recheck';
  recheckBtn.addEventListener('click', onRecheck);
  actions.appendChild(recheckBtn);
  box.appendChild(actions);

  const fallbackBtn = el('button', 'panel-link', '在其他浏览器中打开？改用终端备用配对码');
  fallbackBtn.type = 'button';
  fallbackBtn.disabled = recheckBusy;
  fallbackBtn.dataset.authAction = 'fallback-pair';
  fallbackBtn.addEventListener('click', onShowFallback);
  box.appendChild(fallbackBtn);

  container.appendChild(box);
}

export function renderAuthPanel(container, {
  localDesktop,
  expired,
  fallbackPair,
  error,
  busy,
  recheckBusy,
  recheckFailed,
  onSubmit,
  onRecheck,
  onToggleFallback,
}) {
  if (localDesktop && !fallbackPair) {
    renderDesktopRecovery(container, {
      expired,
      recheckBusy,
      recheckFailed,
      onRecheck,
      onShowFallback: () => onToggleFallback(true),
    });
    return;
  }

  container.textContent = '';
  const box = el('section', 'panel-box');
  box.dataset.authMode = localDesktop ? 'desktop-fallback' : 'remote-pair';

  const kicker = el('p', 'panel-kicker', localDesktop ? '本机工作台 · 备用配对' : '私网接入 · 安全配对');
  const title = el('h1', 'panel-title', localDesktop ? '输入备用配对码' : '连接电脑端');
  const desc = el('p', 'panel-desc', localDesktop
    ? '仅在其他浏览器无法通过桌面 ORDO 或 ordo 命令打开时使用：运行 ordo --attach 后输入 /phone 查看 8 位配对码。'
    : '在电脑的 ORDO 终端输入 /phone，查看 8 位配对码。');

  box.append(kicker, title, desc);

  const expiredNote = !error && expired
    ? '当前连接已失效，请重新输入电脑端 /phone 显示的 8 位配对码。'
    : '';
  const { frag, input } = buildPairingForm({ error, note: expiredNote, busy, onSubmit });
  box.appendChild(frag);

  if (localDesktop) {
    const backBtn = el('button', 'panel-link', '← 返回本机恢复方式（双击桌面 ORDO / 运行 ordo）');
    backBtn.type = 'button';
    backBtn.disabled = busy;
    backBtn.dataset.authAction = 'back-desktop';
    backBtn.addEventListener('click', () => onToggleFallback(false));
    box.appendChild(backBtn);
  }

  container.appendChild(box);
  if (!busy) input.focus();
}

export function renderConnectionState(container, { reconnecting, restarting, message, busy, onRetry }) {
  container.textContent = '';
  const box = el('section', reconnecting ? 'panel-box is-reconnecting' : 'panel-box');
  box.dataset.connState = reconnecting ? 'reconnecting' : 'offline';

  if (reconnecting) {
    const kicker = el('p', 'panel-kicker is-live');
    const dot = el('span', 'pulse-dot', '▪');
    kicker.append(dot, document.createTextNode(restarting ? '宿主安全切换中' : '正在恢复连接'));
    const title = el('h1', 'panel-title', restarting ? 'ORDO 正在安全重启' : '正在重连 ORDO');
    const desc = el('p', 'panel-desc', message || '正在等待服务就绪并同步最新状态，不会重发消息。');
    const actions = el('div', 'panel-actions');
    const btn = el('button', 'btn btn-ghost', busy ? '重连中…' : '立即重试');
    btn.type = 'button';
    btn.disabled = busy;
    btn.dataset.connAction = 'retry';
    btn.addEventListener('click', onRetry);
    actions.appendChild(btn);
    box.append(kicker, title, desc, actions);
  } else {
    const title = el('h1', 'panel-title', '无法连接 ORDO');
    const err = el('p', 'panel-error', message || '连接失败，未加载任何本地假数据。');
    const actions = el('div', 'panel-actions');
    const btn = el('button', 'btn btn-primary', busy ? '连接中…' : '重试连接');
    btn.type = 'button';
    btn.disabled = busy;
    btn.dataset.connAction = 'retry';
    btn.addEventListener('click', onRetry);
    actions.appendChild(btn);
    box.append(title, err, actions);
  }

  container.appendChild(box);
}
