import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openCodexRpc } from '../src/adapters/codex-rpc.js';
import { openCodexSession } from '../src/adapters/codex-session.js';
import { reviewSchema } from '../src/core/evolution-evidence.js';

test('动态工具只服务于实际普通会话中的当轮、无命名空间的 Skill 调用', async () => {
  let callback, notify;
  const runs=[];
  const session = await openCodexSession({ directory: '.', context: '', loadSkill: async (id) => '正文:' + id, onModelRun:r=>runs.push(r) },
    async (_dir, onEvent, _fail, tool) => {
      callback = tool; notify = onEvent;
      return { async request(method) {
        if (method === 'thread/start') return { thread: { id: 'thread', path: null }, model:'server-default', reasoningEffort:'low' };
        return { turn: { id: 'turn' } };
      }, close() {} };
    });
  const call = { threadId: 'thread', turnId: 'turn', namespace: null, tool: 'ordo_load_skill', arguments: { id: 'one' } };
  await assert.rejects(callback(call));
  const answer = session.send('使用合适的方法');
  notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
  assert.equal((await callback(call)).contentItems[0].text, '正文:one');
  for (const other of [{ tool: 'exec' }, { namespace: 'external' }, { threadId: 'other' },
    { turnId: 'other' }, { arguments: { id: 'one', file: '../file' } }]) {
    await assert.rejects(callback({ ...call, ...other }));
  }
  notify('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } });
  await answer;
  assert.deepEqual(runs,[]); // The thread default isn't a report of actual per-turn inference.
  const changed=session.send('新的可比问题',undefined,{model:'lecturer',effort:'high'});
  notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
  notify('model/rerouted',{threadId:'thread',turnId:'turn',toModel:'alternate'});
  notify('turn/completed', { threadId:'thread',turn:{ id:'turn',status:'completed'} });
  await changed; assert.deepEqual(runs,[{requestedModel:'lecturer',requestedEffort:'high',reroutedTo:'alternate'}]);
  await session.close(); await assert.rejects(callback(call));
});

// Opt in with an exact native binary. The isolated CODEX_HOME has no credentials;
// the only provider is a loopback fixture which never forwards requests.
test('本机 App Server 往返 Skill 正文；独立复盘不挂载写工具', { skip: !process.env.ORDO_CODEX_ACCEPT_BIN }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ordo-rpc-')), home = join(root, 'home'), dir = join(root, 'module');
  await Promise.all([mkdir(home), mkdir(dir)]);
  const requests = [];
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const n = requests.length, answer = n === 1 ? {
      type: 'function_call', id: 'fc_1', name: 'ordo_load_skill', arguments: '{"id":"trace"}', call_id: 'c1',
    } : { type: 'message', id: 'msg' + n, role: 'assistant', content: [{ type: 'output_text', text: '本机回执' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type, fields) => res.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    emit('response.created', { response: { id: 'r' + n } });
    emit('response.output_item.added', { output_index: 0, item: answer });
    emit('response.output_item.done', { output_index: 0, item: answer });
    emit('response.completed', { response: { id: 'r' + n, status: 'completed', output: [answer] } });
    res.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const opts = { CODEX_HOME: home, CODEX_BIN: process.env.ORDO_CODEX_ACCEPT_BIN, OPENAI_BASE_URL: url,
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost' };
  const prior = Object.fromEntries(Object.keys(opts).map((k) => [k, process.env[k]]));
  Object.assign(process.env, opts);
  const sessions = [];
  try {
    const config = 'model="fixture-model"\nmodel_provider="fixture"\n[model_providers.fixture]\n' +
      `name="fixture"\nbase_url=${JSON.stringify(url)}\nwire_api="responses"\nstream_max_retries=0\nrequest_max_retries=0\n`;
    await writeFile(join(home, 'config.toml'), config);
    // Refuse to send even a fixture question unless this real thread resolved our local provider.
    const connect = async (...args) => {
      const rpc = await openCodexRpc(...args);
      return { ...rpc, request: async (method, params) => {
        const result = await rpc.request(method, params);
        if (method === 'thread/start') assert.equal(result.modelProvider, 'fixture');
        return result;
      } };
    };
    let run;
    const normal = await openCodexSession({ directory: dir, context: 'fixture', loadSkill: async () => '方法正文版本-A',
      onModelRun(r) { run = r; } }, connect);
    sessions.push(normal);
    assert.equal(await normal.send('用合适的方法', undefined, {model:'fixture-model',effort:'high'}), '本机回执');
    assert.equal(run.requestedModel, requests[0].model); assert.equal(run.requestedEffort, 'high');
    assert.ok(JSON.stringify(requests[1].input).includes('方法正文版本-A'));
    await normal.close();
    // A configured external stdio MCP must not even start in the review thread.
    const marker = join(root, 'external-started');
    await writeFile(join(home, 'config.toml'), config + '[mcp_servers.fixture]\ncommand=' + JSON.stringify(process.execPath) +
      '\nargs=' + JSON.stringify(['-e', 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ',"started")']) + '\n');
    const review = await openCodexSession({ directory: dir, context: '复盘', readOnly: true }, connect);
    sessions.push(review);
    assert.equal(await review.send('只依据给出的对话', undefined, { outputSchema: reviewSchema }), '本机回执');
    assert.deepEqual(requests.at(-1).text.format.schema, reviewSchema);
    const tools = requests.at(-1).tools.map((t) => t.name ?? t.type);
    // App Server may advertise request_user_input, but ORDO rejects all review-side client requests.
    assert.ok(tools.every((t) => t === 'request_user_input'), '只读复盘暴露了额外工具：' + tools.join(' / '));
    await assert.rejects(stat(marker), { code: 'ENOENT' });
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
    server.closeAllConnections(); await new Promise((ok) => server.close(ok));
    for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
