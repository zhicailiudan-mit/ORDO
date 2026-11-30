import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeProtocol } from './claude-protocol.js';
import { turnInterrupted } from './codex-session.js';

async function prepareProcess() {
  const directory = await mkdtemp(join(tmpdir(), 'ordo-claude-'));
  const mcp = join(directory, 'mcp.json'), settings = join(directory, 'settings.json');
  try {
    await writeFile(mcp, JSON.stringify({ mcpServers: {} }));
    await writeFile(settings, JSON.stringify({ disableAllHooks: true, enabledPlugins: {}, autoMemoryEnabled: false,
      permissions: { deny: ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Agent'] } }));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const argv = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--no-session-persistence', '--safe-mode', '--permission-mode', 'dontAsk',
    '--tools', '', '--disable-slash-commands', '--strict-mcp-config', '--mcp-config', mcp,
    '--setting-sources', '', '--settings', settings];
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  delete env.NODE_OPTIONS;
  delete env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD;
  return { directory, argv, env, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

// One subprocess per explicit turn. Context/history are ORDO-owned; provider-global resume is never used.
export async function openClaudeSession({ context, foreground, onModelRun }, launch = spawn) {
  const policy = await prepareProcess();
  const history = [];
  let active, closed = false;
  return {
    settings: foreground?.model ? { model: foreground.model, effort: foreground.effort } : undefined,
    refreshContext(next) { context = next; },
    interrupt() { if (active) { active.cancelled = true; active.child.kill(); } },
    async close() {
      closed = true;
      if (active) { active.cancelled = true; active.child.kill(); await active.done; }
      await policy.cleanup();
    },
    async send(text, onDelta = () => {}, { model = foreground?.model, effort = foreground?.effort, images = [], onInput } = {}) {
      if (closed || active) throw new Error('Claude 会话已关闭或仍在处理。');
      if (images.length) throw new Error('Claude 受限模式暂不支持图片，未发送。');
      const id = randomUUID();
      const argv = [...policy.argv, '--session-id', id, ...(model ? ['--model=' + model] : []), ...(effort ? ['--effort=' + effort] : [])];
      const child = launch(process.platform === 'win32' ? 'claude.exe' : 'claude', argv, {
        cwd: policy.directory, env: policy.env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const completion = Promise.withResolvers();
      const run = active = { child, done: completion.promise, cancelled: false };
      const protocol = claudeProtocol(onDelta, { sessionId: id });
      const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let stderr = '', error;
      reader.on('line', line => {
        if (!line.trim() || run.cancelled) return;
        try {
          if (line.length > 2 * 1024 * 1024) throw new Error('Claude 事件过大。');
          protocol.accept(JSON.parse(line));
        } catch (failure) { error = failure; child.kill(); }
      });
      child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-8192); });
      child.stdin.on('error', () => {});
      child.once('error', failure => { error = failure; completion.resolve(); });
      child.once('close', code => {
        if (code && !error) error = new Error(stderr || `Claude 退出（${code}）。`);
        completion.resolve();
      });
      const input = [context, ...history, '[本人本轮输入]\n' + text].filter(Boolean).join('\n\n');
      onInput?.({ kind: 'context', provider: 'claude', state: 'initial', text: context, tools: [] });
      onInput?.({ kind: 'message', text });
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: input } }) + '\n');
      try {
        await completion.promise;
        if (run.cancelled) throw Object.assign(new Error('已中止本轮，原话保留。'), { code: turnInterrupted });
        if (error) throw error;
        if (!protocol.complete) throw new Error(stderr || 'Claude 流在最终状态前断开。');
        history.push('[本人]\n' + text, '[助手]\n' + protocol.text);
        while (history.join('').length > 64000) history.splice(0, 2);
        onModelRun?.({ ...(model ? { requestedModel: model } : {}), ...(protocol.model ? { model: protocol.model } : {}) });
        return protocol.text;
      } finally {
        reader.close();
        if (active === run) active = undefined;
      }
    },
  };
}
