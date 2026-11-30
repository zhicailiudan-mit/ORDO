import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { validate, jsonBody, queryParams, json } from './request-guards.js';
import { scanModules, isPrivateModule, engineOf, createModule, findModule, moduleDetail, changeModule } from '../core/modules.js';
import { prepareEngineChange, applyEngineChange } from '../core/engine-settings.js';
import { listAssets, readAsset, writeAsset } from '../core/asset-store.js';
import { permitResource, listResources, registerResource, resourceKey, readDirectory, readResourceText, openPDF } from '../core/resources.js';
import { readNotes, editNotes, validateAnchor } from '../core/notes.js';
import { weeklyReview, reviewSource, updateGap, moduleGaps } from '../core/weekly-review.js';
import { growthSnapshot } from '../core/growth.js';
import { prepareExport, commitExport, prepareImport, commitImport } from '../core/module-package.js';
import { packageDirectory } from '../core/package-validation.js';
import { ephemeralTokens } from '../core/ephemeral-tokens.js';
import { snapshotFile, failure } from '../core/cas-store.js';
import { profileMarker } from '../core/profile.js';
import { resolveResourceReference } from '../core/resource-reference.js';
import { buildGoalMap, readGoalMap } from '../core/goal-map.js';
import { moduleLedger } from '../core/workbench.js';
import { memoryWorkbench } from '../core/memory-workbench.js';

const routes = JSON.parse(readFileSync(new URL('./route-contracts.json', import.meta.url)));
const invalid = message => failure(400, 'INVALID', message);
const stale = message => failure(409, 'STALE', message);

async function sendPDF(req, res, pdf, guard) {
  let start = 0, end = pdf.size - 1, status = 200;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(req.headers.range);
    if (!match || !match[1] && !match[2]) throw failure(416, 'RANGE', '仅支持单段字节范围。');
    if (!match[1]) start = Math.max(0, pdf.size - Number(match[2]));
    else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
    if (!Number.isSafeInteger(start) || start > end || start >= pdf.size) {
      res.setHeader('Content-Range', `bytes */${pdf.size}`);
      throw failure(416, 'RANGE', '字节范围无效。');
    }
    status = 206;
  }
  guard();
  res.writeHead(status, { 'Content-Type': 'application/pdf', 'Content-Security-Policy': "frame-ancestors 'self'",
    'Accept-Ranges': 'bytes', ETag: '"' + pdf.version + '"', 'Content-Length': end - start + 1,
    ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${pdf.size}` } : {}) });
  const stream = pdf.fd.createReadStream({ start, end, autoClose: false });
  const timer = setInterval(() => { try { guard(); } catch { stream.destroy(); res.destroy(); } }, 50);
  try {
    for await (const chunk of stream) {
      guard();
      if (res.destroyed) break;
      if (!res.write(chunk)) await new Promise(resolve => {
        const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
        res.once('drain', done); res.once('close', done);
      });
    }
    res.end();
  } finally {
    clearInterval(timer);
    stream.destroy();
  }
}

// HTTP owns roles, short-lived consent and runtime gates. Core services own files and transactions.
export function productRoutes(workspace, presenter, view) {
  const picks = ephemeralTokens(), previews = ephemeralTokens();
  const changed = (module, authorization = false) => presenter.refreshWorkspace?.(module?.id, authorization);
  async function detail(module) {
    const result = await moduleDetail(module);
    return { ...result, live: !result.private && presenter.snapshot().liveModuleId === module.id };
  }

  function guard(module, { configuration = false, write = false } = {}) {
    const state = presenter.snapshot();
    if (state.exam || state.examRequest || state.approval || state.routingChanged) {
      throw failure(409, 'BUSY', '请先完成当前考核或审批。');
    }
    if (write && (state.busy || state.modelMenu) || configuration && state.liveModuleId === module?.id && state.unsettledSession) {
      throw failure(409, 'BUSY', '请先正常结束当前操作或该模块会话。');
    }
  }

  const binding = (owner, purpose, moduleId = null) => ({ owner, purpose, moduleId });
  function preview(owner, purpose, moduleId, plan) {
    const issued = previews.issue(binding(owner, purpose, moduleId), { plan, revision: view.snapshot().closeRevision });
    return { previewToken: issued.token, expiresAt: issued.expiresAt, ...plan.public };
  }
  function consumePreview(owner, purpose, moduleId, token) {
    const entry = previews.consume(token, binding(owner, purpose, moduleId));
    if (entry.revision !== view.snapshot().closeRevision) throw stale('会话或权限世代已变化，请重新预览。');
    return entry.plan;
  }

  async function issuePick(owner, purpose, moduleId, path) {
    guard();
    if (!['resource', 'export', 'import', 'profile'].includes(purpose)) throw invalid('选择目的无效。');
    if (purpose !== 'import' && !moduleId || purpose === 'import' && moduleId !== null) throw invalid('选择目的与模块绑定不匹配。');
    const module = moduleId ? await findModule(workspace, moduleId) : null;
    let grant;
    if (purpose === 'resource') grant = await permitResource(workspace, path);
    else if (purpose === 'export' || purpose === 'import') {
      grant = { path, identity: await packageDirectory(path, workspace), kind: 'directory' };
    } else {
      if (!isPrivateModule(module)) throw failure(403, 'FORBIDDEN', '不能为普通模块绑定档案。');
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (await realpath(path)).toLowerCase() !== path.toLowerCase()) {
        throw invalid('档案须为独立普通文件。');
      }
      grant = { path, identity: `${info.dev}:${info.ino}`, kind: 'file' };
    }
    const issued = picks.issue(binding(owner, purpose, moduleId), grant);
    return { pickToken: issued.token, displayName: basename(path), expiresAt: issued.expiresAt };
  }

  async function moduleRoute(context, module, operation) {
    const { method, input, owner } = context;
    if (!operation && method === 'GET') return detail(module);
    guard(module, { configuration: true, write: true });
    if (operation === 'engine-preview') return preview(owner, 'engine', module.id, await prepareEngineChange(workspace, module, input));
    if (operation === 'engine-apply') {
      const plan = consumePreview(owner, 'engine', module.id, input.previewToken);
      const result = await applyEngineChange(module, plan, input.expectedVersion, current => guard(current, { configuration: true, write: true }));
      await changed(module);
      return result;
    }
    const result = await changeModule(module, input.expectedVersion, async raw => {
      if (!operation && method === 'PATCH') raw.name = input.name.trim();
      else if (operation === 'archive') raw.archivedAt = input.archived ? new Date().toISOString() : null;
      else if (operation === 'review-policy') raw.evolvePaused = input.evolvePaused;
      else if (operation === 'method-policy') {
        if (!input.key.startsWith('skills/') || (await snapshotFile(module.directory, input.key)).bytes === null) {
          throw failure(404, 'NOT_FOUND', '此模块没有该方法。');
        }
        raw.disabledSkillFiles = [...new Set([...(raw.disabledSkillFiles ?? []).filter(key => key !== input.key), ...(!input.enabled ? [input.key] : [])])];
      } else if (operation === 'profile-binding') {
        if (!isPrivateModule(module)) throw failure(403, 'FORBIDDEN', '只能绑定私域档案。');
        raw.private = true;
        if (input.pickToken === null) delete raw.profile;
        else {
          const grant = picks.consume(input.pickToken, binding(owner, 'profile', module.id));
          const file = await snapshotFile(dirname(grant.path), basename(grant.path));
          if (file.identity !== grant.identity) throw stale('所选档案身份已变。');
          if (!file.content?.split(/\r?\n/u).slice(0, 4).includes(profileMarker)) throw invalid('不是专用档案文件。');
          raw.profile = grant.path;
        }
      } else throw failure(404, 'NOT_FOUND', '操作不存在。');
      return raw;
    }, { allowArchived: operation === 'archive', guard: current => guard(current, { configuration: true, write: true }) });
    await changed(module);
    return result;
  }

  async function resourceRoute(context, module, id, operation) {
    const { method, input, query, owner, req, res } = context;
    if (!id) {
      if (method === 'POST') {
        const grant = picks.consume(input.pickToken, binding(owner, 'resource', module.id));
        const current = await permitResource(workspace, grant.path);
        if (current.identity !== grant.identity) throw stale('所选资料身份已变。');
        await registerResource(module, input, grant, current => guard(current, { write: true }));
        await changed();
      }
      return listResources(await findModule(workspace, module.id));
    }
    if (method === 'DELETE') {
      const resource = (await listResources(module)).items.find(item => item.id === id);
      if (!resource) throw failure(404, 'NOT_FOUND', '资料不存在。');
      const key = resourceKey(id);
      await changeModule(module, input.expectedVersion, raw => {
        raw.resourceMeta = { ...raw.resourceMeta, [key]: { label: resource.label, kind: resource.kind } };
        delete raw.resources?.[key];
        return raw;
      }, { guard: current => guard(current, { write: true }) });
      await changed();
      return listResources(await findModule(workspace, module.id));
    }
    if (operation === 'entries') return readDirectory(workspace, module, id, query);
    if (operation === 'text') return readResourceText(workspace, module, id, query);
    if (operation === 'pdf') {
      const pdf = await openPDF(workspace, module, id, query.entry);
      try { await sendPDF(req, res, pdf, () => guard()); } finally { await pdf.fd.close(); }
      return true;
    }
    throw failure(404, 'NOT_FOUND', '资料操作不存在。');
  }

  async function noteRoute(context, module, id) {
    const { method, input, capture } = context;
    if (method === 'GET') {
      if (capture) return { version: (await snapshotFile(module.directory, 'notes.md')).version, items: [] };
      const data = await readNotes(module);
      if (!id) return data;
      const item = data.items.find(note => note.id === id);
      if (!item) throw failure(404, 'NOT_FOUND', '摘录不存在。');
      return { version: data.version, item };
    }
    const result = await editNotes(workspace, module, method, id ?? input.id, input, current => guard(current, { write: true }));
    await changed();
    return result;
  }

  async function packageRoute(context, module, operation) {
    const { input, owner } = context;
    if (operation === 'export-preview') {
      const grant = picks.consume(input.pickToken, binding(owner, 'export', module.id));
      return preview(owner, 'export', module.id, await prepareExport(workspace, module, grant.path, input.expectedVersion));
    }
    if (operation === 'export') return commitExport(workspace, module,
      consumePreview(owner, 'export', module.id, input.previewToken), current => guard(current, { write: true }));
    if (operation === 'import-preview') {
      const grant = picks.consume(input.pickToken, binding(owner, 'import'));
      return preview(owner, 'import', null, await prepareImport(workspace, grant.path, input.newId, input.name));
    }
    const result = await commitImport(workspace, consumePreview(owner, 'import', null, input.previewToken), () => guard(undefined, { write: true }));
    await changed();
    return result;
  }

  async function dispatch(context, segments) {
    const { method, input, query, capture, owner } = context;
    if (segments[0] === 'assets') return listAssets(workspace, query);
    if (segments[0] === 'asset') {
      if (method === 'GET') return readAsset(workspace, query);
      const prior = query.key === 'persona.md' ? await readAsset(workspace, query) : null;
      const result = await writeAsset(workspace, query, input, () => guard(undefined, { write: true }));
      await changed(undefined, Boolean(prior && JSON.stringify(prior.persona) !== JSON.stringify(result.persona)));
      return result;
    }
    if (segments[0] === 'weekly-review') return weeklyReview(workspace, query);
    if (segments[0] === 'growth') return growthSnapshot(workspace);
    if (segments[0] === 'import' || segments[0] === 'import-preview') return packageRoute(context, null, segments[0]);
    if (!segments[1]) {
      if (method === 'POST') { const result = await createModule(workspace, input); await changed(); return result; }
      const modules = await scanModules(workspace, query);
      const details = await Promise.all(modules.filter(module => !capture || !isPrivateModule(module) && !module.archivedAt).map(detail));
      return { modules: capture ? details.map(module => ({ ...module, checkpoint: null })) : details, problems: capture ? [] : modules.problems };
    }
    const module = await findModule(workspace, segments[1]), operation = segments[2];
    if (operation === 'memory-workbench') return memoryWorkbench(workspace,module.id);
    if (operation === 'goal-map' || operation === 'goal-preview') {
      const allowed = current => {
        if (isPrivateModule(current)) throw failure(404, 'NOT_FOUND', '此模块不提供学习路线。');
        guard(current);
      };
      allowed(module);
      if (operation === 'goal-preview') return buildGoalMap(input.content);
      const { evidence } = await moduleLedger(module);
      const map = await readGoalMap(module.directory, { status: module.status, evidence });
      allowed(await findModule(workspace, module.id));
      return map;
    }
    if (operation === 'resolve-ref') return resolveResourceReference(workspace, module, query.ref);
    if (operation === 'resources') return resourceRoute(context, module, segments[3], segments[4]);
    if (operation === 'notes') return noteRoute(context, module, segments[3]);
    if (operation === 'weekly-note') {
      const day = query.weekOf;
      if (!day || new Date(day + 'T12:00:00').getDay() !== 1) throw invalid('需选择自然周的周一。');
      const check = current => {
        if (isPrivateModule(current) || current.archivedAt) throw failure(404, 'NOT_FOUND', '此模块没有周复盘入口。');
      };
      check(module);
      const id = 'review-' + day, data = await readNotes(module);
      const item = data.items.find(n => n.id === id) ?? null;
      if (method === 'GET') return { version: data.version, item };
      if (!input.judgment.trim()) throw invalid('请写下你的复盘。');
      const result = await editNotes(workspace, module, item ? 'PATCH' : 'POST', id, {
        expectedVersion: input.expectedVersion, anchor: null, quote: '', judgment: '周复盘 · ' + day + '\n\n' + input.judgment.trim(),
      }, current => { check(current); guard(current, { write: true }); });
      await changed();
      return result;
    }
    if (operation === 'export-preview' || operation === 'export') return packageRoute(context, module, operation);
    if (operation === 'review-source') return reviewSource(workspace, module.id, query);
    if (operation === 'gaps') {
      if (method === 'GET') return { gaps: module.archivedAt ? [] : await moduleGaps(module, { dueOnly: true }) };
      const result = await updateGap(module, segments[3], input, current => guard(current, { write: true }));
      await changed(); return result;
    }
    if (operation === 'excerpt-preview') {
      const state = view.snapshot();
      if (isPrivateModule(module) || state.module !== module.id || state.closeRevision !== input.closeRevision || !engineOf(module)) {
        throw stale('请先进入获准的普通对话模块。');
      }
      const sourceLabel = await validateAnchor(workspace, module, input.anchor, input.quote);
      const issued = previews.issue(binding(owner, 'excerpt', module.id), { ...input, provider: engineOf(module), sourceLabel });
      return { excerptToken: issued.token, expiresAt: issued.expiresAt, provider: engineOf(module), quote: input.quote, sourceLabel };
    }
    return moduleRoute(context, module, operation);
  }

  async function handle(req, res, { owner, desktop, capture }) {
    const path = req.url.split('?')[0], method = req.method;
    const route = routes.find(item => item.method === method && new RegExp('^' + item.path.replace(/:[mrng]/gu, '[^/]+') + '$', 'u').test(path));
    if (!route || !route.role.startsWith('D') || route.role === 'DP') return false;
    if (!desktop) throw failure(403, 'FORBIDDEN', '仅限已授权本机桌面。');
    guard(undefined, { write: method !== 'GET' });
    let segments;
    try { segments = path.split('/').slice(2).map(decodeURIComponent); } catch { throw invalid('路径编码无效。'); }
    const query = queryParams(req, route.query === '—' ? 'Empty' : route.query);
    const input = method === 'GET' ? {} : validate(route.body, await jsonBody(req, path === '/api/asset' ? 4 * 1024 * 1024 : undefined));
    if (capture) {
      const note = segments[0] === 'modules' && segments[2] === 'notes' && !segments[3];
      if (!(path === '/api/modules' && method === 'GET' || note && ['GET', 'POST'].includes(method))) {
        throw failure(403, 'FORBIDDEN', '速记窗口只可保存纯文本速记。');
      }
      if (note) {
        const module = await findModule(workspace, segments[1]);
        if (isPrivateModule(module) || module.archivedAt || method === 'POST' && (input.anchor !== null || input.quote !== '')) {
          throw failure(403, 'FORBIDDEN', '速记范围无效。');
        }
      }
    }
    const result = await dispatch({ method, input, query, owner, capture, req, res }, segments);
    guard();
    if (result !== true) json(res, Number.parseInt(route.response, 10), result);
    return true;
  }

  async function excerpt(owner, input) {
    guard(undefined, { write: true });
    const state = view.snapshot(), module = await findModule(workspace, input.module);
    const selected = previews.consume(input.excerptToken, binding(owner, 'excerpt', module.id));
    if (state.module !== module.id || state.closeRevision !== selected.closeRevision || state.closeRevision !== input.closeRevision ||
        engineOf(module) !== selected.provider || isPrivateModule(module) || input.imageId || /^\s*\//u.test(input.text)) {
      throw stale('节选接收者或会话已变化。');
    }
    await validateAnchor(workspace, module, selected.anchor, selected.quote);
    return `[本人选取的本地资料 · ${selected.sourceLabel}]\n${selected.quote}\n\n[本轮提问]\n${input.text}`;
  }
  return { handle, guard, issuePick, excerpt };
}
