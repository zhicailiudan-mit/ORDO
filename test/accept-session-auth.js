import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJournal } from '../src/core/session-log.js';
import { createPresenter } from '../src/tui/presenter.js';
import { openWeb } from '../src/web/http.js';
import { withWorkspace } from './workspace-fixture.js';

function selfSignedCert(cn) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const len = n => n < 128 ? Buffer.from([n]) : Buffer.from([0x82, n >> 8, n & 255]);
  const tlv = (t, b) => Buffer.concat([Buffer.from([t]), len(b.length), b]);
  const seq = (...a) => tlv(0x30, Buffer.concat(a));
  const oid = b => tlv(0x06, Buffer.from(b));
  const alg = seq(oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), Buffer.from([0x05, 0x00]));
  const name = seq(tlv(0x31, seq(oid([0x55, 0x04, 0x03]), tlv(0x0c, Buffer.from(cn)))));
  const utc = d => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
  const now = Date.now();
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.from([1])), alg, name,
    seq(utc(new Date(now - 60_000)), utc(new Date(now + 86_400_000))), name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const sig = createSign('SHA256').update(tbs).sign(privateKey);
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert };
}

async function startTlsProxy(getTargetPort) {
  const server = createHttpsServer(selfSignedCert('remote-phone.localhost'), (req, res) => {
    const port = getTargetPort();
    if (!port) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway'); return; }
    const up = httpRequest({ hostname: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers }, upRes => {
      res.writeHead(upRes.statusCode, upRes.headers);
      upRes.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Bad Gateway'); });
    res.on('close', () => { if (!res.writableEnded) up.destroy(); });
    req.pipe(up);
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  return {
    origin: `https://remote-phone.localhost:${port}`,
    close: () => new Promise(ok => { server.close(ok); server.closeAllConnections(); }),
  };
}

export async function verifySessionAuth(page, { task = null, shots = {} } = {}) {
  const shot = async (key, width, height) => {
    if (!shots[key]) return;
    const raw = await page.cdp('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }, fromSurface: true,
    });
    await writeFile(shots[key], Buffer.from(raw.data, 'base64'));
  };
  const shows = async (sel, needle, timeout = 8000) => {
    try { await page.waitForFunction(([s, n]) => document.querySelector(s)?.innerText.includes(n), [sel, needle], { timeout }); }
    catch (e) { throw Error(`未显示 ${sel} → ${needle}，页面：${await page.evaluate(() => document.body.innerText.slice(0, 400))}`, { cause: e }); }
  };
  const setView = async (width, height, mobile = false) => {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  };
  const noOverflow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await withWorkspace(async workspace => {
    const dir = join(workspace, 'modules/os');
    const authDir = join(workspace, 'resident-auth');
    const altAuthDir = join(workspace, 'resident-auth-alt');
    const journal = createJournal(dir);
    await journal.finish(await journal.begin({ text: '桌面重启前的问题' }), { text: '这是已保存的对话内容。' });

    let sends = 0, p, web, remoteTrust = () => undefined, targetPort = 0;
    const proxy = await startTlsProxy(() => targetPort);
    const startHost = async ({ port = 0, initialModule = null, desktopAuthDir = authDir } = {}) => {
      p = await createPresenter(workspace, {
        ...(initialModule ? { initialModule } : {}), refreshEvery: 0,
        connect: async () => ({ async close() {}, refreshContext() {}, async send() { sends++; return 'fake'; } }),
      });
      web = await openWeb(p, {
        workspace, port, origin: proxy.origin, desktopAuthDir,
        deviceTrust: (...args) => remoteTrust(...args),
      });
      targetPort = Number(new URL(web.url).port);
      return targetPort;
    };
    const stopHost = async () => {
      targetPort = 0;
      await web?.close(); await p?.shutdown();
      web = null; p = null;
    };

    try {
      const port = await startHost({ initialModule: 'os' });
      await setView(1440, 900, false);

      // 1. Fresh unauthorized desktop: 401 -> desktop recovery guide, NO default pairing box, NO localhost auto-auth.
      await page.goto(web.url);
      await shows('[data-auth-mode="desktop"]', '双击桌面上的 ORDO');
      await shows('[data-auth-mode="desktop"]', 'ordo');
      assert.deepEqual(await page.evaluate(() => [
        Boolean(document.querySelector('.pair-form')),
        Boolean(document.querySelector('input[autocomplete="one-time-code"]')),
        document.querySelector('#composer-wrap').hidden,
        document.querySelector('#conn-pill').hidden,
        document.body.innerText.includes('这是已保存的对话内容'),
      ]), [false, false, true, true, false], '未授权桌面不能展示配对框或泄露工作区');
      await page.click('[data-auth-action="recheck"]');
      await shows('[data-auth-mode="desktop"] .panel-note', '尚未检测到有效本机登录');
      await noOverflow();
      await shot('desktopFresh401', 1440, 900);

      // 2. Authorized desktop normal close -> Lobby cleanly (no pairing form).
      await page.goto(web.desktopURL());
      await shows('#content', '这是已保存的对话内容。');
      await page.click('#close-btn');
      await page.click('#close-confirm');
      await shows('.lobby-section-label', '模块速查');
      await shows('details.receipt-card', 'ORDO_M1_CONTEXT_OK');
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.pair-form'))), false);
      await shot('desktopCloseLobby', 1440, 900);

      // 3. Authorized desktop in module with draft + image survives 503 draining + SSE drop + host restart.
      await page.click('.module-card[data-module-id="os"]');
      await page.click('[data-browse-action="enter-discuss"]');
      await shows('#content', '这是已保存的对话内容。');
      await page.fill('#message-input', '重启期间必须保留的草稿');
      await page.setInputFiles('#image-input', [fileURLToPath(new URL('../src/web/public/icon-180.png', import.meta.url))]);
      assert.equal(await page.evaluate(() => document.querySelector('#attachment-bar').hidden), false);

      web.drain();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await shows('#conn-pill', '重连中');
      await shows('#banner', '安全重启');
      assert.deepEqual(await page.evaluate(() => [
        Boolean(document.querySelector('.panel-box')),
        document.querySelector('#message-input').value,
        document.querySelector('#attachment-bar').hidden,
        document.querySelector('#send-btn').disabled,
        document.querySelector('#back-btn').disabled,
      ]), [false, '重启期间必须保留的草稿', false, true, true], '503 重启中应清楚提示重连、不误报未登录、保留草稿并禁用提交');
      await shot('desktopReconnecting503', 1440, 900);

      await stopHost();
      await new Promise(ok => setTimeout(ok, 250));
      await startHost({ port, initialModule: 'os', desktopAuthDir: authDir });
      await page.waitForFunction(() => document.querySelector('#conn-pill').hidden && !document.querySelector('#send-btn').disabled, undefined, { timeout: 8000 });
      assert.deepEqual(await page.evaluate(() => [
        document.querySelector('#message-input').value,
        document.querySelector('#attachment-bar').hidden,
        Boolean(document.querySelector('.panel-box')),
      ]), ['重启期间必须保留的草稿', false, false], '宿主重启恢复后草稿与图片完整保留');
      assert.equal(sends, 0, '重连期间不能重发请求');

      // 3b. Authorized desktop clicks 收尾 right before safe host switch -> recovers straight to Lobby.
      await page.click('#attachment-remove');
      await page.fill('#message-input', '');
      await page.click('#close-btn');
      await page.click('#close-confirm');
      await shows('.lobby-section-label', '模块速查');
      web.drain();
      await stopHost();
      await startHost({ port, initialModule: null, desktopAuthDir: authDir });
      await page.waitForFunction(() => document.querySelector('.lobby-section-label')?.textContent.includes('模块速查') && document.querySelector('#conn-pill').hidden, undefined, { timeout: 8000 });

      // 4. Desktop REAL 401 (simulating old pre-upgrade credential / invalidated desktop cookie) -> desktop recovery prompt.
      await setView(680, 860, false);
      await stopHost();
      await startHost({ port, initialModule: null, desktopAuthDir: altAuthDir });
      await shows('[data-auth-mode="desktop"]', '本机登录状态已失效');
      await shows('[data-auth-mode="desktop"]', '双击桌面上的 ORDO');
      assert.deepEqual(await page.evaluate(() => [
        Boolean(document.querySelector('.pair-form')),
        document.querySelector('#conn-pill').hidden,
      ]), [false, true], '桌面真 401 不能弹出默认配对框或残留重连角标');
      await noOverflow();
      await shot('desktopExpired401Split', 680, 860);

      // Re-authorizing in another tab of the same browser (ordo) lets original tab recover via 重新检查登录.
      if (task) {
        const authPage = await task.newPage();
        try {
          await authPage.goto(web.desktopURL());
          await authPage.waitForFunction(() => document.querySelector('.lobby-section-label')?.textContent.includes('模块速查'), undefined, { timeout: 8000 });
          await page.click('[data-auth-action="recheck"]');
          await shows('.lobby-section-label', '模块速查');
        } finally {
          await authPage.close?.().catch?.(() => {});
        }
      }

      // 5. Remote NEW device over HTTPS -> retains secure 8-digit pairing flow.
      await page.cdp('Security.setIgnoreCertificateErrors', { ignore: true });
      await setView(390, 844, true);
      await page.goto(proxy.origin + '/');
      await shows('[data-auth-mode="remote-pair"]', '连接电脑端');
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.pair-form input[autocomplete="one-time-code"]'))), true);
      await noOverflow();
      await shot('mobileRemotePair', 390, 844);

      await page.fill('.pair-form input', '00000000');
      await page.click('.pair-form button[type="submit"]');
      await shows('.panel-error', '配对码不正确');
      await page.fill('.pair-form input', web.code);
      await page.click('.pair-form button[type="submit"]');
      await shows('.lobby-section-label', '模块速查');

      // 6. Trusted iPhone over HTTPS -> passwordless entry + smooth reconnect across 503/502 host switch.
      await page.cdp('Network.clearBrowserCookies');
      remoteTrust = async () => 'fixture-trusted-iphone';
      await stopHost();
      await startHost({ port, initialModule: 'os', desktopAuthDir: altAuthDir });
      await page.goto(proxy.origin + '/');
      await shows('#content', '这是已保存的对话内容。');
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.pair-form'))), false);
      await page.fill('#message-input', '可信手机断线保留草稿');
      web.drain();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await shows('#conn-pill', '重连中');
      await shows('#banner', '安全重启');
      await noOverflow();
      await shot('mobileTrustedReconnecting', 390, 844);
      await stopHost();
      await startHost({ port, initialModule: 'os', desktopAuthDir: altAuthDir });
      await page.waitForFunction(() => document.querySelector('#conn-pill').hidden && !document.querySelector('#send-btn').disabled, undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelector('#message-input').value), '可信手机断线保留草稿');
      assert.equal(sends, 0);
    } catch (error) {
      const diag = await page.evaluate(() => ({
        url: location.href,
        pillHidden: document.querySelector('#conn-pill')?.hidden,
        pillText: document.querySelector('#conn-pill')?.textContent,
        bannerHidden: document.querySelector('#banner')?.hidden,
        bannerText: document.querySelector('#banner')?.innerText,
        sendDisabled: document.querySelector('#send-btn')?.disabled,
        inputVal: document.querySelector('#message-input')?.value,
        authMode: document.querySelector('[data-auth-mode]')?.dataset.authMode,
        body: document.body.innerText.slice(0, 300),
      })).catch(() => null);
      throw Error(`${error.message}\nDIAG: ${JSON.stringify(diag)}`, { cause: error });
    } finally {
      await stopHost();
      await proxy.close();
    }
  }, 'ordo-session-auth-');
}
