// Per mount, not an extension of the journal. The adapter passes only ORDO text
// parts and image descriptions; never retain transport configuration or bytes.
const textLimit = 128 * 1024, eventLimit = 48;
function bounded(text, limit) {
  if (text.length <= limit) return { text };
  return { text: Buffer.from(text.slice(0, limit)).toString(), truncated:true, totalChars:text.length };
}

export function createTurnInputs() {
  const rows = new Map();
  return {
    start(turnId) {
      const row = { turnId, events:[] };
      let left = textLimit;
      rows.set(turnId,row);
      if (rows.size > 30) rows.delete(rows.keys().next().value);
      return (part) => {
        if (typeof part.text !== 'string') return;
        if (part.kind === 'context') {
          row.provider = part.provider;
          row.context = { state:part.state, ...bounded(part.text,textLimit) };
          row.tools = part.tools;
          return;
        }
        if (row.events.length >= eventLimit || !left) { row.omitted = (row.omitted ?? 0) + 1; return; }
        const body = bounded(part.text,left);
        row.events.push({ kind:part.kind, label:part.label, ...body });
        left -= body.text.length;
      };
    },
    read(id) {
      const row = rows.get(id);
      return row?.context && row.events.length ? row : null;
    },
    forget(id) { rows.delete(id); },
    clear() {rows.clear();},
  };
}
