import { parseExamArgs } from './exam.js';
import { parseQuote } from './quotes.js';

export const findModule = (modules, id) => modules.find((module) => module.id === id);

function quoteCommand(text, module) {
  const argument = /^\/quote[ \t]+add[ \t]+([^\r\n]+)$/u.exec(text)?.[1];
  const global = /^--global(?:[ \t]+|$)/u.test(argument ?? '');
  const quote = argument && parseQuote(global ? argument.replace(/^--global[ \t]*/u, '') : argument);
  if (!quote) return { type: 'notice', text: '用法：/quote add [--global] <正文> | <出处>（出处可省略）' };
  if (!module && !global) return { type: 'notice', text: '请先进入模块，或用 /quote add --global 写入全局语录。' };
  return { type: 'quote', global, quote };
}

function examCommand(text, activeModule) {
  if (!activeModule) return { type: 'notice', text: '请先进入模块再用 /exam。' };
  if (activeModule.id === 'ops') return { type: 'notice', text: 'ops 不使用 EXAM；用 /incident list 查看债务，按实测回执结案。' };
  const parsed = parseExamArgs(text.slice('/exam'.length));
  if (parsed.error) return { type: 'notice', text: parsed.error };
  return { type: 'exam', ...parsed };
}

function incidentCommand(text, activeModule) {
  if (/^\/incident\s+list$/.test(text)) return { type: 'incident', kind: 'list' };
  const add = /^\/incident\s+add\s+(.+)$/.exec(text);
  if (add) return { type: 'incident', kind: 'add', description: add[1] };
  const reopen = /^\/incident\s+reopen\s+(\S+)\s+(.+)$/.exec(text);
  if (reopen) return { type: 'incident', kind: 'reopen', id: reopen[1], reason: reopen[2] };
  if (/^\/incident\s+reopen(?:\s|$)/.test(text)) {
    return { type: 'notice', text: '返工需要理由：/incident reopen <ID> <非空理由>。' };
  }
  const dismiss = /^\/incident\s+dismiss\s+(\S+)\s+(.+)$/.exec(text);
  if (dismiss) return { type: 'incident', kind: 'dismiss', id: dismiss[1], reason: dismiss[2] };
  if (/^\/incident\s+dismiss(?:\s|$)/.test(text)) {
    return { type: 'notice', text: '驳回需要理由：/incident dismiss <ID> <非空理由>。' };
  }
  const close = /^\/incident\s+close\s+(\S+)\s+(.+)$/.exec(text);
  if (close) return activeModule?.id === 'ops'
    ? { type: 'incident', kind: 'close', id: close[1], receipt: close[2] }
    : { type: 'notice', text: '请先用 /use ops 进入工程卫生模块，再提交回执结案。' };
  return { type: 'notice', text: '用法：/incident add <描述>；/incident list；/incident dismiss <ID> <理由>；/incident reopen <ID> <理由>；/incident close <ID> <回执文件>。' };
}

export function routeInput(input, modules, activeModule, { inExam = false } = {}) {
  const text = input.trim();
  if (!text) return { type: 'ignore' };
  if (text.startsWith('/')) {
    const [command, ...args] = text.split(/\s+/);
    if (command === '/list' && !args.length) return { type: 'lobby' };
    if (command === '/quit' && !args.length) return { type: 'quit' };
    if (command === '/open') {
      const target = /^\/open[ \t]+([^\r\n]+)$/u.exec(text)?.[1]?.trim();
      return target ? { type: 'open', target } : { type: 'notice', text: '用法：/open <文件、目录或别名>' };
    }
    if (command === '/use' && args.length === 1) {
      const module = findModule(modules, args[0]);
      if (module) return { type: 'mount', module };
      return { type: 'notice', text: `没有模块「${args[0]}」。用 /list 查看可用模块。` };
    }
    if (command === '/brief' && !args.length) {
      return activeModule ? { type: 'brief' } : { type: 'notice', text: '请先进入模块再用 /brief。' };
    }
    if (command === '/close' && (!args.length || (args.length === 1 && args[0] === 'review'))) {
      return activeModule ? { type: 'close', review: args[0] === 'review' } :
        { type: 'notice', text: '请先进入模块再用 /close。' };
    }
    if (command === '/exam') return examCommand(text, activeModule);
    if (command === '/profile') return activeModule?.profile ? {type:'profile', text} : {type:'notice',text:'当前模块没有绑定个人档案。'};
    if (command === '/evolve') {
      if (!activeModule) return { type: 'notice', text: '请先进入要复盘的模块。' };
      if (inExam) return { type: 'notice', text: '考核结束后可查看模块复盘。' };
      if (args.length === 0 || args.length === 1 && ['undo', 'on', 'off', 'retry'].includes(args[0])) {
        return { type: 'evolve', command: args[0] ?? 'view' };
      }
      return { type: 'notice', text: '用法：/evolve 查看改进；/evolve undo 撤回最近的自动方法更新。' };
    }
    if (command === '/explain' && !args.length && inExam) return { type: 'exam', action: 'end' };
    if (command === '/incident') return incidentCommand(text, activeModule);
    if (command === '/quote') return quoteCommand(text, activeModule);
    return { type: 'notice', text: '可用命令：/list、/use <模块>、/exam、/open <目标>、/paste、/brief、/close、/evolve、/incident、/quote、/quit。' };
  }
  if (activeModule) return { type: 'message', text: input };
  if (/^[0-9]+$/u.test(text)) {
    const module = modules[Number(text) - 1];
    return module ? { type: 'mount', module }
      : { type: 'notice', text: '没有这个编号，请输入大厅列表显示的编号。' };
  }
  if (text.startsWith('@')) {
    const address = /^\s*@(\S+)\s+(\S[\s\S]*)$/u.exec(input);
    if (!address) return { type: 'notice', text: '用法：@<模块 ID> <问题>。只进模块可输入编号。' };
    const module = findModule(modules, address[1]);
    return module ? { type: 'mount', module, text: address[2] }
      : { type: 'notice', text: '没有模块「' + address[1] + '」。请使用大厅显示的模块 ID。' };
  }
  return { type: 'choose' };
}
