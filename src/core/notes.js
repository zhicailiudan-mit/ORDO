import { blocks, metadata, quoted, unquoted } from './managed-blocks.js';
import { snapshotFile, casEdit, assertVersion, failure } from './cas-store.js';
import { readResourceText, openPDF, resourceKey } from './resources.js';
import { readModule } from './modules.js';
import { recentJournal } from './session-log.js';

export function noteBlocks(source) {
  return blocks(source, 'NOTE', body => {
    const { meta, lines } = metadata(body);
    const split = lines.indexOf('### 我的判断');
    if (lines[0] !== '### 原句' || split < 1 || typeof meta.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(meta.id)) {
      throw failure(400, 'INVALID', '摘录卡语法或稳定 ID 无效。');
    }
    return { ...meta, quote: unquoted(lines.slice(1, split).join('\n')), judgment: unquoted(lines.slice(split + 1).join('\n')) };
  });
}

export function renderNote({ quote, judgment, ...meta }) {
  return ['<!-- ORDO:NOTE:1 -->', 'meta: ' + JSON.stringify(meta), '### 原句', quoted(quote),
    '### 我的判断', quoted(judgment), '<!-- /ORDO:NOTE -->', ''].join('\n');
}

export async function readNotes(module) {
  const file = await snapshotFile(module.directory, 'notes.md');
  return { version: file.version, items: noteBlocks(file.content ?? '').map(block => block.item) };
}

export async function validateAnchor(workspace, module, anchor, quote) {
  if (anchor === null) {
    if (quote !== '') throw failure(400, 'INVALID', '速记不能伪造来源。');
    return '本人速记';
  }
  if (!quote?.trim()) throw failure(400, 'INVALID', '摘录原句不能为空。');
  if (anchor.kind === 'turn') {
    const turn = (await recentJournal(module.directory)).find(item => item.id === anchor.turnId && item.mode !== 'EXAM');
    if (!turn || !['user', 'assistant'].includes(anchor.role) || !turn[anchor.role]?.includes(quote)) {
      throw failure(400, 'INVALID', '所选原轮、角色或原句无效。');
    }
    return '本模块对话';
  }
  if (anchor.kind === 'text') {
    if (anchor.endLine < anchor.startLine || anchor.endLine - anchor.startLine >= 1000) {
      throw failure(400, 'INVALID', '摘录行范围无效。');
    }
    const page = await readResourceText(workspace, module, anchor.resourceId, {
      entry: anchor.entry, startLine: anchor.startLine, limit: anchor.endLine - anchor.startLine + 1,
    });
    assertVersion(page.version, anchor.sourceVersion);
    if (anchor.endLine > page.totalLines || !page.lines.join('\n').includes(quote)) {
      throw failure(400, 'INVALID', '原句不在选定行范围内。');
    }
  } else if (anchor.kind === 'pdf') {
    const pdf = await openPDF(workspace, module, anchor.resourceId, anchor.entry);
    try {
      assertVersion(pdf.version, anchor.sourceVersion);
      if (!Number.isSafeInteger(anchor.page) || anchor.page < 1) throw failure(400, 'INVALID', 'PDF 页码无效。');
    } finally {
      await pdf.fd.close();
    }
  } else {
    throw failure(400, 'INVALID', '来源锚点无效。');
  }
  return module.resourceMeta?.[resourceKey(anchor.resourceId)]?.label ?? '本地资料';
}

// File CAS covers both managed cards and free prose. Only the selected block is replaced.
export async function editNotes(workspace, module, method, id, input, guard = () => {}) {
  let item;
  const file = await casEdit(module.directory, 'notes.md', input.expectedVersion, async source => {
    const current = await readModule(module.directory);
    await guard(current);
    if (current.archivedAt) throw failure(409, 'CONFLICT', '归档模块只读。');
    const parsed = noteBlocks(source);
    const found = parsed.find(block => block.item.id === id);
    const now = new Date().toISOString();
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    if (method === 'POST') {
      if (found) throw failure(409, 'CONFLICT', '此摘录 ID 已存在，请读取原卡。');
      await validateAnchor(workspace, current, input.anchor, input.quote);
      if (!input.anchor && !input.judgment.trim()) throw failure(400, 'INVALID', '请写一点速记。');
      item = { id, createdAt: now, updatedAt: now, anchor: input.anchor, quote: input.quote, judgment: input.judgment };
      return source + (source && !source.endsWith('\n') ? eol : '') + renderNote(item).replace(/\n/gu, eol);
    }
    if (!found) throw failure(404, 'NOT_FOUND', '摘录不存在。');
    if (method === 'DELETE') return source.slice(0, found.start) + source.slice(found.end);
    if (method !== 'PATCH') throw failure(400, 'INVALID', '未知笔记操作。');
    item = { ...found.item, judgment: input.judgment, updatedAt: now };
    return source.slice(0, found.start) + renderNote(item).replace(/\n/gu, eol) + source.slice(found.end);
  });
  return method === 'DELETE' ? { version: file.version } : { version: file.version, item };
}
