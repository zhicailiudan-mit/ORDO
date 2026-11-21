import { ink, palette } from './theme.js';

const controls = 'if else for while do switch case match default break continue return goto try catch throw finally';
const c = {
  keyword: controls + ' asm const static inline extern register volatile typedef restrict sizeof alignof auto enum struct union class template typename namespace using public private protected virtual new delete noexcept constexpr',
  type: 'bool char short int long signed unsigned float double void size_t ssize_t intptr_t uintptr_t',
  comment: '//', block: true, directive: true,
};
const rust = {
  keyword: controls + ' fn let mut pub impl trait struct enum use mod crate self super where as type const static unsafe async await dyn ref move',
  type: 'bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64',
  comment: '//', block: true,
};
const script = {
  keyword: controls + ' const let var function class extends import export from as async await new typeof this super in of instanceof yield interface type implements readonly',
  type: 'string number boolean unknown never void any object bigint symbol undefined',
  comment: '//', block: true, backtick: true,
};
const python = {
  keyword: controls + ' def class elif except raise with as from import async await and or not is in lambda pass del global nonlocal assert yield',
  type: 'str int float bool bytes list tuple dict set range',
  comment: '#',
};
const shell = {
  keyword: controls + ' then fi elif esac done function local export set unset source trap echo printf cd exit',
  type: '', comment: '#', backtick: true,
};
const assembly = { keyword: '', type: '', comment: '#|;|//', assembly: true };
const dialects = new Map([
  ...['c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'objc'].map((name) => [name, c]),
  ...['rust', 'rs'].map((name) => [name, rust]),
  ...['javascript', 'js', 'typescript', 'ts', 'json', 'jsonc', 'jsx', 'tsx'].map((name) => [name, script]),
  ...['python', 'py'].map((name) => [name, python]),
  ...['bash', 'sh', 'shell', 'zsh', 'powershell', 'ps1'].map((name) => [name, shell]),
  ...['asm', 'assembly', 's', 'gas', 'nasm'].map((name) => [name, assembly]),
]);
const quoted = String.raw`"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?`;
const number = String.raw`\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)\b`;
const word = String.raw`[A-Za-z_$][\w$]*`;

export function codeHighlighter(info, base) {
  const profile = dialects.get(info.split(/\s/u, 1)[0].toLowerCase());
  if (!profile) return;
  const p = palette.syntax;
  const keywords = new Set(profile.keyword.split(' ')), types = new Set(profile.type.split(' '));
  const pattern = new RegExp([
    '(?<comment>(?:' + profile.comment + ').*)',
    profile.block && '(?<block>/\\*)',
    profile.directive && '(?<directive>^\\s*#\\s*\\w+)',
    '(?<string>' + quoted + (profile.backtick ? '|`(?:\\\\.|[^`\\\\])*`?' : '') + ')',
    '(?<number>' + number + ')', '(?<word>' + word + ')',
  ].filter(Boolean).join('|'), 'gu');
  let block = false;

  return (raw) => {
    // Keep source line-number gutters outside the lexer.
    const gutter = /^ *\d{1,7} {2}/u.exec(raw)?.[0] ?? '';
    const line = raw.slice(gutter.length);
    let draw = ink(gutter, palette.dim);
    let cursor = 0;
    function paintComment(start) {
      const close = line.indexOf('*/', start);
      block = close < 0;
      const end = block ? line.length : close + 2;
      draw += ink(line.slice(cursor, end), p.comment);
      cursor = end;
    }
    if (block) paintComment(0);
    pattern.lastIndex = cursor;
    for (let match; (match = pattern.exec(line));) {
      const { comment, block: opening, directive, string, number: numeric, word: name } = match.groups;
      draw += ink(line.slice(cursor, match.index), base);
      cursor = match.index;
      if (opening) {
        paintComment(pattern.lastIndex);
        pattern.lastIndex = cursor;
        continue;
      }
      const tail = line.slice(pattern.lastIndex);
      const taggedType = name && /\b(?:struct|enum|union|class)\s+$/u.test(line.slice(0, cursor));
      const isKeyword = keywords.has(name);
      const color = comment ? p.comment : directive ? p.directive : string ? p.string : numeric ? p.number
        : isKeyword ? p.keyword : taggedType || types.has(name) || /_t$/u.test(name) ? p.type
          : /^(?:[A-Z_][A-Z\d_]{1,}|true|false|null|None)$/u.test(name) ? p.number
            : /^\s*\(/u.test(tail) || profile.assembly && /^\s*$/u.test(line.slice(0, cursor)) ? p.call : base;
      draw += ink(match[0], color, { bold: isKeyword });
      cursor = pattern.lastIndex;
    }
    return { draw: draw + ink(line.slice(cursor), base), gutter };
  };
}
