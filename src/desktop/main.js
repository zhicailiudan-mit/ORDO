import { app, globalShortcut, dialog } from 'electron';
import { fileURLToPath } from 'node:url';
import { residentDir, callHost } from '../web/resident-control.js';
import { ensureResident } from '../web/resident-launcher.js';
import { createWindow, connectWindow, showWindow } from './windows.js';
import { desktopShortcuts } from './shortcuts.js';
import { desktopTray, trayMenu } from './tray.js';
import { nativeIPC } from './native-ipc.js';
import { availableDesktopUpdate, checkDesktopUpdate } from './update.js';

if (process.env.ORDO_DESKTOP_USER_DATA) app.setPath('userData', process.env.ORDO_DESKTOP_USER_DATA);
const dir = process.env.ORDO_RESIDENT_DIR ?? residentDir;
const workspace = process.env.ORDO_WORKSPACE ?? fileURLToPath(new URL('../../workspace', import.meta.url));
let main, capture, tray, shortcuts, offIPC, status, connecting;

const offerUpdate = checkDesktopUpdate({
  check: () => status && main && availableDesktopUpdate(main, status.url),
  confirm: async ({ version }) => {
    const { response } = await dialog.showMessageBox(main, {
      type: 'info', title: 'ORDO 更新', message: `ORDO ${version} 已就绪`,
      detail: '请先保存未保存的草稿。重启只更新桌面，不结束讨论或手机连接。',
      buttons: ['重启桌面', '稍后'], defaultId: 1, cancelId: 1, noLink: true,
    });
    return response === 0;
  },
  relaunch: () => { app.relaunch(); app.quit(); },
});

function openMain() {
  if (!main || main.isDestroyed()) return;
  showWindow(main);
  void offerUpdate().catch(error => console.error('ORDO 更新检查：' + error.message));
}

async function openCapture() {
  if (!status) return dialog.showMessageBox(main, { message: '请先连接本机宿主。' });
  if (!capture || capture.isDestroyed()) {
    capture = createWindow('capture');
    try {await connectWindow(capture, status, dir, 'capture');}
    catch(error){capture.destroy();capture=undefined;throw error;}
  } else showWindow(capture);
}

async function phonePairing() {
  if (!status) return dialog.showMessageBox(main, { message: '尚未连接本机宿主。' });
  const pairing = await callHost(dir, 'manage', { command: 'phone' });
  return dialog.showMessageBox(main, { title: '手机连接', message: pairing.available ? '在手机 Safari 打开私网地址' : '仅此电脑',
    detail: pairing.available ? `${pairing.origin}\n当前配对码：${pairing.code}` : '当前没有获准的私网 HTTPS 地址；本机书桌可正常使用。' });
}

const trayOptions = {
  open: openMain, capture: () => void openCapture().catch(showError),
  phone: () => void phonePairing().catch(showError), quit: () => app.quit(),
  get phoneAvailable() { return Boolean(status?.phoneAvailable); },
};

async function showError(error) {
  const choice = await dialog.showMessageBox(main, { type: 'error', title: 'ORDO 尚未连接', message: error.message,
    detail: '未抢占端口或启动第二个工作区写者。', buttons: ['重新连接', '退出桌面'], cancelId: 1 });
  if (choice.response === 0) return connect().catch(showError);
  app.quit();
}

async function connect() {
  if (connecting) return connecting;
  connecting = (async () => {
    status = await ensureResident({ dir, workspace, port: Number(process.env.ORDO_PORT ?? 43171) });
    shortcuts ??= await desktopShortcuts(globalShortcut, app.getPath('userData'), () => void openCapture().catch(showError));
    offIPC?.();
    offIPC = nativeIPC({ main, status, dir, shortcuts });
    tray.setContextMenu(trayMenu(trayOptions));
    await connectWindow(main, status, dir, 'main');
  })();
  try { await connecting; } finally { connecting = undefined; }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', openMain);
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { if (main) main.allowQuit = true; if (capture && !capture.isDestroyed()) capture.allowQuit = true; });
  app.on('will-quit', () => { shortcuts?.close(); tray?.destroy(); offIPC?.(); });
  app.whenReady().then(async () => {
    main = createWindow('main');
    await main.loadFile(fileURLToPath(new URL('./ready.html', import.meta.url)));
    tray = desktopTray(trayOptions);
    showWindow(main);
    await connect();
  }).catch(showError);
}
