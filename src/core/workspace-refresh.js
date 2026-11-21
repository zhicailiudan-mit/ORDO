import { stat } from 'node:fs/promises';
import { join } from 'node:path';

const globalFiles = ['operator.md', 'focus.md', 'hygiene.md', 'incidents.json', 'quotes.md'];

export async function workspaceStamp(workspace, modules, active) {
  const files = [join(workspace, 'modules'), ...globalFiles.map((file) => join(workspace, 'global', file)),
    ...modules.flatMap(({ directory }) => ['module.yaml', 'state.md'].map((file) => join(directory, file))),
    ...(active ? ['memory.md', 'skills', 'evidence', 'quotes.md'].map((file) => join(active.directory, file)) : [])];
  return (await Promise.all(files.map(async (file) => {
    try {
      const { mtimeNs, ctimeNs, size } = await stat(file, { bigint: true });
      return `${mtimeNs}:${ctimeNs}:${size}`;
    } catch (error) {
      if (error.code === 'ENOENT') return '-';
      throw error;
    }
  }))).join('|');
}
