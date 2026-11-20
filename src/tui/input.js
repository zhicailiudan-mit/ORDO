import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

const prefix = '\x1b[<';
const report = /^\x1b\[<(\d{1,5});\d{1,5};\d{1,5}([Mm])/u;
const partialReport = /^\x1b\[<(?:\d{1,5};){0,2}\d{0,5}$/u;
export const mouseOn = '\x1b[?1000h\x1b[?1006h';
export const mouseOff = '\x1b[?1006l\x1b[?1000l';

// SGR reports can share a read with keyboard input or be split across reads.
// Strip them before readline so mouse coordinates never reach the editor.
export function listenToTerminalInput(input, onWheel) {
  const keys = new PassThrough();
  emitKeypressEvents(keys);
  keys.on('keypress', (...args) => input.emit('keypress', ...args));
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let timer;

  function receive(chunk) {
    clearTimeout(timer);
    pending += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    while (pending) {
      const start = pending.indexOf(prefix);
      if (start < 0) {
        const hold = pending.endsWith('\x1b[') ? 2 : pending.endsWith('\x1b') ? 1 : 0;
        keys.write(pending.slice(0, pending.length - hold));
        pending = pending.slice(pending.length - hold);
        if (hold) timer = setTimeout(() => { keys.write(pending); pending = ''; }, 40);
        break;
      }
      if (start) keys.write(pending.slice(0, start));
      pending = pending.slice(start);
      const match = report.exec(pending);
      if (match) {
        pending = pending.slice(match[0].length);
        const button = Number(match[1]) & ~28; // Shift/Alt/Ctrl modifier bits
        if (match[2] === 'M' && (button === 64 || button === 65)) onWheel(button === 64 ? 1 : -1);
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
