import { codexSandbox } from './codex.js';
import { openCodexRpc } from './codex-rpc.js';

const toolLabels = {
  webSearch: '联网检索', commandExecution: '运行命令', fileChange: '处理文件',
  mcpToolCall: '调用工具', dynamicToolCall: '调用工具', collabAgentToolCall: '等待协作',
  imageGeneration: '生成图片', imageView: '查看图片',
};

async function modelCatalog(rpc) {
  const models = [];
  let cursor;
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
  } finally {
    await rpc.close();
  }
}

export const turnInterrupted = 'ORDO_TURN_INTERRUPTED';

function interruption(message = '已中止本轮，当前模块保留。') {
  return Object.assign(new Error(message), { code: turnInterrupted });
}

export async function openCodexSession({ directory, context, loadSkill, onModelRun, readOnly = false }, connect = openCodexRpc) {
  let threadId, active, settings;

  function tryInterrupt(run) {
    if (!run.cancelled || !run.turnId || run.interruptSent) return;
    run.interruptSent = true;
    void rpc.request('turn/interrupt', { threadId, turnId: run.turnId }).catch(() => {
      // The turn may have completed concurrently; otherwise the cancellation deadline applies.
    });
  }

  function onEvent(method, event) {
    const run = active;
    if (!run || event?.threadId !== threadId) return;
    const turnId = event.turn?.id ?? event.turnId;
    if (run.turnId && turnId && turnId !== run.turnId) return;
    if (turnId) run.turnId = turnId;
    tryInterrupt(run);

    if (method === 'turn/completed') {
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
    if (!active || active.cancelled || readOnly || call?.threadId !== threadId || !call.turnId ||
        active.turnId !== call.turnId || call.namespace != null || call.tool !== 'ordo_load_skill' ||
        !loadSkill || typeof call.arguments?.id !== 'string' || Object.keys(call.arguments).length !== 1) {
      throw new Error('本轮没有此 Skill 调用。');
    }
    const text = await loadSkill(call.arguments.id);
    return { success: true, contentItems: [{ type: 'inputText', text }] };
  }
  const useSkill = !readOnly && loadSkill;
  const rpc = await connect(directory, onEvent, (error) => active?.reject(error), useSkill ? tool : undefined, readOnly);
  try {
    const reviewOptions = readOnly ? { environments: [], selectedCapabilityRoots: [], config: { web_search: 'disabled' } } : {};
    if (readOnly) {
      // Config layers merge tables: an empty mcp_servers table does not disable
      // inherited servers. Explicitly turn each off before starting the thread.
      const { config } = await rpc.request('config/read', { cwd: directory, includeLayers: false });
      reviewOptions.config.mcp_servers = Object.fromEntries(Object.keys(config.mcp_servers ?? {})
        .map((name) => [name, { enabled: false }]));
    }
    const opened = await rpc.request('thread/start', {
      cwd: directory, sandbox: readOnly ? 'read-only' : codexSandbox, approvalPolicy: 'never', ephemeral: true,
      ...reviewOptions, developerInstructions: context,
      ...(useSkill && { dynamicTools: [{ type: 'function', name: 'ordo_load_skill', deferLoading: false,
        description: '按当前模块清单的 id 取得本轮使用的 Skill 正文和版本。', inputSchema: {
          type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
        } }] }),
    });
    if (!opened.thread?.id || opened.thread.path != null) throw new Error('Codex 未创建临时会话。');
    if (readOnly && (opened.sandbox?.type !== 'readOnly' || opened.sandbox.networkAccess ||
        opened.approvalPolicy !== 'never')) throw new Error('复盘未获得只读隔离，已中止。');
    threadId = opened.thread.id;
    settings = { model: opened.model, effort: opened.reasoningEffort };
  } catch (error) {
    await rpc.close();
    throw error;
  }

  return {
    get settings() { return settings; },
    async models() { return { settings, models: await modelCatalog(rpc) }; },
    refreshContext(context) {
      return rpc.request('thread/inject_items', { threadId, items: [{ type: 'message', role: 'developer',
        content: [{ type: 'input_text', text: 'ORDO 工作区已更新。以下是校验后的最新模块上下文，替代之前的工作区快照。\n\n' + context }],
      }] });
    },
    async send(text, onDelta = () => {}, { outputSchema, model, effort, images = [], onProgress = () => {} } = {}) {
      if (active) throw new Error('Codex 仍在处理上一条消息。');
      const completion = Promise.withResolvers();
      const run = active = { onDelta, report: onProgress, items: new Set(), tools: new Map(), ...completion };
      try {
        await Promise.all([rpc.request('turn/start', {
          threadId, input: [{ type: 'text', text, text_elements: [] },
            ...images.map((path) => ({ type: 'localImage', path }))], outputSchema, model, effort,
        }).then(({ turn }) => {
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
    close: rpc.close,
  };
}
