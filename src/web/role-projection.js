import { randomUUID } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { engineDirectory } from '../adapters/module-session.js';
import { engineOf, recipeOf, isPrivateModule, scanModules } from '../core/modules.js';
import { moduleGaps } from '../core/weekly-review.js';

const emptyLive = { draftReply: '', pendingUser: '', busy: false, canCancel: false, cancelKey: null, notice: '', waitingQuote: null };
const noReferences = { exam: false, profile: false, ledger: false, input: false, goalMap: false };

// Metadata only supplies a visible refresh generation; file versions still come from byte CAS.
async function visibleMetadata(root, keys) {
  const values = [];
  for (const key of keys) {
    const path = join(root, key);
    const info = await lstat(path, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!info) { values.push(key + ':missing'); continue; }
    values.push([key, String(info.ino), String(info.size), String(info.mtimeNs), String(info.ctimeNs)]);
    if (info.isDirectory() && !info.isSymbolicLink()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isFile()) values.push(await visibleMetadata(root, [key + '/' + entry.name]));
        else if (entry.isDirectory() && key === 'skills') values.push(await visibleMetadata(root, [key + '/' + entry.name + '/SKILL.md']));
      }
    }
  }
  return values;
}

export function roleProjection(presenter, snapshot, workspace) {
  const revisions = new Map();
  let disk, gaps = [], metadata = {};
  function project(role = 'phone') {
    let state = snapshot();
    const view = presenter.snapshot(), modulesOnDisk = disk ?? view.modules;
    const current = modulesOnDisk.find(module => module.id === state.module);
    const desktop = role === 'desktop';
    const privateCurrent = Boolean(state.module) && isPrivateModule(current);
    const hidden = !desktop && privateCurrent, locked = state.exam || state.examRequest;
    const modules = state.modules.flatMap(row => {
      const module = modulesOnDisk.find(item => item.id === row.id);
      if (!module || module.archivedAt || !desktop && isPrivateModule(module)) return [];
      const privateModule = isPrivateModule(module);
      return [{ ...row, locked: privateModule, status: privateModule ? '' : row.status, live: privateModule ? false : row.live,
        recipe: recipeOf(module), engine: engineOf(module), evolvePaused: module.evolvePaused ?? false }];
    });
    if (privateCurrent) {
      state = { ...state, brief: null, learningTarget: null, latestChange: null, turnChange: null,
        entries: state.entries.map(({ basis, change, ...entry }) => entry) };
    }
    if (hidden) state = { ...state, module: null, closeRevision: 'phone-lobby', mode: 'EXPLORE', receipt: null,
      exam: null, examRequest: false, receiptChange: null, receiptUpdates: [], checking: false,
      entries: [], approval: null, modelSettings: null, provider: null, ...emptyLive, resumeCard: null };
    if (!desktop && view.receiptPrivate) state = { ...state, receipt: null, receiptChange: null, receiptUpdates: [], notice: '' };
    if (state.resumeCard && !modulesOnDisk.some(module => module.id === state.resumeCard.moduleId && !module.archivedAt && !isPrivateModule(module))) {
      state.resumeCard = null;
    }
    const canBrowse = desktop && !locked && !view.routingChanged && !view.approval;
    const canWrite = canBrowse && !view.busy && !view.modelMenu;
    const capabilities = hidden ? noReferences : { ...state.capabilities, profile: desktop && state.capabilities.profile,
      ...(privateCurrent ? { exam: false, ledger: false, goalMap: false } : {}) };
    state = { ...state, apiVersion: 1, modules, clientRole: role,
      capabilities: { ...capabilities, manage: Boolean(canWrite), readResources: Boolean(canBrowse),
        editAssets: Boolean(canWrite), privateTimeline: Boolean(canWrite && privateCurrent) },
      provider: hidden || !current ? null : engineOf(current),
      engines: engineDirectory().filter(engine => desktop || !hidden && current && !isPrivateModule(current) && engine.id === engineOf(current)),
      gapReminders: locked || hidden ? [] : gaps };
    const brief = view.mounted?.checkpointProjection;
    if (state.brief && brief) state.brief = { ...brief, status: brief.title, checkpoint: brief.nextAction ?? '', goal: brief.goalLabel ?? '' };
    const signature = JSON.stringify({ modules, brief: state.brief, module: state.module, role, metadata: metadata[role] });
    if (revisions.get(role)?.signature !== signature) revisions.set(role, { signature, value: randomUUID() });
    state.workspaceRevision = revisions.get(role).value;
    return state;
  }
  project.refresh = async () => {
    disk = await scanModules(workspace);
    const current = disk.find(module => module.id === snapshot().module);
    gaps = current && !isPrivateModule(current) ? await moduleGaps(current, { dueOnly: true }) : [];
    const phone = [], desktop = [];
    for (const module of disk) {
      desktop.push([module.id, await visibleMetadata(module.directory,
        ['module.yaml', 'state.md', 'goal.md', 'memory.md', 'notes.md', 'skills', 'memory', 'evidence', 'sessions/evolution.json'])]);
      if (!isPrivateModule(module)) phone.push([module.id, await visibleMetadata(module.directory, ['module.yaml', 'state.md'])]);
    }
    desktop.push(await visibleMetadata(join(workspace, 'global'), ['persona.md', 'memory.md', 'skills', 'incidents.json']));
    metadata = { desktop, phone };
  };
  return project;
}
