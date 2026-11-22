import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheDirectory } from '../adapters/windows-clipboard.js';
import { locked } from './file-lock.js';

const sources = ['local', 'global'];
const list = (value) => Array.isArray(value) ? value : [];

function shuffle(keys, random) {
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  return keys;
}

function quotas(local, global) {
  if (!local || !global) return { local, global };
  return local * 3 <= global * 7
    ? { local, global: Math.max(1, Math.round(local * 3 / 7)) }
    : { local: Math.max(1, Math.round(global * 7 / 3)), global };
}

// Keep each source's actual cycle independent of the 70:30 mixing round.
// An edited library retains its unused cards; a new quote joins at the front.
function restore(items, previous, random) {
  const order = [...new Set(list(previous?.order))];
  const known = new Set(order);
  const cut = Number.isInteger(previous?.cut) ? Math.max(0, previous.cut) : 0;
  const used = order.slice(0, cut).filter((key) => items.has(key));
  const remaining = [...shuffle([...items.keys()].filter((key) => !known.has(key)), random),
    ...order.slice(cut).filter((key) => items.has(key))];
  return remaining.length ? { order: [...used, ...remaining], cut: used.length }
    : { order: shuffle([...items.keys()], random), cut: 0 };
}

export function drawQuote({ local = [], global = [] }, previous = {}, random = Math.random) {
  const items = { local: new Map(local.map(q => [q.key, q])) };
  items.global = new Map(global.filter(q => !items.local.has(q.key)).map(q => [q.key, q]));
  if (!items.local.size && !items.global.size) return;
  const sizes = quotas(items.local.size, items.global.size);
  const state = Object.fromEntries(sources.map(s => [s, restore(items[s], previous?.[s], random)]));
  let round = list(previous?.round).filter(k => sources.some(s => items[s].has(k)));
  function choices() {
    const seen = new Set(round);
    return sources.flatMap(source => {
      const { order, cut } = state[source];
      const left = sizes[source] - round.filter(k => items[source].has(k)).length;
      if (left <= 0) return [];
      // At cycle boundaries don't show the last quote twice if another is available.
      let at = order.findIndex((k, i) => i >= cut && !seen.has(k) && k !== previous?.last);
      if (at < 0) at = order.findIndex((k, i) => i >= cut && !seen.has(k));
      return at >= 0 ? [{ source, at, left, repeat: order[at] === previous?.last }] : [];
    });
  }
  let options = choices();
  if (!options.length) { round = []; options = choices(); }
  if (options.some(x => !x.repeat)) options = options.filter(x => !x.repeat);
  const total = options.reduce((n,x) => n + x.left, 0);
  let pick = random() * total;
  const { source, at } = options.find(x => (pick -= x.left) < 0);
  const deck = state[source];
  const key = deck.order[at];
  [deck.order[at], deck.order[deck.cut]] = [deck.order[deck.cut], key];
  deck.cut++;
  return { item: items[source].get(key), state: {...state, round: [...round, key], last: key} };
}

async function saved(path) {
  try {
    if (!(await lstat(path)).isFile()) throw Error('语录缓存不是普通文件。');
    const data = JSON.parse(await readFile(path, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

export function createQuoteDraw(workspace, random = Math.random) {
  const memory = new Map();
  let cacheAvailable = true;
  return async (scope, pools, publish) => {
    const id = scope == null ? 'lobby' : 'module:' + scope;
    let displayed = false;
    function deal(previous) {
      const next = drawQuote(pools, previous, random);
      if (!next || !publish(next.item)) return;
      displayed = true;
      memory.set(id, next.state);
      return next.state;
    }
    if (!cacheAvailable) { deal(memory.get(id)); return; }
    try {
      await locked(workspace, 'quotes', async () => {
        const dir = await cacheDirectory(workspace, true);
        const path = join(dir, 'ordo-quote-decks.json');
        const book = await saved(path);
        const state = deal(book[id] ?? memory.get(id));
        if (!state) return;
        book[id] = state;
        // One writer: a prior interrupted stage is disposable, never follow it.
        const stage = path + '.new';
        await rm(stage, { force: true });
        await writeFile(stage, JSON.stringify(book), { flag: 'wx', mode: 0o600 });
        await rename(stage, path);
      }, true);
    } catch (error) {
      if (error.code === 'ORDO_BUSY') return; // A different presenter still owns this draw.
      // A read-only workspace can still display quotes during this run.
      cacheAvailable = false;
      if (!displayed) deal(memory.get(id));
    }
  };
}
