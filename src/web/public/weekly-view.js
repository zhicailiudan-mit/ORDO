import { fetchWeeklyReview, fetchWeeklyNote, saveWeeklyNote } from './api-v1.js';
import { el, button } from './detail-ui.js';
import { showReviewSource } from './review-dialog.js';
import { renderWeekTimeline } from './weekly-timeline.js';

const drafts = new Map();
const sections = [['work', '进度与记录'], ['ability', '能力检验'], ['methods', '方法变化']];
const names = {
  note: '笔记', artifact: '产物', discussion: '讨论', pass: '通过',
  gap: '盲区', method: '修订', delivery: '投递', observation: '观察',
};
const displayDate = value => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(new Date(value));
const part = day => new Date(day + 'T12:00:00');
function shift(day, count) {
  const date = part(day);
  date.setDate(date.getDate() + count);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n, i) => i ? String(n).padStart(2, '0') : n).join('-');
}
const titleFor = item => names[item.kind] || '记录';

export function renderWeeklyStudio(root, { getModules, onJumpModule, onOpenReference }) {
  let run, data, selected = null, category = 'work', editorCtl, timelineCtl;
  const pad = el('div', 'studio-pad weekly-view');
  const head = el('div', 'studio-head weekly-head');
  head.append(el('h1', '', '本周回顾'));
  const toolbar = el('div', 'studio-bar');
  const prev = button('上一周', () => load(shift(data.weekStart, -7)), 'btn btn-ghost is-sm');
  const current = button('本周', () => load(), 'btn btn-ghost is-sm');
  const next = button('下一周', () => load(shift(data.weekStart, 7)), 'btn btn-ghost is-sm');
  toolbar.append(prev, current, next);
  const range = el('p', 'studio-sub weekly-range');
  head.append(toolbar, range);
  const body = el('div', 'weekly-body');
  pad.append(head, body);
  root.replaceChildren(pad);

  async function load(weekOf = null) {
    editorCtl?.abort(); timelineCtl?.abort(); run?.abort();
    const ctl = (run = new AbortController());
    body.replaceChildren(el('p', 'studio-sub', '读取周记录中…'));
    prev.disabled = next.disabled = current.disabled = true;
    try {
      const snapshot = await fetchWeeklyReview(weekOf, ctl.signal);
      if (ctl.signal.aborted) return;
      data = snapshot;
      const last = shift(data.weekEndExclusive, -1);
      range.textContent = data.weekStart.slice(0, 4) + ' · ' + displayDate(part(data.weekStart)) + ' – ' + displayDate(part(last));
      prev.disabled = current.disabled = next.disabled = false;
      draw();
    } catch (error) {
      if (!ctl.signal.aborted) {
        current.disabled = false;
        body.replaceChildren(el('p', 'panel-error', error.message || '暂无法读取周记录'), button('重试', () => load(weekOf), 'btn btn-ghost'));
      }
    }
  }

  function makeEditor(module, target) {
    const ctl = (editorCtl = new AbortController());
    const day = data.weekStart, key = module.id + ':' + day;
    const box = el('details', 'weekly-editor');
    const heading = el('summary', '', '写复盘');
    box.append(heading);
    const form = el('form', 'weekly-note-form');
    const input = el('textarea', 'weekly-note-input');
    input.rows = 5;
    input.placeholder = '原先的判断 → 哪条证据改变了它 → 下次遇到相似问题，我会怎样做？';
    input.setAttribute('aria-label', '我的复盘');
    input.maxLength = 4000;
    const feedback = el('div', 'studio-sub');
    feedback.setAttribute('role', 'status');
    const actions = el('div', 'studio-bar');
    const submit = el('button', 'btn btn-brass', '保存到模块笔记');
    submit.type = 'submit';
    submit.disabled = true;
    actions.append(submit);
    form.append(input, actions, feedback);
    box.append(form);
    target.append(box);

    let snapshot;
    if (drafts.has(key)) { input.value = drafts.get(key); box.open = true; }
    input.oninput = () => {
      drafts.set(key, input.value);
      submit.disabled = !snapshot || !input.value.trim();
      feedback.textContent = '未保存';
    };
    async function loadNote({ preserve = false } = {}) {
      try {
        const latest = await fetchWeeklyNote(module.id, day, ctl.signal);
        if (ctl.signal.aborted) return;
        snapshot = latest;
        const saved = latest.item?.judgment.replace(/^周复盘 · [^\n]+\n\n/u, '') || '';
        heading.textContent = latest.item ? '我的复盘 · 已保存' : '写复盘';
        if (!preserve && !drafts.has(key)) input.value = saved;
        if (preserve) {
          feedback.textContent = '已读取新版本。确认后可保存当前草稿。';
          const original = el('details', 'weekly-conflict');
          original.append(el('summary', '', '查看已保存版本'), el('pre', 'diff-box', saved || '尚无复盘'));
          feedback.replaceChildren(document.createTextNode(feedback.textContent), original);
        }
        submit.disabled = !input.value.trim();
      } catch (error) {
        if (!ctl.signal.aborted) feedback.replaceChildren(document.createTextNode(error.message + ' '),
          button('重新读取', () => loadNote({ preserve }), 'ghost-btn'));
      }
    }
    form.onsubmit = async e => {
      e.preventDefault();
      if (!snapshot || !input.value.trim()) return;
      submit.disabled = true;
      input.readOnly = true;
      const judgment = input.value.trim();
      try {
        snapshot = await saveWeeklyNote(module.id, day, { expectedVersion: snapshot.version, judgment });
        if (drafts.get(key)?.trim() === judgment) drafts.delete(key);
        if (ctl.signal.aborted) return;
        heading.textContent = '我的复盘 · 已保存';
        feedback.replaceChildren(document.createTextNode('已保存到模块笔记 '),
          button('打开笔记', () => onJumpModule(module.id, 'notes'), 'ghost-btn'));
      } catch (error) {
        if (ctl.signal.aborted) return;
        if (error.status === 409) {
          snapshot = null;
          feedback.replaceChildren(document.createTextNode('保存未完成，草稿已保留。 '),
            button('读取当前版本', () => loadNote({ preserve: true }), 'ghost-btn'));
        } else feedback.textContent = error.message;
      } finally {
        input.readOnly = false;
        submit.disabled = !snapshot || !input.value.trim();
      }
    };
    void loadNote();
  }

  function draw() {
    editorCtl?.abort();
    timelineCtl?.abort();
    body.replaceChildren();
    timelineCtl=new AbortController();
    renderWeekTimeline(body,data,timelineCtl.signal,{onOpenReference});
    const records=el('section','week-records');
    records.append(el('h2','','回到模块，写下自己的复盘'));
    body.append(records);
    const byModule = new Map([...getModules(),...data.timeline.modules].map(m => [m.id, { ...m, count: 0 }]));
    for (const [section] of sections) for (const item of data[section] ?? []) {
      const m = byModule.get(item.moduleId);
      if (m) m.count++;
    }
    const modules = [...byModule.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
    const module = byModule.get(selected) ?? modules[0];
    if (!module) { body.append(el('p', 'studio-sub', '还没有可回顾的模块')); return; }
    selected = module.id;
    const picker = el('div', 'weekly-modules');
    const label = el('label', '', '模块');
    const select = el('select', 'text-field');
    select.setAttribute('aria-label', '选择回顾模块');
    for (const m of modules) {
      const option = el('option', '', m.name + ' · ' + m.count);
      option.value = m.id;
      select.append(option);
    }
    select.value = selected;
    select.onchange = () => {
      selected = select.value; category = 'work'; draw();
      body.querySelector('select')?.focus({ preventScroll: true });
    };
    label.append(select);
    picker.append(label, button('打开模块', () => onJumpModule(module.id, 'overview'), 'btn btn-ghost is-sm'));
    records.append(picker);
    const grid = el('div', 'weekly-grid');
    const ledger = el('section', 'weekly-ledger');
    const tabs = el('nav', 'weekly-tabs');
    tabs.setAttribute('aria-label', '记录类型');
    for (const [key, text] of sections) {
      const items = (data[key] ?? []).filter(i => i.moduleId === selected);
      const tab = button(text + ' ' + items.length, () => {
        category = key; draw(); body.querySelector('[data-review-tab="' + key + '"]')?.focus({ preventScroll: true });
      });
      tab.dataset.reviewTab = key;
      tab.setAttribute('aria-pressed', String(key === category));
      tabs.append(tab);
    }
    ledger.append(tabs);
    const group = (data[category] ?? []).filter(i => i.moduleId === selected);
    if (!group.length) ledger.append(el('p', 'weekly-empty studio-sub', '本周暂无这类记录'));
    for (const item of group) {
      const row = button('', () => showReviewSource(root, item, run.signal), 'weekly-item');
      row.dataset.weeklyKind = item.kind;
      row.append(el('time', '', displayDate(item.at)), el('span', 'weekly-item-title', item.label),
        el('span', 'weekly-item-kind is-' + item.kind, titleFor(item)));
      ledger.append(row);
    }
    const editor = el('aside', 'weekly-reflection');
    if(!module.archivedAt)makeEditor(module, editor);
    else editor.append(el('p','studio-sub','此模块已归档，记录仍保留。恢复模块后可写复盘。'));
    grid.append(ledger, editor);
    records.append(grid);
  }

  void load();
  return () => { run?.abort(); editorCtl?.abort(); timelineCtl?.abort(); root.replaceChildren(); };
}
