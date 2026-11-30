import { addResource, commitImport, createModule, listResources, previewImport } from './api-v1.js';
import { button, el } from './detail-ui.js';

export const RECIPES = [
  { id: 'study', name: '学习主题', desc: '围绕一个主题建立路线，通过独立输出验证理解。',
    nameHint: '例如：计算机网络', slug: 'networks', goalHint: '我希望能独立解释或解决什么？',
    example: '独立画出一次 HTTPS 请求的完整链路，用抓包解释 DNS、TCP 与 TLS 各自解决的问题。', proof: '一张自己画的链路图，一份可复现的抓包记录。' },
  { id: 'reading', name: '精读书 / 论文', desc: '围绕一本书或论文，保存原句、判断与待解问题。',
    nameHint: '例如：深入理解计算机系统', slug: 'csapp-reading', goalHint: '读完后，我要回答哪个问题？',
    example: '读完虚拟内存一章，解释地址翻译和缓存的区别，并为每项结论找到原文依据。', proof: '一页自己的解释，附原文页码和一个仍未解决的问题。' },
  { id: 'project', name: '推进项目', desc: '围绕一个交付物，保留决策、验证结果与下一步。',
    nameHint: '例如：本地文件同步工具', slug: 'file-sync', goalHint: '要交付什么？怎样才算可用？',
    example: '实现两目录增量同步；新增、修改、删除和中断恢复都有测试，原文件不能丢失。', proof: '可运行的版本和覆盖关键失败路径的测试。' },
  { id: 'private-life', name: '私人记录', desc: '仅本机可见的生活时间线，不进入手机、成长统计或全局回顾。',
    nameHint: '例如：训练与恢复', slug: 'training', goalHint: '', example: '', proof: '' },
];

export function renderModuleSetup(root, { dialog, initialMode = 'new', defaultRecipe = 'study', state, onRefresh, onComplete, showToast }) {
  const ctl = new AbortController();
  let mode = initialMode, recipe = defaultRecipe, saving = false, created = null, preview = null;
  const data = { name: '', id: '', goals: {} };
  const suffix = Math.random().toString(36).slice(2, 7);
  const modes = [['new', '新建模块'], ['project', '接入项目'], ['package', '导入模块包']];
  const tabs = el('nav', 'setup-tabs'); tabs.setAttribute('aria-label', '添加方式');
  const content = el('div', 'setup-content');
  const footer = el('div', 'setup-footer');
  const error = el('p', 'setup-error'); error.setAttribute('role', 'alert');
  root.replaceChildren(tabs, content, error, footer);
  root.classList.add('module-setup');
  function active() { return !ctl.signal.aborted && dialog.open; }
  function pending(value) {
    saving = value;
    dialog.dataset.pending = String(value);
    dialog.querySelector('#modal-close').disabled = value;
    tabs.querySelectorAll('button').forEach(b => { b.disabled = value || Boolean(created); });
    footer.querySelectorAll('button').forEach(b => { b.disabled = value; });
  }
  async function finish(mod, stage) {
    pending(false);
    dialog.close();
    showToast?.(`已添加「${mod.name || mod.id}」`);
    await onRefresh?.();
    onComplete?.({ ...mod, initialStage: stage || 'overview' });
  }
  function drawTabs() {
    tabs.replaceChildren();
    for (const [key, label] of modes) {
      const tab = button(label, () => {
        if (mode === key || saving || created) return;
        mode = key; if (mode === 'project') recipe = 'project';
        preview = null; error.textContent = ''; drawTabs(); draw();
        tabs.querySelector(`[data-setup-mode="${key}"]`).focus({ preventScroll: true });
      });
      tab.dataset.setupMode = key; tab.setAttribute('aria-pressed', String(key === mode));
      tabs.append(tab);
    }
  }
  function field(label, input, key) {
    const wrap = el('div', 'setup-field');
    input.id = 'setup-' + key;
    const caption = el('label', '', label); caption.htmlFor = input.id;
    wrap.append(caption, input);
    return wrap;
  }
  function drawIdentity(r) {
    const name = el('input', 'text-field');
    name.name = 'name'; name.maxLength = 80; name.required = true; name.autocomplete = 'off';
    name.placeholder = r.nameHint; name.value = data.name;
    const id = el('input', 'text-field');
    id.name = 'moduleId'; id.maxLength = 48; id.pattern = '[a-z0-9][a-z0-9_-]{0,47}';
    id.autocomplete = 'off'; id.spellcheck = false;
    const suggested = () => {
      const ascii = data.name.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 42);
      return ascii || r.id + '-' + suffix;
    };
    id.value = data.id || suggested();
    id.placeholder = r.slug;
    const advanced = el('details', 'setup-identity');
    const summary = el('summary');
    const hint = el('code', '', id.value);
    summary.append(el('span', '', '目录标识'), hint);
    advanced.append(summary, field('英文字母、数字、连字符或下划线', id, 'id'));
    name.oninput = () => { name.setCustomValidity(''); data.name = name.value; if (!data.id) id.value = suggested(); hint.textContent = id.value; preview = null; };
    id.oninput = () => { data.id = id.value; hint.textContent = id.value; preview = null; };
    return { node: field('模块名称', name, 'name'), advanced, name, id };
  }
  function draw() {
    content.replaceChildren(); footer.replaceChildren(); error.textContent = '';
    const r = RECIPES.find(r => r.id === recipe) || RECIPES[0];
    if (mode === 'package') return drawPackage();
    if (mode === 'new') {
      const recipes = el('div', 'setup-recipes'); recipes.setAttribute('aria-label', '模块配方');
      for (const entry of RECIPES) {
        const pick = button(entry.name, () => {
          if (saving) return;
          recipe = entry.id; draw();
          content.querySelector(`[data-recipe="${recipe}"]`).focus({ preventScroll: true });
        });
        pick.dataset.recipe = entry.id; pick.setAttribute('aria-pressed', String(entry.id === recipe));
        recipes.append(pick);
      }
      content.append(recipes);
    }
    const desc = el('p', 'setup-description', mode === 'project' ? '连接已有项目目录，代码与文档保留原位，不修改原项目。' : r.desc);
    content.append(desc);
    const identity = drawIdentity(r);
    content.append(identity.node);
    if (recipe !== 'private-life') {
      const goal = el('textarea', 'field-textarea');
      goal.rows = 3; goal.placeholder = r.goalHint; goal.value = data.goals[recipe] || '';
      goal.oninput = () => { data.goals[recipe] = goal.value; };
      const goalField = field('目标（可稍后补充）', goal, 'goal');
      const help = el('details', 'setup-goal-help');
      help.append(el('summary', '', '看一个可验证的目标'));
      const example = el('blockquote', '', r.example);
      const use = button('填入这个示例', () => {
        if (goal.value.trim()) return;
        goal.value = data.goals[recipe] = r.example; goal.focus(); use.disabled = true;
      }, 'ghost-btn');
      goal.addEventListener('input', () => { use.disabled = Boolean(goal.value.trim()); });
      use.disabled = Boolean(goal.value.trim());
      help.append(example, el('p', 'studio-sub', '留下的证据：' + r.proof), use);
      goalField.append(help);
      content.append(goalField);
    }
    content.append(identity.advanced);
    const form = el('form', 'setup-form');
    form.id = 'module-setup-form';
    while (content.firstChild) form.append(content.firstChild);
    content.append(form);
    const submit = button(mode === 'project' ? '创建并选择目录' : '创建模块', () => form.requestSubmit(), 'btn btn-brass');
    submit.type = 'submit'; submit.setAttribute('form', 'module-setup-form'); submit.onclick = null;
    submit.dataset.modalAction = 'create-module';
    const native = Boolean(window.ordoDesktop?.pickResource);
    submit.disabled = mode === 'project' && !native;
    if (mode === 'project') {
      const info = el('details', 'setup-goal-help');
      info.append(el('summary', '', '从其它 Agent 迁入时，会发生什么？'),
        el('p', '', 'Codex、Claude Code、Orca 等创建的普通项目目录均可作为本地资料连接。源文件不移动；账户、密钥、聊天线程和权限不会迁入。Agent 规则文档按普通资料阅读，不自动当作 ORDO 规则执行。'));
      form.append(info);
      if (!native) form.append(el('p', 'studio-sub', '请在桌面应用中选择本地项目目录。'));
    }
    footer.append(button('取消', () => dialog.close(), 'btn btn-ghost'), submit);
    form.onsubmit = async e => {
      e.preventDefault();
      if (saving || !form.reportValidity()) return;
      const name = identity.name.value.trim(), id = identity.id.value.trim();
      if (!name) { identity.name.setCustomValidity('请填写模块名称'); identity.name.reportValidity(); return; }
      if (state?.modules?.some(m => m.id.toLowerCase() === id.toLowerCase())) {
        identity.advanced.open = true; identity.id.focus(); error.textContent = '目录标识已被使用，请换一个。'; return;
      }
      pending(true); submit.disabled = true; submit.textContent = '创建中…';
      form.inert = true; error.textContent = '';
      try {
        created = await createModule({ id, name, recipe, ...(recipe !== 'private-life' && data.goals[recipe]?.trim() ? { goalText: data.goals[recipe].trim() } : {}) });
      } catch (e) {
        if (!active()) return;
        pending(false); form.inert = false; submit.disabled = false; submit.textContent = mode === 'project' ? '创建并选择目录' : '创建模块'; error.textContent = e.message || '未能创建模块'; return;
      }
      if (!active()) return;
      if (mode === 'project') await connectProject();
      else await finish(created);
    };
  }

  async function connectProject() {
    content.replaceChildren(el('h3', '', '模块已建立'),
      el('p', 'setup-description', '选择要连接的项目目录，原文件不会被复制或改写。'));
    footer.replaceChildren();
    const choose = button('选择项目目录…', connectProject, 'btn btn-brass');
    const later = button('稍后连接', () => finish(created), 'btn btn-ghost');
    footer.append(later, choose);
    pending(true); choose.disabled = later.disabled = true; error.textContent = '';
    try {
      const picked = await window.ordoDesktop.pickResource({ moduleId: created.id, kind: 'directory' });
      if (!active()) return;
      if (picked?.pickToken) {
        const manifest = await listResources(created.id, ctl.signal);
        await addResource(created.id, { expectedVersion: manifest.version, pickToken: picked.pickToken, label: picked.displayName || created.name });
        if (active()) await finish(created, 'read');
      }
    } catch (e) {
      if (active()) error.textContent = '模块已保留，目录未连接：' + (e.message || '请重试选择');
    } finally {
      if (active()) { pending(false); choose.disabled = later.disabled = false; }
    }
  }

  function drawPackage() {
    content.append(el('p', 'setup-description', '导入 ORDO 导出的模块包。只建立新模块，不覆盖已有内容。'));
    const identity = drawIdentity({ nameHint: '导入后使用的名称', slug: 'imported-module', id: 'imported' });
    content.append(identity.node, identity.advanced);
    const previewBox = el('div', 'setup-import-preview');
    content.append(previewBox);
    const pick = button('选择模块包目录…', async () => {
      if (saving) return;
      pending(true); pick.disabled = true; error.textContent = ''; preview = null; previewBox.replaceChildren();
      identity.name.disabled = identity.id.disabled = false; commit.disabled = true;
      try {
        const picked = await window.ordoDesktop.pickImportDirectory();
        if (!picked?.pickToken || !active()) return;
        data.name = identity.name.value.trim() || picked.displayName || '导入模块';
        identity.name.value = data.name;
        const id = identity.id.value.trim();
        const p = await previewImport({ pickToken: picked.pickToken, newId: id, name: data.name });
        if (!active()) return;
        preview = p;
        identity.name.disabled = identity.id.disabled = true;
        previewBox.append(el('h3', '', `${p.files.length} 个文件`));
        const files = el('details');
        files.append(el('summary', '', '检查导入内容'));
        const list = el('ul');
        for (const file of p.files) list.append(el('li', '', file.path.replace(/^module\//u, '')));
        files.append(list); previewBox.append(files);
        for (const warning of p.warnings || []) previewBox.append(el('p', 'studio-sub', warning));
        pick.textContent = '重新选择模块包…'; commit.disabled = false;
      } catch (e) {
        if (active()) error.textContent = e.code === 'INVALID' || e.code === 'NOT_FOUND'
          ? '此目录不是有效的 ORDO 模块包。普通项目请用「接入项目」。' : e.message || '无法读取模块包';
      } finally {
        if (active()) { pending(false); pick.disabled = false; commit.disabled = !preview; }
      }
    }, 'btn btn-ghost');
    pick.dataset.modalAction = 'pick-import';
    const commit = button('确认导入', async () => {
      if (!preview || saving) return;
      pending(true); commit.disabled = pick.disabled = true;
      try {
        const mod = await commitImport({ previewToken: preview.previewToken });
        if (active()) await finish(mod);
      } catch (e) {
        if (active()) { error.textContent = e.message || '导入未完成，请重新预览'; preview = null; }
      } finally { if (active()) { pending(false); pick.disabled = false; commit.disabled = !preview; } }
    }, 'btn btn-brass');
    commit.dataset.modalAction = 'commit-import'; commit.disabled = true;
    if (!window.ordoDesktop?.pickImportDirectory) {
      pick.disabled = true;
      content.append(el('p', 'studio-sub', '请在桌面应用中选择模块包目录。'));
    }
    content.append(pick);
    footer.append(button('取消', () => dialog.close(), 'btn btn-ghost'), commit);
  }

  drawTabs(); draw();
  requestAnimationFrame(() => content.querySelector('input')?.focus());
  return () => { ctl.abort(); root.classList.remove('module-setup'); pending(false); };
}
