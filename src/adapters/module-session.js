import { openCodexSession } from './codex-session.js';
import { openAgySession } from './agy-session.js';

export const openModuleSession = options => options.foreground?.provider === 'agy'
  ? openAgySession(options) : openCodexSession(options);
