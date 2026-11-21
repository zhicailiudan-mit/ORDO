import { readArchiveFile } from './archive-files.js';

export async function savedProgress(directory) {
  const [state, memory] = await Promise.all([
    readArchiveFile(directory, 'state.md'), readArchiveFile(directory, 'memory.md'),
  ]);
  if (state === null) throw new Error('当前模块缺少 state.md。');
  return ['已保存的状态与记忆', '状态\n' + state.trimEnd(), '记忆\n' + (memory?.trimEnd() || '暂无'),
    '需要手工校订时可在模块内用 /open state 或 /open memory。'].join('\n\n');
}
