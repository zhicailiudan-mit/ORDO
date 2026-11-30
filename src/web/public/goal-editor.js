import { getAsset, putAsset, previewGoalMap, loadCodeMirror } from './api-v1.js';
import { el, button } from './detail-ui.js';
import { drawRoute } from './learning-route.js';

// One draft owns the editor, its local graph preview, and CAS conflict comparison.
export function renderGoalEditor(root, { moduleId, draft, onDraft, onSaved, showToast }) {
  const ctl = new AbortController();
  let editor, merge, releaseRoute = () => {}, base, content, saving = false;
  const status = el('p', 'goal-feedback');
  status.setAttribute('role', 'status');
  const host = el('div', 'cm-editor-host'); host.dataset.goalEditor = 'cm6';
  const source = el('details', 'goal-source'); source.open = !draft?.preview;
  source.append(el('summary', '', '编辑草案正文'), host);
  const preview = el('section', 'goal-preview'); preview.hidden = true;
  const conflict = el('section', 'goal-conflict'); conflict.hidden = true;
  const actions = el('div', 'studio-bar');
  const previewBtn = button('预览路线', () => void showPreview(), 'btn btn-ghost');
  previewBtn.dataset.routeAction = 'preview-goal';
  const saveBtn = button('保存目标', () => void save(), 'btn btn-brass');
  saveBtn.dataset.routeAction = 'save-goal';
  actions.append(previewBtn, saveBtn);
  root.append(actions, status, preview, source, conflict);
  saveBtn.disabled = previewBtn.disabled = true;

  const remember = () => onDraft({ content, base });
  function update() {
    remember();
    saveBtn.disabled = saving || content === (base?.content || '');
    previewBtn.disabled = saving || !content.trim();
    releaseRoute(); releaseRoute = () => {}; preview.hidden = true;
  }
  async function mount() {
    try {
      const { createCodeEditor } = await loadCodeMirror();
      if (ctl.signal.aborted) return;
      editor?.destroy();
      editor = createCodeEditor(host, {
        doc: content, filename: 'goal.md', dark: document.documentElement.dataset.theme !== 'light',
        placeholder: '# 我的目标\n\n## Phase 1：第一个可验证的能力\n- 用自己的输出检验理解',
        onChange: value => { content = value; status.textContent = ''; update(); },
      });
    } catch (e) { if (!ctl.signal.aborted) status.textContent = e.message || '编辑器加载失败'; }
  }
  async function showPreview() {
    previewBtn.disabled = true;
    status.textContent = '本机生成预览…';
    const snapshot = content;
    try {
      const map = await previewGoalMap(moduleId, snapshot, ctl.signal);
      if (ctl.signal.aborted || content !== snapshot) return;
      releaseRoute(); preview.hidden = false; source.open = false;
      releaseRoute = drawRoute(preview, map, { parked: new Set() }, { draft: null, exam: null, preview: true });
      status.textContent = '草案预览 · 尚未保存';
    } catch (e) { if (!ctl.signal.aborted) status.textContent = e.message; }
    finally { if (!ctl.signal.aborted) previewBtn.disabled = !content.trim(); }
  }
  async function compare() {
    const latest = await getAsset('module', 'goal.md', moduleId, ctl.signal);
    const { createMergeViewer } = await loadCodeMirror();
    if (ctl.signal.aborted) return;
    conflict.replaceChildren(el('h3', '', '目标已在别处修改'));
    conflict.append(el('p', 'studio-sub', '你的草案已保留。对照当前文件后，再决定是否保存。'));
    const diff = el('div', 'cm-merge-host');
    conflict.append(diff); conflict.hidden = false; merge?.destroy();
    merge = createMergeViewer(diff, { before: latest.content || '', after: content, filename: 'goal.md',
      dark: document.documentElement.dataset.theme !== 'light', layout: 'unified' });
    const retry = button('按此对照版本保存我的草案', () => {
      base = latest; remember(); void save();
    }, 'btn btn-ghost');
    retry.dataset.routeAction = 'retry-goal'; conflict.append(retry);
  }
  async function save() {
    if (saving) return;
    saving = true; saveBtn.disabled = true; previewBtn.disabled = true;
    const snapshot = content;
    try {
      const saved = await putAsset('module', 'goal.md', { expectedVersion: base.exists ? base.version : null, mode: 'text', content: snapshot }, moduleId);
      if (ctl.signal.aborted) return;
      if (content !== snapshot) {
        base = saved;
        remember(); status.textContent = '已保存上一份；新编辑尚未保存';
      } else { showToast?.('目标与路线已更新'); onSaved(); }
    } catch (e) {
      if (ctl.signal.aborted) return;
      status.textContent = e.status === 409 ? '保存冲突 · 草案已保留' : e.message || '保存失败';
      if (e.status === 409) await compare().catch(err => { status.textContent = err.message; });
    } finally { saving = false; if (!ctl.signal.aborted) update(); }
  }
  void (async () => {
    try {
      base = draft?.base || await getAsset('module', 'goal.md', moduleId, ctl.signal);
      if (ctl.signal.aborted) return;
      content = draft?.content ?? base.content ?? '';
      update(); await mount();
      if (draft?.preview) await showPreview();
    } catch (e) { if (!ctl.signal.aborted) status.textContent = e.message; }
  })();
  window.addEventListener('ordo:theme', () => {
    const dark=document.documentElement.dataset.theme!=='light';editor?.setTheme(dark);merge?.setTheme(dark);
  }, { signal: ctl.signal });
  return () => { ctl.abort(); editor?.destroy(); merge?.destroy(); releaseRoute(); };
}
