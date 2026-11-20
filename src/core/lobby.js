import { openCodexSession } from '../adapters/codex-session.js';
import { archivePreview, proposeArchive } from './archive.js';
import { saveArchive } from './archive-files.js';
import { loadModuleContext, readFocus } from './context.js';
import { createDialogue } from './dialogue.js';
import { resolveEditTarget } from './edit-target.js';
import { readHygiene } from './hygiene.js';
import { changeIncidents, openIncidents, recordAutoIncidents } from './incidents.js';
import { incidentOverview, moduleWelcome, overview, readOverview } from './overview.js';
import { findModule, routeInput } from './router.js';

export async function openLobby(workspace, { connect = openCodexSession, openEditor, describeModule, initialModule } = {}) {
  let modules;
  let incidents;
  let module;
  let dialogue;
  let body = '';
  let notice = '';
  let reply = '';
  let busy = false;
  let inFlight;
  let reloading = false;
  let stopped = false;
  let onChange = () => {};
  let draft;
  let mounted, workspaceUpdate, reloadRequested = false, editWarning, revising = false;
  let activeInput, briefVersion = 0;

  function snapshot() {
    const count = openIncidents(incidents).length;
    const hygiene = count ? `DIRTY (${count})` : 'CLEAN';
    const name = module?.id ?? 'lobby';
    const gate = name === 'ops' && count > 0;
    const mode = gate ? 'GATE' : 'EXPLORE';
    return {
      header: `[ORDO] MODULE: ${name} | MODE: ${mode} | HYGIENE: ${hygiene}`,
      compactHeader: `ORDO ${name} ${mode} ${hygiene}`,
      body: [
        gate && !draft && incidentOverview(incidents) + '\n用 /incident close <ID> <回执文件> 结案。',
        draft ? archivePreview(draft) : body, reply && `Codex: ${reply}`, notice,
      ].filter(Boolean).join('\n\n'),
      home: !module,
      busy,
      approval: Boolean(draft),
      mounted, workspaceUpdate, editWarning, revising, modules, incidentRecords: incidents,
      conversation: body, reply, notice, activeInput, briefVersion,
      stopped,
    };
  }

  async function refresh() {
    [modules, incidents] = await readOverview(workspace);
  }

  async function readMount(target) {
    const next = await loadModuleContext(workspace, target);
    const visible = { id: target.id, name: target.name, status: next.status, state: next.state, hasMemory: next.hasMemory };
    return { ...next, visible: { ...visible, ...await describeModule?.(target, visible) } };
  }

  async function mount(target) {
    const next = await readMount(target);
    if (stopped) return;
    await release();
    if (stopped) return;
    module = target;
    mounted = next.visible;
    dialogue = createDialogue({ directory: module.directory, context: next.context, connect });
    body = moduleWelcome(module, next);
    onChange();
  }

  async function reloadEditedWorkspace() {
    const [nextModules, nextIncidents] = await readOverview(workspace);
    const current = module && nextModules.find(({ id }) => id === module.id);
    if (module && !current) throw new Error(`当前模块 ${module.id} 的 module.yaml 不可用。`);
    const next = current && await readMount(current);
    const focus = next ? next.focus : (await Promise.all([readFocus(workspace), readHygiene(workspace)]))[0];
    [modules, incidents] = [nextModules, nextIncidents];
    if (next) {
      module = current;
      mounted = next.visible;
      dialogue.updateContext(next.context);
    } else body = overview(modules, incidents);
    workspaceUpdate = { modules, incidents, focus };
    editWarning = undefined;
  }

  async function release() {
    const previous = dialogue;
    dialogue = undefined;
    if (previous) await previous.close();
  }

  async function returnAfterArchive(message) {
    await release();
    module = undefined;
    mounted = undefined;
    notice = message;
    try {
      await refresh();
    } catch (error) {
      notice += ` 总览刷新失败：${error.message}。修正后用 /list 重读。`;
    }
    body = overview(modules, incidents);
  }

  async function decide(input) {
    const choice = input.trim();
    if (choice === 'n') {
      draft = undefined;
      return returnAfterArchive('已丢弃归档草案，没有写入。');
    }
    const correction = /^other\s+([\s\S]+)$/u.exec(choice)?.[1]?.trim();
    if (correction) {
      busy = revising = true;
      notice = '';
      onChange();
      try {
        const session = await dialogue.getSession();
        if (session && !stopped) {
          const previous = draft;
          const revised = await proposeArchive(workspace, module.directory, session, dialogue.transcript, dialogue.signaled,
            { previous, instructions: correction });
          if (!stopped) draft = revised;
        }
      } catch (error) {
        notice = `修订未完成，保留原草案：${error.message}`;
      }
      return;
    }
    if (choice !== 'y') return;
    const approved = draft;
    if (!approved.changes.length) {
      draft = undefined;
      return returnAfterArchive('本次没有需要保存的变更。');
    }
    busy = true;
    onChange();
    let warning;
    try {
      warning = await saveArchive(approved);
    } catch (error) {
      notice = `归档未完成：${error.message}`;
      draft = undefined;
      return;
    }
    draft = undefined;
    await returnAfterArchive(`已保存：${approved.changes.map(({ file }) => file).join('、')}。${warning ?? ''}`);
  }

  async function speak(input, attachment) {
    const current = dialogue;
    activeInput = input;
    body += `\n\n你: ${input}`;
    busy = true;
    onChange();
    let result;
    try {
      result = await current.speak(input, (text) => { reply = text; onChange(); },
        attachment?.module === module.id ? attachment.data : undefined);
      if (!result) return;
      body += result.text ? `\n\nCodex: ${result.text}` : '\n\nCodex 没有返回文本。';
    } catch (error) {
      if (reply) body += `\n\nCodex: ${reply}`;
      throw error;
    } finally {
      reply = '';
    }
    if (!result.flags.length || stopped) return;
    try {
      const update = await recordAutoIncidents(workspace, result.flags);
      incidents = update.incidents;
      for (const description of result.flags) current.signaled.add(description);
      for (const { id, description } of update.added) body += `\n\n系统：卫生提醒 ${id} · ${description}`;
    } catch (error) {
      body += `\n\n系统：卫生提醒未记账（${result.flags.join('；')}）：${error.message}`;
    }
    onChange();
  }

  async function act(input, attachment, asMessage) {
    if (draft && input.trim() !== '/quit') return decide(input);
    const action = asMessage && module ? { type: 'message', text: input } : routeInput(input, modules, module);
    notice = '';
    switch (action.type) {
      case 'quit':
        stopped = true;
        draft = undefined;
        await release();
        return;
      case 'edit': {
        if (!openEditor) throw new Error('/edit 需要交互式终端。');
        const target = await resolveEditTarget(workspace, module, action.target);
        await openEditor(target, module?.id);
        notice = `已请求打开独立编辑窗口：${target.path}`;
        return;
      }
      case 'close': {
        const current = dialogue;
        if (!current?.transcript.length) {
          notice = '当前模块没有可结算的对话；可以用 /list 回大厅。';
          return;
        }
        busy = true;
        onChange();
        const directory = module.directory;
        const session = await current.getSession();
        if (!session || stopped) return;
        const proposed = await proposeArchive(workspace, directory, session, current.transcript, current.signaled);
        if (!stopped) {
          if (proposed.changes.length) draft = proposed;
          else await returnAfterArchive('本次没有需要保存的变更。');
        }
        return;
      }
      case 'lobby':
        await refresh();
        await release();
        module = undefined;
        mounted = undefined;
        body = overview(modules, incidents);
        return;
      case 'brief':
        await reloadEditedWorkspace();
        briefVersion++;
        return;
      case 'mount':
        if (action.module.id !== module?.id) {
          await mount(action.module);
          if (stopped) return;
        } else if (action.text === undefined) {
          notice = `已在 ${module.id} · ${module.name}，当前对话保留。`;
        }
        if (action.text !== undefined) await speak(action.text, attachment);
        return;
      case 'message':
        await speak(action.text, attachment);
        return;
      case 'incident': {
        const updated = await changeIncidents(workspace, action);
        incidents = updated.incidents;
        if (!module) body = overview(modules, incidents);
        notice = updated.message ?? incidentOverview(incidents, { audit: true });
        return;
      }
      case 'notice':
        notice = action.text;
        return;
      case 'choose':
        body = overview(modules, incidents);
        notice = '请先输入模块编号、/use <模块 ID>，或用 @<模块 ID> <问题> 直接提问。';
    }
  }

  function run(operation) {
    inFlight = Promise.resolve().then(operation).catch((error) => {
      body += `\n\n错误：${error.message}`;
    }).finally(async () => {
      while (reloadRequested && !stopped) {
        reloadRequested = false;
        try { await reloadEditedWorkspace(); } catch (error) {
          editWarning = `未刷新工作区：${error.message}`;
        }
      }
      busy = revising = reloading = false;
      activeInput = undefined;
      inFlight = undefined;
      onChange();
    });
    return inFlight;
  }

  function submit(input, { attachment, asMessage } = {}) {
    if (stopped || !input.trim()) return;
    if (inFlight) return reloading ? inFlight.then(() => submit(input, { attachment, asMessage })) : undefined;
    return run(() => act(input, attachment, asMessage));
  }

  await refresh();
  if (initialModule !== undefined) {
    const target = findModule(modules, initialModule);
    if (!target) throw new Error(`没有模块「${initialModule}」。可用模块：${modules.map(({ id }) => id).join('、') || '无'}。`);
    await mount(target);
  } else body = overview(modules, incidents);
  return {
    snapshot,
    listen(listener) {
      onChange = listener;
      return () => { onChange = () => {}; };
    },
    submit,
    reloadAfterEdit() {
      if (stopped) return;
      reloadRequested = true;
      if (inFlight) return inFlight;
      reloading = true;
      return run(() => {});
    },
    async shutdown() {
      stopped = true;
      await release();
      await inFlight;
    },
  };
}
