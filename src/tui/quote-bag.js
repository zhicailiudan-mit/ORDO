const sources = ['local', 'global'];
const delay = 2000;
const dwell = 10_000;

function shuffled(values, random) {
  const items = [...values];
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function quotas(local, global) {
  if (!local || !global) return { local, global };
  if (local * 3 <= global * 7) return { local, global: Math.max(1, Math.round(local * 3 / 7)) };
  return { local: Math.max(1, Math.round(global * 7 / 3)), global };
}

export function createQuoteBag(random = Math.random) {
  let decks = {};
  let round = [];
  let shown = new Map();
  let last;

  function planRound() {
    const sizes = quotas(decks.local.entries.size, decks.global.entries.size);
    const next = [];
    for (const source of sources) {
      const { entries, order } = decks[source];
      const pending = new Set(order);
      order.push(...shuffled([...entries.keys()].filter((key) => !shown.has(key) && !pending.has(key)), random));
      const available = order.filter((key) => !shown.has(key));
      const used = [...shown.values()].filter((s) => s === source).length;
      next.push(...available.slice(0, Math.max(0, sizes[source] - used)).map((key) => ({ source, key })));
    }
    round = shuffled(next, random);
    // The round may restart with the same item only when there is no alternative.
    if (round.length > 1 && round[0].key === last) [round[0], round[1]] = [round[1], round[0]];
  }

  return {
    update({ local = [], global = [] } = {}) {
      const localItems = new Map(local.map((item) => [item.key, item]));
      const sharedItems = new Map(global.filter(({ key }) => !localItems.has(key)).map((item) => [item.key, item]));
      const incoming = { local: localItems, global: sharedItems };
      let changed = false;
      for (const source of sources) {
        const old = decks[source];
        const entries = incoming[source];
        changed ||= old?.entries.size !== entries.size || [...entries].some(([key, item]) => {
          const before = old.entries.get(key);
          return item.text !== before?.text || item.attribution !== before?.attribution;
        });
        const added = old ? [...entries.keys()].filter((key) => !old.entries.has(key) && !shown.has(key)) : [];
        decks[source] = { entries, order: [...shuffled(added, random), ...(old?.order ?? []).filter((key) => entries.has(key))] };
      }
      if (changed) planRound();
    },
    next() {
      if (!decks.local?.entries.size && !decks.global?.entries.size) return;
      if (!round.length) {
        shown = new Map();
        planRound();
      }
      const { key, source } = round.shift();
      const deck = decks[source];
      deck.order.splice(deck.order.indexOf(key), 1);
      shown.set(key, source);
      last = key;
      return deck.entries.get(key);
    },
    get size() { return (decks.local?.entries.size ?? 0) + (decks.global?.entries.size ?? 0); },
  };
}

export function createQuoteRotation(random = Math.random) {
  let bag = createQuoteBag(random);
  let scope, pools, start, slot, item;
  return (view, now) => {
    const nextScope = view.home ? null : view.module;
    if (scope !== nextScope) {
      scope = nextScope;
      bag = createQuoteBag(random);
      pools = start = undefined;
    }
    if (pools !== view.quotes) {
      pools = view.quotes;
      bag.update(pools);
    }
    const at = view.waiting && !view.waiting.cancelled ? view.waiting.at : undefined;
    if (at !== start) {
      start = at;
      slot = item = undefined;
    }
    if (start === undefined || !bag.size) return {};
    const elapsed = now - start - delay;
    if (elapsed < 0) return { nextAt: start + delay };
    const index = Math.floor(elapsed / dwell);
    if (index !== slot || !item) {
      item = bag.next();
      slot = index;
    }
    return { item, nextAt: start + delay + (index + 1) * dwell };
  };
}
