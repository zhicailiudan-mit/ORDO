import { existsSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { openCodexSession } from './codex-session.js';
import { openAgySession } from './agy-session.js';
import { openClaudeSession } from './claude-session.js';
import { failure } from '../core/cas-store.js';

const generation = new Map();
export const engineCaps = engine => ({
  stream: Boolean(engine), cancel: Boolean(engine), images: ['codex', 'agy'].includes(engine),
  readSkill: ['codex', 'agy'].includes(engine), readTopic: engine === 'codex',
  structuredReview: engine === 'codex', modelChoice: engine === 'codex',
});

export function installedEngine(name) {
  if (name === 'codex' && process.env.CODEX_BIN) return existsSync(process.env.CODEX_BIN);
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd'] : [''];
  return (process.env.PATH ?? '').split(delimiter).some(directory => extensions.some(extension => existsSync(join(directory, name + extension))));
}

export function engineDirectory() {
  return ['codex', 'claude', 'agy'].map(id => ({
    id, label: id, installed: installedEngine(id), auth: generation.get(id) === 'succeeded' ? 'authorized' : 'unknown',
    lastGeneration: generation.get(id) ?? 'untested', caps: engineCaps(id),
    reason: generation.get(id) === 'failed' ? '最近一次调用未完成；原话保留，不会自动改派。' : null,
  }));
}

export function openModuleSession(options) {
  const engine = Object.hasOwn(options, 'engine') ? options.engine : options.foreground?.provider ?? 'codex';
  if (engine === null) throw failure(503, 'UNAVAILABLE', '本地记录，无对话引擎。');
  if (options.policy?.privateModule && engine !== 'agy') throw failure(403, 'FORBIDDEN', '私域只允许显式授权的 agy。');
  const open = { codex: openCodexSession, claude: openClaudeSession, agy: openAgySession }[engine];
  if (!open) throw failure(503, 'UNAVAILABLE', '引擎不可用，未改派。');
  return open(options).then(session => {
    // Preserve live getters and the provider's optional capabilities; don't manufacture a common SDK.
    const observed = Object.create(session);
    observed.send = async (...args) => {
      try {
        const result = await session.send(...args);
        generation.set(engine, 'succeeded');
        return result;
      } catch (error) {
        generation.set(engine, 'failed');
        throw error;
      }
    };
    return observed;
  });
}
