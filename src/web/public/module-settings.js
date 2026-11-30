import {
  applyEngineSwitch, archiveModule, commitExport,
  getModuleDetail, previewEngineSwitch, previewExport, renameModule,
  setProfileBinding, setReviewPolicy,
} from './api-v1.js';
import { el } from './detail-ui.js';

import { RECIPES, renderModuleSetup } from './module-setup.js';

const CAP_NAMES = {
  stream: '流式回复',
  cancel: '中途打断',
  images: '图片输入',
  readSkill: '按需读方法',
  readTopic: '按需读专题',
  structuredReview: '自动结构化复盘',
  modelChoice: '模型与强度切换',
};

export function createModuleModals({ dialog, titleEl, bodyEl, closeBtn, onRefresh, showToast }) {
  closeBtn.addEventListener('click', () => { if (dialog.open && dialog.dataset.pending !== 'true') dialog.close(); });
  dialog.addEventListener('click', e => { if (e.target === dialog && dialog.dataset.pending !== 'true' && !bodyEl.classList.contains('module-setup')) dialog.close(); });

  dialog.addEventListener('cancel', e => { if (dialog.dataset.pending === 'true') e.preventDefault(); });
  function openShell(title) {
    cleanup(); cleanup = () => {};
    titleEl.textContent = title;
    bodyEl.textContent = '';
    if (!dialog.open) dialog.showModal();
  }

  let cleanup = () => {};
  dialog.addEventListener('close', () => { cleanup(); cleanup = () => {}; });
  function openSetup(options = {}, mode = 'new') {
    openShell('添加模块');
    cleanup = renderModuleSetup(bodyEl, {
      ...options, dialog, initialMode: mode, onRefresh, showToast,
      onComplete: options.onCreated || options.onImported,
    });
  }
  const openNewModuleModal = options => openSetup(options);
  const openImportModal = options => openSetup(options, 'package');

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
