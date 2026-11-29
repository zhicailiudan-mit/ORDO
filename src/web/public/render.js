import { drawBrief, drawLearningFocus } from './turn-details.js';
import { inputPanel } from './input-panel.js';
import { drawCloseChanges, drawTurnChange, resolveTurnChange } from './change-record.js';
import { renderMarkdown } from './markdown.js';
import { formatModelSummary } from './model-picker.js';

const chipPattern = /(\[(?:image|doc|file|paste) #\d+(?: · [^\]]+)?\])/gu;

export function parseHygiene(raw) {
  const text = String(raw ?? '').trim();
  const dirty = /dirty/i.test(text);
  const label = text.replace(/^hygiene\s*:\s*/i, '').trim() || (dirty ? 'DIRTY' : 'CLEAN');
  return { dirty, label };
}

export function hasCloseSupport(state) {
  if (!state || !Object.hasOwn(state, 'closeRevision')) return false;
  const rev = state.closeRevision;
  return (typeof rev === 'number' && Number.isFinite(rev)) || (typeof rev === 'string' && rev.length > 0);
}

export function renderTopbar(els, { state, authRequired, connStatus, modelDisabledReason = '', closeDisabledReason = '' }) {
  const hygiene = state ? parseHygiene(state.hygiene) : null;
  const inModule = Boolean(state && state.module);
  const mode = String(state?.mode || 'EXPLORE').toUpperCase();
  const canClose = inModule && hasCloseSupport(state);

  els.app.classList.toggle('is-dirty', Boolean(hygiene?.dirty));
  els.app.classList.toggle('is-exam', mode === 'EXAM' || Boolean(state?.examRequest));
  els.backBtn.hidden = authRequired || !inModule;
  els.backBtn.classList.toggle('is-close', canClose);
  els.backBtn.disabled = Boolean(closeDisabledReason);
  if (canClose) {
    els.backBtn.textContent = '结束本次';
    els.backBtn.setAttribute('aria-label', closeDisabledReason ? `结束本次（${closeDisabledReason}）` : '结束本次并返回大厅');
    els.backBtn.title = closeDisabledReason || '结束本次会话并返回大厅';
  } else {
    els.backBtn.textContent = '‹ 大厅';
    els.backBtn.setAttribute('aria-label', closeDisabledReason ? `返回大厅（${closeDisabledReason}）` : '返回大厅');
    els.backBtn.title = closeDisabledReason || '返回大厅';
  }

  els.scopeLabel.textContent = '';
  if (authRequired || !state) {
    els.scopeLabel.textContent = '';
  } else if (!inModule) {
    els.scopeLabel.textContent = '· 大厅';
  } else {
    els.scopeLabel.appendChild(document.createTextNode(`${state.module} · `));
    const modeSpan = document.createElement('span');
    modeSpan.textContent = mode;
    if (mode === 'EXAM') modeSpan.className = 'mode-exam';
    else if (mode === 'GATE') modeSpan.className = 'mode-gate';
    els.scopeLabel.appendChild(modeSpan);
  }

  if (!authRequired && (connStatus === 'offline' || connStatus === 'reconnecting')) {
    els.connPill.hidden = false;
    els.connPill.className = `conn-pill ${connStatus === 'offline' ? 'is-error' : 'is-reconnecting'}`;
    els.connPill.textContent = connStatus === 'offline' ? '已断开' : '重连中';
  } else {
    els.connPill.hidden = true;
  }

  if (hygiene && !authRequired) {
    els.hygienePill.hidden = false;
    els.hygienePill.className = `hygiene-pill ${hygiene.dirty ? 'is-dirty' : 'is-clean'}`;
    els.hygienePill.textContent = '';
    const led = document.createElement('span');
    led.className = 'led';
    led.textContent = hygiene.dirty ? '▪' : '•';
    els.hygienePill.append(led, document.createTextNode(hygiene.label));
  } else {
    els.hygienePill.hidden = true;
  }

  const showModel = Boolean(state && !authRequired && Object.hasOwn(state, 'modelSettings'));
  els.modelStrip.hidden = !showModel;
  if (showModel) {
    const summary = formatModelSummary(state.modelSettings);
    els.modelLabel.textContent = summary;
    els.modelBtn.disabled = Boolean(modelDisabledReason);
    els.modelHint.textContent = modelDisabledReason || '▾';
    els.modelBtn.setAttribute('aria-label', `当前模型 ${summary}${modelDisabledReason ? `（${modelDisabledReason}）` : '，点击切换'}`);
  }
}

function receiptSummaryLine(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
  const status = lines.find((line) => /^STATUS\s*:/iu.test(line));
  if (status && status.replace(/^STATUS\s*:\s*/iu, '').trim()) return status;
  return lines[0] || text.trim();
}

export function renderLobby(container, { state, busy, onSelectModule }) {
  const receiptText = typeof state.receipt === 'string' ? state.receipt.trim() : '';
  const changeKey=JSON.stringify([state.receiptChange,state.receiptUpdates,state.receiptPendingMemory ?? null]);
  const previousChanges=container.querySelector(':scope > .close-changes');
  const savedChanges=previousChanges?.dataset.key===changeKey?previousChanges:null;
  const prevDetails = container.querySelector(':scope > details.receipt-card');
  const reuseDetails = prevDetails && prevDetails.dataset.receiptKey === receiptText ? prevDetails : null;

  if (reuseDetails) {
    while (reuseDetails.previousSibling) reuseDetails.previousSibling.remove();
    while (reuseDetails.nextSibling) reuseDetails.nextSibling.remove();
  } else {
    container.textContent = '';
    if (receiptText) {
      const details = document.createElement('details');
      details.className = 'receipt-card';
      details.dataset.receiptKey = receiptText;

      const summary = document.createElement('summary');
      summary.className = 'receipt-summary';
      const headline = document.createElement('span');
      headline.className = 'receipt-headline';
      headline.textContent = receiptSummaryLine(receiptText);
      const hint = document.createElement('span');
      hint.className = 'receipt-hint';
      hint.textContent = '回执';
      summary.append(headline, hint);

      const pre = document.createElement('pre');
      pre.className = 'receipt-pre';
      pre.textContent = receiptText;

      details.append(summary, pre);
      container.appendChild(details);
    }
  }

  const changes=savedChanges||drawCloseChanges(state);
  if(changes){changes.dataset.key=changeKey;container.prepend(changes);}
  const modules = Array.isArray(state.modules) ? state.modules : [];

  const head = document.createElement('div');
  head.className = 'section-head';
  const left = document.createElement('h1');
  left.textContent = '工作模块';
  const count = document.createElement('span');
  count.textContent = String(modules.length).padStart(2, '0') + ' 个模块';
  head.append(left, count);
  container.appendChild(head);

  if (!modules.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '当前工作区暂无可用模块。';
    container.appendChild(empty);
    return;
  }

  const list = document.createElement('div');
  list.className = 'module-list';
  modules.forEach((mod, index) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'module-card';
    card.disabled = busy;
    card.dataset.moduleId = mod.id;

    const row = document.createElement('div');
    row.className = 'module-row';
    const num = document.createElement('span');
    num.className = 'module-index';
    num.textContent = String(index + 1).padStart(2, '0');
    const id = document.createElement('span');
    id.className = 'module-id';
    id.textContent = mod.id;
    const name = document.createElement('span');
    name.className = 'module-name';
    name.textContent = mod.name || '';
    const chev = document.createElement('span');
    chev.className = 'module-chevron';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '›';
    row.append(num, id);

    const status = document.createElement('div');
    status.className = 'module-status';
    status.textContent = String(mod.status || '').replace(/^STATUS\s*:\s*/iu, '').trim() || '暂无断点摘要';

    card.append(row, name, status, chev);
    card.addEventListener('click', () => onSelectModule(mod.id));
    list.appendChild(card);
  });
  container.appendChild(list);
}

function buildUserEntry(text, pending = false) {
  const el = document.createElement('div');
  el.className = pending ? 'entry-user is-pending' : 'entry-user';
  const raw = String(text ?? '');
  let last = 0;
  for (const m of raw.matchAll(chipPattern)) {
    if (m.index > last) el.appendChild(document.createTextNode(raw.slice(last, m.index)));
    const chip = document.createElement('span');
    chip.className = 'chip-inline';
    chip.textContent = m[0];
    el.appendChild(chip);
    last = m.index + m[0].length;
  }
  if (last < raw.length) el.appendChild(document.createTextNode(raw.slice(last)));
  return el;
}

function fillAssistantMeta(meta, streaming = false, provider = 'codex', checking = false) {
  meta.className = streaming && checking ? 'entry-meta is-checking' : 'entry-meta';
  meta.textContent = '';
  const name = provider === 'agy' ? 'AGY' : 'CODEX';
  if (streaming) {
    const dot = document.createElement('span');
    dot.className = 'pulse-dot';
    dot.textContent = '▪';
    meta.append(dot, document.createTextNode(checking ? `${name} · 复盘校准` : `${name} · 生成中`));
  } else {
    meta.textContent = name;
  }
}

function buildAssistantEntry(text, streaming = false, provider = 'codex', checking = false) {
  const wrap = document.createElement('article');
  wrap.className = streaming && checking ? 'entry-assistant is-checking' : 'entry-assistant';
  const meta = document.createElement('div');
  fillAssistantMeta(meta, streaming, provider, checking);
  const body = document.createElement('div');
  body.className = 'md-body';
  body.appendChild(renderMarkdown(text));
  wrap.append(meta, body);
  return wrap;
}

function buildNoticeEntry(text) {
  const el = document.createElement('div');
  const raw = String(text ?? '');
  el.className = /HYGIENE|卫生提醒|错误：/u.test(raw) ? 'entry-notice is-alert' : 'entry-notice';
  el.textContent = raw;
  return el;
}

function buildEntryNode(entry, state) {
  if (entry.role === 'user') {
    const el=buildUserEntry(entry.text);
    if(entry.turnId){el.dataset.turnId=entry.turnId;el.tabIndex=-1;}
    return el;
  }
  if (entry.role === 'assistant') {
    const el=buildAssistantEntry(entry.text, false, state.provider);
    const change=resolveTurnChange(entry,state);
    if(change)el.append(drawTurnChange(change));
    if(entry.turnId && !state.exam && !state.examRequest && state.mode!=='EXAM' && (state.capabilities?.input||entry.basis))
      el.append(inputPanel(entry,{module:state.module,closeRevision:state.closeRevision,capabilities:{input:state.capabilities?.input}}));
    return el;
  }
  return buildNoticeEntry(entry.text);
}

export class ConversationRenderer {
  constructor() {
    this.moduleId = null;
    this.streamEl = null;
    this.focusEl = null;
    this.committed = [];
    this.liveWrap = null;
    this.draftSlot = null;
    this.waitSlot = null;
    this.draftKey = '';
    this.draftContentKey = '';
    this.waitKey = '';
  }

  reset() {
    this.moduleId = null;
    this.streamEl = null;
    this.focusEl = null;
    this.committed = [];
    this.liveWrap = null;
    this.draftSlot = null;
    this.waitSlot = null;
    this.draftKey = '';
    this.draftContentKey = '';
    this.waitKey = '';
  }

  render(container, state) {
    if (this.moduleId !== state.module || this.mountRevision!==state.closeRevision || !this.streamEl || !container.contains(this.streamEl)) {
      container.textContent = '';
      this.streamEl = document.createElement('div');
      this.streamEl.className = 'stream';
      this.liveWrap = document.createElement('div');
      this.liveWrap.className = 'stream live-wrap';
      this.draftSlot = document.createElement('div');
      this.draftSlot.className = 'stream';
      this.waitSlot = document.createElement('div');
      this.waitSlot.className = 'stream';
      this.liveWrap.append(this.draftSlot, this.waitSlot);
      this.brief=document.createElement('header');this.brief.className='session-intro';
      this.focusEl=document.createElement('details');this.focusEl.className='learning-focus';this.focusEl.hidden=true;
      container.append(this.brief,this.streamEl,this.focusEl,this.liveWrap);
      this.moduleId = state.module;
      this.mountRevision=state.closeRevision;
      this.committed = [];
      this.draftKey = '';
      this.draftContentKey = '';
      this.waitKey = '';
    }

    drawBrief(this.brief,state);
    drawLearningFocus(this.focusEl,state);
    const entries = Array.isArray(state.entries) ? state.entries : [];
    const keyOf=e=>JSON.stringify([e.role,e.text,e.turnId,e.basis,resolveTurnChange(e,state)]);
    let common = 0;
    while (
      common < this.committed.length &&
      common < entries.length &&
      this.committed[common].key === keyOf(entries[common])
    ) {
      common++;
    }
    while (this.committed.length > common) {
      const removed = this.committed.pop();
      removed.node.remove();
    }
    let ordinal=this.committed.reduce((n,v)=>n+Number(!!v.node.dataset.turnId),0);
    for (let i = common; i < entries.length; i++) {
      const item = entries[i];
      const node = buildEntryNode(item, state);
      if(node.dataset.turnId) node.dataset.turnLabel=String(++ordinal).padStart(2,'0');
      this.streamEl.appendChild(node);
      this.committed.push({ key: keyOf(item), node });
    }

    const last = entries.at(-1);
    const pendingUser = state.pendingUser && !(last?.role === 'user' && last.text === state.pendingUser)
      ? state.pendingUser : '';
    const draftReply = state.draftReply || '';
    const approvalText = state.approval?.text || '';
    const rawQuote = !approvalText && state.waitingQuote && typeof state.waitingQuote.text === 'string'
      ? state.waitingQuote : null;
    const quoteText = rawQuote ? rawQuote.text.trim() : '';
    const quoteAttr = quoteText && typeof rawQuote.attribution === 'string' ? rawQuote.attribution.trim() : '';
    const checking = Boolean(state.busy && state.checking && !approvalText);
    const waiting = Boolean(state.busy && !draftReply && !approvalText);

    const showEmpty = !entries.length && !pendingUser && !draftReply && !approvalText && !waiting && !checking && !quoteText && !state.notice;
    const nextContentKey = `${pendingUser}\0${draftReply}\0${showEmpty}\0${state.provider || ''}`;
    const nextDraftKey = `${nextContentKey}\0${Boolean(state.checking)}`;
    if (nextDraftKey !== this.draftKey) {
      const article = nextContentKey === this.draftContentKey && draftReply
        ? this.draftSlot.querySelector(':scope > article.entry-assistant') : null;
      this.draftKey = nextDraftKey;
      if (article && article.firstElementChild) {
        article.classList.toggle('is-checking', checking);
        fillAssistantMeta(article.firstElementChild, true, state.provider, checking);
      } else {
        this.draftContentKey = nextContentKey;
        this.draftSlot.textContent = '';
        if (showEmpty) {
          const empty = document.createElement('div');
          empty.className = 'empty-state';
          empty.textContent = '已挂载模块。直接输入问题或从相册附加图片开始对话。';
          this.draftSlot.appendChild(empty);
        }
        if (pendingUser) this.draftSlot.appendChild(buildUserEntry(pendingUser, true));
        if (draftReply) this.draftSlot.appendChild(buildAssistantEntry(draftReply, true, state.provider, checking));
      }
    }

    const nextWaitKey = `${waiting}\0${Boolean(state.checking)}\0${checking}\0${Boolean(state.busy)}\0${Boolean(draftReply)}\0${quoteText}\0${quoteAttr}\0${approvalText}`;
    if (nextWaitKey !== this.waitKey) {
      this.waitKey = nextWaitKey;
      this.waitSlot.textContent = '';
      if (waiting || checking || quoteText) {
        const block = document.createElement('div');
        block.className = 'waiting-block';
        if (waiting || checking || (state.busy && draftReply && quoteText)) {
          const w = document.createElement('div');
          w.className = checking ? 'waiting-line is-checking' : 'waiting-line';
          const dot = document.createElement('span');
          dot.className = 'pulse-dot';
          dot.textContent = '▪';
          w.append(dot, document.createTextNode(checking ? '正在带外校准记忆与姿态…' : (draftReply ? '正在继续思考与执行…' : '正在思考与执行…')));
          block.appendChild(w);
        }
        if (quoteText) {
          const q = document.createElement('blockquote');
          q.className = 'waiting-quote';
          const qText = document.createElement('p');
          qText.className = 'waiting-quote-text';
          qText.textContent = quoteText;
          q.appendChild(qText);
          if (quoteAttr) {
            const qAttr = document.createElement('footer');
            qAttr.className = 'waiting-quote-attr';
            qAttr.textContent = `─ ${quoteAttr}`;
            q.appendChild(qAttr);
          }
          block.appendChild(q);
        }
        this.waitSlot.appendChild(block);
      }
      if (approvalText) {
        const card = document.createElement('section');
        card.className = 'approval-card';
        const title = document.createElement('h2');
        title.className = 'approval-title';
        title.textContent = '待确认变更 · 尚未写入';
        const pre = document.createElement('pre');
        pre.className = 'approval-text';
        pre.textContent = approvalText;
        card.append(title, pre);
        this.waitSlot.appendChild(card);
      }
    }
    this.draftSlot.hidden = this.draftSlot.childElementCount === 0;
    this.waitSlot.hidden = this.waitSlot.childElementCount === 0;
    this.liveWrap.hidden = this.draftSlot.hidden && this.waitSlot.hidden;
  }
}
