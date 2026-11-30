import { terminalFrame } from './frame.js';
import { moveCaret } from './editor.js';
import { listenToTerminalInput, mouseOff, mouseOn } from './input.js';
import { clipboardUnits, pastedUnits, serializeDraft } from './attachments.js';
import { canvas, clean, segments } from './layout.js';
import { activityMs, breathMs } from './theme.js';
import { createPointer } from './pointer.js';
import { terminalLinks } from './reference-links.js';
export { terminalFrame } from './frame.js';

const holdsRow = (range, row) => range && row >= range.from && row < range.from + range.count;

export async function driveTerminal(lobby, { input = process.stdin, output = process.stdout, firstQuestion, clipboard, copyText, replayable = false, scrollKeys = false, resident } = {}) {
  const wait = Promise.withResolvers();
  const originalRaw = Boolean(input.isRaw);
  let buffer = [];
  let caret = 0;
  let scroll = 0;
  let horizontal = 0;
  let numbers = {};
  let inputNotice = '';
  let clipboardQueue = Promise.resolve();
  let clipboardPending = 0;
  let draftVersion = 0;
  let showingApproval = false;
  let reviewOther = false;
  let showingModule;
  let showingBrief = 0;
  let closed = false;
  let pending;
  let animation;
  let cadence;
  let pointerTimer, pointerNotice = '';
  let previous;
  let replayBytes = 0;
  let preserveTop = false;
  const pointer = createPointer();

  function paint() {
    if (closed) return;
    const view = lobby.snapshot();
    if (view.stopped) return wait.resolve();
    if (view.approval !== showingApproval) {
      showingApproval = view.approval;
      reviewOther = false;
      clearDraft();
      scroll = showingApproval ? Infinity : 0;
      horizontal = 0;
      preserveTop = false;
    }
    if (view.module !== showingModule) {
      showingModule = view.module;
      scroll = view.home || view.quickStart ? Infinity : 0;
      horizontal = 0;
      preserveTop = false;
    }
    if (view.archiveReceipt && !previous?.archiveReceipt) {
      scroll = Infinity;
      preserveTop = false;
    }
    const rows = Math.max(2, output.rows || 24);
    const columns = output.columns || 80;
    const sameSize = previous?.columns === columns && previous?.rows === rows;
    if (!sameSize && view.home) {
      scroll = Infinity;
      preserveTop = false;
    }
    const now = performance.now();
    const frame = terminalFrame({ ...view, reviewOther, inputNotice: inputNotice || pointerNotice,
      scrollKeys: scrollKeys && !buffer.length }, buffer, caret, scroll, columns, rows,
      { now, quote: view.waitingQuote, horizontal, jumpBrief: Boolean(view.briefVersion && view.briefVersion !== showingBrief),
        previousLength: sameSize && preserveTop && !previous.overlay ? previous.length : undefined });
    showingBrief = view.briefVersion ?? 0;
    const interval = view.waiting || (view.exam && !view.approval && !view.modelMenu) ? activityMs
      : frame.animatedHero ? breathMs
        : view.cockpit && !view.modelMenu && !view.approval ? 60_000 : undefined;
    if (interval !== cadence) {
      clearInterval(animation);
      cadence = interval;
      animation = interval && setInterval(redraw, interval);
    }
    if (!view.modelMenu) scroll = frame.offset;
    preserveTop = true;
    const pickFrame = { ...frame, rows, columns, module: view.module };
    const lines = pointer.update(pickFrame).map((line) => terminalLinks(line, !view.exam && !view.approval));
    // Alma replays a bounded tail of PTY bytes, which can omit the initial alternate
    // screen switch. DECSM 1047 reasserts that buffer without saving the cursor again.
    const checkpoint = replayable && (!sameSize || replayBytes >= 16 * 1024);
    const reset = !sameSize || checkpoint;
    const changes = lines.map((line, i) => {
      const departed = holdsRow(previous?.waitRows, i) && !holdsRow(frame.waitRows, i);
      return !reset && !departed && previous.lines[i] === line ? '' : `\x1b[${i + 1};1H${line}\x1b[0m\x1b[K`;
    }).join('');
    const cursor = `\x1b[${frame.cursorRow};${frame.cursor}H` + (view.modelMenu ? '\x1b[?25l' : '\x1b[?25h');
    if (changes) {
      const modes = checkpoint ? '\x1b[?1047h\x1b[?2004h' + mouseOn : '';
      const clear = reset ? '\x1b[2J' : '';
      output.write('\x1b[?2026h\x1b[?25l' + modes + clear + changes + cursor + '\x1b[?2026l');
      if (replayable) replayBytes = checkpoint ? 0 : replayBytes + Buffer.byteLength(changes);
    } else if (cursor !== previous?.cursor) output.write(cursor);
    previous = { ...frame, lines, pickFrame, columns, rows, cursor, archiveReceipt: view.archiveReceipt, overlay: Boolean(view.modelMenu) };
  }

  function redraw() {
    if (closed || pending) return;
    pending = setImmediate(() => {
      pending = undefined;
      paint();
    });
  }

  function clearDraft() {
    draftVersion++;
    buffer = [];
    caret = 0;
    numbers = {};
    inputNotice = '';
  }

  function insert(value) {
    buffer.splice(caret, 0, ...value);
    caret += value.length;
  }

  const nextNumber = (type) => (numbers[type] = (numbers[type] ?? 0) + 1);
  const openArgument = () => buffer.every((unit) => typeof unit === 'string') && /^\s*\/open[ \t]+/u.test(buffer.join(''));
  const allowsPaste = () => {
    const view = lobby.snapshot();
    return !view.modelMenu && (!view.approval || reviewOther);
  };
  function pasteText(raw) {
    if (!allowsPaste()) return;
    inputNotice = '';
    insert(pastedUnits(raw, nextNumber, { files: !reviewOther && !openArgument() }));
    redraw();
  }

  function pasteClipboard() {
    if (!allowsPaste()) return;
    if (!clipboard) { inputNotice = '系统剪贴板不可用，可直接拖入文件。'; return redraw(); }
    const version = draftVersion;
    clipboardPending++;
    inputNotice = '正在读取剪贴板…';
    clipboardQueue = clipboardQueue.then(async () => {
      if (closed || version !== draftVersion) return;
      const payload = await clipboard();
      if (closed || version !== draftVersion || !allowsPaste()) return;
      const value = openArgument() && payload.type === 'files' && payload.paths.length === 1
        ? segments('"' + payload.paths[0] + '"')
        : clipboardUnits(payload, nextNumber, { files: !reviewOther && !openArgument() });
      insert(value);
      inputNotice = value.length ? '' : '剪贴板没有可插入的内容。';
    }).catch((error) => {
      if (!closed && version === draftVersion) inputNotice = error.message;
    }).finally(() => {
      clipboardPending--;
      redraw();
    });
    redraw();
  }

  function scrollBy(lines) {
    pointer.cancel();
    scroll = Math.max(0, scroll + lines);
    preserveTop = false;
    redraw();
  }

  function showPointerNotice(text) {
    if (closed) return;
    clearTimeout(pointerTimer);
    pointerNotice = text;
    pointerTimer = setTimeout(() => { pointerNotice = ''; redraw(); }, 2200);
    redraw();
  }

  function mouse(event) {
    const view = lobby.snapshot();
    const action = pointer.event(event, previous?.pickFrame, !view.exam && !view.approval && !view.modelMenu);
    redraw();
    if (!action) return;
    if (action.type === 'module') {
      if (!view.home || view.busy) return;
      if (buffer.length) return showPointerNotice('输入框还有草稿；清空后可点击切换。');
      return afterSubmit(lobby.submit(`/use ${action.value}`));
    }
    if (action.type === 'copy') {
      const write = copyText ?? ((text) => {
        output.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
      });
      clipboardQueue = clipboardQueue.then(async () => {
        if (closed) return;
        await write(action.value);
        showPointerNotice('已复制');
      }).catch((error) => showPointerNotice(error.message));
    } else if (lobby.openReference) {
      void lobby.openReference(action.value).then((message) => { if (message) showPointerNotice(message); },
        (error) => showPointerNotice(error.message));
    }
  }

  function afterSubmit(turn) {
    if (!turn) return;
    reviewOther = false;
    clearDraft();
    const view = lobby.snapshot();
    if (!view.modelMenu) {
      scroll = 0;
      horizontal = 0;
      preserveTop = false;
    }
    void turn.then(redraw);
  }

  function keypress(text, key = {}) {
    pointer.cancel();
    const name = key.name;
    if (resident && key.sequence === '\x1c') return wait.resolve();
    if (key.ctrl && (name === 'c' || name === 'd')) return resident ? showPointerNotice(resident.leaveHint) : wait.resolve();
    const view = lobby.snapshot();
    if (view.modelMenu) {
      lobby.modelKey?.(name);
      return;
    }
    if (name === 'escape' && view.waiting) return lobby.interrupt?.();
    if (name === 'escape' && reviewOther) {
      reviewOther = false;
      clearDraft();
      return redraw();
    }
    const enter = name === 'return' || name === 'enter';
    const arrowPage = scrollKeys && !buffer.length && !key.ctrl && !key.meta && !key.shift &&
      (name === 'up' || name === 'down');
    if (name === 'pageup' || name === 'pagedown' || arrowPage) {
      const step = Math.max(1, (previous?.room ?? 1) - 1);
      return scrollBy(name === 'pageup' || name === 'up' ? step : -step);
    } else if (key.shift && (name === 'left' || name === 'right') && !view.home) {
      horizontal = Math.max(0, horizontal + (name === 'right' ? 16 : -16));
    } else if (view.approval && !reviewOther) {
      if (showingApproval && !view.busy && !key.ctrl && !key.meta) {
        if (text === 'y' || text === 'n') void lobby.submit(text)?.then(redraw);
        if (text === 'o' && !['exam', 'grant'].includes(view.approvalKind)) reviewOther = true;
      }
    } else if (key.sequence === '\x16' || key.sequence === '\x1bv' || name === 'v' && (key.ctrl || key.meta)) {
      return pasteClipboard();
    } else if (view.quickStart && !view.busy && !clipboardPending && !buffer.length &&
      !key.ctrl && !key.meta && !key.shift && (text === '1' || text === '2')) {
      afterSubmit(lobby.quickKey?.(text));
    } else if ((enter && (key.shift || key.sequence === '\n')) || (key.ctrl && (name === 'o' || name === 'j')) ||
      key.sequence === '\x1b[13;2u') insert(['\n']);
    else if (enter) {
      if (clipboardPending) return;
      const draft = serializeDraft(buffer);
      const folded = buffer.some((unit) => typeof unit !== 'string');
      if (resident && !folded && draft.text.trim() === '/quit') { clearDraft(); return showPointerNotice(resident.leaveHint); }
      if (!reviewOther && !folded && draft.text.trim() === '/paste') { clearDraft(); return pasteClipboard(); }
      if (view.busy && (reviewOther || folded || draft.text.trim() !== '/brief')) return;
      if (reviewOther && !draft.text.trim()) return;
      const turn = view.quickStart && !buffer.length ? lobby.quickKey?.('enter') : reviewOther
        ? lobby.submit('other ' + draft.text) : lobby.submit(draft.text, folded ? { ...draft, folded } : undefined);
      afterSubmit(turn);
    } else if (name === 'left') caret = Math.max(0, caret - 1);
    else if (name === 'right') caret = Math.min(buffer.length, caret + 1);
    else if (['up', 'down', 'home', 'end'].includes(name)) {
      caret = moveCaret(buffer, caret, canvas(output.columns || 80).width, name);
    }
    else if (name === 'backspace' && caret) buffer.splice(--caret, 1);
    else if (name === 'delete') buffer.splice(caret, 1);
    else if (text && !key.ctrl && !key.meta && !text.startsWith('\x1b')) insert(segments(clean(text)));
    redraw();
  }

  const stopListening = lobby.listen(redraw);
  input.once('end', wait.resolve);
  output.on('resize', redraw);
  process.once('SIGINT', wait.resolve);
  process.once('SIGTERM', wait.resolve);
  let stopInput;
  try {
    if (resident) {
      resident.editing = () => Boolean(buffer.length || clipboardPending || reviewOther);
      resident.signal.addEventListener('abort', wait.resolve, {once:true});
      if (resident.signal.aborted) wait.resolve();
    }
    input.setRawMode(true);
    stopInput = listenToTerminalInput(input, keypress, (direction) => scrollBy(direction * 3), pasteText, mouse);
    input.resume();
    output.write('\x1b[?1049h\x1b[?2004h' + mouseOn);
    paint();
    if (firstQuestion !== undefined) afterSubmit(lobby.sendFirst(firstQuestion));
    await wait.promise;
  } finally {
    resident?.signal.removeEventListener('abort', wait.resolve);
    closed = true;
    clearInterval(animation);
    clearTimeout(pointerTimer);
    if (pending) clearImmediate(pending);
    stopListening();
    stopInput?.();
    process.off('SIGINT', wait.resolve);
    process.off('SIGTERM', wait.resolve);
    output.off('resize', redraw);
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
