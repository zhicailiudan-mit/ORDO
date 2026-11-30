import { fetchGrowth } from './api-v1.js';
import { el, button } from './detail-ui.js';
import { showReviewSource } from './review-dialog.js';

const fmt = new Intl.NumberFormat('zh-CN');
const measures = [
  ['streak', '连续学习', '天', '从今天（今天未记则从昨天）往前。完成讨论、留下笔记或确认通过，都记为学习活动。'],
  ['excerptChars', '留下的摘录', '字', '学习、精读模块现存摘录，按相同原句去重，计非空白字符。不追踪实际阅读量。'],
  ['subjects', '学习模块', '个', '学习、精读模块中，至少有一条活动记录的模块数，含归档。'],
  ['verified', '独立通过的主题', '项', '只计本人确认的闭卷通过回执；同一模块、同一主题重复通过只算一项。'],
  ['closed', '已闭环问题', '项', '卫生台账中当前有结项回执的问题。不计驳回，复发重开后不再计入。'],
];
const dayLabel = day => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;

export function growthPanel(revision, onHygiene) {
  const root = el('section', 'growth-panel');
  root.dataset.growthKey = revision;
  const head = el('div', 'growth-head');
  head.append(el('h2', '', '成长记录'));
  const help = el('details', 'growth-help');
  const info = el('summary', '', '统计口径');
  const definitions = el('dl');
  for (const [,label,,definition] of measures) definitions.append(el('dt','',label), el('dd','',definition));
  help.append(info, definitions);
  head.append(help);
  const body = el('div', 'growth-body');
  root.append(head, body);

  async function load() {
    body.replaceChildren(el('p', 'studio-sub', '读取记录中…'));
    try {
      const data = await fetchGrowth();
      const stats = el('dl', 'growth-stats');
      for (const [key, label, unit] of measures) {
        const item = el('div');
        const value = el('dd', 'growth-value', fmt.format(data[key]));
        value.append(el('span', '', unit));
        item.append(el('dt', '', label), value);
        stats.append(item);
      }
      const activity = el('div', 'growth-activity');
      activity.append(el('h3', '', '学习热力图'), el('span', 'studio-sub', '近 12 周'));
      const grid = el('div', 'growth-calendar');
      grid.setAttribute('aria-label', '最近 84 天学习记录');
      const detail = el('p', 'growth-day-label', `今天 · ${data.days.at(-1).count} 条`);
      detail.setAttribute('aria-live', 'polite');
      const start = new Date(data.days[0].day + 'T12:00:00');
      for (let n = 0; n < (start.getDay() + 6) % 7; n++) grid.append(el('span', 'growth-pad'));
      const cells = data.days.map((row, i) => {
        const label = `${dayLabel(row.day)} · ${row.count} 条学习记录`;
        const b = button('', () => { detail.textContent = label; }, 'growth-cell');
        b.dataset.level = row.count === 0 ? '0' : row.count === 1 ? '1' : row.count < 4 ? '2' : '3';
        b.dataset.day = row.day;
        b.title = label;
        b.setAttribute('aria-label', label);
        b.tabIndex = i === data.days.length - 1 ? 0 : -1;
        b.onfocus = () => { detail.textContent = label; };
        grid.append(b);
        return b;
      });
      grid.onkeydown = e => {
        const from = cells.indexOf(e.target);
        const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[e.key];
        const target = cells[from + step];
        if (from < 0 || !target) return;
        e.preventDefault();
        cells.forEach(cell => { cell.tabIndex = cell === target ? 0 : -1; });
        target.focus();
      };
      const lower = el('div', 'growth-lower');
      const chart = el('div', 'growth-chart');
      chart.append(activity, grid, detail);
      const timeline = el('div', 'growth-milestones');
      timeline.append(el('h3', '', '里程碑'));
      if (!data.milestones.length) timeline.append(el('p', 'studio-sub', '尚无通过或结项回执'));
      for (const mark of data.milestones) {
        const row = button('', () => mark.kind === 'closed' ? onHygiene() : showReviewSource(root, {
          ...mark, source: { key: mark.key },
        }), 'growth-mark');
        row.append(el('time', '', mark.day.slice(5)), el('span', '', mark.label),
          el('span', 'growth-mark-kind', mark.kind === 'pass' ? '通过' : '结项'));
        row.title = `${mark.moduleName} · ${mark.key}`;
        timeline.append(row);
      }
      lower.append(chart, timeline);
      body.replaceChildren(stats, lower);
    } catch {
      body.replaceChildren(el('p', 'studio-sub', '成长记录暂不可用'), button('重试', load, 'btn btn-ghost is-sm'));
    }
  }
  void load();
  return root;
}
