import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

const prefix = '\x1b[<';
const report = /^\x1b\[<(\d{1,5});(\d{1,5});(\d{1,5})([Mm])/u;
const partialReport = /^\x1b\[<(?:\d{1,5};){0,2}\d{0,5}$/u;
const pasteStart = '\x1b[200~';
const pasteEnd = '\x1b[201~';
export const mouseOn = '\x1b[?1002h\x1b[?1006h';
export const mouseOff = '\x1b[?1006l\x1b[?1002l';

// SGR reports can share a read with keyboard input or be split across reads.
// Strip them before readline so mouse coordinates never reach the editor.
export function listenToTerminalInput(input, onKeypress, onWheel, onPaste, onPointer) {
  const keys = new PassThrough();
  emitKeypressEvents(keys);
  // The Web pairing prompt may already have attached a readline decoder to stdin.
  // Consume only our filtered stream so each key reaches the editor exactly once.
  keys.on('keypress', onKeypress);
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let pasted;
  let timer;

  function receive(chunk) {
    clearTimeout(timer);
    pending += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    while (pending) {
      if (pasted !== undefined) {
        const end = pending.indexOf(pasteEnd);
        if (end < 0) {
          // Retain only a possible split end marker, not the entire accumulated block.
          const hold = suffix(pending, [pasteEnd]);
          pasted += pending.slice(0, pending.length - hold);
          pending = pending.slice(pending.length - hold);
          break;
        }
        const text = pasted + pending.slice(0, end);
        pasted = undefined;
        pending = pending.slice(end + pasteEnd.length);
        onPaste?.(text);
        continue;
      }
      const starts = [pending.indexOf(prefix), pending.indexOf(pasteStart)].filter((i) => i >= 0);
      if (!starts.length) {
        const hold = suffix(pending, [prefix, pasteStart]);
        keys.write(pending.slice(0, pending.length - hold));
        pending = pending.slice(pending.length - hold);
        if (hold) timer = setTimeout(() => { keys.write(pending); pending = ''; }, 40);
        break;
      }
      const start = Math.min(...starts);
      if (start) keys.write(pending.slice(0, start));
      pending = pending.slice(start);
      if (pending.startsWith(pasteStart)) {
        pasted = '';
        pending = pending.slice(pasteStart.length);
        continue;
      }
      const match = report.exec(pending);
      if (match) {
        pending = pending.slice(match[0].length);
        const code = Number(match[1]) & ~28; // Shift/Alt/Ctrl modifier bits
        const down = match[4] === 'M';
        if (down && (code === 64 || code === 65)) onWheel(code === 64 ? 1 : -1);
        else if ([0, 2, 32].includes(code) || code === 3 && !down) onPointer?.({
          row: Number(match[3]) - 1, column: Number(match[2]) - 1,
          type: code === 32 ? 'move' : down ? 'press' : 'release', right: code === 2,
        });
      } else if (partialReport.test(pending)) break;
      else pending = pending.slice(prefix.length);
    }
  }

  input.on('data', receive);
  return () => {
    clearTimeout(timer);
    input.off('data', receive);
    keys.destroy();
  };
}

function suffix(text, markers) {
  for (let n = Math.min(5, text.length); n > 0; n--) {
    if (markers.some((marker) => marker.startsWith(text.slice(-n)))) return n;
  }
  return 0;
}
