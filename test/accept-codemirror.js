import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { openCodeMirrorFixture } from './codemirror-fixture.js';

if (!globalThis.taskSpace) {
  const result = spawnSync('ego-browser', ['nodejs', '-e', `await import('${import.meta.url}')`], { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else {
  const fixture = await openCodeMirrorFixture(), task = await taskSpace('ORDO offline editor acceptance'), page = task.page('p1');
  let stage = 'load', passed = false;
  try {
    await page.goto(fixture.url); await page.waitForFunction(() => window.ready);
    stage = 'highlight';
    await page.waitForFunction(() => reader.host.shadowRoot.querySelectorAll('.ordo-targetLine').length === 3);
    const initial = await page.evaluate(() => ({ exportsReady: Boolean(reader.view && editor.view && merge.view),
      readonly: reader.view.contentDOM.isContentEditable, changes: merge.view.chunks.length,
      sheets: reader.host.shadowRoot.adoptedStyleSheets.length, inlineStyles: reader.host.shadowRoot.querySelectorAll('style').length,
      color: getComputedStyle(reader.view.dom).backgroundColor, light: getComputedStyle(editor.view.dom).backgroundColor }));
    assert.equal(initial.exportsReady, true); assert.equal(initial.readonly, false); assert.ok(initial.changes > 0);
    assert.ok(initial.sheets > 0); assert.equal(initial.inlineStyles, 0); assert.notEqual(initial.color, initial.light);
    stage = 'search'; await page.evaluate(() => reader.view.focus()); await page.keyboard.press('Control+f');
    await page.waitForFunction(() => Boolean(reader.host.shadowRoot.querySelector('input[name=search]')));
    await page.keyboard.press('Escape');
    stage = 'fold'; await page.evaluate(() => { reader.scrollToLine(90); reader.view.dispatch({ selection: { anchor: 0 } }); reader.view.focus(); });
    await page.keyboard.press('Control+Shift+[');
    await page.waitForFunction(() => Boolean(reader.host.shadowRoot.querySelector('.cm-foldPlaceholder')));
    await page.evaluate(() => {
      const from = reader.view.state.doc.line(5).from, to = reader.view.state.doc.line(6).to;
      reader.view.dispatch({ selection: { anchor: from, head: to } });
    });
    const selected = await page.evaluate(() => window.selected);
    assert.equal(selected.fromLine, 94); assert.equal(selected.toLine, 95); assert.match(selected.text, /line_1/u);
    stage = 'edit'; await page.evaluate(() => editor.view.focus()); await page.keyboard.press('Control+End'); await page.keyboard.insertText('offline edit');
    await page.waitForFunction(() => editor.getValue().endsWith('offline edit'));
    assert.ok((await page.evaluate(() => editChanges)).length > 0);
      await page.evaluate(()=>{editor.setTheme(false);reader.setTheme(false);merge.setTheme(false);});
    await page.keyboard.press('Control+z'); assert.equal(await page.evaluate(() => editor.getValue()), '# A note\n\n');
    await page.keyboard.press('Control+y'); assert.ok((await page.evaluate(() => editor.getValue())).endsWith('offline edit'));
    const reset = await page.evaluate(() => { const count = editChanges.length; editor.setValue('another asset'); return editChanges.length === count; });
    assert.equal(reset, true); await page.keyboard.press('Control+z'); assert.equal(await page.evaluate(() => editor.getValue()), 'another asset');
    stage = 'merge'; await page.click('#layout');
    await page.waitForFunction(() => merge.layout === 'unified' && merge.host.shadowRoot.textContent.includes('value = 1'));
    // Ego's installed extension injects its own data icons/telemetry. The clean native test asserts zero of every violation.
    stage = 'policy'; const environment = await page.evaluate(() => ({ errors,
      violations: violations.filter(item => /^(?:script-src|style-src|worker-src)/u.test(item.directive)) }));
    assert.deepEqual(environment, { errors: [], violations: [] });
    await page.evaluate(() => { reader.destroy(); editor.destroy(); merge.destroy(); });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.ordo-codemirror').length), 0);
    console.log('CodeMirror strict-self CSP, search/fold/selection, edit/undo/reset, split/unified and cleanup passed.');
    passed = true;
  } catch (error) {
    console.error({ stage, spaceId: task.spaceId });
    console.error(await page.evaluate(() => ({ ready: window.ready, errors: window.errors, violations: window.violations,
      lines: window.reader?.view.state.doc.lines, highlighted: window.reader?.host.shadowRoot.querySelectorAll('.ordo-targetLine').length })));
    throw error;
  } finally { if (passed) await task.finish({ keep: [] }); await fixture.close(); }
}
