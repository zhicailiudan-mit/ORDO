// A lazy, tool-free coprocessor on the Actor's existing App Server connection.
export function codexSteward({ rpc, directory, disabledPaths, context, settings, restrictedConfig = {} }) {
  let threadId, opening, run, closed = false;
  async function start() {
    if (threadId) return;
    opening ??= rpc.request('thread/start', {
      cwd: directory, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
      developerInstructions: context,
      config: { ...restrictedConfig, web_search: 'disabled', tools: { experimental_request_user_input: { enabled: false } },
        features: { shell_tool: false, unified_exec: false, goals: false, view_image: false, multi_agent: false },
        ...(disabledPaths.length && { skills: { config: disabledPaths.map(path => ({ path, enabled: false })) } }),
      },
    }).then(({ thread }) => {
      if (!thread?.id || thread.path != null) throw Error('Codex 未创建带外临时会话。');
      threadId = thread.id;
    }).finally(() => { opening = undefined; });
    await opening;
  }
  return {
    onEvent(method, event) {
      if (!run || event?.threadId !== threadId) return;
      const id = event.turn?.id ?? event.turnId;
      if (run.id && id && run.id !== id) return;
      if (id) run.id = id;
      if (method === 'item/agentMessage/delta') {
        run.items.set(event.itemId, (run.items.get(event.itemId) ?? '') + (event.delta ?? ''));
      }
      if (method === 'item/completed' && event.item?.type === 'agentMessage')
        run.items.set(event.item.id, event.item.text ?? '');
      if (method === 'turn/completed') {
        if (event.turn.status === 'completed') run.resolve();
        else run.reject(Error(event.turn.error?.message || '带外校准未完成。'));
      }
    },
    fail(error) { run?.reject(error); },
    async refresh(next) {
      if (closed || next === context) return;
      if (opening) await opening;
      if (threadId) await rpc.request('thread/inject_items', { threadId, items: [{ type: 'message', role: 'developer',
        content: [{ type: 'input_text', text: '[ORDO 最新带外上下文快照，替代旧快照]\n' + next }] }] });
      context = next;
    },
    async send(text, { outputSchema, model, effort = 'low' } = {}) {
      if (closed || run) throw Error('带外会话已关闭或仍在校准。');
      const current = run = { ...Promise.withResolvers(), items: new Map() };
      // Attach before starting: connection failure may reject while thread/start is pending.
      const done = current.promise;
      done.catch(() => {});
      try {
        await start();
        if (closed) throw Error('带外会话已关闭。');
        await Promise.all([rpc.request('turn/start', { threadId,
          input: [{ type: 'text', text, text_elements: [] }], outputSchema, model: model ?? settings().model, effort,
          sandboxPolicy: { type: 'readOnly', networkAccess: false },
        }).then(({ turn }) => { current.id ??= turn?.id; }), done]);
        return [...current.items.values()].join('\n');
      } finally { if (run === current) run = undefined; }
    },
    close() { closed = true; run?.reject(Error('带外会话已关闭。')); threadId = undefined; context = ''; },
  };
}
