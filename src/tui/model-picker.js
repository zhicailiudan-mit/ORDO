import { clean, clip } from './layout.js';
import { ink, palette as p } from './theme.js';

const position = (items, value) => Math.max(0, items.findIndex(({ id }) => id === value));
const name = ({ model, effort } = {}) => model ? `${model}${effort ? ' / ' + effort : ''}` : '跟随 Codex';

export function createModelPicker(load, changed, choose) {
  let menu;
  return {
    get menu() { return menu; },
    async open(current) {
      const loading = menu = { loading: true };
      changed();
      try {
        const { models, settings } = await load();
        if (menu !== loading) return;
        const list = models.filter(({ model, hidden }) => model && !hidden);
        if (!list.length) throw new Error('Codex 没有返回可选模型。');
        const options = list.map((option) => ({ id: option.model, detail: option.displayName, option }));
        menu = { current: current?.model ? current : settings, options, index: position(options, current?.model ?? settings?.model) };
      } catch (error) {
        if (menu === loading) menu = { error: error.message };
      }
      changed();
    },
    key(name) {
      if (!menu) return false;
      if (name === 'escape') {
        menu = menu.back;
      } else if (menu.options) {
        if (name === 'up') menu.index = Math.max(0, menu.index - 1);
        if (name === 'down') menu.index = Math.min(menu.options.length - 1, menu.index + 1);
        if (name === 'enter' || name === 'return') {
          const entry = menu.options[menu.index];
          if (menu.model) {
            choose({ model: menu.model, effort: entry.id });
            menu = undefined;
          } else {
            const { model, supportedReasoningEfforts, defaultReasoningEffort } = entry.option;
            const options = (supportedReasoningEfforts ?? []).map(({ reasoningEffort }) => ({ id: reasoningEffort,
              detail: reasoningEffort === defaultReasoningEffort ? '模型默认' : '' }));
            if (options.length) menu = { model, options, index: position(options, menu.current?.model === model
              ? menu.current.effort ?? defaultReasoningEffort : defaultReasoningEffort), back: menu };
            else {
              choose({ model, effort: defaultReasoningEffort });
              menu = undefined;
            }
          }
        }
      }
      changed();
      return true;
    },
  };
}

export function modelPanel(menu, width, room) {
  const text = (value, color = p.muted) => clip(ink(clean(value).replace(/\n/g, ' '), color), width);
  const title = menu.model ? `推理强度   ·   ${menu.model}` : `选择模型   ·   当前 ${name(menu.current)}`;
  if (!menu.options) return [text(menu.loading ? '正在读取 Codex 模型目录…' : menu.error,
    menu.error ? p.amber : p.muted)];
  const count = Math.max(1, room - 3);
  const start = Math.min(Math.max(0, menu.index - Math.floor(count / 2)), Math.max(0, menu.options.length - count));
  const list = menu.options.slice(start, start + count).map(({ id, detail }, i) => {
    const focused = start + i === menu.index;
    return text(`${focused ? '❯' : ' '}  ${id}` + (detail && id.toLowerCase() !== detail.toLowerCase() ? `   ${detail}` : ''),
      focused ? p.white : p.muted);
  });
  return room < 3 ? list : [text(title, p.primary), '', ...list];
}
