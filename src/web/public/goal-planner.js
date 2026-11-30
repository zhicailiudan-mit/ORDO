import { getAsset, getModuleDetail, listAssets } from './api-v1.js';
import { el, button } from './detail-ui.js';
import { RECIPES } from './module-setup.js';

export function createGoalPlanner({ onGenerate, showToast }) {
  let dialog;
  return async (moduleId, currentDraft) => {
    if (dialog?.open) return;
    const ctl = new AbortController();
    let pending = false;
    const modal = dialog = el('dialog', 'model-sheet is-wide goal-planning');
    modal.setAttribute('aria-label', '规划路线');
    const shell = el('div', 'sheet-card');
    const header = el('header', 'sheet-head');
    const close = button('×', () => modal.close(), 'icon-btn'); close.setAttribute('aria-label', '关闭规划');
    header.append(el('h2', 'sheet-title', '规划路线'), close);
    const body = el('div', 'sheet-body'); body.textContent = '正在读取模块目标…';
    shell.append(header, body); modal.append(shell); document.body.append(modal); modal.showModal();
    modal.addEventListener('cancel', e => { if (pending) e.preventDefault(); });
    modal.addEventListener('close', () => { ctl.abort(); modal.remove(); }, { once: true });
    try {
      const [meta, goal, local, global] = await Promise.all([
        getModuleDetail(moduleId, ctl.signal), getAsset('module', 'goal.md', moduleId, ctl.signal),
        listAssets('module', moduleId, ctl.signal), listAssets('global', null, ctl.signal),
      ]);
      if (ctl.signal.aborted) return;
      const method = [...local.items, ...global.items].find(a => a.skillId === 'goal-architect' && a.enabled !== false);
      const recipe = RECIPES.find(r => r.id === meta.recipe) || RECIPES[0];
      const form = el('form', 'field-stack');
      const label = el('label', 'field'); label.append(el('span', '', '想独立做到什么？'));
      const input = el('textarea', 'field-textarea');
      input.rows = 5; input.maxLength = 12000; input.required = true;
      input.placeholder = recipe.goalHint; input.value = currentDraft ?? goal.content ?? '';
      input.dataset.goalPlanning = 'requirements'; label.append(input);
      const note = el('p', 'studio-sub');
      const engine = meta.engine === 'codex' ? 'Codex' : meta.engine === 'claude' ? 'Claude Code' : '';
      note.textContent = engine ? `使用本模块 ${engine} · 按普通对话调用。草案预览后由你保存。` : '此模块为纯本地模式；请先在模块设置选择 Agent，或直接编辑目标。';
      const error = el('p', 'panel-error'); error.setAttribute('role', 'alert');
      const footer = el('div', 'panel-actions');
      const cancel = button('取消', () => modal.close(), 'btn btn-ghost');
      const submit = el('button', 'btn btn-brass', '生成草案'); submit.type = 'submit';
      submit.disabled = !engine || !method; submit.dataset.goalPlanning = 'generate';
      if (!method) error.textContent = '未找到可用的 goal-architect 方法，请在方法库恢复或启用它。';
      footer.append(cancel, submit); form.append(label, note, error, footer); body.replaceChildren(form);
      form.onsubmit = async e => {
        e.preventDefault();
        if (pending || !input.value.trim()) return;
        pending = close.disabled = cancel.disabled = submit.disabled = true;
        input.readOnly = true; error.textContent = '';
        try {
          const selected = await getAsset(method.scope, method.key, method.scope === 'module' ? moduleId : null, ctl.signal);
          if (!selected.exists || selected.enabled === false || !selected.content?.trim()) throw Error('所选方法已变化，请重新打开规划。');
          const text = [
            `规划路线\n${input.value.trim()}`,
            '请按我选用的 goal-architect 方法，为本模块生成目标草案。只生成草案，不写入任何文件，不开考；由我在桌面预览并确认保存。',
            '输出一个完整的 ```markdown goal.md 代码块，供本机直接画路线；不要另画图。不确定的前提要指出，不自动扩大范围。',
            `[本人本次选用的方法 goal-architect · ${selected.skillVersion}]\n${selected.content}`,
          ].join('\n\n');
          if (!await onGenerate(moduleId, text)) throw Error('未能发送。需求已保留，请确认模块或连接状态。');
          modal.close(); showToast?.('正在讨论中生成草案，完成后可预览路线');
        } catch (err) { if (!ctl.signal.aborted) error.textContent = err.message; }
        finally { pending = close.disabled = cancel.disabled = submit.disabled = false; input.readOnly = false; }
      };
      input.focus({ preventScroll: true });
    } catch (e) { if (!ctl.signal.aborted) body.replaceChildren(el('p', 'panel-error', e.message)); }
  };
}
