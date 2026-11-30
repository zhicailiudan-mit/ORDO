import { uid } from './api.js';
import { createNote, deleteNote, editNote, listNotes } from './api-v1.js';
import { button, confirmLocalAction, el, studioMenu } from './detail-ui.js';

function anchorLabel(a) {
  if (!a) return '随手记';
  if (a.kind === 'text') return `${a.entry || '本地资料'}:${a.startLine}${a.endLine !== a.startLine ? '–' + a.endLine : ''}`;
  if (a.kind === 'pdf') return `${a.entry || 'PDF'} · 第 ${a.page} 页`;
  return a.kind === 'turn' ? '对话摘录' : '摘录';
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const time = n => n.updatedAt || n.createdAt || '';
const order = (a, b) => time(b).localeCompare(time(a));

export function renderNotesStudio(root, { moduleId, isPrivateLife = false, initialNoteId, onJumpSource, showToast }) {
  const ctl = new AbortController();
  let version = null;
  let notes = [];
  let ready = false;
  let saving = false;
  let edit = null;
  const pad = el('div', 'studio-pad notes-studio');
  const head = el('header', 'studio-head notes-title');
  const count = el('span', 'studio-sub');
  head.append(el('h1', '', isPrivateLife ? '生活时间线' : '我的笔记'), count);
  const layout = el('div', 'notes-layout');
  const comp = el('section', 'note-composer');
  const field = el('textarea', 'field-textarea');
  field.id = 'notes-quick-judgment'; field.dataset.notesInput = 'quick-judgment';
  field.placeholder = isPrivateLife ? '今天记下什么？' : '写下自己的判断或反例';
  const label = el('label', 'notes-label', '新建速记'); label.htmlFor = field.id;
  const feedback = el('div', 'notes-feedback'); feedback.setAttribute('role', 'status');
  const add = button('保存笔记', addNote, 'btn btn-brass');
  add.dataset.notesAction = 'add';
  add.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
  const foot = el('div', 'notes-compose-actions'); foot.append(add);
  comp.append(label, field, feedback, foot);

  const library = el('section', 'notes-library');
  const search = el('input', 'text-field notes-search');
  search.type = 'search'; search.placeholder = '搜索笔记'; search.setAttribute('aria-label', '搜索笔记');
  const list = el('div', 'note-grid');
  library.append(search, list);
  layout.append(comp, library);
  pad.append(head, layout);
  root.replaceChildren(pad);

  function syncSave() { add.disabled = !ready || saving || !field.value.trim(); }
  field.oninput = () => { feedback.textContent = ''; syncSave(); };
  field.onkeydown = e => {
    if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !add.disabled) {
      e.preventDefault(); void addNote();
    }
  };
  search.oninput = draw;
  syncSave();

  async function load() {
    const data = await listNotes(moduleId, ctl.signal);
    if (ctl.signal.aborted) return;
    version = data.version;
    notes = data.items.sort(order);
    ready = true;
    syncSave();
    draw();
  }

  async function addNote() {
    if (add.disabled) return;
    const raw = field.value;
    saving = true; syncSave(); feedback.textContent = '保存中…';
    try {
      const res = await createNote(moduleId, { expectedVersion: version, id: uid(), anchor: null, quote: '', judgment: raw.trim() });
      if (ctl.signal.aborted) return;
      version = res.version;
      notes.unshift(res.item);
      if (field.value === raw) field.value = '';
      search.value = '';
      feedback.textContent = '已保存';
      draw();
      field.focus();
    } catch (e) {
      if (ctl.signal.aborted) return;
      feedback.textContent = e.message || '保存失败。';
      if (e.status === 409 && e.code === 'STALE') {
        try { await load(); feedback.textContent = '笔记已更新，草稿仍在。请再保存一次。'; }
        catch { feedback.textContent = '无法读取最新笔记，草稿仍在。'; }
      }
    } finally { saving = false; syncSave(); }
  }

  function draw() {
    count.textContent = `${notes.length} 条`;
    const query = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const n of notes) {
      if (edit?.id === n.id || [n.judgment, n.quote, anchorLabel(n.anchor)].some(s => s?.toLowerCase().includes(query))) {
        list.append(drawCard(n));
      }
    }
    if (edit?.missing) {
      const deleted = el('article', 'note-card');
      deleted.append(el('p', 'panel-error', '这条笔记已被删除。复制草稿，或将它带到速记。'), drawEditor());
      list.prepend(deleted);
    }
    if (!list.childElementCount) list.append(el('p', 'notes-list-status', query ? '没有匹配的笔记' : '还没有笔记'));
  }

  function drawCard(n) {
    const card = el('article', 'note-card');
    card.dataset.noteId = n.id; card.tabIndex = -1;
    const top = el('div', 'note-head');
    const source = el('div', 'studio-bar');
    source.append(el('span', 'note-anchor', anchorLabel(n.anchor)));
    if (n.sourceChanged || n.stale) source.append(el('span', 'note-stale', '来源已变'));
    const date = new Date(time(n));
    const stamp = el('time', '', Number.isNaN(date.valueOf()) ? '' : dateFormat.format(date));
    if (time(n)) stamp.dateTime = time(n);
    top.append(source, stamp);
    card.append(top);
    if (n.quote) card.append(el('blockquote', 'note-quote', n.quote));
    if (edit?.id === n.id) {
      card.append(drawEditor());
    } else {
      if (n.judgment) card.append(el('p', 'note-judgment', n.judgment));
      const actions = el('div', 'note-actions');
      if (n.anchor && onJumpSource) {
        const jump = button('回到原文 ↗', () => onJumpSource(n.anchor), 'ghost-btn note-source-action');
        jump.dataset.noteAction = 'jump'; actions.append(jump);
      }
      const menu = el('div', 'studio-menu-items');
      const more = studioMenu('更多', menu, 'note-menu');
      const editBtn = button('编辑判断', () => {
        edit = { id: n.id, draft: n.judgment || '', version, current: null };
        draw();
        list.querySelector('.note-edit-input')?.focus();
      });
      editBtn.disabled = Boolean(edit);
      editBtn.dataset.noteAction = 'edit';
      const remove = button('删除笔记…', () => {
        if (saving) return;
        more.querySelector('summary').focus(); more.open = false;
        const expectedVersion = version;
        confirmLocalAction(pad, { title: '删除这条笔记？', description: '笔记会被移除，原文不受影响。', label: '删除笔记', run: async () => {
          try {
            const res = await deleteNote(moduleId, n.id, { expectedVersion });
            if (ctl.signal.aborted) return;
            version = res.version;
            notes = notes.filter(x => x.id !== n.id);
            draw(); showToast?.('笔记已删除');
          } catch (e) {
            if (e.status === 409 && e.code === 'STALE') {
              await load();
              throw new Error('笔记已更新。请关闭并确认最新内容后再删除。');
            }
            throw e;
          }
        } });
      }, 'is-danger');
      remove.dataset.noteAction = 'delete';
      menu.append(editBtn, remove);
      actions.append(more); card.append(actions);
    }
    return card;
  }

  function drawEditor() {
    const editor = el('div', 'note-edit');
    const input = el('textarea', 'field-textarea note-edit-input');
    input.setAttribute('aria-label', '我的判断');
    input.value = edit.draft;
    input.oninput = () => { edit.draft = input.value; };
    if (edit.current !== null) {
      const current = el('details', 'stale-banner'); current.open = true;
      current.append(el('summary', '', '笔记已更新 · 当前版本'), el('p', 'note-judgment', edit.current || '没有判断'));
      editor.append(current);
    }
    const actions = el('div', 'note-actions');
    const error = el('span', 'panel-error'); error.setAttribute('role', 'status');
    const cancel = button('取消', () => { edit = null; draw(); }, 'ghost-btn');
    const save = button(edit.missing ? '带到速记' : edit.current !== null ? '用我的修改保存' : '保存修改', async () => {
      if (saving) return;
      if (edit.missing) {
        field.value = [field.value, edit.draft].filter(Boolean).join('\n\n');
        edit = null; draw(); syncSave(); field.focus();
        return;
      }
      saving = save.disabled = cancel.disabled = input.disabled = search.disabled = true;
      syncSave(); error.textContent = '';
      try {
        const res = await editNote(moduleId, edit.id, { expectedVersion: edit.version, judgment: edit.draft.trim() });
        if (ctl.signal.aborted) return;
        version = res.version;
        notes = [{ ...notes.find(n => n.id === res.item.id), ...res.item }, ...notes.filter(n => n.id !== res.item.id)];
        edit = null; draw(); showToast?.('笔记已更新');
      } catch (e) {
        if (e.status === 409 && e.code === 'STALE') {
          try {
            const data = await listNotes(moduleId, ctl.signal);
            if (ctl.signal.aborted) return;
            notes = data.items.sort(order); version = data.version;
            const latest = notes.find(n => n.id === edit.id);
            Object.assign(edit, { missing: !latest, current: latest?.judgment ?? null, version });
            draw(); list.querySelector('.note-edit-input')?.focus();
          } catch { error.textContent = '无法读取最新笔记，草稿仍在。'; }
        } else { error.textContent = e.message || '更新笔记失败'; }
      } finally { saving = save.disabled = cancel.disabled = input.disabled = search.disabled = false; syncSave(); }
    }, 'btn btn-brass is-sm');
    actions.append(save, cancel, error);
    editor.append(input, actions);
    return editor;
  }

  const initialLoad = async () => {
    list.replaceChildren(el('p', 'notes-list-status', '读取笔记中…'));
    try {
      await load();
      if (!initialNoteId || ctl.signal.aborted) return;
      const card = list.querySelector(`[data-note-id="${CSS.escape(initialNoteId)}"]`);
      if (card) { card.focus({ preventScroll: true }); card.scrollIntoView({ block: 'nearest' }); }
      else showToast?.('这条笔记已不存在');
    } catch (e) {
      if (!ctl.signal.aborted) list.replaceChildren(el('p', 'panel-error', e.message || '读取笔记失败'),
        button('重试', initialLoad, 'ghost-btn'));
    }
  };
  void initialLoad();
  return () => { ctl.abort(); root.replaceChildren(); };
}
