import {Tray,Menu,nativeImage} from 'electron';
import {fileURLToPath} from 'node:url';
export const trayMenu=({open,capture,phone,quit,phoneAvailable=false})=>Menu.buildFromTemplate([
  {label:'打开 ORDO',click:open},{label:'快速记录',click:capture},
  {label:'手机连接 · '+(phoneAvailable?'可连接':'仅此电脑'),click:phone},{type:'separator'},
  {label:'退出桌面（保留宿主）',click:quit}]);
export function desktopTray(options) {
  const image=nativeImage.createFromPath(fileURLToPath(new URL('../web/public/icon-180.png',import.meta.url))).resize({width:20,height:20});
  const tray=new Tray(image);tray.setToolTip('ORDO · 本地书桌');
  tray.setContextMenu(trayMenu(options));
  tray.on('double-click',options.open);return tray;
}
