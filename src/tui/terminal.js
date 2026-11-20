import { terminalFrame } from './frame.js';
import { moveCaret } from './editor.js';
import { listenToTerminalInput, mouseOff, mouseOn } from './input.js';
import { canvas, clean, segments } from './layout.js';
import { activityMs, breathMs } from './theme.js';
export { terminalFrame } from './frame.js';

export async function driveTerminal(lobby, { input = process.stdin, output = process.stdout } = {}) {
  const wait = Promise.withResolvers();
  const originalRaw = Boolean(input.isRaw);
  let buffer = [];
  let caret = 0;
  let scroll = 0;
  let horizontal = 0;
  let paste = false;
  let pasteCR = false;
  let showingApproval = false;
  let reviewOther = false;
  let showingModule;
  let closed = false;
  let pending;
  let animation;
  let cadence;
  let previous;
  let preserveTop = false;

  function paint() {
    if (closed) return;
    const view = lobby.snapshot();
    if (view.stopped) return wait.resolve();
    if (view.approval !== showingApproval) {
      showingApproval = view.approval;
      reviewOther = false;
      buffer = [];
      caret = 0;
      scroll = showingApproval ? Infinity : 0;
      horizontal = 0;
      preserveTop = false;
    }
    if (view.module !== showingModule) {
      showingModule = view.module;
      scroll = view.home ? Infinity : 0;
      horizontal = 0;
      preserveTop = false;
    }
    const rows = Math.max(2, output.rows || 24);
    const columns = output.columns || 80;
    const sameSize = previous?.columns === columns && previous?.rows === rows;
    const frame = terminalFrame({ ...view, reviewOther }, buffer, caret, scroll, columns, rows,
      { horizontal, previousLength: sameSize && preserveTop && !previous.overlay ? previous.length : undefined });
    const interval = view.waiting ? activityMs : frame.animatedHero ? breathMs : undefined;
    if (interval !== cadence) {
      clearInterval(animation);
      cadence = interval;
      animation = interval && setInterval(redraw, interval);
    }
    if (!view.modelMenu) scroll = frame.offset;
    preserveTop = true;
    const changes = frame.lines.map((line, i) => sameSize && previous.lines[i] === line ? '' :
      `\x1b[${i + 1};1H${line}\x1b[0m\x1b[K`).join('');
    const cursor = `\x1b[${frame.cursorRow};${frame.cursor}H` + (view.modelMenu ? '\x1b[?25l' : '\x1b[?25h');
    if (changes) output.write('\x1b[?25l' + changes + cursor);
    else if (cursor !== previous?.cursor) output.write(cursor);
    previous = { ...frame, columns, rows, cursor, overlay: Boolean(view.modelMenu) };
  }

  function redraw() {
    if (closed || pending) return;
    pending = setImmediate(() => {
      pending = undefined;
      paint();
    });
  }

  function insert(text) {
    const value = segments(clean(text));
    buffer.splice(caret, 0, ...value);
    caret += value.length;
  }

  function scrollBy(lines) {
    scroll = Math.max(0, scroll + lines);
    preserveTop = false;
    redraw();
  }

  function keypress(text, key = {}) {
    const name = key.name;
    if (name === 'paste-start' || name === 'paste-end') {
      paste = name === 'paste-start';
      pasteCR = false;
      return;
    }
    if (key.ctrl && (name === 'c' || name === 'd')) return wait.resolve();
    const view = lobby.snapshot();
    if (view.modelMenu) {
      if (!paste) lobby.modelKey?.(name);
      return;
    }
    if (name === 'escape' && view.waiting && !paste) return lobby.interrupt?.();
    if (name === 'escape' && reviewOther && !paste) {
      reviewOther = false;
      buffer = [];
      caret = 0;
      return redraw();
    }
    if (name === 'escape' && view.attachment && !view.approval && !paste) return lobby.removeAttachment?.();
    const enter = name === 'return' || name === 'enter';
    if (!enter) pasteCR = false;
    if (name === 'pageup' || name === 'pagedown') {
      const step = Math.max(1, (previous?.room ?? 1) - 1);
      return scrollBy(name === 'pageup' ? step : -step);
    } else if (key.shift && (name === 'left' || name === 'right') && !view.home) {
      horizontal = Math.max(0, horizontal + (name === 'right' ? 16 : -16));
    } else if (view.approval && !reviewOther) {
      if (showingApproval && !view.busy && !paste && !key.ctrl && !key.meta) {
        if (text === 'y' || text === 'n') void lobby.submit(text)?.then(redraw);
        if (text === 'o') reviewOther = true;
      }
    } else if (paste && enter) {
      if (!pasteCR || key.sequence !== '\n') insert('\n');
      pasteCR = key.sequence === '\r';
    } else if ((enter && (key.shift || key.sequence === '\n')) || (key.ctrl && (name === 'o' || name === 'j')) ||
      key.sequence === '\x1b[13;2u') insert('\n');
    else if (enter) {
      if (view.busy) return;
      const message = buffer.join('');
      if (reviewOther && !message.trim()) return;
      const turn = lobby.submit(reviewOther ? 'other ' + message : message);
      if (turn) {
        reviewOther = false;
        buffer = [];
        caret = 0;
        if (!lobby.snapshot().modelMenu) {
          scroll = 0;
          horizontal = 0;
          preserveTop = false;
        }
        void turn.then(redraw);
      }
    } else if (name === 'left') caret = Math.max(0, caret - 1);
    else if (name === 'right') caret = Math.min(buffer.length, caret + 1);
    else if (['up', 'down', 'home', 'end'].includes(name)) {
      caret = moveCaret(buffer, caret, canvas(output.columns || 80).width, name);
    }
    else if (name === 'backspace' && caret) buffer.splice(--caret, 1);
    else if (name === 'delete') buffer.splice(caret, 1);
    else if (text && !key.ctrl && !key.meta && !text.startsWith('\x1b')) insert(text);
    redraw();
  }

  const stopListening = lobby.listen(redraw);
  input.on('keypress', keypress);
  input.once('end', wait.resolve);
  output.on('resize', redraw);
  process.once('SIGINT', wait.resolve);
  process.once('SIGTERM', wait.resolve);
  let stopInput;
  try {
    input.setRawMode(true);
    stopInput = listenToTerminalInput(input, (direction) => { if (!paste) scrollBy(direction * 3); });
    input.resume();
    output.write('\x1b[?1049h\x1b[?2004h' + mouseOn + '\x1b[2J');
    paint();
    await wait.promise;
  } finally {
    closed = true;
    clearInterval(animation);
    if (pending) clearImmediate(pending);
    stopListening();
    stopInput?.();
    process.off('SIGINT', wait.resolve);
    process.off('SIGTERM', wait.resolve);
    output.off('resize', redraw);
    input.off('keypress', keypress);
    input.off('end', wait.resolve);
    try {
      output.write(mouseOff + '\x1b[?2004l\x1b[?1049l\x1b[?25h');
    } finally {
      input.setRawMode(originalRaw);
      input.pause();
      await lobby.shutdown();
    }
  }
}
