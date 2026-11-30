import { uid } from './api.js';
import { createNote, deleteNote, editNote, listNotes } from './api-v1.js';
import { el } from './detail-ui.js';

function anchorLabel(a) {
  if (!a) return '随手记';
  if (a.kind === 'text') return `${a.entry || a.resourceId}:${a.startLine}${a.endLine && a.endLine !== a.startLine ? '-' + a.endLine : ''}`;
  if (a.kind === 'pdf') return `${a.entry || a.resourceId} · 第 ${a.page} 页`;
  if (a.kind === 'turn') return `对话摘录 · ${a.turnId}`;
  return '摘录';
}

export function renderNotesStudio(root, { moduleId, isPrivateLife = false, onJumpSource, showToast }) {
  const ctl = new AbortController();
  let version = null;
  let notes = [];
  let editingId = null;
  let editDraft = '';
  let staleConflict = null; // { noteId, latestText, latestVersion }

  root.textContent = '';
  const pad = el('div', 'studio-pad');
  root.append(pad);

  async function load() {
    pad.textContent = '正在读取笔记…';
    try {
      const data = await listNotes(moduleId, ctl.signal);
      version = data.version ?? null;
      notes = Array.isArray(data.items) ? data.items : [];
      draw();
    } catch (e) {
      if (e.name !== 'AbortError') pad.replaceChildren(el('p', 'panel-error', e.message || '读取笔记失败'));
    }
  }

  function draw() {
    pad.textContent = '';
    const head = el('div', 'studio-head');
    head.append(
      el('h1', '', isPrivateLife ? '生活时间线' : '我的笔记'),
      el('span', 'studio-sub', `${notes.length} 条记录 · 纯本地保存，不消耗模型额度`),
    );
    pad.append(head);

    // Offline pure note composer
    const comp = el('div', 'note-composer');
    const ta = el('textarea', 'field-textarea');
    ta.style.minHeight = '76px';
    ta.dataset.notesInput = 'quick-judgment';
    ta.placeholder = isPrivateLife ? '只看不写等于零推进——记下今天的一件事、真实感受或收口判断…' : '只看不写等于零推进——离线记下你的第一性理解、反例或阶段判断…';
    const foot = el('div', 'studio-bar');
    foot.style.justifyContent = 'flex-end';
    const addBtn = el('button', 'btn btn-brass', '保存笔记'); addBtn.type = 'button'; addBtn.dataset.notesAction = 'add';
    addBtn.onclick = async () => {
      const judgment = ta.value.trim();
      if (!judgment) return;
      addBtn.disabled = true;
      try {
        const res = await createNote(moduleId, {
          expectedVersion: version, id: uid(), anchor: null, quote: '', judgment,
        });
        version = res.version ?? version;
        ta.value = '';
        showToast?.('已保存到笔记');
        await load();
      } catch (e) {
        showToast?.(e.message || '保存失败');
        if (e.status === 409) await load();
      } finally { addBtn.disabled = false; }
    };
    foot.append(addBtn);
    comp.append(ta, foot);
    pad.append(comp);

    if (!notes.length) {
      pad.append(el('div', 'empty-state', '还没有笔记。可以在上方直接记录，或在「阅读」/「讨论」中摘录段落。'));
      return;
    }

    const list = el('div', 'note-grid');
    for (const n of notes) {
      const card = el('article', 'note-card');
      card.dataset.noteId = n.id;

      const nh = el('div', 'note-head');
      const left = el('div', 'studio-bar');
      left.append(el('span', 'note-anchor', anchorLabel(n.anchor)));
      if (n.sourceChanged || n.stale) left.append(el('span', 'note-stale', '来源已变'));
      nh.append(left, el('span', '', (n.updatedAt || n.createdAt || '').slice(0, 16).replace('T', ' ')));
      card.append(nh);

      if (n.quote) card.append(el('blockquote', 'note-quote', n.quote));

      if (editingId === n.id) {
        if (staleConflict && staleConflict.noteId === n.id) {
          const warn = el('div', 'stale-banner');
          warn.append(
            el('div', '', '检测到笔记文件已被外部修改（409 STALE），你的草稿已保留：'),
            el('pre', 'diff-box', staleConflict.latestText || '（最新内容为空）'),
          );
          const sbar = el('div', 'studio-bar');
          const ov = el('button', 'btn btn-brass', '以我的草稿覆盖保存'); ov.type = 'button';
          ov.onclick = () => void saveEdit(n.id, staleConflict.latestVersion);
          const rl = el('button', 'btn btn-ghost', '放弃草稿并加载最新'); rl.type = 'button';
          rl.onclick = () => { editingId = null; staleConflict = null; void load(); };
          sbar.append(ov, rl);
          warn.append(sbar);
          card.append(warn);
        }
        const eta = el('textarea', 'field-textarea');
        eta.value = editDraft;
        eta.oninput = () => { editDraft = eta.value; };
        const ebar = el('div', 'note-actions');
        const save = el('button', 'btn btn-brass', '保存修改'); save.type = 'button'; save.style.height = '30px';
        save.onclick = () => void saveEdit(n.id, version);
        const cancel = el('button', 'btn btn-ghost', '取消'); cancel.type = 'button'; cancel.style.height = '30px';
        cancel.onclick = () => { editingId = null; staleConflict = null; draw(); };
        ebar.append(save, cancel);
        card.append(eta, ebar);
      } else {
        if (n.judgment) card.append(el('p', 'note-judgment', n.judgment));
        const acts = el('div', 'note-actions');
        if (n.anchor && onJumpSource) {
          const jb = el('button', 'ghost-btn', '回到原文 ↗'); jb.type = 'button'; jb.dataset.noteAction = 'jump';
          jb.onclick = () => onJumpSource(n.anchor);
          acts.append(jb);
        }
        const eb = el('button', 'ghost-btn', '编辑'); eb.type = 'button'; eb.dataset.noteAction = 'edit';
        eb.onclick = () => { editingId = n.id; editDraft = n.judgment || ''; staleConflict = null; draw(); };
        const db = el('button', 'ghost-btn', '删除'); db.type = 'button'; db.dataset.noteAction = 'delete';
        db.onclick = async () => {
          db.disabled = true;
          try {
            const res = await deleteNote(moduleId, n.id, { expectedVersion: version });
            version = res.version ?? version;
            showToast?.('已删除笔记');
            await load();
          } catch (e) { showToast?.(e.message || '删除失败'); db.disabled = false; }
        };
        acts.append(eb, db);
        card.append(acts);
      }
      list.append(card);
    }
    pad.append(list);
  }

  async function saveEdit(noteId, expectedVersion) {
    try {
      const res = await editNote(moduleId, noteId, { expectedVersion, judgment: editDraft.trim() });
      version = res.version ?? version;
      editingId = null; staleConflict = null;
      showToast?.('笔记已更新');
      await load();
    } catch (e) {
      if (e.status === 409) {
        const latest = await listNotes(moduleId, ctl.signal).catch(() => null);
        const found = (latest?.items || []).find(x => x.id === noteId);
        staleConflict = { noteId, latestText: found?.judgment || '', latestVersion: latest?.version ?? e.currentVersion ?? null };
        draw();
      } else {
        showToast?.(e.message || '更新笔记失败');
      }
    }
  }

  void load();
  return () => { ctl.abort(); root.textContent = ''; };
}
