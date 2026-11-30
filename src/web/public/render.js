import { drawBrief, drawLearningFocus } from './turn-details.js';
import { drawTurnChange, resolveTurnChange } from './change-record.js';
import { renderMarkdown } from './markdown.js';

export { renderDeskHome } from './desk-home.js';
export { parseHygiene, hasCloseSupport, renderTopbar } from './topbar.js';

const chipPattern = /(\[(?:image|doc|file|paste) #\d+(?: · [^\]]+)?\])/gu;

function buildUserEntry(text, { pending = false, turnId = '', turnLabel = '' } = {}) {
  const h2 = document.createElement('h2');
  h2.className = pending ? 'entry-user turn-question is-pending' : 'entry-user turn-question';
  const raw = String(text ?? '');
  h2.dataset.questionText = raw;
  if (turnId) { h2.dataset.turnId = turnId; h2.dataset.turnLabel = turnLabel; h2.tabIndex = -1; }
  if (turnLabel) {
    const num = document.createElement('span');
    num.className = 'turn-num'; num.textContent = turnLabel; num.setAttribute('aria-hidden', 'true');
    h2.append(num);
  }
  const textSpan = document.createElement('span');
  textSpan.className = 'question-text';
  let last = 0;
  for (const m of raw.matchAll(chipPattern)) {
    if (m.index > last) textSpan.append(document.createTextNode(raw.slice(last, m.index)));
    const chip = document.createElement('span'); chip.className = 'chip-inline'; chip.textContent = m[0];
    textSpan.append(chip); last = m.index + m[0].length;
  }
  if (last < raw.length) textSpan.append(document.createTextNode(raw.slice(last)));
  h2.append(textSpan);
  if (raw.length > 240 || raw.split('\n').length > 5) {
    h2.classList.add('is-long-question');
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'question-expand'; more.textContent = '展开完整提问';
    more.setAttribute('aria-expanded', 'false');
    more.onclick = () => {
      const open = h2.classList.toggle('is-expanded');
      more.setAttribute('aria-expanded', String(open)); more.textContent = open ? '收起提问' : '展开完整提问';
    };
    h2.append(more);
  }
  return h2;
}

function fillAssistantMeta(meta, streaming = false, provider = 'codex', checking = false) {
  meta.className = streaming && checking ? 'entry-meta is-checking' : 'entry-meta';
  meta.textContent = '';
  const name = provider === 'agy' ? 'AGY' : provider === 'claude' ? 'CLAUDE' : 'CODEX';
  if (!streaming) { meta.textContent = name; return; }
  const dot = document.createElement('span'); dot.className = 'pulse-dot'; dot.textContent = '▪';
  meta.append(dot, document.createTextNode(checking ? `${name} · 复盘校准` : `${name} · 生成中`));
}

function buildAssistantEntry(entry, {
  streaming = false, provider = 'codex', checking = false, state = null, turnLabel = '',
  onOpenInput = null, onCopy = null, onSaveNote = null,
} = {}) {
  const wrap = document.createElement('article');
  wrap.className = streaming ? (checking ? 'entry-assistant is-live is-checking' : 'entry-assistant is-live') : 'entry-assistant';
  const body = document.createElement('div'); body.className = 'md-body';
  body.append(renderMarkdown(typeof entry === 'string' ? entry : entry.text));
  wrap.append(body);
  if (!streaming && state) { const change = resolveTurnChange(entry, state); if (change) wrap.append(drawTurnChange(change)); }

  const foot = document.createElement('div'); foot.className = 'turn-foot';
  const meta = document.createElement('span'); fillAssistantMeta(meta, streaming, provider, checking);
  foot.append(meta);
  if (!streaming) {
    const copyBtn = document.createElement('button'); copyBtn.type = 'button'; copyBtn.className = 'turn-foot-btn';
    copyBtn.textContent = '复制'; copyBtn.onclick = () => onCopy?.(entry.text);
    foot.append(copyBtn);
    const examLocked = Boolean(state && (state.exam || state.examRequest || state.mode === 'EXAM'));
    if (entry.turnId && state && !examLocked && onSaveNote) {
      const noteBtn = document.createElement('button'); noteBtn.type = 'button'; noteBtn.className = 'turn-foot-btn';
      noteBtn.textContent = '摘到笔记'; noteBtn.dataset.saveTurnNote = entry.turnId;
      noteBtn.onclick = () => onSaveNote(entry, state.module);
      foot.append(noteBtn);
    }
    const canInspect = Boolean(entry.turnId && state && !examLocked && (state.capabilities?.input || entry.basis));
    if (canInspect && onOpenInput) {
      const basisBtn = document.createElement('button'); basisBtn.type = 'button'; basisBtn.className = 'basis-toggle';
      basisBtn.textContent = '本轮输入'; basisBtn.setAttribute('aria-expanded', 'false'); basisBtn.dataset.turnId = entry.turnId;
      basisBtn.onclick = () => onOpenInput(entry, {
        module: state.module, closeRevision: state.closeRevision, provider: state.provider,
        mode: state.mode, exam: state.exam, examRequest: state.examRequest, capabilities: { input: state.capabilities?.input },
      }, basisBtn, turnLabel);
      foot.append(basisBtn);
    }
  }
  wrap.append(foot);
  return wrap;
}

function buildNoticeEntry(text) {
  const el = document.createElement('div'), raw = String(text ?? '');
  el.className = /HYGIENE|卫生提醒|错误：/u.test(raw) ? 'entry-notice is-alert' : 'entry-notice';
  el.textContent = raw;
  return el;
}

export class ConversationRenderer {
  constructor({ onOpenInput = null, onCopy = null, onSaveNote = null } = {}) {
    this.onOpenInput = onOpenInput;
    this.onCopy = onCopy;
    this.onSaveNote = onSaveNote;
    this.reset();
  }

  reset() {
    this.moduleId = this.mountRevision = this.streamEl = this.brief = this.focusEl = this.liveWrap = this.draftSlot = this.waitSlot = null;
    this.committed = [];
    this.draftKey = this.draftContentKey = this.waitKey = '';
  }

  render(container, state) {
    if (this.moduleId !== state.module || this.mountRevision !== state.closeRevision || !this.streamEl || !container.contains(this.streamEl)) {
      container.textContent = '';
      this.brief = document.createElement('header'); this.brief.className = 'session-intro';
      this.streamEl = document.createElement('div'); this.streamEl.className = 'stream';
      this.focusEl = document.createElement('details'); this.focusEl.className = 'learning-focus'; this.focusEl.hidden = true;
      this.liveWrap = document.createElement('div'); this.liveWrap.className = 'stream live-wrap';
      this.draftSlot = document.createElement('div'); this.draftSlot.className = 'stream';
      this.waitSlot = document.createElement('div'); this.waitSlot.className = 'stream';
      this.liveWrap.append(this.draftSlot, this.waitSlot);
      container.append(this.brief, this.streamEl, this.focusEl, this.liveWrap);
      this.moduleId = state.module; this.mountRevision = state.closeRevision;
      this.committed = []; this.draftKey = this.draftContentKey = this.waitKey = '';
    }
    drawBrief(this.brief, state);
    drawLearningFocus(this.focusEl, state);

    const entries = Array.isArray(state.entries) ? state.entries : [];
    const examLocked = Boolean(state.exam || state.examRequest || state.mode === 'EXAM');
    const keyOf = e => JSON.stringify([e.role, e.text, e.turnId, e.basis, examLocked, resolveTurnChange(e, state)]);
    let common = 0;
    while (common < this.committed.length && common < entries.length && this.committed[common].key === keyOf(entries[common])) common++;
    while (this.committed.length > common) this.committed.pop().node.remove();

    let ordinal = 0, lastTurnLabel = '';
    for (const c of this.committed) if (c.node.dataset.turnId) { ordinal++; lastTurnLabel = c.node.dataset.turnLabel || String(ordinal).padStart(2, '0'); }
    for (let i = common; i < entries.length; i++) {
      const item = entries[i];
      let node;
      if (item.role === 'user') {
        const turnLabel = item.turnId ? String(++ordinal).padStart(2, '0') : '';
        if (turnLabel) lastTurnLabel = turnLabel;
        node = buildUserEntry(item.text, { turnId: item.turnId, turnLabel });
      } else if (item.role === 'assistant') {
        node = buildAssistantEntry(item, {
          provider: state.provider, state, turnLabel: lastTurnLabel,
          onOpenInput: this.onOpenInput, onCopy: this.onCopy, onSaveNote: this.onSaveNote,
        });
      } else node = buildNoticeEntry(item.text);
      this.streamEl.append(node);
      this.committed.push({ key: keyOf(item), node });
    }
    const assistants = this.streamEl.querySelectorAll(':scope > article.entry-assistant');
    assistants.forEach((a, idx) => a.classList.toggle('is-latest', idx === assistants.length - 1));
    this.renderLive(state, entries);
  }

  renderLive(state, entries) {
    const last = entries.at(-1), draftReply = state.draftReply || '', approvalText = state.approval?.text || '';
    const pendingUser = state.pendingUser && !(last?.role === 'user' && last.text === state.pendingUser) ? state.pendingUser : '';
    const rawQuote = !approvalText && state.waitingQuote && typeof state.waitingQuote.text === 'string' ? state.waitingQuote : null;
    const quoteText = rawQuote ? rawQuote.text.trim() : '', quoteAttr = quoteText && typeof rawQuote.attribution === 'string' ? rawQuote.attribution.trim() : '';
    const checking = Boolean(state.busy && state.checking && !approvalText), waiting = Boolean(state.busy && !draftReply && !approvalText);
    const showEmpty = !entries.length && !pendingUser && !draftReply && !approvalText && !waiting && !checking && !quoteText && !state.notice;

    const nextContentKey = `${pendingUser}\0${draftReply}\0${showEmpty}\0${state.provider || ''}`;
    const nextDraftKey = `${nextContentKey}\0${Boolean(state.checking)}`;
    if (nextDraftKey !== this.draftKey) {
      const article = nextContentKey === this.draftContentKey && draftReply ? this.draftSlot.querySelector(':scope > article.entry-assistant') : null;
      this.draftKey = nextDraftKey;
      if (article) {
        article.classList.toggle('is-checking', checking);
        const meta = article.querySelector('.entry-meta');
        if (meta) fillAssistantMeta(meta, true, state.provider, checking);
      } else {
        this.draftContentKey = nextContentKey; this.draftSlot.textContent = '';
        if (showEmpty) { const empty = document.createElement('div'); empty.className = 'empty-state'; empty.textContent = '已进入模块。直接发问，或先说说你现在的理解。'; this.draftSlot.append(empty); }
        if (pendingUser) this.draftSlot.append(buildUserEntry(pendingUser, { pending: true }));
        if (draftReply) this.draftSlot.append(buildAssistantEntry(draftReply, { streaming: true, provider: state.provider, checking }));
      }
    }

    const nextWaitKey = `${waiting}\0${Boolean(state.checking)}\0${checking}\0${Boolean(state.busy)}\0${Boolean(draftReply)}\0${quoteText}\0${quoteAttr}\0${approvalText}`;
    if (nextWaitKey !== this.waitKey) {
      this.waitKey = nextWaitKey; this.waitSlot.textContent = '';
      if (waiting || checking || quoteText) {
        const block = document.createElement('div'); block.className = 'waiting-block';
        if (waiting || checking || (state.busy && draftReply && quoteText)) {
          const w = document.createElement('div'); w.className = checking ? 'waiting-line is-checking' : 'waiting-line';
          const dot = document.createElement('span'); dot.className = 'pulse-dot'; dot.textContent = '▪';
          w.append(dot, document.createTextNode(checking ? '正在带外校准记忆与姿态…' : (draftReply ? '正在继续思考与执行…' : '正在思考与执行…')));
          block.append(w);
        }
        if (quoteText) {
          const q = document.createElement('blockquote'); q.className = 'waiting-quote';
          const qt = document.createElement('p'); qt.className = 'waiting-quote-text'; qt.textContent = quoteText; q.append(qt);
          if (quoteAttr) { const qa = document.createElement('footer'); qa.className = 'waiting-quote-attr'; qa.textContent = `─ ${quoteAttr}`; q.append(qa); }
          block.append(q);
        }
        this.waitSlot.append(block);
      }
      if (approvalText) {
        const card = document.createElement('section'); card.className = 'approval-card';
        const title = document.createElement('h3'); title.className = 'approval-title'; title.textContent = '待确认变更 · 尚未写入';
        const pre = document.createElement('pre'); pre.className = 'approval-text'; pre.textContent = approvalText;
        card.append(title, pre); this.waitSlot.append(card);
      }
    }
    this.draftSlot.hidden = this.draftSlot.childElementCount === 0;
    this.waitSlot.hidden = this.waitSlot.childElementCount === 0;
    this.liveWrap.hidden = this.draftSlot.hidden && this.waitSlot.hidden;
  }
}
