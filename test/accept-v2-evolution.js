import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readShell } from '../src/web/shell.js';

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png' };

function createV2Fixture() {
  const beforeMem = '- 散记1：先看状态机再读锁\n- 散记2：别在概念未立住前平铺函数名';
  const afterMem = 'When: 追踪进程并发与状态迁移\nStructure: 先画状态归属与锁交接，再看关键代码行\nWhen NOT: 不要在概念未立住前直接平铺函数表';
  const trig = (turn, quote) => [{ turn, role: 'user', quote }];
  const consAsset = { file: 'memory.md', consolidated: true, before: beforeMem, after: afterMem, triggers: trig('t-2', '以后讲并发都先给状态机和硬红线') };
  const plainAsset = { file: 'memory.md', before: '', after: '- 排查锁先记持有者', triggers: trig('t-4', '排查锁先记持有者') };
  const topicAsset = { file: 'memory/virtio-bio.md', topicArchive: true, before: '',
    after: '- virtio-blk 完成中断需在释放 vdisk_lock 后再唤醒等待 bio 的睡眠进程', triggers: trig('t-6', 'virtio 磁盘中断和 bio 队列单独归档到主题档案') };
  const globalLedger = { id: 'glob-1', file: 'global/memory.md', kind: 'global_promotion', status: '待征询 · 跨模块全局晋升', at: '2026-11-29',
    reason: '跨 OS 与网络模块反复验证的异步排障原则，建议晋升为全局核心记忆。', before: '', expected: '跨模块排查并发竞态先画所有权边界。',
    after: 'When: 跨模块排查异步竞态与资源释放\nStructure: 先画所有权边界与释放时机，再对照实现细节', triggers: trig('t-6', '这条原则跨模块通用，升到全局记忆'), turnIds: ['t-6'] };
  const consLedger = { id: 'cons-1', file: 'memory.md', kind: 'consolidation', status: '归并压缩 · 可撤回', at: '2026-11-29',
    reason: '将分散记忆压缩为可复用的条件状态机与硬红线。', before: beforeMem, after: afterMem, expected: '讲并发与状态迁移时先给状态机与硬红线。',
    triggers: trig('t-2', '以后讲并发都先给状态机和硬红线'), turnIds: ['t-2'] };
  const skillLedger = { id: 'skill-1', file: 'skills/trace.md', status: '自动修订 · 待可比任务', at: '2026-11-28', reason: '先给对象关系再展开细节。',
    before: '从函数列表开始', after: '从对象关系开始', expected: '先讲对象关系再看代码行。', triggers: trig('t-1', '先讲对象关系'), turnIds: ['t-1'] };
  const basis = (posture, extra = {}) => ({ skills: [], attachments: [], context: [], indexed: [], ...extra, posture });
  const pair = (id, u, a, b, asset) => [{ role: 'user', text: u, turnId: id },
    { role: 'assistant', text: a, turnId: id, basis: b, ...(asset ? { change: { turnId: id, method: null, assets: [asset], pendingMemory: null } } : {}) }];
  const entries = [
    ...pair('t-1', '页表多级映射这层我有点晕，先别直接写位运算。', '我们退回全貌定位，先分清虚拟地址、页表目录和物理页帧三者的对应关系。',
      basis({ layer: 'overview', assumed: 'none', episode: { kind: 'mismatch', reason: '上轮误判已掌握页表多级映射，当场切回全貌定位。' } },
        { skills: [{ id: 'trace', version: 'v2' }], context: ['state.md · 模块断点'] })),
    ...pair('t-2', '那是不是 child->lock 必须等调度器切换完再释放？以后讲并发都先给状态机和硬红线。', '推演完全成立：持有锁直到 `swtch()` 交出上下文，再由调度器统一释放。',
      basis({ layer: 'mechanism', assumed: '已理解进程切换时内核栈与 trapframe 的边界', episode: { kind: 'transfer', reason: '本人独立推导出锁必须由调度器释放，推演成立。' } }), consAsset),
    ...pair('t-3', '切到 sched() 里看一下局部锁顺序。', '我们切到局部深挖：`sched()` 要求关中断且仅持有 `p->lock`。',
      basis({ layer: 'local', assumed: '正在核对 sched() 切出条件', episode: { kind: 'shift', reason: '用户主动切换至局部深挖展示粒度。' } })),
    ...pair('t-4', '记住排查锁先记持有者。', '已记下：排查锁问题时先确认持有者。', basis(null), plainAsset),
    ...pair('t-5', '给我一个最小代码骨架方便对照。', '```c\nacquire(&p->lock);\nswtch(&p->context, &mycpu()->context);\nrelease(&p->lock);\n```',
      basis({ layer: 'skeleton', assumed: '准备落手写最小验证片段', episode: null })),
    ...pair('t-6', '把锁所有权与异步唤醒抽成高维抽象，并把 virtio 磁盘中断单独归档。', '从高维抽象看，关键都是**谁在跨界交接所有权**；virtio/bio 经验已单独归档。',
      basis({ layer: 'concept', assumed: '已建立页表与调度锁交接直觉', episode: null }), topicAsset),
  ];
  const base = {
    module: 'os', closeRevision: 'v2-rev-1', receipt: null, mode: 'EXPLORE', hygiene: 'CLEAN', exam: null, examRequest: false, provider: 'codex', busy: false, checking: false,
    canCancel: false, cancelKey: null, capabilities: { exam: true, profile: false, ledger: true, input: true, goalMap: false }, learningTarget: null, latestChange: globalLedger,
    turnChange: null, receiptChange: null, receiptUpdates: [], draftReply: '', pendingUser: '', approval: null, waitingQuote: null, notice: '',
    brief: { status: '梳理并发状态机', checkpoint: '验证进程切换锁交接', goal: '独立解释调度与内存隔离' }, modules: [{ id: 'os', name: '操作系统', status: '梳理并发状态机' }],
    entries, modelSettings: { model: 'codex', effort: 'high' },
  };
  const biReply = '中断上下文没有可调度的进程栈，调用 `sleep()` 会导致调度器无法切回当前现场。';
  const biSettled = { ...base, entries: [...entries, ...pair('t-7', '总结一下中断里为什么不能睡眠', biReply,
    basis({ layer: 'concept', assumed: '已掌握中断栈与进程内核栈的区别', episode: { kind: 'transfer', reason: '准确抓住无进程栈不可调度的根因。' } }),
    { file: 'memory.md', before: '', after: '- 中断上下文严禁 sleep()：无进程栈可切回', triggers: trig('t-7', '总结一下中断里为什么不能睡眠') })] };
  const lobby = { ...base, module: null, closeRevision: 'v2-rev-2', receipt: 'STATUS: 已收尾并归并认知状态机\nORDO_V2_CLOSE_OK',
    latestChange: null, entries: [], brief: null, receiptChange: globalLedger,
    receiptUpdates: [{ file: 'state.md', before: '旧断点', after: '已理清调度锁交接与页表全貌', triggers: [] }, consAsset, topicAsset, plainAsset] };
  return { base, biReply, biSettled, lobby, ledger: { methods: [globalLedger, consLedger, skillLedger], evidence: [] } };
}

async function startV2Server() {
  const asset = await readShell(), sw = asset('sw.js').toString('utf8');
  assert.match(sw, /ordo-shell-\d+\.\d+\.\d+-[a-f0-9]{8}/u, 'sw.js 使用 SemVer 与自动内容哈希缓存');
  const fx = createV2Fixture(); let state = fx.base, force401 = false, sends = 0; const peers = new Set();
  const push = next => { state = next; const msg = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
    for (const r of peers) if (!r.destroyed && !r.writableEnded) r.write(msg); };
  const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), bytes = asset(name);
      res.writeHead(bytes ? 200 : 404, bytes ? { 'Content-Type': TYPES[name.split('.').at(-1)] || 'application/octet-stream' } : undefined); res.end(bytes || undefined); return;
    }
    if (url.pathname === '/api/state') return force401 ? json(res, 401, { error: '未配对或会话已失效，请重新登录。' }) : json(res, 200, state);
    if (url.pathname === '/api/ledger') return json(res, 200, fx.ledger);
    if (url.pathname === '/api/events') {
      if (force401) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n'); peers.add(res); req.once('close', () => peers.delete(res)); return;
    }
    if (url.pathname === '/api/turn-input') {
      const turn = url.searchParams.get('turn');
      if (turn === 't-1' || turn === 't-4') return json(res, 404, { error: '本轮的原始输入没有留存。' });
      return json(res, 200, { context: { state: 'initial', text: '模块规则与断点摘要：先建立状态归属。', truncated: false }, tools: ['ordo_load_skill', 'ordo_read_memory'], omitted: 0,
        events: [{ kind: 'steer', label: '带外校准提示', text: '上轮已确认页表边界，本轮直接给锁交接顺序与硬红线。', truncated: false },
          { kind: 'message', label: '用户输入', text: '对照调度器交接路径与硬红线。', truncated: false },
          { kind: 'tool', label: 'ordo_read_memory', text: 'virtio-blk 异步唤醒红线摘录', truncated: false }] });
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      let body = ''; req.on('data', c => { body += c; });
      req.on('end', () => { const input = JSON.parse(body || '{}'); if (input.action === 'send') sends++;
        if (input.action === 'close' || input.text === '/close') push(fx.lobby); else if (input.action === 'use') push(fx.base);
        json(res, 202, { ok: true }); }); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port, fx, push, set401: v => { force401 = v; }, getSends: () => sends,
    close: () => { for (const p of peers) p.end(); server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}

export async function verifyV2EvolutionWeb(page, { shots = {} } = {}) {
  const srv = await startV2Server();
  const setView = async (w, h, m = false) => { await page.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, mobile: m, deviceScaleFactor: 1 });
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: m }); };
  const shot = async (k, w, h) => { if (shots[k]) await writeFile(shots[k], Buffer.from((await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: w, height: h, scale: 1 }, fromSurface: true })).data, 'base64')); };
  const shows = (s, n) => page.waitForFunction(([sel, str]) => document.querySelector(sel)?.innerText.includes(str), [s, n], { timeout: 8000 });
  const showsAll = async (s, list) => { for (const n of list) await shows(s, n); };
  const clickEl = (s, i = 0) => page.evaluate(([sel, idx]) => { const e = document.querySelectorAll(sel)[idx]; e.scrollIntoView({ block: 'center' }); e.click(); }, [s, i]);
  const qLen = s => page.evaluate(sel => document.querySelectorAll(sel).length, s);
  const noOverflow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  try {
    await setView(1280, 860, false); await page.goto(srv.url); await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os'); await shows('#content', '推演完全成立');
    assert.equal(await qLen('.posture-record'), 0, '未展开前对话流必须保持安静');
    await clickEl('.entry-assistant .basis-toggle', 0);
    assert.equal(await page.evaluate(() => document.querySelector('#scrim').hidden), true, '宽屏桌面右栏并排展开，不能用半透明遮罩盖住正文');
    await showsAll('#desk-inspector .posture-record', ['全貌定位', '默认已知：无前置假设', 'Δ 错位转向']);
    await shows('#desk-inspector .input-record', '没有可查看的输入原文');
    await clickEl('.entry-assistant .basis-toggle', 1);
    await showsAll('#desk-inspector .posture-record', ['机制流转', '默认已知：已理解进程切换时内核栈与 trapframe 的边界', '✦ 推演命中']);
    await shows('#desk-inspector .input-record', '开场时发给 Agent 的上下文');
    await showsAll('#desk-inspector .input-record .input-part.input-steer[data-event-kind="steer"]', ['带外校准提示', '直接给锁交接顺序']);
    await shows('#desk-inspector .input-record .input-part.input-tool[data-event-kind="tool"]', 'ordo_read_memory');
    assert.equal(await page.evaluate(() => { const rec = document.querySelector('#desk-inspector .input-record'), t = rec?.querySelector('.available-tools pre')?.textContent || '';
      return rec?.firstElementChild?.classList.contains('posture-record') && t.includes('ordo_read_memory') && !t.includes('ordo_propose_update'); }), true);
    await clickEl('#inspector-close');
    for (const [id, head, parts] of [
      ['t-2', '已归并精炼记忆', ['本轮已归并 · memory.md（认知状态机）', '归并前', '归并后 · 状态机与红线', '支撑原话']],
      ['t-4', '本轮已记入新记忆', ['本轮已写入 · memory.md（新增记忆）', '新增记录']],
      ['t-6', '长期经验归档 · virtio-bio', ['memory/virtio-bio.md', '归档条目', '支撑原话', 'vdisk_lock']],
    ]) { const s = `details.turn-change[data-change-turn-id="${id}"]`; await shows(s, head); await clickEl(s + ' > summary'); await showsAll(s, parts); }
    await clickEl('.entry-assistant .basis-toggle', 2); await showsAll('#desk-inspector .posture-record', ['局部深挖', '⇄ 当轮换挡']);
    await clickEl('.entry-assistant .basis-toggle', 3); await shows('#desk-inspector .input-record', '没有可查看的输入原文');
    assert.equal(await qLen('#desk-inspector .posture-record'), 0);
    await clickEl('.entry-assistant .basis-toggle', 4); await shows('#desk-inspector .posture-record', '代码骨架');
    assert.equal(await qLen('#desk-inspector .posture-episode'), 0);
    await clickEl('.entry-assistant .basis-toggle', 5); await shows('#desk-inspector .posture-record[data-posture-layer="concept"]', '高维抽象');
    await noOverflow(); await clickEl('#inspector-close'); await clickEl('#theme-btn'); await page.evaluate(() => document.querySelectorAll('.entry-assistant')[0].scrollIntoView({ block: 'start' }));
    await new Promise(r => setTimeout(r, 220)); await shot('desktopPostureAndCons', 1280, 860);
    await setView(680, 860, false); await clickEl('#latest-change');
    await showsAll('#method-view', ['全局核心记忆', '待征询 · 跨模块全局晋升', '建议升入全局', '决定是否采纳']);
    assert.equal(await qLen('#method-view details.is-global-promotion .change-before'), 0);
    await clickEl('#method-view details.is-consolidation > summary');
    await showsAll('#method-view', ['认知记忆归并', '归并压缩 · 可撤回', '归并前', '归并后 · 状态机与红线', '↳ 回到第 02 轮']);
    await noOverflow(); await shot('splitLedgerCons', 680, 860);
    await clickEl('#show-stream'); await setView(1280, 860, false);
    await page.fill('#message-input', '本机401后必须保留的半截问题草稿');
    await page.setInputFiles('#image-input', [fileURLToPath(new URL('../src/web/public/icon-180.png', import.meta.url))]);
    assert.equal(await page.evaluate(() => document.querySelector('#attachment-bar').hidden), false);
    srv.set401(true); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await shows('[data-auth-mode="desktop"]', '本机登录状态已失效');
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#composer-wrap').hidden, document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden]), [true, '', true]);
    srv.set401(false); await page.click('[data-auth-action="recheck"]'); await page.waitForFunction(() => document.querySelector('#scope-label')?.dataset.moduleId === 'os');
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#message-input').value, document.querySelector('#attachment-bar').hidden,
      document.querySelector('#attachment-name').textContent, document.querySelector('#attachment-thumb').src.startsWith('blob:')]),
      ['本机401后必须保留的半截问题草稿', false, 'icon-180.png', true], '本机401重授权后原草稿与本地图片预览必须完整恢复');
    assert.equal(srv.getSends(), 0, '401 重授权恢复草稿期间严禁自动发送消息');
    await page.click('#attachment-remove'); await page.fill('#message-input', '');
    srv.push({ ...srv.fx.base, busy: true, checking: false, canCancel: true, cancelKey: 'k-bi', pendingUser: '总结一下中断里为什么不能睡眠', draftReply: srv.fx.biReply });
    await shows('.live-wrap .entry-assistant .entry-meta', 'CODEX · 生成中');
    assert.deepEqual(await page.evaluate(() => { document.querySelector('.live-wrap .entry-assistant .md-body').dataset.keep = '1';
      return [document.querySelector('#cancel-btn').hidden, document.querySelectorAll('.waiting-line.is-checking').length]; }), [false, 0]);
    srv.push({ ...srv.fx.base, busy: true, checking: true, canCancel: false, cancelKey: null, pendingUser: '总结一下中断里为什么不能睡眠', draftReply: srv.fx.biReply });
    await shows('.live-wrap .entry-assistant.is-checking .entry-meta.is-checking', 'CODEX · 复盘校准');
    await shows('.live-wrap .waiting-block .waiting-line.is-checking', '正在带外校准记忆与姿态…');
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#cancel-btn').hidden, document.querySelector('.live-wrap .entry-assistant .md-body')?.dataset.keep]), [true, '1']);
    await noOverflow(); srv.push(srv.fx.biSettled);
    await page.waitForFunction(() => document.querySelector('.live-wrap')?.hidden === true, undefined, { timeout: 8000 });
    await shows('details.turn-change[data-change-turn-id="t-7"]', '本轮已记入新记忆'); await clickEl('.entry-assistant .basis-toggle', 6);
    await showsAll('#desk-inspector .posture-record', ['高维抽象', '✦ 推演命中']);
    await shows('#desk-inspector .input-part.input-steer', '带外校准提示');
    await clickEl('#inspector-close');
    await clickEl('#close-btn'); await clickEl('#close-confirm');
    await showsAll('.close-changes', ['本轮提出全局晋升建议（当时未写入）', '记忆归并压缩', '长期经验归档 · virtio-bio', '新记住的经验', '断点更新']);
    await clickEl('.close-changes details.is-global-promotion > summary'); await showsAll('.close-changes details.is-global-promotion', ['全局核心记忆', '当时建议升入全局']);
    assert.equal(await qLen('.close-changes details.is-global-promotion .change-before'), 0);
    await clickEl('.close-changes details.is-topic-archive > summary'); await showsAll('.close-changes details.is-topic-archive', ['归档条目', '支撑原话', 'vdisk_lock']);
    await clickEl('.close-changes details.is-consolidation > summary'); await showsAll('.close-changes details.is-consolidation', ['归并前', '归并后 · 状态机与红线', '支撑原话']);
    await setView(390, 844, true); await noOverflow(); await shot('mobileLobbyCons', 390, 844);
    srv.push({ ...srv.fx.base, mode: 'EXAM', exam: { topic: '锁交接', startedAt: Date.now(), durationMs: 60000 } });
    await page.waitForFunction(() => !document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 }); assert.equal(await qLen('.posture-record, .basis-toggle, details.turn-change'), 0);
    srv.push({ ...srv.fx.base, provider: 'agy', entries: srv.fx.base.entries.map(({ basis, ...rest }) => rest), capabilities: { exam: false, profile: true, ledger: false, input: true, goalMap: false } });
    await page.waitForFunction(() => document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 });
    await clickEl('.entry-assistant .basis-toggle', 0); await shows('#input-drawer .input-record', '没有可查看的输入原文'); assert.equal(await qLen('#input-drawer .posture-record, details.turn-change'), 0);
  } finally { await srv.close(); }
}

if ((process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) || process.env.ORDO_RUN_V2_ACCEPT === '1') {
  if (!globalThis.taskSpace) {
    const code = `process.env.ORDO_RUN_V2_ACCEPT='1';process.env.ORDO_V2_SHOTS_DIR=${JSON.stringify(process.env.ORDO_V2_SHOTS_DIR || '')};await import('${import.meta.url}')`;
    const r = spawnSync('ego-browser', ['nodejs', '-e', code], { stdio: 'inherit', windowsHide: true }); if (r.error) throw r.error; process.exitCode = r.status ?? 1;
  } else {
    const task = await taskSpace('ORDO V2 evolution acceptance'), page = task.page('p1'), dir = process.env.ORDO_V2_SHOTS_DIR || '';
    const shots = dir ? { desktopPostureAndCons: join(dir, 'v2-desktop-posture-cons.png'), splitLedgerCons: join(dir, 'v2-split-ledger-cons.png'), mobileLobbyCons: join(dir, 'v2-mobile-lobby-cons.png') } : {};
    try { await verifyV2EvolutionWeb(page, { shots }); } finally { await task.finish({ keep: [] }); }
    console.log('ORDO V2 双脑校准、带外耳语、高维姿态、全局晋升、主题档案、本机401草稿恢复、多视口与考核/私域隔离均通过。');
  }
}
