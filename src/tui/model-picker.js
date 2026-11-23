import { randomInt } from 'node:crypto';
import { clean, clip } from './layout.js';
import { ink, palette as p } from './theme.js';

const position = (items, value) => Math.max(0, items.findIndex(({ id }) => id === value));
const name = ({ model, effort } = {}) => model ? `${model}${effort ? ' / ' + effort : ''}` : '跟随 Codex';

export function createModelPicker(load, changed, choose) {
  let menu, models, loading, scope = 0, revision = randomInt(2 ** 40);
  const outdated = () => Object.assign(new Error('模型选择已变化，请重新打开模型列表。'), { code: 'MODEL_CHANGED' });
  async function catalog(current) {
    const mount = scope, request = loading ??= load();
    let result;
    try {
      result = await request;
      if (scope !== mount) throw outdated();
    } finally { if (loading === request) loading = undefined; }
    const list = result.models.filter(({ model, hidden }) => model && !hidden).map((item) => ({
      id: item.model, label: item.displayName || item.model,
      efforts: [...new Set((item.supportedReasoningEfforts ?? []).map(e => e.reasoningEffort).filter(Boolean))],
      defaultEffort: item.defaultReasoningEffort ?? null,
    }));
    if (!list.length) throw new Error('Codex 没有返回可选模型。');
    if (JSON.stringify(list) !== JSON.stringify(models)) revision++;
    models = list;
    return { models, current: current?.model ? current : result.settings, revision };
  }
  function select(id, effort, expected) {
    if (!models || expected !== revision) throw outdated();
    const item = models.find(m => m.id === id);
    if (!item || (item.efforts.length ? !item.efforts.includes(effort) : effort != null))
      throw Object.assign(new Error('请选择目录中该模型支持的推理强度。'), { code: 'INVALID_MODEL' });
    choose({ model: id, effort: effort ?? item.defaultEffort ?? undefined });
    revision++;
  }
  return {
    get menu() { return menu; },
    catalog,
    invalidate() { loading = models = menu = undefined; scope++; revision++; },
    select(id, effort, expected) { select(id, effort, expected); changed(); },
    async open(current) {
      const opened = menu = { loading: true };
      changed();
      try {
        const catalogView = await catalog(current);
        if (menu !== opened) return;
        const options = catalogView.models.map(option => ({ id: option.id, detail: option.label, option }));
        menu = { current: catalogView.current, options, revision: catalogView.revision,
          index: position(options, catalogView.current?.model) };
      } catch (error) {
        if (menu === opened) menu = { error: error.message };
      }
      changed();
    },
    key(keyName) {
      if (!menu) return false;
      if (keyName === 'escape') {
        menu = menu.back;
      } else if (menu.options) {
        if (keyName === 'up') menu.index = Math.max(0, menu.index - 1);
        if (keyName === 'down') menu.index = Math.min(menu.options.length - 1, menu.index + 1);
        if (keyName === 'enter' || keyName === 'return') {
          const entry = menu.options[menu.index];
          if (menu.model) {
            select(menu.model, entry.id, menu.back.revision);
            menu = undefined;
          } else {
            const { id: model, efforts, defaultEffort } = entry.option;
            const options = efforts.map(id => ({
              id, detail: id === defaultEffort ? '模型默认' : '',
            }));
            if (options.length) {
              menu = {
                model,
                options,
                index: position(options, menu.current?.model === model
                  ? menu.current.effort ?? defaultEffort : defaultEffort),
                back: menu,
              };
            } else {
              select(model, null, menu.revision);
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
  const line = (value, color = p.graphite) => clip(ink(clean(value).replace(/\n/g, ' '), color), width);
  const title = menu.model ? `推理强度  ·  ${menu.model}` : `选择模型  ·  当前 ${name(menu.current)}`;
  if (!menu.options) {
    return [line(menu.loading ? '正在读取 Codex 模型目录…' : menu.error, menu.error ? p.amber : p.graphite)];
  }
  const count = Math.max(1, room - 3);
  const start = Math.min(Math.max(0, menu.index - Math.floor(count / 2)), Math.max(0, menu.options.length - count));
  const list = menu.options.slice(start, start + count).map(({ id, detail }, i) => {
    const focused = start + i === menu.index;
    const pointer = focused ? ink('›', p.brass, { bold: true }) : ' ';
    const label = ink(clean(id).replace(/\n/g, ' '), focused ? p.bone : p.graphite, { bold: focused });
    const extra = detail && id.toLowerCase() !== detail.toLowerCase()
      ? ink('   ' + clean(detail).replace(/\n/g, ' '), p.dim)
      : '';
    return clip(`${pointer}  ${label}${extra}`, width);
  });
  return room < 3 ? list : [clip(ink(title, p.bone, { bold: true }), width), '', ...list];
}
