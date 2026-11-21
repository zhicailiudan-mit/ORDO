import { widthOf } from './layout.js';
import { ink, palette } from './theme.js';
import { markLink } from './reference-links.js';
import { reference, webURL } from '../core/references.js';

const inline = /`([^`]+)`|\[([^\]\n]+)\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)|<?(https?:\/\/(?:[^\s<>()\[\]，。！？；、]|\([^()\s<>]*\))+)>?|\*\*([^\n]+?)\*\*/giu;
const tokens = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[，。！？；：、）》】」』）％]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、）》】」』）％]+/gu;
const closing = /^[，。！？；：、）》】」』）％]$/u;
const filename = /^(?:Makefile(?:\.[\w-]+)?|GNUmakefile|Kconfig|Dockerfile|README|LICENSE|\.(?:gitignore|gitattributes|editorconfig|env)|[\p{L}\p{N}_.@+-]+\.(?:c|h|cc|cpp|hpp|cxx|go|rs|s|asm|ld|o|so|a|ko|exe|dll|py|sh|ps1|js|mjs|cjs|ts|html|css|json|toml|ya?ml|md|rst|txt|log|pdf|pptx?|docx?|zip|deb|conf|cfg|ini|lock|csv|xml))(?::\d+(?::\d+|[-–]\d+)?|#L\d+(?:-L?\d+)?|#page=\d+)?$/iu;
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
        ? ink(before, foreground, options) + markLink(ink(token, palette.file, { ...options, underline: true }), token) + ink(after, foreground, options)
        : /^\s+$/u.test(word) ? word : ink(word, foreground, options);
      add(draw, word, closing.test(word));
    }
  }

  function render(value, strong) {
    let start = 0;
    for (const match of value.matchAll(inline)) {
      prose(value.slice(start, match.index), strong);
      const [, code, label, target, bareURL, emphasis] = match;
      if (code !== undefined) {
        const filePath = isFile(code.trim());
        const draw = filePath
          ? markLink(ink(code, palette.file, { bold: strong, underline: true }), code.trim())
          : ink(code, palette.sand, { bold: strong });
        add(draw, code);
      } else if (label !== undefined || bareURL) {
        const value = (target?.trim().replace(/\s+["'][^"']*["']$/u, '') ?? bareURL.replace(/[.,;!?]+$/u, ''))
          .replace(/^<(.+)>$/u, '$1');
        const caption = (label ?? value).replace(/`([^`]+)`/gu, '$1');
        const url = webURL(value);
        const badge = url ? ' ↗' : '';
        const draw = markLink(ink(caption, palette.file, { bold: strong, underline: true }) + ink(badge, palette.graphite), value);
        if (reference(value)) add(draw, caption + badge);
        else prose(caption, strong);
        if (bareURL?.length > value.length) prose(bareURL.slice(value.length), strong);
      } else render(emphasis, true);
      start = match.index + match[0].length;
    }
    prose(value.slice(start), strong);
  }

  if (formatting) render(text, bold);
  else prose(text, bold);
  return units;
}
