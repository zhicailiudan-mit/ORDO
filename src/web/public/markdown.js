const controls = 'if else for while do switch case match default break continue return goto try catch throw finally';
const dialects = new Map([
  ...['c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'objc'].map((n) => [n, {
    kw: controls + ' asm const static inline extern register volatile typedef restrict sizeof alignof auto enum struct union class template typename namespace using public private protected virtual new delete noexcept constexpr',
    type: 'bool char short int long signed unsigned float double void size_t ssize_t intptr_t uintptr_t',
    com: '//', block: true, dir: true,
  }]),
  ...['rust', 'rs'].map((n) => [n, {
    kw: controls + ' fn let mut pub impl trait struct enum use mod crate self super where as type const static unsafe async await dyn ref move',
    type: 'bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64',
    com: '//', block: true,
  }]),
  ...['javascript', 'js', 'typescript', 'ts', 'json', 'jsonc', 'jsx', 'tsx'].map((n) => [n, {
    kw: controls + ' const let var function class extends import export from as async await new typeof this super in of instanceof yield interface type implements readonly',
    type: 'string number boolean unknown never void any object bigint symbol undefined',
    com: '//', block: true, bt: true,
  }]),
  ...['python', 'py'].map((n) => [n, {
    kw: controls + ' def class elif except raise with as from import async await and or not is in lambda pass del global nonlocal assert yield',
    type: 'str int float bool bytes list tuple dict set range',
    com: '#',
  }]),
  ...['bash', 'sh', 'shell', 'zsh', 'powershell', 'ps1'].map((n) => [n, {
    kw: controls + ' then fi elif esac done function local export set unset source trap echo printf cd exit',
    type: '', com: '#', bt: true,
  }]),
  ...['asm', 'assembly', 's', 'gas', 'nasm'].map((n) => [n, { kw: '', type: '', com: '#|;|//', asm: true }]),
]);

const inlinePattern = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()]|\([^()\s]*\))+)\)|\*\*([^\n]+?)\*\*/giu;
const filenamePattern = /^(?:Makefile(?:\.[\w-]+)?|GNUmakefile|Kconfig|Dockerfile|README|LICENSE|\.(?:gitignore|gitattributes|editorconfig|env)|[\p{L}\p{N}_.@+-]+\.(?:c|h|cc|cpp|hpp|cxx|go|rs|s|asm|ld|o|so|a|ko|exe|dll|py|sh|ps1|js|mjs|cjs|ts|html|css|json|toml|ya?ml|md|rst|txt|log|pdf|zip|conf|cfg|ini|lock|csv|xml))(?::\d+|#L\d+)?$/iu;
const explicitPath = /^(?:[A-Za-z]:[\\/]|(?:\.{1,2}|~)[\\/]|\/(?:proc|sys|dev|etc|tmp|usr|home|var|bin|mnt|boot|run)(?:\/|$))/u;
const fencePattern = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const headingPattern = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u;

function isFileToken(value) {
  if (!value || value.includes('://')) return false;
  if (explicitPath.test(value)) return true;
  const parts = value.split(/[\\/]/u);
  return filenamePattern.test(parts.at(-1)) || (parts.length > 1 && value.endsWith('/'));
}

function span(text, cls) {
  const el = document.createElement('span');
  el.className = cls;
  el.textContent = text;
  return el;
}

const numberedRef = /^(.*?)(?::|#L)([1-9]\d{0,7})(?:[-–](?:L)?[1-9]\d{0,7})?$/u;
function sourceRef(value,label=value) {
  const match=numberedRef.exec(value);
  if(!match || !isFileToken(match[1]) || /\s/u.test(match[1]) || !/[\p{L}_]/u.test(match[1]))return null;
  const b=document.createElement('button');
  b.type='button';b.className='source-ref';b.dataset.sourceRef=value;b.textContent=label;b.title='引用 '+value;
  b.setAttribute('aria-label',b.title);return b;
}
function appendPlainWithPaths(parent, text) {
  if (!text) return;
  const parts = text.split(/(\s+)/u);
  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/u.test(part)) {
      parent.appendChild(document.createTextNode(part));
      continue;
    }
    const m = /^([('"\[{（【]*)(.*?)([.:;,!?'"\])}，。！？；：、）】]*)$/u.exec(part);
    if (m && m[2] && isFileToken(m[2])) {
      if (m[1]) parent.appendChild(document.createTextNode(m[1]));
      parent.appendChild(sourceRef(m[2]) || span(m[2], 'md-file'));
      if (m[3]) parent.appendChild(document.createTextNode(m[3]));
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

function appendInline(parent, text) {
  let cursor = 0;
  for (const match of text.matchAll(inlinePattern)) {
    appendPlainWithPaths(parent, text.slice(cursor, match.index));
    const [, code, label, target, strong] = match;
    if (code !== undefined) {
      const el = document.createElement('code');
      el.className = isFileToken(code.trim()) ? 'md-file' : 'md-inline-code';
      el.textContent = code;
      parent.appendChild(sourceRef(code.trim()) || el);
    } else if (label !== undefined) {
      let safeUrl;
      try {
        const u = new URL(target);
        if (u.protocol === 'http:' || u.protocol === 'https:') safeUrl = u.href;
      } catch { /* ignore invalid URL */ }
      if (safeUrl) {
        const a = document.createElement('a');
        a.className = 'md-link';
        a.href = safeUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label + ' ↗';
        parent.appendChild(a);
      } else {
        appendPlainWithPaths(parent, label);
      }
    } else if (strong !== undefined) {
      const b = document.createElement('strong');
      appendInline(b, strong);
      parent.appendChild(b);
    }
    cursor = match.index + match[0].length;
  }
  appendPlainWithPaths(parent, text.slice(cursor));
}

function highlightCode(codeEl, lines, lang, file) {
  const profile = dialects.get((lang || '').split(/\s/u, 1)[0].toLowerCase());
  if (!profile) {
    codeEl.textContent = lines.join('\n');
    return;
  }
  const kw = new Set(profile.kw.split(' ').filter(Boolean));
  const types = new Set(profile.type.split(' ').filter(Boolean));
  const pattern = new RegExp([
    `(?<com>(?:${profile.com}).*)`,
    profile.block && '(?<blk>/\\*)',
    profile.dir && '(?<dir>^\\s*#\\s*\\w+)',
    `(?<str>"(?:\\\\.|[^"\\\\])*"?|'(?:\\\\.|[^'\\\\])*'?${profile.bt ? '|`(?:\\\\.|[^`\\\\])*`?' : ''})`,
    '(?<num>\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.[\\d_]+)?(?:[eE][+-]?\\d+)?)\\b)',
    '(?<word>[A-Za-z_$][\\w$]*)',
  ].filter(Boolean).join('|'), 'gu');

  let inBlock = false;
  const frag = document.createDocumentFragment();
  lines.forEach((raw, idx) => {
    if (idx > 0) frag.appendChild(document.createTextNode('\n'));
    const gutter = /^ *\d{1,7} {2}/u.exec(raw)?.[0] ?? '';
    if (gutter) {
      const ref = file && sourceRef(file + ':' + gutter.trim(), gutter);
      if(ref) ref.classList.add('tok-gutter');
      frag.appendChild(ref || span(gutter, 'tok-gutter'));
    }
    const line = raw.slice(gutter.length);
    let cursor = 0;
    const addComment = (start) => {
      const close = line.indexOf('*/', start);
      inBlock = close < 0;
      const end = inBlock ? line.length : close + 2;
      frag.appendChild(span(line.slice(cursor, end), 'tok-com'));
      cursor = end;
    };
    if (inBlock) addComment(0);
    pattern.lastIndex = cursor;
    for (let m; (m = pattern.exec(line));) {
      if (m.index > cursor) frag.appendChild(document.createTextNode(line.slice(cursor, m.index)));
      cursor = m.index;
      const g = m.groups;
      if (g.blk) {
        addComment(pattern.lastIndex);
        pattern.lastIndex = cursor;
        continue;
      }
      const tail = line.slice(pattern.lastIndex);
      const tagged = g.word && /\b(?:struct|enum|union|class)\s+$/u.test(line.slice(0, cursor));
      const cls = g.com ? 'tok-com' : g.dir ? 'tok-dir' : g.str ? 'tok-str' : g.num ? 'tok-num'
        : kw.has(g.word) ? 'tok-kw'
          : tagged || types.has(g.word) || /_t$/u.test(g.word) ? 'tok-type'
            : /^(?:[A-Z_][A-Z\d_]{1,}|true|false|null|None)$/u.test(g.word) ? 'tok-num'
              : /^\s*\(/u.test(tail) || (profile.asm && /^\s*$/u.test(line.slice(0, cursor))) ? 'tok-call' : '';
      frag.appendChild(cls ? span(m[0], cls) : document.createTextNode(m[0]));
      cursor = pattern.lastIndex;
    }
    if (cursor < line.length) frag.appendChild(document.createTextNode(line.slice(cursor)));
  });
  codeEl.appendChild(frag);
}

function buildCodeBlock(lang, lines, caption) {
  const wrap = document.createElement('div');
  wrap.className = 'code-wrap';
  const head = document.createElement('div');
  head.className = 'code-head';
  const tag = document.createElement('span');
  // Associate a gutter with a file only when the fence or its own caption names that file.
  const tokens=lang.split(/\s+/u);
  const clean=String(caption||'').trim().replace(/^[`*]+|[`*:：]+$/gu,'');
  const path=tokens.find(t=>isFileToken(t)) || (isFileToken(clean) && !/\s/u.test(clean) ? clean : '');
  const file=path.replace(/(?::|#L)\d+(?:[-–]L?\d+)?$/u,'');
  tag.textContent=lang || 'code';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'code-copy';
  copyBtn.textContent = '复制';
  const rawCode = lines.join('\n');
  copyBtn.addEventListener('click', () => {
    const done = () => {
      copyBtn.textContent = '已复制';
      setTimeout(() => { copyBtn.textContent = '复制'; }, 1400);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(rawCode).then(done).catch(() => {});
    }
  });
  head.append(tag, copyBtn);
  if (file === 'goal.md') {
    const preview = document.createElement('button');
    preview.type = 'button'; preview.className = 'code-goal-preview'; preview.textContent = '预览目标草案';
    preview.addEventListener('click', () => wrap.dispatchEvent(new CustomEvent('ordo:goal-draft', { bubbles: true, detail: { content: rawCode } })));
    head.append(preview);
  }

  const pre = document.createElement('pre');
  pre.className = 'code-pre';
  const code = document.createElement('code');
  highlightCode(code, lines, lang, file);
  pre.appendChild(code);
  wrap.append(head, pre);
  return wrap;
}

const tableCells = (line = '') => !line.includes('|') ? []
  : line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/u).map((c) => c.trim().replace(/\\\|/g, '|'));

export function renderMarkdown(source) {
  const frag = document.createDocumentFragment();
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = fencePattern.exec(line);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2].trim();
      const body = [];
      const caption=lines[i-1];
      i++;
      while (i < lines.length) {
        const close = fencePattern.exec(lines[i]);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length && !close[2].trim()) {
          i++;
          break;
        }
        body.push(lines[i++]);
      }
      frag.appendChild(buildCodeBlock(lang, body, caption));
      continue;
    }

    const head = headingPattern.exec(line);
    if (head) {
      const h = document.createElement(`h${head[1].length}`);
      appendInline(h, head[2]);
      frag.appendChild(h);
      i++;
      continue;
    }

    if (/^ {0,3}(?:[-*_]\s*){3,}$/u.test(line)) {
      frag.appendChild(document.createElement('hr'));
      i++;
      continue;
    }

    const headers = tableCells(line);
    const sep = tableCells(lines[i + 1]);
    if (headers.length > 1 && headers.length === sep.length && sep.every((c) => /^:?-{3,}:?$/u.test(c))) {
      const scroller = document.createElement('div');
      scroller.className = 'table-scroll';
      const table = document.createElement('table');
      table.className = 'md-table';
      const thead = document.createElement('thead');
      const tr = document.createElement('tr');
      for (const hCell of headers) {
        const th = document.createElement('th');
        appendInline(th, hCell);
        tr.appendChild(th);
      }
      thead.appendChild(tr);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      i += 2;
      while (i < lines.length && tableCells(lines[i]).length > 1) {
        const row = document.createElement('tr');
        const cells = tableCells(lines[i++]);
        for (let c = 0; c < headers.length; c++) {
          const td = document.createElement('td');
          appendInline(td, cells[c] ?? '');
          row.appendChild(td);
        }
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
      scroller.appendChild(table);
      frag.appendChild(scroller);
      continue;
    }

    if (/^ {0,3}>\s?/u.test(line)) {
      const bq = document.createElement('blockquote');
      const parts = [];
      while (i < lines.length && /^ {0,3}>\s?/u.test(lines[i])) {
        parts.push(lines[i++].replace(/^ {0,3}>\s?/u, ''));
      }
      const p = document.createElement('p');
      appendInline(p, parts.join('\n'));
      bq.appendChild(p);
      frag.appendChild(bq);
      continue;
    }

    const listMatch = /^ {0,3}([-+*]|\d+[.)])\s+(.*)$/u.exec(line);
    if (listMatch) {
      const ordered = /^\d/u.test(listMatch[1]);
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const item = /^ {0,3}([-+*]|\d+[.)])\s+(.*)$/u.exec(lines[i]);
        if (!item || (/^\d/u.test(item[1]) !== ordered)) break;
        const li = document.createElement('li');
        appendInline(li, item[2]);
        list.appendChild(li);
        i++;
      }
      frag.appendChild(list);
      continue;
    }

    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !fencePattern.test(lines[i]) &&
      !headingPattern.test(lines[i]) &&
      !/^ {0,3}(?:[-*_]\s*){3,}$/u.test(lines[i]) &&
      !/^ {0,3}>\s?/u.test(lines[i]) &&
      !/^ {0,3}(?:[-+*]|\d+[.)])\s+/u.test(lines[i])
    ) {
      para.push(lines[i++]);
    }
    const p = document.createElement('p');
    para.forEach((segment, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      appendInline(p, segment);
    });
    frag.appendChild(p);
  }

  return frag;
}
