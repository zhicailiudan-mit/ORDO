import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { openCodeMirrorFixture } from './codemirror-fixture.js';

app.setPath('userData', process.argv[2]);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  let fixture, window;
  try {
    fixture = await openCodeMirrorFixture();
    window = new BrowserWindow({ width: 1200, height: 800, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    const external = [];
    window.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      if (!request.url.startsWith(fixture.url + '/')) external.push(request.url);
      respond({ cancel: !request.url.startsWith(fixture.url + '/') });
    });
    await window.loadURL(fixture.url);
    const languages = [
      ['sample.c', 'int value = 1;'], ['sample.cpp', 'class Example {};'], ['sample.rs', 'fn main() {}'],
      ['sample.py', 'def sample():\n  return 1'], ['sample.js', 'const value = 1;'], ['sample.ts', 'interface Example {}'],
      ['sample.json', '{"value": 1}'], ['sample.yaml', 'value: true'], ['sample.md', '# Heading'],
    ];
    const parsed = await window.webContents.executeJavaScript(`(() => {
      return ${JSON.stringify(languages)}.map(([filename,doc])=>{
        const parent=document.createElement('div');document.body.appendChild(parent);
        const view=cmFactories.createCodeViewer(parent,{filename,doc});
        const spans=view.host.shadowRoot.querySelectorAll('.cm-content span').length;
        view.destroy();parent.remove();return {filename,spans};
      });
    })()`);
    for (const language of parsed) assert.ok(language.spans > 0, language.filename + ' must select a local grammar');
    const result = await window.webContents.executeJavaScript(`new Promise(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve({
      ready:window.ready,errors:window.errors,violations:window.violations,
      styled:reader.host.shadowRoot.adoptedStyleSheets.length>0,
      inlineStyles:reader.host.shadowRoot.querySelectorAll('style').length,
      readonly:reader.view.contentDOM.isContentEditable,
      highlighted:reader.host.shadowRoot.querySelectorAll('.ordo-targetLine').length
    })); }); })`);
    assert.deepEqual(result, { ready: true, errors: [], violations: [], styled: true, inlineStyles: 0, readonly: false, highlighted: 3 });
    assert.deepEqual(external, []);
    console.log('CODEMIRROR_NATIVE_OK');
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { window?.destroy(); await fixture?.close(); app.exit(process.exitCode ?? 0); }
});
