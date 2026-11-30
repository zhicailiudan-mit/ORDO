export class AuthError extends Error {
  constructor(message = '请输入电脑端显示的 8 位配对码。') {
    super(message);
    this.name = 'AuthError';
    this.status = 401;
  }
}

export class ApiError extends Error {
  constructor(message, status = 0, { code = '', currentVersion = undefined } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.currentVersion = currentVersion;
  }
}

export function isTransientError(error) {
  if (!error || error instanceof AuthError || error?.name === 'AbortError') return false;
  return error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504;
}

export function isRestartError(error) {
  return Boolean(error && !(error instanceof AuthError) && error.status === 503 &&
    /重启|切换|restart|drain/iu.test(String(error.message || '')));
}

export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function readErrorPayload(response, fallback) {
  try {
    const data = await response.json();
    if (data && typeof data === 'object') {
      const msg = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : fallback;
      return { message: msg, code: typeof data.code === 'string' ? data.code : '', currentVersion: Object.hasOwn(data, 'currentVersion') ? data.currentVersion : undefined };
    }
  } catch { /* non-JSON body */ }
  return { message: fallback, code: '', currentVersion: undefined };
}

async function readError(response, fallback) {
  return (await readErrorPayload(response, fallback)).message;
}

export async function parseJsonResponse(response, fallbackError) {
  if (response.status === 401) {
    throw new AuthError(await readError(response, '未配对或会话已失效，请重新输入配对码。'));
  }
  if (!response.ok) {
    const err = await readErrorPayload(response, `${fallbackError}（HTTP ${response.status}）`);
    throw new ApiError(err.message, response.status, { code: err.code, currentVersion: err.currentVersion });
  }
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('服务端返回了无效的数据。', response.status);
  }
}

export async function apiRequest(method, path, { query = null, body = undefined, signal = undefined, fallback = '请求失败' } = {}) {
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null)) : '';
  let response;
  try {
    response = await fetch(path + qs, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('无法连接到 ORDO，请检查本机服务状态。', 0);
  }
  return parseJsonResponse(response, fallback);
}

export async function fetchState(signal) {
  let response;
  try {
    response = await fetch('/api/state', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('无法连接到 ORDO，请检查网络与电脑端服务。', 0);
  }
  return parseJsonResponse(response, '读取状态失败');
}

export async function fetchLedger(module, revision, signal) {
  return scopedRead('ledger',{module,revision},signal);
}
export const fetchGoal = (module,revision,signal)=>scopedRead('goal-map',{module,revision},signal);
export const fetchInput = (module,revision,turn,signal)=>scopedRead('turn-input',{module,revision,turn},signal);
async function scopedRead(name, params, signal) {
  let r;
  try {
    r = await fetch('/api/' + name + '?' + new URLSearchParams(params), { credentials: 'same-origin', cache: 'no-store', signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('无法连接到 ORDO，请检查网络连接。', 0);
  }
  return parseJsonResponse(r, '读取失败');
}

export async function fetchModels(signal) {
  let response;
  try {
    response = await fetch('/api/models', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('无法读取模型列表，请检查网络连接。', 0);
  }
  return parseJsonResponse(response, '读取模型列表失败');
}

export async function pairWithCode(code) {
  let response;
  try {
    response = await fetch('/api/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new ApiError('无法连接到电脑端，请检查网络后重试。', 0);
  }
  if (!response.ok) {
    throw new ApiError(await readError(response, `配对失败（HTTP ${response.status}）`), response.status);
  }
  return true;
}

const SUPPORTED_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
export const PHOTO_LIMIT = 12 * 1024 * 1024;

function inferImageMime(file) {
  const raw = (file?.type || '').toLowerCase();
  if (raw === 'image/jpg') return 'image/jpeg';
  if (SUPPORTED_MIMES.has(raw)) return raw;
  const name = (file?.name || '').toLowerCase();
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.gif')) return 'image/gif';
  return raw || 'application/octet-stream';
}

function decodeImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode-failed')); };
    img.src = url;
  });
}

async function transcodeToJpeg(file) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  let img;
  try {
    img = await decodeImageElement(file);
  } catch {
    return null;
  }
  const w = img.naturalWidth || 0;
  const h = img.naturalHeight || 0;
  if (!w || !h) return null;
  const attempts = [
    { maxDim: 2400, quality: 0.86 },
    { maxDim: 1600, quality: 0.74 },
  ];
  for (const { maxDim, quality } of attempts) {
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= PHOTO_LIMIT) return blob;
  }
  return null;
}

export async function uploadImage(file) {
  const mime = inferImageMime(file);
  const supported = SUPPORTED_MIMES.has(mime);
  let body = file;
  let contentType = mime;

  if (!supported || file.size > PHOTO_LIMIT) {
    const jpeg = await transcodeToJpeg(file);
    if (jpeg) {
      body = jpeg;
      contentType = 'image/jpeg';
    } else if (!supported) {
      throw new ApiError('当前设备无法转换该图片格式，请换用 JPEG、PNG、WebP 或 GIF 照片。', 415);
    } else {
      throw new ApiError('图片超过 12 MiB 上限，请选择更小的照片。', 413);
    }
  }

  let response;
  try {
    response = await fetch('/api/image', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': contentType },
      body,
    });
  } catch {
    throw new ApiError('图片上传失败，请检查网络连接。', 0);
  }
  const data = await parseJsonResponse(response, '图片上传失败');
  if (!data || typeof data.imageId !== 'string' || !data.imageId) {
    throw new ApiError('服务端未返回有效的图片标识。', response.status);
  }
  return data.imageId;
}

export async function postAction(payload) {
  const { id = uid(), ...rest } = payload;
  let response;
  try {
    response = await fetch('/api/action', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...rest }),
    });
  } catch {
    throw new ApiError('请求未收到确认，请检查网络后重试。', 0);
  }
  return parseJsonResponse(response, '操作失败');
}

export function openEventStream({ onState, onOpen, onError }) {
  const source = new EventSource('/api/events?compact=1');
  let lastState = null;
  source.addEventListener('open', () => {
    lastState = null;
    onOpen?.();
  });
  source.addEventListener('state', (event) => {
    try {
      const parsed = JSON.parse(event.data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        lastState = parsed;
        onState?.(parsed);
      }
    } catch { /* ignore malformed frame */ }
  });
  source.addEventListener('live', (event) => {
    if (!lastState) return;
    try {
      const patch = JSON.parse(event.data);
      if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
        onState?.({ ...lastState, ...patch });
      }
    } catch { /* ignore malformed frame */ }
  });
  source.addEventListener('error', () => onError?.());
  return {
    close() {
      lastState = null;
      source.close();
    },
  };
}
