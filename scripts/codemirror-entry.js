import { basicSetup, minimalSetup } from 'codemirror';
import { Compartment, EditorState, StateField, Prec } from '@codemirror/state';
import { EditorView, Decoration, keymap, lineNumbers, placeholder as placeholderText } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { foldGutter, foldKeymap, bracketMatching, syntaxHighlighting, HighlightStyle, LanguageDescription } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { cpp } from '@codemirror/lang-cpp';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { tags } from '@lezer/highlight';

const languages = [
  ['C++', ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hxx'], cpp()],
  ['JavaScript', ['js', 'mjs', 'cjs', 'jsx'], javascript({ jsx: true })],
  ['TypeScript', ['ts', 'tsx'], javascript({ typescript: true, jsx: true })],
  ['Python', ['py'], python()], ['Rust', ['rs'], rust()], ['JSON', ['json'], json()], ['YAML', ['yaml', 'yml'], yaml()],
].map(([name, extensions, support]) => LanguageDescription.of({ name, extensions, alias: extensions, support }));
const markdownSupport = markdown({ codeLanguages: languages });
const themes = new Map();

function language(filename = '') {
  if (/\.(?:md|markdown)$/iu.test(filename)) return markdownSupport;
  return LanguageDescription.matchFilename(languages, filename)?.support ?? [];
}

function theme(dark) {
  if (themes.has(dark)) return themes.get(dark);
  const ink = dark ? '#f3f5f5' : '#191c1d', muted = dark ? '#a5adaf' : '#535f64';
  const signal = dark ? '#d5e1e7' : '#254861', green = dark ? '#9bd6ba' : '#22634c';
  const extension = [EditorView.theme({
    '&': { height: '100%', minHeight: '7rem', color: ink, colorScheme: dark ? 'dark' : 'light', backgroundColor: dark ? '#222425' : '#f1f2f2' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--mono, ui-monospace, monospace)', fontSize: '13px', lineHeight: '1.7' },
    '.cm-content': { padding: '10px 0', caretColor: signal },
    '.cm-line': { padding: '0 14px' },
    '.cm-gutters': { color: muted, backgroundColor: dark ? '#2e3031' : '#e1e3e3', borderColor: dark ? '#424648' : '#d4d8d9' },
    '.cm-cursor': { borderLeftColor: signal },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: dark ? '#353839' : '#e4e7e8' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: dark ? '#47565f' : '#cee0ec' },
    '.ordo-targetLine': { backgroundColor: dark ? '#343f45' : '#dae7ef', boxShadow: 'inset 3px 0 ' + signal },
    '.cm-panels': { color: ink, backgroundColor: dark ? '#2e3031' : '#e1e3e3' },
    '.cm-textfield, .cm-button': { color: ink, background: dark ? '#353839' : '#ffffff', borderColor: muted },
    '.cm-mergeView': { height: '100%', overflow: 'auto' },
    '.cm-mergeViewEditor': { minWidth: '0' },
  }, { dark }), syntaxHighlighting(HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword], color: signal },
    { tag: [tags.string, tags.regexp], color: green },
    { tag: [tags.number, tags.bool, tags.null], color: dark ? '#d8ac6c' : '#9a6418' },
    { tag: [tags.comment, tags.meta], color: muted },
    { tag: [tags.typeName, tags.className, tags.tagName, tags.propertyName, tags.attributeName], color: dark ? '#baccd6' : '#35546a' },
    { tag: tags.heading, color: signal, fontWeight: 'bold' },
    { tag: tags.link, color: green, textDecoration: 'underline' },
    { tag: tags.strong, fontWeight: 'bold' }, { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.invalid, color: dark ? '#e2624f' : '#b8412f' },
  ]))];
  themes.set(dark, extension);
  return extension;
}

function mount(parent) {
  if (!parent?.ownerDocument || typeof parent.appendChild !== 'function') throw TypeError('CodeMirror parent must be a DOM element.');
  const host = parent.ownerDocument.createElement('div');
  host.className = 'ordo-codemirror';
  parent.appendChild(host);
  // style-mod uses constructed stylesheets in a ShadowRoot: strict style-src 'self', no inline-style exemption.
  const root = host.attachShadow({ mode: 'open' });
  const sheet = new parent.ownerDocument.defaultView.CSSStyleSheet();
  sheet.replaceSync(':host { display: block; height: 100%; min-height: 0; } .cm-mergeView { height: 100%; overflow: auto; }');
  root.adoptedStyleSheets = [sheet];
  return { host, root };
}

const readonly = [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' })];
const readerSetup = [minimalSetup, lineNumbers(), foldGutter(), bracketMatching(), highlightSelectionMatches(),
  keymap.of([...searchKeymap, ...foldKeymap])];
const isDark = (parent, option) => option ?? parent.ownerDocument.documentElement.dataset.theme !== 'light';

function editorHandle(view, scope, extensions, afterSet = () => {}, palette) {
  let destroyed = false, currentTheme;
  const setTheme = dark => { currentTheme=dark;if(!destroyed && palette)view.dispatch({effects:palette.reconfigure(theme(dark))}); };
  return {
    view, host: scope.host, setTheme,
    getValue: () => view.state.doc.toString(),
    // Loading another asset resets undo and is deliberately silent (not a user edit/autosave).
    setValue(doc) {
      if (destroyed) throw Error('CodeMirror view has been destroyed.');
      view.setState(EditorState.create({ doc, extensions }));
      if(currentTheme!==undefined)setTheme(currentTheme);
      afterSet();
    },
    destroy() { if (!destroyed) { destroyed = true; view.destroy(); scope.host.remove(); } },
  };
}

function targetLines(range, startLine) {
  const [from, to] = typeof range === 'number' ? [range, range] : range ?? [];
  if (from === undefined) return [];
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) throw RangeError('highlightLines must be a positive line or inclusive [from, to].');
  const lineDecoration = Decoration.line({ class: 'ordo-targetLine' });
  function marks(state) {
    const found = [];
    for (let line = Math.max(1, from - startLine + 1); line <= Math.min(state.doc.lines, to - startLine + 1); line++) {
      found.push(lineDecoration.range(state.doc.line(line).from));
    }
    return Decoration.set(found);
  }
  return StateField.define({ create: marks, update: (value, transaction) => transaction.docChanged ? marks(transaction.state) : value,
    provide: field => EditorView.decorations.from(field) });
}

function selected(view, startLine) {
  const { from, to } = view.state.selection.main, doc = view.state.doc;
  const first = doc.lineAt(from), last = doc.lineAt(to > from ? to - 1 : to);
  return { text: doc.sliceString(from, to), from, to, fromLine: first.number + startLine - 1,
    toLine: last.number + startLine - 1, fromColumn: from - first.from + 1, toColumn: to - last.from + 1 };
}

/** highlightLines uses absolute, inclusive source line numbers; startLine labels a loaded fragment. */
export function createCodeViewer(parent, { doc = '', filename = '', startLine = 1, highlightLines, dark, onSelection } = {}) {
  if (!Number.isSafeInteger(startLine) || startLine < 1) throw RangeError('startLine must be positive.');
  const palette=new Compartment();
  const extensions = [readerSetup, readonly, language(filename), palette.of(theme(isDark(parent, dark))),
    lineNumbers({ formatNumber: line => String(line + startLine - 1) }), targetLines(highlightLines, startLine),
    EditorView.updateListener.of(update => { if (update.selectionSet || update.docChanged) onSelection?.(selected(update.view, startLine)); })];
  const scope = mount(parent), view = new EditorView({ parent: scope.root, root: scope.root, doc, extensions });
  function scrollToLine(line) {
    const local = line - startLine + 1;
    if (!Number.isInteger(local) || local < 1 || local > view.state.doc.lines) return false;
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(local).from, { y: 'center' }) });
    return true;
  }
  const initialLine = Array.isArray(highlightLines) ? highlightLines[0] : highlightLines;
  const handle = editorHandle(view, scope, extensions, () => { onSelection?.(selected(view, startLine)); if (initialLine) scrollToLine(initialLine); },palette);
  if (initialLine) scrollToLine(initialLine);
  return { ...handle, scrollToLine };
}

export function createCodeEditor(parent, { doc = '', filename = '', dark, placeholder = '', onChange, lineWrapping = false, prose = false } = {}) {
  const palette=new Compartment();
  const extensions = [basicSetup, language(filename), palette.of(theme(isDark(parent, dark))), placeholderText(placeholder),
    ...(lineWrapping ? [EditorView.lineWrapping] : []),
    ...(prose ? [Prec.highest(EditorView.theme({
      '&': { backgroundColor: 'var(--raise)', minHeight: '0' },
      '.cm-scroller': { fontFamily: 'var(--sans)', fontSize: '15px', lineHeight: '1.85' },
      '.cm-content': { padding: '24px 0', maxWidth: '80ch' },
      '.cm-line': { padding: '0 24px' },
      '.cm-gutters': { backgroundColor: 'var(--raise)', border: 'none', fontFamily: 'var(--mono)', fontSize: '11px' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
    }))] : []),
    keymap.of([indentWithTab]), EditorView.updateListener.of(update => { if (update.docChanged) onChange?.(update.state.doc.toString()); })];
  const scope = mount(parent), view = new EditorView({ parent: scope.root, root: scope.root, doc, extensions });
  return editorHandle(view, scope, extensions,undefined,palette);
}

/** Both sides are read-only. Switch layout without losing either source: setLayout('unified' | 'split'). */
export function createMergeViewer(parent, { before = '', after = '', filename = '', dark, layout = 'split' } = {}) {
  const palette=new Compartment();let darkMode=isDark(parent,dark);
  const scope = mount(parent), extensions = [readerSetup, readonly, language(filename), palette.of(theme(darkMode))];
  let current, mode, destroyed = false;
  function setTheme(value) {
    darkMode=value;
    const views=mode==='split'?[current.a,current.b]:[current];
    for(const view of views)view.dispatch({effects:palette.reconfigure(theme(value))});
  }
  function setLayout(next) {
    if (!['unified', 'split'].includes(next)) throw RangeError('Merge layout must be split or unified.');
    if (destroyed) throw Error('Merge view has been destroyed.');
    if (mode === next) return;
    current?.destroy(); scope.root.replaceChildren(); mode = next;
    current = next === 'unified'
      ? new EditorView({ parent: scope.root, root: scope.root, doc: after,
        extensions: [...extensions, unifiedMergeView({ original: before, mergeControls: false })] })
      : new MergeView({ parent: scope.root, root: scope.root, a: { doc: before, extensions }, b: { doc: after, extensions },
        highlightChanges: true, gutter: true });
    setTheme(darkMode);
  }
  setLayout(layout);
  return { host: scope.host, get view() { return current; }, get layout() { return mode; }, setLayout,
    setTheme, destroy() { if (!destroyed) { destroyed = true; current.destroy(); scope.host.remove(); } } };
}
