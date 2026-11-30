import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { skillStampTargets } from './skills.js';
import { memoryTopics } from './memory-topics.js';

const globalFiles = ['persona.md', 'operator.md', 'memory.md', 'focus.md', 'hygiene.md', 'incidents.json', 'quotes.md'];

export async function workspaceStamp(workspace, modules, active) {
  const skillTargets = await skillStampTargets(workspace, active?.directory);
  const topics = active ? await memoryTopics(active.directory) : [];
  const files = [
    join(workspace, 'modules'),
    ...globalFiles.map((file) => join(workspace, 'global', file)),
    ...skillTargets,
    ...modules.flatMap(({ directory }) => ['module.yaml', 'state.md'].map((file) => join(directory, file))),
    ...(active ? ['memory.md', 'memory', 'goal.md', 'evidence', 'quotes.md', ...topics.map(t=>'memory/'+t.topic+'.md')].map((file) => join(active.directory, file)) : []),
  ];
  return new Date().toDateString()+'|'+(await Promise.all(files.map(async (file) => {
    try {
      const { mtimeNs, ctimeNs, size } = await stat(file, { bigint: true });
      return `${mtimeNs}:${ctimeNs}:${size}`;
    } catch (error) {
      if (error.code === 'ENOENT') return '-';
      throw error;
    }
  }))).join('|');
}
