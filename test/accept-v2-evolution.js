import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readShell } from '../src/web/shell.js';

const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png',
};

function createV2Fixture() {
  const beforeMem = '- 散记1：先看状态机再读锁\n- 散记2：别在概念未立住前平铺函数名';
  const afterMem = 'When: 追踪进程并发与状态迁移\nStructure: 先画状态归属与锁交接，再看关键代码行\nWhen NOT: 不要在概念未立住前直接平铺函数表';
  const consAsset = { file: 'memory.md', consolidated: true, before: beforeMem, after: afterMem,
    triggers: [{ turn: 't-2', role: 'user', quote: '以后讲并发都先给状态机和硬红线' }] };
  const plainAsset = { file: 'memory.md', before: '', after: '- 排查锁先记持有者',
    triggers: [{ turn: 't-4', role: 'user', quote: '排查锁先记持有者' }] };
  const consLedger = { id: 'cons-1', file: 'memory.md', kind: 'consolidation', status: '归并压缩 · 可撤回', at: '2026-11-29',
    reason: '将分散记忆压缩为可复用的条件状态机与硬红线。', before: beforeMem, after: afterMem,
    expected: '讲并发与状态迁移时先给状态机与硬红线。',
    triggers: [{ turn: 't-2', role: 'user', quote: '以后讲并发都先给状态机和硬红线' }], turnIds: ['t-2'] };
  const skillLedger = { id: 'skill-1', file: 'skills/trace.md', status: '自动修订 · 待可比任务', at: '2026-11-28',
    reason: '先给对象关系再展开细节。', before: '从函数列表开始', after: '从对象关系开始',
    expected: '先讲对象关系再看代码行。', triggers: [{ turn: 't-1', role: 'user', quote: '先讲对象关系' }], turnIds: ['t-1'] };
  const basis = (posture, extra = {}) => ({ skills: [], attachments: [], context: [], indexed: [], ...extra, posture });
  const entries = [
    { role: 'user', text: '页表多级映射这层我有点晕，先别直接写位运算。', turnId: 't-1' },
    { role: 'assistant', text: '我们退回全貌定位，先分清虚拟地址、页表目录和物理页帧三者的对应关系。', turnId: 't-1',
      basis: basis({ layer: 'overview', assumed: 'none', episode: { kind: 'mismatch', reason: '上轮误判已掌握页表多级映射，当场切回全貌定位。' } },
        { skills: [{ id: 'trace', version: 'v2' }], context: ['state.md · 模块断点'] }) },
    { role: 'user', text: '那是不是 child->lock 必须等调度器切换完再释放？以后讲并发都先给状态机和硬红线。', turnId: 't-2' },
    { role: 'assistant', text: '推演完全成立：持有锁直到 `swtch()` 交出上下文，再由调度器统一释放。', turnId: 't-2',
      basis: basis({ layer: 'mechanism', assumed: '已理解进程切换时内核栈与 trapframe 的边界', episode: { kind: 'transfer', reason: '本人独立推导出锁必须由调度器释放，推演成立。' } }),
      change: { turnId: 't-2', method: null, assets: [consAsset], pendingMemory: null } },
    { role: 'user', text: '切到 sched() 里看一下局部锁顺序。', turnId: 't-3' },
    { role: 'assistant', text: '我们切到局部深挖：`sched()` 要求关中断且仅持有 `p->lock`。', turnId: 't-3',
      basis: basis({ layer: 'local', assumed: '正在核对 sched() 切出条件', episode: { kind: 'shift', reason: '用户主动切换至局部深挖展示粒度。' } }) },
    { role: 'user', text: '记住排查锁先记持有者。', turnId: 't-4' },
    { role: 'assistant', text: '已记下：排查锁问题时先确认持有者。', turnId: 't-4', basis: basis(null),
      change: { turnId: 't-4', method: null, assets: [plainAsset], pendingMemory: null } },
    { role: 'user', text: '给我一个最小代码骨架方便对照。', turnId: 't-5' },
    { role: 'assistant', text: '```c\nacquire(&p->lock);\nswtch(&p->context, &mycpu()->context);\nrelease(&p->lock);\n```', turnId: 't-5',
      basis: basis({ layer: 'skeleton', assumed: '准备落手写最小验证片段', episode: null }) },
  ];
  const base = {
    module: 'os', closeRevision: 'v2-rev-1', receipt: null, mode: 'EXPLORE', hygiene: 'CLEAN',
    exam: null, examRequest: false, provider: 'codex', busy: false, canCancel: false, cancelKey: null,
    capabilities: { exam: true, profile: false, ledger: true, input: true, goalMap: false },
    learningTarget: null, latestChange: consLedger, turnChange: null, receiptChange: null, receiptUpdates: [],
    brief: { status: '梳理并发状态机', checkpoint: '验证进程切换锁交接', goal: '独立解释调度与内存隔离' },
    modules: [{ id: 'os', name: '操作系统', status: '梳理并发状态机' }], entries,
    draftReply: '', pendingUser: '', approval: null, modelSettings: { model: 'codex', effort: 'high' }, waitingQuote: null, notice: '',
  };
  const lobby = { ...base, module: null, closeRevision: 'v2-rev-2', receipt: 'STATUS: 已收尾并归并认知状态机\nORDO_V2_CLOSE_OK',
    latestChange: null, entries: [], brief: null,
    receiptUpdates: [{ file: 'state.md', before: '旧断点', after: '已理清调度锁交接与页表全貌', triggers: [] }, consAsset, plainAsset] };
  return { base, lobby, ledger: { methods: [consLedger, skillLedger], evidence: [] } };
}

async function startV2Server() {
  const asset = await readShell(), sw = asset('sw.js').toString('utf8');
  assert.ok(sw.includes("CACHE_PREFIX = 'ordo-shell-'") && sw.includes('v17'), 'sw.js 缓存名必须递增至 ordo-shell-v17');
  const fx = createV2Fixture(); let state = fx.base; const peers = new Set();
  const push = next => {
    state = next; const msg = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
    for (const r of peers) if (!r.destroyed && !r.writableEnded) r.write(msg);
  };
  const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), bytes = asset(name);
      if (!bytes) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[name.split('.').at(-1)] || 'application/octet-stream' }); res.end(bytes); return;
    }
    if (url.pathname === '/api/state') return json(res, 200, state);
    if (url.pathname === '/api/ledger') return json(res, 200, fx.ledger);
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
      peers.add(res); req.once('close', () => peers.delete(res)); return;
    }
    if (url.pathname === '/api/turn-input') {
      const turn = url.searchParams.get('turn');
      if (turn === 't-1' || turn === 't-4') return json(res, 404, { error: '本轮的原始输入没有留存。' });
      return json(res, 200, {
        context: { state: 'initial', text: '模块规则与断点摘要：先建立状态归属。', truncated: false },
        tools: ['ordo_load_skill', 'ordo_propose_update'],
        events: [{ label: '用户输入', text: '对照调度器交接路径与硬红线。', truncated: false }], omitted: 0,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      let body = ''; req.on('data', c => { body += c; });
      req.on('end', () => {
        const input = JSON.parse(body || '{}');
        if (input.action === 'close' || input.text === '/close') push(fx.lobby);
        else if (input.action === 'use') push(fx.base);
        json(res, 202, { ok: true });
      }); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port, fx, push,
    close: () => { for (const p of peers) p.end(); server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}

export async function verifyV2EvolutionWeb(page, { shots = {} } = {}) {
  const srv = await startV2Server();
  const setView = async (width, height, mobile = false) => {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  };
  const shot = async (key, width, height) => {
    if (!shots[key]) return;
    const raw = await page.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 }, fromSurface: true });
    await writeFile(shots[key], Buffer.from(raw.data, 'base64'));
  };
  const shows = (sel, needle) => page.waitForFunction(([s, n]) => document.querySelector(s)?.innerText.includes(n), [sel, needle], { timeout: 8000 });
  const clickEl = (sel, idx = 0) => page.evaluate(([s, i]) => { const e = document.querySelectorAll(s)[i]; e.scrollIntoView({ block: 'center' }); e.click(); }, [sel, idx]);
  try {
    await setView(1280, 860, false); await page.goto(srv.url);
    await shows('#scope-label', 'os'); await shows('#content', '推演完全成立');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.posture-record').length), 0, '未展开前对话流必须保持安静');
    await clickEl('.entry-assistant .basis-toggle', 0);
    for (const s of ['全貌定位', '默认已知：无前置假设', 'Δ 错位转向']) await shows('.entry-assistant:nth-of-type(1) .posture-record', s);
    await shows('.entry-assistant:nth-of-type(1) .input-record', '没有可查看的输入原文');
    await clickEl('.entry-assistant .basis-toggle', 1);
    for (const s of ['机制流转', '默认已知：已理解进程切换时内核栈与 trapframe 的边界', '✦ 推演命中']) await shows('.entry-assistant:nth-of-type(2) .posture-record', s);
    await shows('.entry-assistant:nth-of-type(2) .input-record', '开场时发给 Agent 的上下文');
    assert.equal(await page.evaluate(() =>
      [0, 1].every(i => document.querySelectorAll('.entry-assistant .input-record')[i]?.firstElementChild?.classList.contains('posture-record'))
    ), true, '.posture-record 必须位于展开面板最上方');

    await shows('details.turn-change[data-change-turn-id="t-2"]', '已归并精炼记忆');
    await clickEl('details.turn-change[data-change-turn-id="t-2"] > summary');
    for (const s of ['本轮已归并 · memory.md（认知状态机）', '归并前', '归并后 · 状态机与红线', '支撑原话'])
      await shows('details.turn-change[data-change-turn-id="t-2"]', s);
    await shows('details.turn-change[data-change-turn-id="t-4"]', '本轮已记入新记忆');
    await clickEl('details.turn-change[data-change-turn-id="t-4"] > summary');
    for (const s of ['本轮已写入 · memory.md（新增记忆）', '新增记录']) await shows('details.turn-change[data-change-turn-id="t-4"]', s);

    await clickEl('.entry-assistant .basis-toggle', 2);
    for (const s of ['局部深挖', '⇄ 当轮换挡']) await shows('.entry-assistant:nth-of-type(3) .posture-record', s);
    await clickEl('.entry-assistant .basis-toggle', 3);
    await shows('.entry-assistant:nth-of-type(4) .input-record', '没有可查看的输入原文');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.entry-assistant')[3].querySelectorAll('.posture-record').length), 0);
    await clickEl('.entry-assistant .basis-toggle', 4);
    await shows('.entry-assistant:nth-of-type(5) .posture-record', '代码骨架');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.entry-assistant')[4].querySelectorAll('.posture-episode').length), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await clickEl('#theme-btn'); await page.evaluate(() => document.querySelectorAll('.entry-assistant')[0].scrollIntoView({ block: 'start' }));
    await new Promise(r => setTimeout(r, 220)); await shot('desktopPostureAndCons', 1280, 860);

    await setView(680, 860, false); await clickEl('#latest-change');
    for (const s of ['认知记忆归并', '归并压缩 · 可撤回', '归并前', '归并后 · 状态机与红线', '↳ 回到第 02 轮']) await shows('#method-view', s);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot('splitLedgerCons', 680, 860);

    await clickEl('#show-stream'); await clickEl('#back-btn');
    for (const s of ['记忆归并压缩', '新记住的经验', '断点更新']) await shows('.close-changes', s);
    await clickEl('.close-changes details.is-consolidation > summary');
    for (const s of ['归并前', '归并后 · 状态机与红线', '支撑原话']) await shows('.close-changes details.is-consolidation', s);
    await setView(390, 844, true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot('mobileLobbyCons', 390, 844);

    srv.push({ ...srv.fx.base, mode: 'EXAM', exam: { topic: '锁交接', startedAt: Date.now(), durationMs: 60000 } });
    await page.waitForFunction(() => !document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.posture-record, .basis-toggle, details.turn-change').length), 0);
    const agyEntries = srv.fx.base.entries.map(({ basis, ...rest }) => rest);
    srv.push({ ...srv.fx.base, provider: 'agy', entries: agyEntries, capabilities: { exam: false, profile: true, ledger: false, input: true, goalMap: false } });
    await page.waitForFunction(() => document.querySelector('#exam-strip').hidden, undefined, { timeout: 8000 });
    await clickEl('.entry-assistant .basis-toggle', 0);
    await shows('.entry-assistant:nth-of-type(1) .input-record', '没有可查看的输入原文');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.posture-record, details.turn-change').length), 0);
  } finally { await srv.close(); }
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain || process.env.ORDO_RUN_V2_ACCEPT === '1') {
  if (!globalThis.taskSpace) {
    const dir = JSON.stringify(process.env.ORDO_V2_SHOTS_DIR || '');
    const code = `process.env.ORDO_RUN_V2_ACCEPT='1';process.env.ORDO_V2_SHOTS_DIR=${dir};await import('${import.meta.url}')`;
    const result = spawnSync('ego-browser', ['nodejs', '-e', code], { stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } else {
    const task = await taskSpace('ORDO V2 evolution acceptance'), page = task.page('p1'), dir = process.env.ORDO_V2_SHOTS_DIR || '';
    const shots = dir ? { desktopPostureAndCons: join(dir, 'v2-desktop-posture-cons.png'),
      splitLedgerCons: join(dir, 'v2-split-ledger-cons.png'), mobileLobbyCons: join(dir, 'v2-mobile-lobby-cons.png') } : {};
    try { await verifyV2EvolutionWeb(page, { shots }); } finally { await task.finish({ keep: [] }); }
    console.log('ORDO V2 认知姿态展开、记忆归并压缩前后对比、台账归并条目、多视口与考核/私域隔离均通过。');
  }
}
