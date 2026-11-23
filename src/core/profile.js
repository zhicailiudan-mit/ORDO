import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative } from 'node:path';
import { locked } from './file-lock.js';

// A user-managed Markdown file, not a capability to read an Obsidian vault.
export const profileMarker = '<!-- ORDO:PROFILE_V1 -->';
const topics = ['身体', '心情', '学业', '生活'];
const idPattern = /^p-[a-f0-9]{8,12}$/u;
const header = /^- (\d{4}-\d{2}-\d{2}) · (身体|心情|学业|生活) · #(p-[a-f0-9]{8,12})(?: · 订正 #(p-[a-f0-9]{8,12}))?$/u;
const help = [
  '个人档案 · 只看：/profile 身体（也可选心情、学业、生活）',
  '结合档案提问：/profile 聊 学业 你的问题　仅将这一类最近三条有效记录及问题发给本模块模型，也可把类别换成单条记录 ID。',
  '留下一件事：/profile 记 心情 本人想保留的话',
  '订正旧记录：/profile 改 p-记录ID 现在准确的说法　写入前会显示内容。',
].join('\n');
const clean = raw => {
  const text = typeof raw === 'string' && raw.trim();
  if (!text || text.length > 600 || /[\x00-\x1f\x7f\u0085\u2028\u2029]/u.test(text)) throw Error('请用一行本人想保留的话（最多 600 字）。');
  return text;
};
function parse(source) {
  const lines = source.replace(/^\uFEFF/u, '').split(/\r?\n/u), records = [];
  if (!lines.slice(0, 4).includes(profileMarker)) throw Error('文件未标记为模块专用续记，已停止。');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('- ')) continue;
    const match = header.exec(lines[i]);
    const text = lines[i + 1]?.match(/^  内容：(.+)$/u)?.[1];
    const origin = lines[i + 2]?.match(/^  来源：(.+)$/u)?.[1];
    if (!match || !text || !origin) throw Error('续记条目格式已变化，请在正本核对；没有写入。');
    const [, date, topic, id, corrects] = match;
    if (records.some(r => r.id === id) || corrects && !records.some(r => r.id === corrects && r.topic === topic))
      throw Error('续记条目的编号或订正关系异常，没有写入。');
    records.push({ date, topic, id, corrects, text:clean(text), origin }); i += 2;
  }
  return records;
}
async function access(file, writing, fn) {
  if (typeof file !== 'string' || !isAbsolute(file) || !/\.md$/iu.test(file)) throw Error('个人档案未登记为绝对 Markdown 文件路径。');
  let fd;
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || relative(file, await realpath(file))) throw Error('个人档案必须是登记位置的普通独立文件。');
    fd = await open(file, writing ? constants.O_RDWR | constants.O_APPEND : constants.O_RDONLY);
    const actual = await fd.stat();
    if (actual.dev !== stat.dev || actual.ino !== stat.ino) throw Error('个人档案已被移动，请重新打开。');
    const source = new TextDecoder('utf-8', { fatal:true }).decode(await fd.readFile());
    return await fn(parse(source), source, fd);
  } catch (e) {
    if (e.code || e instanceof TypeError) throw Error('无法读取、确认或保存个人档案；请核对本机登记的文件。', {cause:e});
    throw e;
  } finally { await fd?.close(); }
}
const active = records => records.filter(r => !records.some(later => later.corrects === r.id));
const localDay = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const render = r => `- ${r.date} · ${r.topic} · #${r.id}${r.corrects ? ' · 订正 #'+r.corrects : ''}\n  内容：${r.text}\n  来源：${r.origin}`;
const extract = (records, target) => active(records).filter(r => r.topic === target || r.id === target);

export function createProfileDesk({file}) {
  let pending;
  async function selection(target, question) {
    const rows = await access(file, false, all => extract(all, target).slice(-3));
    if (!rows.length) throw Error('没有符合这次选择的有效记录，未发送给模型。');
    return {question:question.trim(), excerpt:rows.map(r => `${r.date} · ${r.topic}：${r.text}`).join('\n')};
  }
  async function propose({topic, text:raw, corrects}) {
    if (pending) throw Error('先处理当前档案草案，再留下一条。');
    const text = clean(raw);
    return access(file, false, (all, before) => {
      const old = corrects ? active(all).find(r => r.id === corrects) : null;
      if (corrects && !old) throw Error('找不到该条有效记录；已订正的旧记录不能再次覆盖。');
      if (old && topic && topic !== old.topic) throw Error('订正必须属于原来这一类。');
      const target = old?.topic ?? topic;
      if (!topics.includes(target)) throw Error('请选择身体、心情、学业或生活。');
      if (active(all).some(r => r.topic === target && r.text === text)) return '档案已有这句话，没有重复写入。';
      const record = {date:localDay(), topic:target, id:'p-' + randomUUID().replaceAll('-', '').slice(0,12),
        text, corrects:old?.id, origin:'本人在本模块确认'};
      pending = { before, old, record };
      return '';
    });
  }
  return {
    get approval() { return Boolean(pending); },
    get preview() {
      if (!pending) return '';
      if (pending.read) return ['本次续谈将发给当前模块 Agent 的内容：',pending.read.question,pending.read.excerpt,'y 同意发送以上节选 · n 不发送'].join('\n\n');
      const {old, record} = pending;
      return ['个人档案 · ' + record.topic, ...(old ? ['订正原记录：' + old.text] : []),
        '将记为（' + record.date + '）：' + record.text,
        'y 写入正本 · n 不记 · o 修改措辞'].join('\n');
    },
    propose,
    async requestRead({topic,question}) {
      if (pending || !topics.includes(topic) || !question?.trim()) throw Error('无法为本次请求准备阅读预览。');
      pending={topic,read:await selection(topic,question)};
      return '';
    },
    cancelRead() { if (pending?.read) pending=null; },
    async command(raw) {
      const text = raw.trim(), record = /^\/profile\s+记\s+(身体|心情|学业|生活)\s+(.+)$/u.exec(text);
      if (record) return propose({topic:record[1], text:record[2]});
      const amend = /^\/profile\s+改\s+#?(p-[a-f0-9]{8,12})\s+(.+)$/u.exec(text);
      if (amend) return propose({corrects:amend[1], text:amend[2]});
      const topic = /^\/profile\s+(身体|心情|学业|生活)$/u.exec(text)?.[1];
      if (!topic) return help;
      const rows = await access(file, false, all => extract(all, topic).slice(-10).reverse());
      return ['个人档案 · ' + topic + '（仅本机显示）',
        ...rows.map(r => `${r.date} · ${r.id}\n${r.text}`), ...(rows.length ? [] : ['尚无记录。'])].join('\n\n');
    },
    async discuss(raw) {
      if (!/^\/profile\s+聊(?:\s|$)/u.test(raw.trim())) return null;
      const [, target, question] = /^\/profile\s+聊\s+#?([^\s]+)\s+([\s\S]+)$/u.exec(raw.trim()) ?? [];
      if (!(topics.includes(target) || idPattern.test(target)) || !question?.trim())
        throw Error('用法：/profile 聊 <类别或记录ID> <想聊的问题>。只发送所选片段。');
      return selection(target,question);
    },
    async decide(input) {
      if (!pending) return '';
      if (pending.read) {
        if (input === 'n') { pending=null; return '这次没有发送档案内容。'; }
        if (input !== 'y') return '请先核对节选，选择同意或不发送。';
        const {topic,read}=pending;
        const actual=await selection(topic,read.question);
        pending=null;
        return actual.excerpt===read.excerpt ? read : '档案在预览后已变更，这次没有发送。';
      }
      if (input === 'n') { pending = null; return '没有写入个人档案。'; }
      const revise = /^other\s+([\s\S]+)$/u.exec(input);
      if (revise) { pending.record.text = clean(revise[1]); return ''; }
      if (input !== 'y') return '';
      const draft = pending;
      const result = await locked(dirname(file), 'profile', () => access(file, true, async (all, source, fd) => {
        if (all.some(r => r.id === draft.record.id)) return '该记录已保存。';
        if (source !== draft.before) return '正本在预览后已改变。已保留原文，请重新预览。';
        await fd.appendFile((source.endsWith('\n') ? '\n' : '\n\n') + render(draft.record) + '\n', 'utf8');
        await fd.sync();
        return '个人档案已保存 · ' + draft.record.id;
      }), true);
      pending = null;
      return result;
    },
  };
}
