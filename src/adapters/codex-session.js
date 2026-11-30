import { codexSandbox } from './codex.js';
import { openCodexRpc } from './codex-rpc.js';
import { readMemoryTool } from '../core/memory-topics.js';
import { codexSteward } from './codex-steward.js';
const toolLabels = {
  webSearch: '联网检索', commandExecution: '运行命令', fileChange: '处理文件',
  mcpToolCall: '调用工具', dynamicToolCall: '调用工具', collabAgentToolCall: '等待协作',
  imageGeneration: '生成图片', imageView: '查看图片',
};
async function modelCatalog(rpc) {
  const models = []; let cursor;
  do {
    const page = await rpc.request('model/list', { limit: 50, includeHidden: false, cursor });
    models.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return models;
}
export async function readCodexModels(directory) {
  const rpc = await openCodexRpc(directory);
  try {
    const [{ config }, models] = await Promise.all([
      rpc.request('config/read', { cwd: directory, includeLayers: false }), modelCatalog(rpc),
    ]);
    const defaultModel = config.model ?? models.find((item) => item.isDefault)?.model;
    return { models, settings: { model: defaultModel, effort: config.model_reasoning_effort ??
      models.find((item) => item.model === defaultModel)?.defaultReasoningEffort } };
  } finally { await rpc.close(); }
}
export const turnInterrupted = 'ORDO_TURN_INTERRUPTED';
function interruption(message = '已中止本轮，当前模块保留。') {
  return Object.assign(new Error(message), { code: turnInterrupted });
}
export async function openCodexSession({ directory, context, stewardContext = '', evolvePaused=false, policy, loadSkill, readMemory, onModelRun }, connect = openCodexRpc) {
  let threadId, active, settings, right, disabledPaths=[],contextState = 'initial', closed = false;
  let restrictedConfig = {};
  const steers = [];
  function tryInterrupt(run) {
    if (!run.cancelled || !run.turnId || run.interruptSent) return;
    run.interruptSent = true;
    void rpc.request('turn/interrupt', { threadId, turnId: run.turnId }).catch(() => {});
  }
  function onEvent(method, event) {
    right?.onEvent(method, event);
    const run = active;
    if (!run || event?.threadId !== threadId) return;
    const turnId = event.turn?.id ?? event.turnId;
    if (run.turnId && turnId && turnId !== run.turnId) return;
    if (turnId) run.turnId = turnId;
    tryInterrupt(run);
    if (method === 'turn/completed') {
      run.finished = true;
      if (event.turn.status === 'completed') run.resolve();
      else if (event.turn.status === 'interrupted') run.reject(interruption());
      else run.reject(new Error(event.turn.error?.message || `Codex 未完成本轮（${event.turn.status}）。`));
      return;
    }
    if (method === 'model/rerouted' && event.toModel) {
      run.reroutedTo = event.toModel;
      run.report({ model: event.toModel });
      return;
    }
    if (method === 'error' && event.willRetry) {
      run.report({ activity: '连接重试' });
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = event.item;
      if (method === 'item/started' && item.type in toolLabels) run.tools.set(item.id, toolLabels[item.type]);
      if (method === 'item/completed') {
        run.tools.delete(item.id);
        if (item.type === 'agentMessage' && item.text) {
          run.answer = item.text;
          if (!run.items.has(item.id)) append(run, item.id, item.text);
        }
      }
    }
    if (method === 'item/agentMessage/delta' && event.delta) append(run, event.itemId, event.delta);
    if (method === 'turn/started' || method.startsWith('item/')) {
      run.report({ activity: [...run.tools.values()].at(-1) });
    }
  }
  function append(run, id, text) {
    const newItem = !run.items.has(id);
    if (newItem && run.items.size) run.onDelta('\n\n');
    run.items.add(id);
    run.onDelta(text);
  }
  async function tool(call) {
    if (!active || active.cancelled || active.finished || call?.threadId !== threadId || !call.turnId ||
        active.turnId !== call.turnId || active.settling || call.namespace != null) throw new Error('本轮不开放方法工具。');
    const run = active;
    let text;
    try {
      if (call.tool === 'ordo_read_memory' && readMemory) text = await readMemory(call.arguments);
      else if (call.tool === 'ordo_load_skill' && loadSkill && typeof call.arguments?.id === 'string' &&
        Object.keys(call.arguments).length === 1) text = await loadSkill(call.arguments.id);
      else throw new Error('本轮没有此 Skill 调用。');
    } catch (error) {
      if (run === active && !run.cancelled && ['ordo_load_skill','ordo_read_memory'].includes(call.tool))
        run.onInput?.({kind:'tool',label:call.tool,text:error.message});
      throw error;
    }
    if (run === active && !run.cancelled) run.onInput?.({kind:'tool',label:call.tool,text});
    return { success: true, contentItems: [{ type: 'inputText', text }] };
  }
  const useSkill=Boolean(loadSkill), targetTools = readMemory ? [readMemoryTool] : [];
  const rpc = await connect(directory, onEvent, (error) => { active?.reject(error); right?.fail(error); }, useSkill || readMemory ? tool : undefined);
  try {
    if (policy?.restricted) {
      const { config } = await rpc.request('config/read', { cwd: directory, includeLayers: false });
      if (!config || typeof config !== 'object') throw Error('无法核验受限会话的本机工具配置，未启动对话。');
      // Disable inherited external servers by name; never copy their paths, commands or credentials.
      restrictedConfig = { mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers ?? {})
        .map(name => [name, { enabled: false }])) };
    }
    const catalog = await rpc.request('skills/list', { cwds: [directory] }).catch(() => null);
    disabledPaths = [...new Set((catalog?.data ?? []).flatMap(entry => entry.skills ?? [])
      .map(skill => skill.path).filter(path => typeof path === 'string' && path.trim()))];
    const opened = await rpc.request('thread/start', {
      cwd: directory, sandbox: policy?.restricted?'read-only':codexSandbox, approvalPolicy: 'never', ephemeral: true,
      developerInstructions: context,
      ...((policy?.restricted || disabledPaths.length) && { config: {
        ...restrictedConfig,
        ...(policy?.restricted && { web_search: 'disabled', tools: { experimental_request_user_input: { enabled: false } },
          features: { shell_tool: false, unified_exec: false, goals: false, view_image: false, multi_agent: false } }),
        ...(disabledPaths.length && { skills: { config: disabledPaths.map(path => ({ path, enabled: false })) } }),
      } }),
      ...(useSkill && { dynamicTools: [{ type: 'function', name: 'ordo_load_skill', deferLoading: false,
        description: '按当前模块清单的 id 取得本轮使用的 Skill 正文和版本。', inputSchema: {
          type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
        } }, ...targetTools] }),
    });
    if (!opened.thread?.id || opened.thread.path != null) throw new Error('Codex 未创建临时会话。');
    threadId = opened.thread.id;
    settings = { model: opened.model, effort: opened.reasoningEffort };
    right = evolvePaused ? undefined : codexSteward({ rpc, directory, disabledPaths, context: stewardContext, settings: () => settings, restrictedConfig });
  } catch (error) {
    await rpc.close();
    throw error;
  }
  return {
    get settings() { return settings; },
    async models() { return { settings, models: await modelCatalog(rpc) }; },
    steward: (...args) => {right ||= codexSteward({rpc,directory,disabledPaths,context:stewardContext,settings:()=>settings,restrictedConfig});return right.send(...args);},
    refreshSteward: next => {stewardContext=next;return right?.refresh(next);},
    async steer(note) {
      if (closed) return;
      await rpc.request('thread/inject_items', { threadId, items: [{ type: 'message', role: 'developer',
        content: [{ type: 'input_text', text: '[ORDO 带外校准提示]\n' + note }] }] });
      steers.push(note);
    },
    async refreshContext(next) {
      const updated = 'ORDO 工作区已更新。以下是校验后的最新模块上下文，替代之前的工作区快照。\n\n' + next;
      const res = await rpc.request('thread/inject_items', { threadId, items: [{ type: 'message', role: 'developer',
        content: [{ type: 'input_text', text:updated }],
      }] });
      context = updated; contextState = 'updated';
      return res;
    },
    async send(text, onDelta = () => {}, { outputSchema, model, effort, settling = false, images = [], onProgress = () => {}, onInput } = {}) {
      if (closed || active) throw new Error('Codex 会话已关闭或仍在处理上一条消息。');
      const completion = Promise.withResolvers();
      const run = active = { settling, onDelta, onInput, report: onProgress, items: new Set(), tools: new Map(), ...completion };
      try {
        const input = [{type:'text',text,text_elements:[]}, ...images.map(path=>({type:'localImage',path}))];
        const start = rpc.request('turn/start', {
          threadId, input, outputSchema, model, effort,
          ...(settling && {sandboxPolicy:{type:'readOnly',networkAccess:false}}),
        });
        if (onInput) {
          onInput({kind:'context',provider:'codex',state:contextState,text:context,
            tools:useSkill ? ['ordo_load_skill',...targetTools.map(t=>t.name)] : []});
          for (const note of steers.splice(0)) onInput({kind:'steer',label:'带外校准提示',text:note});
          for (const [i,p] of input.entries()) onInput(p.type === 'text' ? {kind:'message',label:'用户输入',text:p.text}
            : {kind:'image',label:'随问图片 '+i,text:'localImage（图片内容不在此复制）'});
        }
        contextState='inherited';
        await Promise.all([start.then(({ turn }) => {
          run.turnId ??= turn?.id;
          settings = { model: model ?? settings.model, effort: effort ?? settings.effort };
          tryInterrupt(run);
        }), completion.promise]);
        // turn/completed doesn't attest which model/effort produced an answer.
        // Persist the actual outgoing selection and any explicit server reroute, never inferred defaults.
        if (model || effort || run.reroutedTo) onModelRun?.({
          ...(model && { requestedModel: model }), ...(effort && { requestedEffort: effort }),
          ...(run.reroutedTo && { reroutedTo: run.reroutedTo }),
        });
        return run.answer;
      } finally {
        clearTimeout(run.cancelDeadline);
        if (active === run) active = undefined;
      }
    },
    interrupt() {
      const run = active;
      if (!run || run.cancelled) return false;
      run.cancelled = true;
      run.cancelDeadline = setTimeout(() => {
        run.reject(new Error('Codex 未确认中止，已关闭本次连接。'));
        void rpc.close();
      }, 8_000);
      tryInterrupt(run);
      return true;
    },
    async close() {
      closed = true; steers.length = 0;
      active?.reject(interruption('会话已关闭。')); right?.close(); threadId = undefined; context = '';
      await rpc.close();
    },
  };
}
