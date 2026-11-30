import {
  addResource, applyEngineSwitch, archiveModule, commitExport, commitImport, createModule,
  getModuleDetail, previewEngineSwitch, previewExport, previewImport, renameModule,
  setProfileBinding, setReviewPolicy,
} from './api-v1.js';
import { el } from './detail-ui.js';

const RECIPES = [
  { id: 'study', name: '学习主题', desc: '拆解路线、阅读源码/教材与闭卷自测' },
  { id: 'reading', name: '精读书/论文', desc: '边读 PDF/文本边摘录笔记并提问' },
  { id: 'project', name: '推进项目', desc: '绑定仓库目录、沉淀排障记忆与工作方法' },
  { id: 'private-life', name: '私域生活', desc: '仅限本机访问，不暴露在大厅或手机端' },
];

const CAP_NAMES = {
  stream: '流式回复',
  cancel: '中途打断',
  images: '图片输入',
  readSkill: '按需读方法',
  readTopic: '按需读专题',
  structuredReview: '自动结构化复盘',
  modelChoice: '模型与强度切换',
};

function slugify(name) {
  const ascii = String(name || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  return ascii || `mod-${Date.now().toString(36).slice(-4)}`;
}

export function createModuleModals({ dialog, titleEl, bodyEl, closeBtn, onRefresh, showToast }) {
  closeBtn.addEventListener('click', () => { if (dialog.open) dialog.close(); });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

  function openShell(title) {
    titleEl.textContent = title;
    bodyEl.textContent = '';
    if (!dialog.open) dialog.showModal();
  }

  function openNewModuleModal({ defaultRecipe = 'study', state = null, onCreated = null } = {}) {
    openShell('新建研究模块');
    let recipe = defaultRecipe;
    let idTouched = false;
    const engines = state?.engines?.length ? state.engines : [{ id: 'codex', label: 'Codex' }, { id: 'claude', label: 'Claude Code' }];

    const stack = el('div', 'field-stack');

    const rField = el('div', 'field');
    rField.append(el('label', '', '选择配方'));
    const rPills = el('div', 'sub-pills');
    const rDesc = el('small', 'studio-sub', '');
    const syncRecipe = next => {
      recipe = next;
      rPills.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.recipe === recipe)));
      rDesc.textContent = RECIPES.find(r => r.id === recipe)?.desc || '';
      goalField.hidden = recipe === 'private-life';
    };
    for (const r of RECIPES) {
      const b = el('button', 'sub-pill', r.name);
      b.type = 'button'; b.dataset.recipe = r.id;
      b.onclick = () => syncRecipe(r.id);
      rPills.append(b);
    }
    rField.append(rPills, rDesc);

    const nameField = el('div', 'field');
    nameField.append(el('label', '', '模块名称'));
    const nameInput = el('input', 'text-field');
    nameInput.type = 'text'; nameInput.placeholder = '例如：操作系统、分布式论文精读';
    nameField.append(nameInput);

    const idField = el('div', 'field');
    idField.append(el('label', '', '目录标识（英文字母、数字、- 或 _）'));
    const idInput = el('input', 'text-field');
    idInput.type = 'text'; idInput.placeholder = '例如：os-lab';
    idField.append(idInput);

    nameInput.addEventListener('input', () => {
      if (!idTouched) idInput.value = slugify(nameInput.value);
    });
    idInput.addEventListener('input', () => { idTouched = Boolean(idInput.value.trim()); });

    const goalField = el('div', 'field');
    goalField.append(el('label', '', '目标（可选）'));
    const goalInput = el('textarea', 'field-textarea');
    goalInput.placeholder = '想做到什么？';
    goalInput.style.minHeight = '76px';
    const goalHelp = el('details', 'settings-detail');
    goalHelp.append(el('summary', '', '怎样写目标'), el('p', 'studio-sub', '写下你要能独立完成的事和判断通过的标准。例如：能用 xv6 源码讲清上下文切换的保存边界。'));
    goalField.append(goalInput, goalHelp);

    const errEl = el('p', 'panel-error'); errEl.hidden = true;
    const foot = el('div', 'confirm-actions');
    const cancelBtn = el('button', 'btn btn-ghost', '取消'); cancelBtn.type = 'button';
    cancelBtn.onclick = () => dialog.close();
    const submitBtn = el('button', 'btn btn-brass', '创建模块'); submitBtn.type = 'button';
    submitBtn.dataset.modalAction = 'create-module';
    submitBtn.onclick = async () => {
      const name = nameInput.value.trim();
      const id = idInput.value.trim() || slugify(name);
      if (!name) { errEl.textContent = '请填写模块名称。'; errEl.hidden = false; return; }
      submitBtn.disabled = true; errEl.hidden = true;
      try {
        const mod = await createModule({
          id, name, recipe,
          ...(recipe !== 'private-life' && goalInput.value.trim() ? { goalText: goalInput.value.trim() } : {}),
        });
        dialog.close();
        showToast?.(`已创建模块「${mod.name}」`);
        await onRefresh?.();
        onCreated?.(mod);
      } catch (e) {
        errEl.textContent = e.message || '创建失败'; errEl.hidden = false;
        submitBtn.disabled = false;
      }
    };
    foot.append(cancelBtn, submitBtn);

    stack.append(rField, nameField, idField, goalField, errEl, foot);
    bodyEl.append(stack);
    syncRecipe(recipe);
    requestAnimationFrame(() => nameInput.focus());
  }

  function openImportModal({ onImported = null } = {}) {
    openShell('导入模块包');
    const stack = el('div', 'field-stack');
    const nameField = el('div', 'field');
    nameField.append(el('label', '', '导入后的模块名称与标识'));
    const row = el('div', 'pair-form');
    const nameInput = el('input', 'text-field'); nameInput.placeholder = '模块名称（如 导入阅读）';
    const idInput = el('input', 'text-field'); idInput.placeholder = '新模块标识（如 imported-study）';
    nameInput.addEventListener('input', () => { if (!idInput.dataset.touched) idInput.value = slugify(nameInput.value); });
    idInput.addEventListener('input', () => { idInput.dataset.touched = idInput.value.trim() ? '1' : ''; });
    row.append(nameInput, idInput);
    nameField.append(row);

    const pickRow = el('div', 'studio-bar');
    const previewBox = el('div', 'field-stack');
    const errEl = el('p', 'panel-error'); errEl.hidden = true;

    if (window.ordoDesktop?.pickImportDirectory) {
      const pick = el('button', 'btn btn-brass', '选择模块包目录并预览…'); pick.type = 'button';
      pick.onclick = async () => {
        errEl.hidden = true;
        try {
          const picked = await window.ordoDesktop.pickImportDirectory();
          if (!picked?.pickToken) return;
          const name = nameInput.value.trim() || picked.displayName || '导入模块';
          const newId = idInput.value.trim() || slugify(name);
          nameInput.value = name; idInput.value = newId;
          previewBox.textContent = '正在校验模块包清单…';
          const p = await previewImport({ pickToken: picked.pickToken, newId, name });
          previewBox.textContent = '';
          const card = el('div', 'studio-card');
          card.append(
            el('h3', '', `${p.name || name}（${p.newId || newId}）`),
            el('p', 'studio-sub', `将导入 ${(p.files || []).length} 个文件；导入后的模块默认离线且暂停自动复盘，所有方法默认停用待你逐条启用。`),
          );
          if (p.warnings?.length) card.append(el('p', 'panel-note', p.warnings.join('；')));
          const commitBtn = el('button', 'btn btn-brass', '确认导入'); commitBtn.type = 'button';
          commitBtn.onclick = async () => {
            commitBtn.disabled = true;
            try {
              const mod = await commitImport({ previewToken: p.previewToken });
              dialog.close();
              showToast?.(`已导入模块「${mod.name || mod.id}」`);
              await onRefresh?.();
              onImported?.(mod);
            } catch (e) { errEl.textContent = e.message || '导入失败'; errEl.hidden = false; commitBtn.disabled = false; }
          };
          card.append(commitBtn);
          previewBox.append(card);
        } catch (e) {
          previewBox.textContent = '';
          errEl.textContent = e.message || '无法预览该模块包'; errEl.hidden = false;
        }
      };
      pickRow.append(pick);
    } else {
      pickRow.append(el('p', 'studio-sub', '导入本机目录需要在 ORDO 桌面客户端（Electron）中通过原生文件选择框授权。'));
    }

    stack.append(nameField, pickRow, errEl, previewBox);
    bodyEl.append(stack);
  }

  async function openModuleSettingsModal({ moduleId, onChanged = null } = {}) {
    openShell('模块设置');
    bodyEl.append(el('p', 'studio-sub', '正在读取模块详情…'));
    let detail;
    try {
      detail = await getModuleDetail(moduleId);
    } catch (e) {
      bodyEl.textContent = '';
      bodyEl.append(el('p', 'panel-error', e.message || '读取模块详情失败'));
      return;
    }

    const renderBody = () => {
      bodyEl.textContent = '';
      const stack = el('div', 'field-stack');

      // 1. Identity & Rename
      const idCard = el('div', 'studio-card');
      idCard.append(el('h3', '', `${detail.name}（${detail.id}）`));
      const meta = [
        RECIPES.find(r => r.id === detail.recipe)?.name || detail.recipe,
        detail.permissionLabel || (detail.private ? '私域 · 仅本机' : '共享工程模块'),
        detail.archivedAt ? '已归档' : '活跃中',
      ].filter(Boolean).join(' · ');
      idCard.append(el('p', 'studio-sub', meta));
      const renameRow = el('div', 'pair-form');
      const renameInput = el('input', 'text-field'); renameInput.value = detail.name || '';
      const renameBtn = el('button', 'btn btn-ghost', '保存名称'); renameBtn.type = 'button';
      renameBtn.onclick = async () => {
        const name = renameInput.value.trim();
        if (!name || name === detail.name) return;
        renameBtn.disabled = true;
        try {
          detail = await renameModule(moduleId, { name, expectedVersion: detail.version });
          showToast?.('模块名称已更新');
          await onRefresh?.(); onChanged?.(); renderBody();
        } catch (e) { showToast?.(e.message || '重命名失败'); renameBtn.disabled = false; }
      };
      renameRow.append(renameInput, renameBtn);
      idCard.append(renameRow);
      stack.append(idCard);

      // 2. Auto-review pause toggle
      const revCard = el('div', 'studio-card');
      revCard.append(
        el('h3', '', '自动复盘与记忆进化'),
        el('p', 'studio-sub', detail.evolvePaused
          ? '已暂停自动复盘：日常对话仍正常进行，但不会自动修改记忆或方法。'
          : '已开启自动复盘：每轮只沉淀经事实核验的断点与规律，不以流程表演代替真实推进。'),
      );
      const revBtn = el('button', 'btn btn-ghost', detail.evolvePaused ? '恢复自动复盘' : '暂停自动复盘');
      revBtn.type = 'button'; revBtn.dataset.settingsAction = 'toggle-review';
      revBtn.onclick = async () => {
        revBtn.disabled = true;
        try {
          detail = await setReviewPolicy(moduleId, { evolvePaused: !detail.evolvePaused, expectedVersion: detail.version });
          showToast?.(detail.evolvePaused ? '已暂停该模块自动复盘' : '已恢复自动复盘');
          await onRefresh?.(); onChanged?.(); renderBody();
        } catch (e) { showToast?.(e.message || '操作失败'); revBtn.disabled = false; }
      };
      revCard.append(revBtn);
      stack.append(revCard);

      // 3. Cross-engine Switch (Preview -> Apply with previewToken)
      const engCard = el('div', 'studio-card');
      const curEng = detail.engine || 'codex';
      const targetEng = curEng === 'codex' ? 'claude' : 'codex';
      engCard.append(
        el('h3', '', `推理引擎 · 当前为 ${detail.engine === null ? '离线（未绑定）' : (curEng === 'claude' ? 'Claude Code' : 'Codex')}`),
        el('p', 'studio-sub', '切换引擎前会先预览可带走的资产和能力差异，不会丢失断点、记忆、笔记和方法。'),
      );
      const engBox = el('div', 'field-stack');
      const prevEngBtn = el('button', 'btn btn-ghost', `预览切换到 ${targetEng === 'claude' ? 'Claude Code' : 'Codex'}`);
      prevEngBtn.type = 'button'; prevEngBtn.dataset.settingsAction = 'preview-engine';
      prevEngBtn.onclick = async () => {
        prevEngBtn.disabled = true; engBox.textContent = '正在核对切换影响…';
        try {
          const p = await previewEngineSwitch(moduleId, {
            expectedVersion: detail.version, engine: targetEng, model: null, effort: null, privateGrant: null,
          });
          engBox.textContent = '';
          const carryLabels = (p.carry || []).map(c => (typeof c === 'string' ? c : (c.label || c.ref || c.kind)));
          if (carryLabels.length) engBox.append(el('p', 'studio-sub', `原样保留：${carryLabels.slice(0, 8).join('、')}`));
          if (p.warnings?.length) engBox.append(el('p', 'panel-note', p.warnings.join('；')));
          const tbl = el('table', 'caps-table');
          const thead = el('thead');
          const hr = el('tr');
          hr.append(el('th', '', '能力项'), el('th', '', p.from || '当前'), el('th', '', p.to || targetEng));
          thead.append(hr); tbl.append(thead);
          const tbody = el('tbody');
          for (const [k, label] of Object.entries(CAP_NAMES)) {
            const tr = el('tr');
            tr.append(el('td', '', label), el('td', '', p.fromCaps?.[k] ? '支持' : '—'), el('td', '', p.toCaps?.[k] ? '支持' : '—'));
            tbody.append(tr);
          }
          tbl.append(tbody); engBox.append(tbl);
          const applyBtn = el('button', 'btn btn-brass', `确认切换到 ${targetEng === 'claude' ? 'Claude Code' : 'Codex'}`);
          applyBtn.type = 'button'; applyBtn.dataset.settingsAction = 'apply-engine';
          applyBtn.onclick = async () => {
            applyBtn.disabled = true;
            try {
              detail = await applyEngineSwitch(moduleId, { expectedVersion: detail.version, previewToken: p.previewToken });
              showToast?.(`已切换为 ${detail.engine === 'claude' ? 'Claude Code' : 'Codex'}`);
              await onRefresh?.(); onChanged?.(); renderBody();
            } catch (e) { showToast?.(e.message || '切换失败'); applyBtn.disabled = false; }
          };
          engBox.append(applyBtn);
        } catch (e) { engBox.textContent = ''; engBox.append(el('p', 'panel-error', e.message || '预览失败')); }
        finally { prevEngBtn.disabled = false; }
      };
      engCard.append(prevEngBtn, engBox);
      stack.append(engCard);

      // 4. Private profile binding (only for private modules)
      if (detail.private) {
        const privCard = el('div', 'studio-card');
        privCard.append(
          el('h3', '', '私域个人档案绑定'),
          el('p', 'studio-sub', detail.profileBound ? '已绑定本机档案文件（仅本机私域可见）' : '未绑定外部个人档案文件'),
        );
        const row = el('div', 'studio-bar');
        if (window.ordoDesktop?.pickProfileFile) {
          const bindBtn = el('button', 'btn btn-ghost', detail.profileBound ? '更换档案文件' : '选择本机档案文件');
          bindBtn.type = 'button';
          bindBtn.onclick = async () => {
            const picked = await window.ordoDesktop.pickProfileFile({ moduleId });
            if (!picked?.pickToken) return;
            try {
              detail = await setProfileBinding(moduleId, { pickToken: picked.pickToken, expectedVersion: detail.version });
              showToast?.('已更新私域档案绑定'); renderBody();
            } catch (e) { showToast?.(e.message || '绑定失败'); }
          };
          row.append(bindBtn);
        }
        if (detail.profileBound) {
          const unbindBtn = el('button', 'btn btn-danger-ghost', '解除绑定');
          unbindBtn.type = 'button';
          unbindBtn.onclick = async () => {
            try {
              detail = await setProfileBinding(moduleId, { pickToken: null, expectedVersion: detail.version });
              showToast?.('已解除档案绑定'); renderBody();
            } catch (e) { showToast?.(e.message || '解绑失败'); }
          };
          row.append(unbindBtn);
        }
        privCard.append(row);
        stack.append(privCard);
      }

      // 5. Export Module Package
      const expCard = el('div', 'studio-card');
      expCard.append(el('h3', '', '导出模块包'), el('p', 'studio-sub', '只打包脱敏后的公开资产（不含私域记录与本机凭据），导出前先核对清单。'));
      const expBox = el('div', 'field-stack');
      if (window.ordoDesktop?.pickExportDirectory) {
        const pick = el('button', 'btn btn-ghost', '选择导出目录并预览…'); pick.type = 'button';
        pick.onclick = async () => {
          pick.disabled = true; expBox.textContent = '正在生成脱敏导出清单…';
          try {
            const picked = await window.ordoDesktop.pickExportDirectory({ moduleId });
            if (!picked?.pickToken) { expBox.textContent = ''; return; }
            const p = await previewExport(moduleId, { expectedVersion: detail.version, pickToken: picked.pickToken });
            expBox.textContent = '';
            expBox.append(el('p', 'studio-sub', `目标：${picked.displayName} · 将导出 ${(p.files || []).length} 个文件。`));
            if (p.warnings?.length) expBox.append(el('p', 'panel-note', p.warnings.join('；')));
            const go = el('button', 'btn btn-brass', '确认导出'); go.type = 'button';
            go.onclick = async () => {
              go.disabled = true;
              try {
                await commitExport(moduleId, { previewToken: p.previewToken });
                showToast?.('模块包已导出'); expBox.textContent = '导出已完成。';
              } catch (e) { showToast?.(e.message || '导出失败'); go.disabled = false; }
            };
            expBox.append(go);
          } catch (e) { expBox.textContent = ''; expBox.append(el('p', 'panel-error', e.message || '预览失败')); }
          finally { pick.disabled = false; }
        };
        expCard.append(pick, expBox);
      } else {
        expCard.append(el('p', 'studio-sub', '导出到本机目录需要在 ORDO 桌面客户端（Electron）中授权选择目录。'));
      }
      stack.append(expCard);

      // 6. Soft Archive / Restore
      const archCard = el('div', 'studio-card');
      archCard.append(
        el('h3', '', detail.archivedAt ? '恢复模块' : '归档模块'),
        el('p', 'studio-sub', '软归档保留全部纯文本正本，随时可从左侧栏「已归档模块」恢复——不静默删文件，也不留半截烂尾。'),
      );
      const archBtn = el('button', detail.archivedAt ? 'btn btn-brass' : 'btn btn-danger-ghost', detail.archivedAt ? '恢复到活跃列表' : '归档此模块');
      archBtn.type = 'button'; archBtn.dataset.settingsAction = 'archive';
      archBtn.onclick = async () => {
        archBtn.disabled = true;
        try {
          detail = await archiveModule(moduleId, { archived: !detail.archivedAt, expectedVersion: detail.version });
          showToast?.(detail.archivedAt ? '模块已归档' : '模块已恢复');
          dialog.close();
          await onRefresh?.(); onChanged?.();
        } catch (e) { showToast?.(e.message || '操作失败'); archBtn.disabled = false; }
      };
      archCard.append(archBtn);
      stack.append(archCard);

      bodyEl.append(stack);
    };

    renderBody();
  }

  return { openNewModuleModal, openImportModal, openModuleSettingsModal };
}
