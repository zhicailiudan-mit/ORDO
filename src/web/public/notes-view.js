import { uid } from './api.js';
import { createNote, deleteNote, editNote, listNotes, loadCodeMirror } from './api-v1.js';
import { button, confirmLocalAction, el, studioMenu } from './detail-ui.js';
import { renderMarkdown } from './markdown.js';

const anchorLabel = a => !a ? '随手记' : a.kind === 'pdf' ? `${a.entry || 'PDF'} · 第 ${a.page} 页`
  : a.kind === 'text' ? `${a.entry || '本地资料'} · 第 ${a.startLine}${a.endLine !== a.startLine ? '–' + a.endLine : ''} 行` : '对话摘录';
const titleOf = text => text.trim().split('\n').find(Boolean)?.replace(/^#+\s*/u, '').slice(0, 80) || '未命名笔记';
const timeOf = n => n.updatedAt || n.createdAt || '';
const NEW_NOTE = '@new'; // Outside the persisted note-ID alphabet.

export function renderNotesStudio(root, { moduleId, isPrivateLife = false, initialNoteId, state = {}, onJumpSource, onCompareSource, showToast }) {
  const ctl = new AbortController();
  const drafts = state.drafts ??= Object.create(null);
  let notes = [], version, ready = false, saving = false, editor, merge, renderId = 0, mode = 'edit';
  let active = initialNoteId || state.activeId || NEW_NOTE;
  state.activeId = active;
  let syncCurrent = () => {};
  const shell = el('div', 'notes-workspace');
  const head = el('header', 'notes-workspace-head');
  const count = el('span', 'studio-sub');
  const toggle = button('笔记列表', () => {
    const open = shell.dataset.listOpen !== 'true'; shell.dataset.listOpen = String(open); toggle.setAttribute('aria-expanded', String(open));
  }, 'ghost-btn notes-list-toggle'); toggle.setAttribute('aria-expanded', 'false');
  const add = button('新笔记', () => select(NEW_NOTE), 'btn btn-ghost is-sm'); add.dataset.notesAction = 'new';
  head.append(toggle, el('h1', '', isPrivateLife ? '生活时间线' : '我的笔记'), count, add);
  const layout = el('div', 'notes-workspace-body');
  const library = el('aside', 'notes-sidebar'); library.setAttribute('aria-label', '笔记目录');
  const search = el('input', 'text-field notes-search'); search.type = 'search'; search.placeholder = '搜索笔记'; search.setAttribute('aria-label', '搜索笔记');
  search.value = state.query || '';
  const list = el('div', 'note-index'); library.append(search, list);
  const document = el('article', 'note-document');
  layout.append(library, document); shell.append(head, layout); root.replaceChildren(shell);
  const dark = () => window.document.documentElement.dataset.theme !== 'light';

  function draft() {
    if (!drafts[active]) {
      const n = notes.find(n => n.id === active);
      drafts[active] = { text: n?.judgment || '', base: n?.judgment || '', expectedVersion: version, source: n || null, id: n?.id || uid() };
    }
    return drafts[active];
  }
  function rememberEditor() {
    if (!editor) return;
    const d = draft(); d.scrollTop = editor.view.scrollDOM.scrollTop; d.selection = editor.view.state.selection.main.toJSON();
  }
  function releaseEditor() { rememberEditor(); editor?.destroy(); merge?.destroy(); editor = merge = null; }
  function select(id) {
    releaseEditor(); active = state.activeId = id; mode = 'edit'; shell.dataset.listOpen = 'false'; toggle.setAttribute('aria-expanded', 'false');
    drawList(); void drawDocument(true);
  }
  function drawList() {
    count.textContent = `${notes.length} 篇`; list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const n of notes) {
      if (![n.judgment, n.quote, anchorLabel(n.anchor)].some(text => text.toLowerCase().includes(query))) continue;
      const item = button('', () => select(n.id), 'note-index-item'); item.dataset.noteId = n.id;
      item.setAttribute('aria-current', String(active === n.id));
      item.append(el('strong', '', titleOf(drafts[n.id]?.text || n.judgment || n.quote)), el('span', '', anchorLabel(n.anchor)));
      const time = el('time', '', timeOf(n).slice(5, 10)); time.dateTime = timeOf(n); item.append(time);
      if (drafts[n.id] && drafts[n.id].text !== drafts[n.id].base) item.dataset.dirty = 'true';
      list.append(item);
    }
    if (!list.childElementCount) list.append(el('p', 'notes-list-status', query ? '没有匹配的笔记' : '还没有笔记'));
  }
  search.oninput = () => { state.query = search.value; drawList(); };
  async function load() {
    const data = await listNotes(moduleId, ctl.signal); if (ctl.signal.aborted) return;
    notes = data.items.sort((a, b) => timeOf(b).localeCompare(timeOf(a))); version = data.version; ready = true;
    if (active !== NEW_NOTE && !notes.some(n => n.id === active) && !drafts[active]) { active = state.activeId = NEW_NOTE; showToast?.('这条笔记已不存在'); }
    const d = drafts[active], latest = notes.find(n => n.id === active);
    if (d && latest && d.text === d.base) Object.assign(d, { text: latest.judgment, base: latest.judgment, source: latest, expectedVersion: version });
    else if (d && latest?.judgment === d.base) { d.expectedVersion = version; d.source = latest; }
    if (d && active === NEW_NOTE && !d.text) d.expectedVersion = version;
    drawList(); await drawDocument(Boolean(initialNoteId));
  }
  async function drawDocument(focus = false) {
    releaseEditor(); const seq = ++renderId, d = draft(), n = notes.find(n => n.id === active) || d.source;
    document.dataset.noteId = active; document.replaceChildren();
    const bar = el('header', 'note-document-bar');
    const title = el('strong', 'note-document-title', active === NEW_NOTE ? '新笔记' : titleOf(d.text || n?.quote || ''));
    const feedback = el('span', 'notes-feedback'); feedback.setAttribute('role', 'status');
    const save = button('保存笔记', () => saveDraft(d, feedback, sync), 'btn btn-brass is-sm'); save.dataset.notesAction = 'add';
    save.setAttribute('aria-keyshortcuts', 'Control+S Meta+S Control+Enter Meta+Enter');
    const tabs = el('div', 'note-editor-tabs');
    const editTab = button('编辑', () => setMode('edit'), 'ghost-btn');
    const previewTab = button('预览', () => setMode('preview'), 'ghost-btn'); tabs.append(editTab, previewTab);
    bar.append(title, tabs, save); document.append(bar);
    if (n?.quote || n?.anchor) {
      const source = el('details', 'note-source');
      const summary = el('summary', '', anchorLabel(n.anchor));
      if (n.sourceChanged || n.stale) summary.append(el('span', 'note-stale', '来源已变'));
      const quote = el('blockquote', 'note-quote', n.quote);
      const actions = el('div', 'note-source-actions');
      if (n.anchor && onCompareSource && n.anchor.kind !== 'turn') actions.append(button('对照原文', () => onCompareSource(n.anchor), 'ghost-btn'));
      if (n.anchor && onJumpSource) { const jump = button('回到原文', () => onJumpSource(n.anchor), 'ghost-btn'); jump.dataset.noteAction = 'jump'; actions.append(jump); }
      source.append(summary, quote, actions); document.append(source);
    }
    if (d.conflict !== undefined) {
      const conflict = el('section', 'note-conflict');
      conflict.append(el('strong', '', d.conflict === null ? '这条笔记已被删除，草稿仍在' : '其他位置已修改，草稿仍在'));
      const diff = el('div', 'cm-merge-host'); conflict.append(diff); document.append(conflict);
      const { createMergeViewer } = await loadCodeMirror(); if (ctl.signal.aborted || seq !== renderId) return;
      merge = createMergeViewer(diff, { before: d.conflict || '', after: d.text, filename: 'note.md', dark: dark(), layout: 'unified' });
    }
    const format = el('div', 'note-format-bar');
    for (const [label, before, after] of [['标题', '## ', ''], ['加粗', '**', '**'], ['列表', '- ', ''], ['待办', '- [ ] ', ''], ['代码', '`', '`']]) {
      format.append(button(label, () => {
        if (!editor) return; const { from, to } = editor.view.state.selection.main;
        const chosen = editor.view.state.doc.sliceString(from, to);
        editor.view.dispatch({ changes: { from, to, insert: before + chosen + after }, selection: { anchor: from + before.length, head: to + before.length } }); editor.view.focus();
      }, 'ghost-btn'));
    }
    const host = el('div', 'note-editor-host'); host.dataset.notesEditor = 'cm6';
    const preview = el('div', 'md note-document-preview'); preview.hidden = true;
    const foot = el('footer', 'note-document-foot');
    const words = el('span', 'studio-sub'); const key = el('span', 'studio-sub', 'Ctrl S 保存');
    foot.append(feedback, words, key);
    {
      const menu = el('div', 'studio-menu-items');
      menu.append(button('删除笔记…', () => confirmLocalAction(shell, { title: '删除这条笔记？', description: d.text !== d.base ? '未保存的修改也会丢弃，原文不受影响。' : '原文不受影响。', label: '删除笔记', run: async () => {
        const id = d.source.id;
        await deleteNote(moduleId, id, { expectedVersion: version }); delete drafts[id]; select(NEW_NOTE); await load();
      } }), 'is-danger'));
      const more = studioMenu('更多', menu); more.dataset.notesMenu = 'true'; foot.append(more);
    }
    document.append(format, host, preview, foot);
    function sync() {
      const dirty = d.text !== d.base || active === NEW_NOTE;
      add.disabled = active === NEW_NOTE || saving;
      save.disabled = !ready || saving || (!d.source?.quote && !d.text.trim()) || !dirty;
      save.textContent = d.conflict === null ? '另存新笔记' : d.conflict !== undefined ? '保存我的版本' : '保存笔记';
      if (!saving && !feedback.dataset.error) feedback.textContent = dirty && d.text ? '未保存' : d.source ? '已保存' : '';
      words.textContent = `${d.text.replace(/\s/gu, '').length} 字`;
      const more = foot.querySelector('[data-notes-menu]'); if (more) more.hidden = !d.source;
      editTab.setAttribute('aria-pressed', String(mode === 'edit')); previewTab.setAttribute('aria-pressed', String(mode === 'preview'));
    }
    function setMode(next) {
      mode = next; host.hidden = format.hidden = mode !== 'edit'; preview.hidden = mode !== 'preview';
      if (mode === 'preview') preview.replaceChildren(renderMarkdown(d.text)); else editor?.view.focus(); sync();
    }
    syncCurrent = sync;
    sync();
    try {
      const { createCodeEditor } = await loadCodeMirror(); if (ctl.signal.aborted || seq !== renderId) return;
      editor = createCodeEditor(host, { doc: d.text, filename: 'note.md', dark: dark(), lineWrapping: true, prose: true,
        placeholder: isPrivateLife ? '记下今天的事…' : '从这里开始写。支持 Markdown。',
        onChange: text => { d.text = text; delete feedback.dataset.error; sync(); drawList(); } });
      editor.view.contentDOM.setAttribute('aria-label', '笔记正文'); editor.view.contentDOM.dataset.notesInput = 'body';
      if (d.selection) editor.view.dispatch({ selection: {
        anchor: Math.min(editor.view.state.doc.length, d.selection.anchor), head: Math.min(editor.view.state.doc.length, d.selection.head),
      } });
      editor.view.scrollDOM.scrollTop = d.scrollTop || 0;
      host.addEventListener('keydown', e => {
        if (!e.isComposing && (e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter')) {
          e.preventDefault(); e.stopPropagation(); if (!save.disabled) void saveDraft(d, feedback, sync);
        }
      });
      if (focus) editor.view.focus();
    } catch (error) { feedback.textContent = error.message || '编辑器未能加载'; }
  }
  async function saveDraft(d, feedback, sync) {
    if (saving || !ready) return;
    const raw = d.text, oldVersion = d.expectedVersion, savedKey = active;
    const isNew = active === NEW_NOTE || d.conflict === null;
    saving = true; sync(); feedback.textContent = '保存中…';
    try {
      const submittedVersion = d.conflict !== undefined ? version : oldVersion;
      const body = { expectedVersion: submittedVersion, judgment: raw };
      const result = isNew ? await createNote(moduleId, { ...body, id: d.conflict === null ? uid() : d.id, anchor: null, quote: '' }) : await editNote(moduleId, d.id, body);
      // A completed save is acknowledged in the retained draft even if the user changed workspaces.
      const saved = { ...d.source, ...result.item }; version = result.version;
      Object.assign(d, { id: result.item.id, base: raw, expectedVersion: version, source: saved }); delete d.conflict;
      for (const other of Object.values(drafts)) if (other.expectedVersion === submittedVersion) other.expectedVersion = version;
      if (isNew) {
        if (drafts[NEW_NOTE] === d) delete drafts[NEW_NOTE];
        if (drafts[savedKey] === d) delete drafts[savedKey];
        drafts[result.item.id] = d;
        if (active === savedKey) active = state.activeId = result.item.id;
      }
      notes = [saved, ...notes.filter(n => n.id !== saved.id)];
      if (!ctl.signal.aborted) {
        drawList();
        if (drafts[active] === d) {
          document.dataset.noteId = active;
          document.querySelector('.note-document-title').textContent = titleOf(d.text || saved.quote || '');
          document.querySelector('.note-conflict')?.remove(); merge?.destroy(); merge = null;
          if (!saved.anchor && !saved.quote) document.querySelector('.note-source')?.remove();
        }
        showToast?.('笔记已保存');
      }
    } catch (error) {
      if (error.status === 409 && error.code === 'STALE') {
        try {
          const data = await listNotes(moduleId, ctl.signal); if (ctl.signal.aborted) return;
          notes = data.items; version = data.version;
          if (isNew) { d.expectedVersion = version; feedback.dataset.error = 'true'; feedback.textContent = '笔记已更新，草稿仍在。请再次保存。'; drawList(); }
          else { d.conflict = notes.find(n => n.id === d.id)?.judgment ?? null; void drawDocument(); }
        } catch { if (!ctl.signal.aborted) { feedback.dataset.error = 'true'; feedback.textContent = '无法读取最新笔记，草稿仍在。'; } }
      } else if (!ctl.signal.aborted) { feedback.dataset.error = 'true'; feedback.textContent = error.message || '保存失败，草稿仍在'; }
    } finally { saving = false; if (!ctl.signal.aborted) { sync(); syncCurrent(); } }
  }
  window.addEventListener('ordo:theme', () => { editor?.setTheme(dark()); merge?.setTheme(dark()); }, { signal: ctl.signal });
  list.append(el('p', 'notes-list-status', '读取笔记中…'));
  const initialLoad = () => load().catch(error => {
    if (!ctl.signal.aborted) document.replaceChildren(el('p', 'panel-error', error.message), button('重试', initialLoad, 'btn btn-ghost'));
  });
  void initialLoad();
  return () => { renderId++; releaseEditor(); ctl.abort(); root.replaceChildren(); };
}
