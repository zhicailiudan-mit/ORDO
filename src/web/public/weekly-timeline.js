import { el, button } from './detail-ui.js';
import { fetchReviewSource } from './api-v1.js';
import { renderMarkdown } from './markdown.js';
import { showReviewSource } from './review-dialog.js';

const clock = value => new Intl.DateTimeFormat('zh-CN', { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value));

export function renderWeekTimeline(root, data, signal, {onOpenReference} = {}) {
  const timeline = data.timeline;
  const names = new Map(timeline.modules.map(m => [m.id, m.name]));
  const start = new Date(data.weekStart + 'T00:00:00');
  const weekEnd = new Date(data.weekEndExclusive + 'T00:00:00');
  const span = weekEnd - start;
  const sessions = timeline.sessions;
  let active = null, turnIndex = 0, request;
  const section = el('section', 'week-atlas');
  section.setAttribute('aria-label', '跨模块时间线');
  const title = el('div', 'week-section-head');
  title.append(el('h2', '', '这一周，沿着问题前进'));
  const help = el('details', 'week-help');
  help.append(el('summary', '', '时间线口径'), el('p', '', '一条轨道对应一个模块，一段对应日志中的一次会话。位置按真实时间排列；首末记录的跨度不是连续学习时长。点开场次可逐轮回看。'));
  title.append(help);
  const zoom=el('select','field-select week-zoom');zoom.setAttribute('aria-label','时间线尺度');
  for(const [value,label] of [['week','一周'],['day','按日展开']]){const option=el('option','',label);option.value=value;zoom.append(option);}
  title.append(zoom);
  section.append(title);
  const scroller = el('div', 'week-scroll');
  scroller.tabIndex = 0; scroller.setAttribute('aria-label', '一周时间线，可左右滚动');
  const canvas = el('div', 'week-canvas');
  zoom.onchange=()=>{
    canvas.style.minWidth=zoom.value==='day'?'4200px':'1100px';
    const first=sessions[0];
    if(first){const day=Math.floor((new Date(first.startAt)-start)/span*7);scroller.scrollLeft=Math.max(0,day/7*(canvas.scrollWidth-128));}
  };
  const axis = el('div', 'week-axis');
  axis.append(el('span', 'week-rail', '模块 / 场次'));
  const dates = el('div', 'week-dates');
  for (let i = 0; i < 7; i++) {
    const day = new Date(start); day.setDate(day.getDate() + i);
    dates.append(el('time', '', new Intl.DateTimeFormat('zh-CN', { weekday: 'short', month: 'numeric', day: 'numeric' }).format(day)));
  }
  axis.append(dates); canvas.append(axis);
  for (const module of timeline.modules.filter(m => sessions.some(s => s.moduleId === m.id))) {
    const lane = el('div', 'week-lane'); lane.dataset.weekModule = module.id;
    const label = el('div', 'week-rail');
    label.append(el('strong', '', module.name), el('small', '', module.archivedAt ? '已归档' : sessions.filter(s => s.moduleId === module.id).length + ' 场'));
    const track = el('div', 'week-track');
    // Pack nearby sessions into distinct rows without changing their recorded time.
    const ends = [];
    for (const session of sessions.filter(s => s.moduleId === module.id)) {
      const left = Math.max(0, Math.min(.86, (new Date(session.startAt) - start) / span));
      const width = Math.max(.14, Math.min(1 - left, (new Date(session.endAt) - new Date(session.startAt)) / span));
      let row = ends.findIndex(end => end <= left);
      if (row < 0) row = ends.length;
      ends[row] = left + width + .012;
      const mark = button('', () => selectSession(session), 'week-session');
      mark.dataset.weekSession = session.id;
      mark.style.left = left * 100 + '%'; mark.style.width = width * 100 + '%'; mark.style.top = 14 + row * 96 + 'px';
      mark.setAttribute('aria-label', module.name + ' · ' + clock(session.startAt) + ' · ' + session.turns[0].question);
      mark.append(el('time', '', clock(session.startAt)), el('strong', '', session.turns[0].question || '附件讨论'),
        el('span', '', session.turns.length + ' 轮 · ' + session.turns[0].answer));
      track.append(mark);
    }
    track.style.minHeight = Math.max(1, ends.length) * 96 + 24 + 'px';
    lane.append(label, track); canvas.append(lane);
  }
  if (!sessions.length) canvas.append(el('p', 'week-empty', '这一周还没有已完成的普通讨论。笔记和产物可在下方查看。'));
  scroller.append(canvas); section.append(scroller);
  const reader = el('section', 'week-conversation'); reader.hidden = true;
  section.append(reader); root.append(section);

  function selectSession(session) {
    active = session; turnIndex = 0;
    for (const mark of canvas.querySelectorAll('[data-week-session]')) mark.setAttribute('aria-pressed', String(mark.dataset.weekSession === session.id));
    reader.hidden = false; void drawTurn();
  }
  async function drawTurn() {
    request?.abort(); request = new AbortController();
    const ctl = request, turn = active.turns[turnIndex];
    const header = el('div', 'week-conversation-head');
    header.append(el('h3', '', names.get(active.moduleId) + ' · ' + clock(turn.at)));
    const controls = el('div', 'studio-bar');
    const prev = button('上一问', () => { turnIndex--; void drawTurn(); }, 'ghost-btn'); prev.disabled = turnIndex === 0;
    const next = button('下一问', () => { turnIndex++; void drawTurn(); }, 'ghost-btn'); next.disabled = turnIndex === active.turns.length - 1;
    controls.append(prev, el('span', 'studio-sub', (turnIndex + 1) + ' / ' + active.turns.length), next);
    header.append(controls);
    const question = el('p', 'week-question', turn.question);
    const answer = el('div', 'md week-answer', '读取原对话…');
    reader.replaceChildren(header, question, answer);
    try {
      const source = await fetchReviewSource(active.moduleId, 'sessions/active.jsonl', turn.id, ctl.signal);
      if (ctl.signal.aborted) return;
      question.textContent = source.question ?? turn.question;
      answer.replaceChildren(renderMarkdown(source.answer ?? source.text));
      for(const ref of answer.querySelectorAll('button[data-source-ref]')) {
        ref.onclick=()=>onOpenReference?.(active.moduleId,ref.dataset.sourceRef);
        ref.disabled=!onOpenReference;
      }
      if (source.truncated) answer.append(el('p', 'studio-sub', '长对话已节选'));
    } catch (error) { if (!ctl.signal.aborted) answer.textContent = error.message; }
  }
  signal.addEventListener('abort', () => request?.abort(), { once: true });

  const patterns = el('section', 'week-patterns');
  patterns.append(el('h2', '', '从不同问题，留下同一条判断'));
  if (!timeline.connections.length) patterns.append(el('p', 'studio-sub', '尚无带来源的共性记录。继续讨论即可积累，不需要手动发起整理。'));
  for (const connection of timeline.connections) {
    const item = el('details', 'week-connection');
    item.dataset.modules=connection.moduleIds.join('|');
    const summary = el('summary');
    const label = connection.status === 'pending' ? '待本人确认' : connection.status === 'global' ? '已发布全局' : connection.sessionCount>1?'跨场次共性':'本模块做法';
    summary.append(el('span', 'week-connection-status', label), el('strong', '', connection.structure),
      el('span', 'studio-sub', connection.moduleIds.map(id => names.get(id) || id).join(' × ')));
    item.append(summary, el('p', 'week-condition', '当 ' + connection.when), el('p', 'week-boundary', connection.whenNot));
    if(!connection.exactSources)item.append(el('p','studio-sub','旧回执仅保留整次整理依据，未逐条关联。'));
    for (const evidence of connection.evidence) {
      const quote = el('blockquote');
      quote.append(el('p', '', evidence.quote));
      if (evidence.turnId) {
        const session = sessions.find(s => s.moduleId === evidence.moduleId && s.turns.some(t => t.id === evidence.turnId));
        quote.append(button((names.get(evidence.moduleId) || evidence.moduleId) + ' · 回到这一问', () => {
          if (session) { selectSession(session); turnIndex = session.turns.findIndex(t => t.id === evidence.turnId); void drawTurn(); reader.scrollIntoView({ block: 'nearest' }); }
          else showReviewSource(root, { moduleId: evidence.moduleId, label: '共性依据', source: { key: 'sessions/active.jsonl', id: evidence.turnId } }, signal);
        }, 'ghost-btn'));
      } else quote.append(el('cite', '', (names.get(evidence.moduleId) || evidence.moduleId) + ' · 已存记忆'));
      item.append(quote);
    }
    item.ontoggle = () => {
      const linked=new Set([...patterns.querySelectorAll('.week-connection[open]')].flatMap(item=>item.dataset.modules.split('|')));
      for (const lane of canvas.querySelectorAll('[data-week-module]')) lane.classList.toggle('is-linked', linked.has(lane.dataset.weekModule));
    };
    patterns.append(item);
  }
  if (timeline.globalRules.length) {
    const global = el('details', 'week-global'); global.append(el('summary', '', '已确认的全局判断 · ' + timeline.globalRules.length));
    for (const rule of timeline.globalRules) global.append(el('p', '', rule.structure), el('p', 'studio-sub', rule.whenNot));
    patterns.append(global);
  }
  root.append(patterns);
}
