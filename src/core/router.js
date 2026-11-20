export function resolveIntent(_input, _modules) {
  return null;
}

const fold = (text) => text.normalize('NFKC').toLowerCase();
const wordChar = /[\p{Script=Latin}\p{Nd}_]/u;
const navigation = /^(?:(?:请|麻烦|帮我|带我|让我|我们|我想|能不能|可以)\s*)*(?:进入|切换到|切换至|切到|转到|打开|进|去)\s*(.+)$/u;

function navigationTarget(phrase, modules) {
  for (const name of [phrase, phrase.replace(/\s*模块$/u, '')]) {
    const matches = modules.filter(({ id, name: title, aliases }) =>
      [id, title, ...aliases].some((label) => label && fold(label.trim()) === name));
    if (matches.length) return matches;
  }
  return [];
}

function routeNavigation(input, modules, activeModule) {
  const text = fold(input.trim());
  const explicit = navigation.exec(text);
  if (!explicit && activeModule) return;

  const target = (explicit ? explicit[1].replace(/[。.!?]+$/u, '').replace(/(?:一下)?(?:可以吗|好吗|吧|吗|呢)?$/u, '') :
    text.replace(/[。.!]+$/u, '')).trim();
  let matches = navigationTarget(target, modules);
  let question;
  if (!matches.length && explicit) {
    const combined = /^(.+?)[,;:。]\s*\S/u.exec(explicit[1]);
    if (combined) {
      matches = navigationTarget(combined[1].trim(), modules);
      question = input;
    }
  }
  if (matches.length > 1) return { type: 'notice', text: `「${target}」对应多个模块，请用 /use 选择。` };
  if (matches.length === 1) return question === undefined
    ? { type: 'mount', module: matches[0] }
    : { type: 'mount', module: matches[0], text: question };
}

function mentions(text, alias) {
  const key = fold(alias.trim());
  if (!key) return false;
  const left = wordChar.test(key[0]);
  const right = wordChar.test(key.at(-1));
  for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + 1)) {
    // 汉字可直接贴着 xv6；拉丁别名不能是另一个英文标识的一部分。
    if (left && wordChar.test(text[i - 1] ?? '')) continue;
    if (right && wordChar.test(text[i + key.length] ?? '')) continue;
    return true;
  }
  return false;
}

function incidentCommand(text, activeModule) {
  if (/^\/incident\s+list$/.test(text)) return { type: 'incident', kind: 'list' };
  const add = /^\/incident\s+add\s+(.+)$/.exec(text);
  if (add) return { type: 'incident', kind: 'add', description: add[1] };
  const dismiss = /^\/incident\s+dismiss\s+(\S+)\s+(.+)$/.exec(text);
  if (dismiss) return { type: 'incident', kind: 'dismiss', id: dismiss[1], reason: dismiss[2] };
  if (/^\/incident\s+dismiss(?:\s|$)/.test(text)) {
    return { type: 'notice', text: '驳回需要理由：/incident dismiss <ID> <非空理由>。' };
  }
  const close = /^\/incident\s+close\s+(\S+)\s+(.+)$/.exec(text);
  if (close) return activeModule?.id === 'ops'
    ? { type: 'incident', kind: 'close', id: close[1], receipt: close[2] }
    : { type: 'notice', text: '请先用 /use ops 进入工程卫生模块，再提交回执结案。' };
  return { type: 'notice', text: '用法：/incident add <描述>；/incident list；/incident dismiss <ID> <理由>；/incident close <ID> <回执文件>。' };
}

export function routeInput(input, modules, activeModule) {
  const text = input.trim();
  if (!text) return { type: 'ignore' };
  if (text.startsWith('/')) {
    const [command, ...args] = text.split(/\s+/);
    if (command === '/list' && !args.length) return { type: 'lobby' };
    if (command === '/quit' && !args.length) return { type: 'quit' };
    if (command === '/edit') {
      const target = /^\/edit[ \t]+([^\r\n]+)$/u.exec(text)?.[1]?.trim();
      return target ? { type: 'edit', target } : { type: 'notice', text: '用法：/edit <文件别名或路径>' };
    }
    if (command === '/use' && args.length === 1) {
      const module = modules.find(({ id }) => id === args[0]);
      if (module) return { type: 'mount', module };
      return { type: 'notice', text: `没有模块「${args[0]}」。用 /list 查看可用模块。` };
    }
    if (command === '/close' && !args.length) {
      return activeModule ? { type: 'close' } : { type: 'notice', text: '请先进入模块再用 /close。' };
    }
    if (command === '/incident') return incidentCommand(text, activeModule);
    return { type: 'notice', text: '可用命令：/list、/use <模块>、/edit <文件>、/close、/incident、/quit。' };
  }
  const nav = routeNavigation(input, modules, activeModule);
  if (nav) return nav;
  if (activeModule) return { type: 'message', text: input };

  const normal = fold(text);
  const matches = modules.filter(({ aliases }) => aliases.some((alias) => mentions(normal, alias)));
  if (matches.length === 1) return { type: 'mount', module: matches[0], text: input };
  if (matches.length > 1) {
    return { type: 'notice', text: `别名命中多个模块：${matches.map(({ id }) => id).join('、')}。请用 /use 选择。` };
  }
  return resolveIntent(input, modules) ?? { type: 'choose' };
}
