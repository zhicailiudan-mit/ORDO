import { widthOf } from './layout.js';
import { ink, palette } from './theme.js';

const inline = /`([^`]+)`|\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()]|\([^()\s]*\))+)\)|\*\*([^\n]+?)\*\*/giu;
const tokens = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[，。！？；：、）》】」』）％]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、）》】」』）％]+/gu;
const closing = /^[，。！？；：、）》】」』）％]$/u;
const filename = /^(?:Makefile(?:\.[\w-]+)?|GNUmakefile|Kconfig|Dockerfile|README|LICENSE|\.(?:gitignore|gitattributes|editorconfig|env)|[\p{L}\p{N}_.@+-]+\.(?:c|h|cc|cpp|hpp|cxx|go|rs|s|asm|ld|o|so|a|ko|exe|dll|py|sh|ps1|js|mjs|cjs|ts|html|css|json|toml|ya?ml|md|rst|txt|log|pdf|zip|deb|conf|cfg|ini|lock|csv|xml))(?::\d+|#L\d+)?$/iu;
const explicitPath = /^(?:[A-Za-z]:[\\/]|\\\\|(?:\.{1,2}|~)[\\/]|\/(?:proc|sys|dev|etc|tmp|usr|home|var|bin|mnt|boot|run)(?:\/|$))/u;

function isFile(value) {
  if (explicitPath.test(value)) return true;
  const parts = value.split(/[\\/]/u);
  return !value.includes('://') && (filename.test(parts.at(-1)) || (parts.length > 1 && value.endsWith('/')));
}

export function inlineUnits(text, color, formatting, bold = false) {
  const units = [];
  const add = (draw, value, join = false) => {
    const size = widthOf(value);
    const previous = units.at(-1);
    if (join && previous && !previous.space) {
      previous.draw += draw;
      previous.size += size;
    } else units.push({ draw, size, space: /^\s+$/u.test(value) });
  };

  function prose(value, strong) {
    for (const word of value.match(tokens) ?? []) {
      const options = { bold: strong };
      const foreground = strong ? palette.bone : color;
      const [, before, token, after] = /^([('"\[{]*)(.*?)([.:;,!?'"\])}]*)$/u.exec(word) ?? [];
      const draw = formatting && token && isFile(token)
        ? ink(before, foreground, options) + ink(token, palette.file, { ...options, underline: true }) + ink(after, foreground, options)
        : /^\s+$/u.test(word) ? word : ink(word, foreground, options);
      add(draw, word, closing.test(word));
    }
  }

  function render(value, strong) {
    let start = 0;
    for (const match of value.matchAll(inline)) {
      prose(value.slice(start, match.index), strong);
      const [, code, label, target, emphasis] = match;
      if (code !== undefined) {
        const filePath = isFile(code.trim());
        const draw = filePath
          ? ink(code, palette.file, { bold: strong, underline: true })
          : ink(code, palette.sand, { bold: strong });
        add(draw, code);
      } else if (label !== undefined) {
        let url;
        try { url = new URL(target).href; } catch {}
        if (url) {
          const caption = label + ' ↗';
          add(
            `\x1b]8;;${url}\x1b\\` +
            ink(label, palette.file, { bold: strong, underline: true }) +
            ink(' ↗', palette.graphite) +
            '\x1b]8;;\x1b\\',
            caption,
          );
        } else prose(label, strong);
      } else render(emphasis, true);
      start = match.index + match[0].length;
    }
    prose(value.slice(start), strong);
  }

  if (formatting) render(text, bold);
  else prose(text, bold);
  return units;
}
