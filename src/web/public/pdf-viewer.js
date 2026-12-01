import { el } from './detail-ui.js';

let library;
const loadPdf = () => library ??= import('./vendor/pdf/pdf.js').catch(error => { library = null; throw error; });

// A native scroll surface with page-sized placeholders; only nearby pages own bitmaps/text layers.
export function mountPdfViewer(root, { url, page = 1, signal, state = {}, toolbar: externalToolbar, onPage, onSelection, onError }) {
  let doc, loading, dead = false, current = page, zoom = state.zoom || 'fit';
  let timer, scrollFrame, generation = 0, running = 0, firstSize;
  const sheets = [], jobs = new Map();
  const toolbar = externalToolbar || el('div', 'pdf-viewer-toolbar');
  const tools = el('div', 'pdf-viewer-tools');
  const outline = el('select', 'field-select pdf-outline'); outline.setAttribute('aria-label', 'PDF 目录'); outline.hidden = true;
  const scale = el('select', 'field-select'); scale.setAttribute('aria-label', 'PDF 缩放');
  for (const [value, label] of [['fit', '适合宽度'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%'], ['2', '200%']]) {
    const option = el('option', '', label); option.value = value; scale.append(option);
  }
  scale.value = zoom;
  const status = el('span', 'studio-sub', '加载 PDF…'); status.setAttribute('role', 'status');
  tools.append(outline, scale, status); toolbar.append(tools);
  const viewport = el('div', 'pdf-page-viewport'); viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', 'PDF 连续阅读，可滚动翻页与选取文字');
  root.replaceChildren(...(externalToolbar ? [] : [toolbar]), viewport);
  const clamp = number => Math.max(1, Math.min(doc?.numPages || 1, Math.trunc(Number(number)) || 1));
  const top = sheet => sheet.offsetTop;
  function locate(y) {
    let a = 0, b = sheets.length - 1;
    while (a < b) { const m = Math.ceil((a + b) / 2); if (top(sheets[m]) <= y) a = m; else b = m - 1; }
    return a;
  }
  function position() {
    if (!sheets.length) return { topPage: page, pageOffset: state.pageOffset || 0 };
    const index = locate(viewport.scrollTop);
    return { topPage: index + 1, pageOffset: Math.max(0, (viewport.scrollTop - top(sheets[index])) / sheets[index].offsetHeight) };
  }
  function remember() { Object.assign(state, position(), { page: current, zoom }); }
  function selectPage(number) {
    number = clamp(number);
    const changed = current !== number || !root.dataset.pdfPage;
    current = number; state.page = number; root.dataset.pdfPage = String(number);
    status.textContent = `${number} / ${doc.numPages} 页`;
    if (sheets[number - 1]?.dataset.noText) status.textContent += ' · 无可选文字';
    if (changed) onPage?.(number, doc.numPages);
  }
  function release(number) {
    const job = jobs.get(number); if (!job) return;
    jobs.delete(number); job.cancelled = true; job.render?.cancel(); job.text?.cancel();
    sheets[number - 1]?.replaceChildren();
    if (job.done) job.pdfPage?.cleanup();
  }
  function sizeSheet(sheet, size = firstSize) {
    const factor = zoom === 'fit' ? Math.max(.15, (viewport.clientWidth - 40) / size.width) : Number(zoom);
    const width = size.width * Math.min(3, factor), height = size.height * Math.min(3, factor);
    sheet.style.width = width + 'px'; sheet.style.height = height + 'px';
    sheet.dataset.scale = String(width / size.width);
  }
  async function paint(number, revision) {
    const sheet = sheets[number - 1], job = { cancelled: false, done: false }; jobs.set(number, job); running++;
    const valid = () => !dead && !job.cancelled && revision === generation;
    try {
      const pdfPage = job.pdfPage = await doc.getPage(number); if (!valid()) return;
      const base = pdfPage.getViewport({ scale: 1 }); sheet.pdfSize = base;
      const anchor = position(); sizeSheet(sheet, base);
      if (number <= anchor.topPage) viewport.scrollTop = top(sheets[anchor.topPage - 1]) + anchor.pageOffset * sheets[anchor.topPage - 1].offsetHeight;
      const view = pdfPage.getViewport({ scale: Number(sheet.dataset.scale) });
      const content = el('div', 'pdf-page-content'), canvas = el('canvas'), text = el('div', 'textLayer');
      content.style.setProperty('--total-scale-factor', String(view.scale));
      const pixels = Math.min(devicePixelRatio || 1, 2, Math.sqrt(9000000 / (view.width * view.height)));
      canvas.width = Math.floor(view.width * pixels); canvas.height = Math.floor(view.height * pixels);
      canvas.style.width = view.width + 'px'; canvas.style.height = view.height + 'px'; content.append(canvas, text);
      job.render = pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport: view, transform: [pixels, 0, 0, pixels, 0, 0], background: '#ffffff' });
      await job.render.promise; if (!valid()) return;
      const textContent = await pdfPage.getTextContent(); if (!valid()) return;
      const { TextLayer } = await loadPdf();
      job.text = new TextLayer({ textContentSource: textContent, container: text, viewport: view });
      await job.text.render(); if (!valid()) return;
      if (!textContent.items.some(item => item.str?.trim())) sheet.dataset.noText = 'true';
      sheet.replaceChildren(content); sheet.dataset.rendered = 'true'; job.done = true;
      if (number === current) selectPage(current);
    } catch (error) {
      if (!valid() || ['RenderingCancelledException', 'AbortException'].includes(error.name)) return;
      sheet.replaceChildren(el('p', 'pdf-page-error', '此页未能渲染'));
      status.textContent = error.message || '此页未能渲染'; onError?.(error);
    } finally { running--; if (!valid()) job.pdfPage?.cleanup(); if (!dead) schedule(); }
  }
  function schedule() {
    if (!doc || dead || !sheets.length) return;
    const first = Math.max(1, locate(viewport.scrollTop) /* one page before */);
    const last = Math.min(doc.numPages, locate(viewport.scrollTop + viewport.clientHeight) + 2);
    // Render visible pages first, then a small read-ahead window. No whole-document canvas allocation.
    for (const number of jobs.keys()) if (number < first || number > last) { release(number); delete sheets[number - 1].dataset.rendered; }
    const order = [...Array(last - first + 1)].map((_, i) => first + i).sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    for (const number of order) { if (running >= 2) break; if (!jobs.has(number)) void paint(number, generation); }
  }
  function scroll() {
    if (scrollFrame || !doc) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      const y = viewport.scrollTop, end = y + viewport.clientHeight;
      let best = current, visible = -1;
      for (let i = locate(y); i <= locate(end); i++) {
        const overlap = Math.min(end, top(sheets[i]) + sheets[i].offsetHeight) - Math.max(y, top(sheets[i]));
        if (overlap > visible) { visible = overlap; best = i + 1; }
      }
      selectPage(best);
      remember(); schedule();
    });
  }
  function goToPage(number) {
    if (!doc) { current = number; return; }
    selectPage(number); viewport.scrollTop = Math.max(0, top(sheets[current - 1])); remember(); schedule();
  }
  function resize() {
    if (!doc || dead || !sheets.length) return;
    const anchor = position(); generation++;
    for (const number of [...jobs.keys()]) release(number);
    for (const sheet of sheets) { delete sheet.dataset.rendered; sizeSheet(sheet, sheet.pdfSize); }
    viewport.scrollTop = top(sheets[anchor.topPage - 1]) + anchor.pageOffset * sheets[anchor.topPage - 1].offsetHeight;
    remember(); schedule();
  }
  function selectText() {
    const selection = window.getSelection();
    const parent = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-pdf-page-number]');
    const a = parent(selection?.anchorNode), b = parent(selection?.focusNode);
    if (!a || !b || !viewport.contains(a) || !viewport.contains(b)) return;
    if (a !== b) { onSelection?.('', current, { reason: 'multiple-pages' }); return; }
    const text = selection.toString().trim(), number = Number(a.dataset.pdfPageNumber);
    if (text) selectPage(number);
    onSelection?.(text, number);
  }
  viewport.addEventListener('scroll', scroll, { passive: true });
  for (const name of ['mouseup', 'keyup', 'touchend']) viewport.addEventListener(name, selectText);
  scale.onchange = () => { zoom = scale.value; state.zoom = zoom; resize(); };
  const observer = new ResizeObserver(() => { clearTimeout(timer); if (doc && zoom === 'fit') timer = setTimeout(resize, 100); });
  observer.observe(viewport);
  async function init() {
    try {
      const pdf = await loadPdf(); if (dead) return;
      pdf.GlobalWorkerOptions.workerSrc = '/vendor/pdf/worker.js';
      loading = pdf.getDocument({ url, isEvalSupported: false, useWasm: false, disableFontFace: true,
        cMapUrl: '/vendor/pdf/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdf/standard_fonts/' });
      loading.onPassword = (update, reason) => {
        const form = el('form', 'pdf-password'), input = el('input', 'text-field'); input.type = 'password'; input.autocomplete = 'off'; input.setAttribute('aria-label', 'PDF 密码');
        const submit = el('button', 'btn btn-ghost', reason === 2 ? '密码不正确，重试' : '解锁 PDF'); submit.type = 'submit'; form.append(input, submit);
        viewport.replaceChildren(form); form.onsubmit = e => { e.preventDefault(); const value = input.value; input.value = ''; update(value); };
      };
      doc = await loading.promise; if (dead) return;
      firstSize = (await doc.getPage(clamp(current))).getViewport({ scale: 1 }); if (dead) return;
      viewport.replaceChildren();
      for (let n = 1; n <= doc.numPages; n++) {
        const sheet = el('div', 'pdf-sheet'); sheet.dataset.pdfPageNumber = String(n); sheet.setAttribute('aria-label', `第 ${n} 页`);
        sheets.push(sheet); sizeSheet(sheet); viewport.append(sheet);
      }
      selectPage(current);
      const savedPage = clamp(state.topPage || current);
      viewport.scrollTop = Math.max(0, top(sheets[savedPage - 1]) + (state.pageOffset || 0) * sheets[savedPage - 1].offsetHeight);
      schedule();
      const flattened = [];
      function walk(nodes, depth = 0) { for (const node of nodes || []) {
        if (flattened.length >= 100) break;
        if (node.dest) flattened.push({ ...node, label: '　'.repeat(Math.min(3, depth)) + node.title }); walk(node.items, depth + 1);
      } }
      walk(await doc.getOutline()); if (dead) return;
      if (flattened.length) {
        const title = el('option', '', '目录'); title.value = ''; outline.append(title);
        flattened.forEach((item, i) => { const option = el('option', '', item.label); option.value = String(i); outline.append(option); });
        outline.hidden = false; outline.onchange = async () => {
          const item = flattened[Number(outline.value)]; if (!item || outline.value === '') return;
          try { const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
            goToPage((typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0])) + 1);
          } catch (error) { status.textContent = '目录定位失败：' + error.message; }
        };
      }
    } catch (error) { if (!dead) { status.textContent = error.message || 'PDF 未能打开'; onError?.(error); } }
  }
  function cleanup() {
    if (dead) return; remember(); dead = true; generation++; clearTimeout(timer); cancelAnimationFrame(scrollFrame); observer.disconnect();
    for (const number of [...jobs.keys()]) release(number);
    tools.remove(); void loading?.destroy().catch(() => {}); signal.removeEventListener('abort', cleanup);
  }
  signal.addEventListener('abort', cleanup, { once: true }); void init();
  return { goToPage, destroy: cleanup };
}
