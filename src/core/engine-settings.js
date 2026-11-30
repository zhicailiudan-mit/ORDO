import { join, resolve } from 'node:path';
import { engineOf, isPrivateModule, moduleDetail, changeModule, permissionLabel, trustedEngineering } from './modules.js';
import { listAssets } from './asset-store.js';
import { engineCaps, installedEngine } from '../adapters/module-session.js';
import { snapshotFile, assertVersion, versionOf, failure } from './cas-store.js';
import { scanSkills } from './skills.js';
import { listResources } from './resources.js';
import { personaContext, localDay } from './persona.js';
import { recoveryTurns, formatRecovery } from './session-log.js';
import { readEvolution } from './evolution-store.js';

const assetKind = key => key.startsWith('skills/') ? 'skill' : key.startsWith('memory/') ? 'topic'
  : key === 'goal.md' ? 'goal' : key === 'state.md' ? 'state' : 'memory';
const deliveryOf = key => key.startsWith('skills/') ? 'onDemand' : key.startsWith('memory/') ? 'index' : 'inline';
const workspaceOf = module => resolve(module.directory, '../..');

async function materialKeys(workspace, module) {
  const moduleAssets = (await listAssets(workspace, { scope: 'module', moduleId: module.id })).items;
  const globalSkills = (await scanSkills(workspace, module.directory)).filter(item => item.scope === 'global');
  return { moduleKeys: moduleAssets.filter(item => item.enabled !== false).map(item => item.key),
    globalKeys: globalSkills.map(skill => 'skills/' + skill.file) };
}

async function recentMaterial(module, engine) {
  const book = await readEvolution(module.directory);
  return formatRecovery(await recoveryTurns(module.directory, book.cursor, book.closures,
    { restricted: engine !== 'codex' || !trustedEngineering(module) }));
}

// This is an inert plan: no process, provider session, token issuance, or HTTP dependency.
export async function prepareEngineChange(workspace, module, choice) {
  assertVersion((await moduleDetail(module)).version, choice.expectedVersion);
  if (choice.engine !== null && !(isPrivateModule(module) ? ['agy'] : ['codex', 'claude']).includes(choice.engine)) {
    throw failure(403, 'FORBIDDEN', '此模块不允许该引擎。');
  }
  if (choice.engine === 'agy' && (!choice.model || !choice.privateGrant)) {
    throw failure(400, 'INVALID', '私域远端须显式选择模型和资料白名单。');
  }
  if (choice.effort && !choice.model) throw failure(400, 'INVALID', '强度需要明确模型。');
  const carry = [], snapshots = [], day = localDay();
  let inventory = null, recentVersion = null;
  async function add(root, key, kind, delivery, label = key, ref = key, include = true) {
    const file = await snapshotFile(root, key);
    snapshots.push({ root, key, version: file.version });
    if (file.content === null || !include) return;
    carry.push({ kind, label, ref, version: file.version, delivery });
  }
  if (!isPrivateModule(module)) {
    inventory = await materialKeys(workspace, module);
    for (const key of inventory.moduleKeys) {
      await add(module.directory, key, assetKind(key), deliveryOf(key));
    }
    const global = join(workspace, 'global');
    for (const [key, label] of [['operator.md', '本人操作授权'], ['focus.md', '当前阶段重心'], ['hygiene.md', '工程卫生约定']]) {
      await add(global, key, 'memory', 'inline', label, 'global/' + key);
    }
    await add(global, 'memory.md', 'memory', 'inline', '全局公理', 'global/memory.md');
    await add(global, 'persona.md', 'persona', 'inline', '命中目标引擎的本人画像', 'global/persona.md',
      Boolean(await personaContext(workspace, { ...module, engine: choice.engine })));
    for (const key of inventory.globalKeys) {
      await add(global, key, 'skill', 'onDemand', key, 'global/' + key);
    }
    await add(module.directory, 'notes.md', 'note', 'onDemand', '笔记（仅本人所选片段会发送）');
    const recent = await recentMaterial(module, choice.engine);
    recentVersion = versionOf(Buffer.from(recent));
    if (recent) carry.push({ kind: 'turn', label: '最近四轮范围内的接续片段', ref: 'recent-dialogue', version: recentVersion, delivery: 'inline' });
    for (const resource of (await listResources(module)).items) {
      carry.push({ kind: 'resource', label: resource.label, ref: resource.id, version: null, delivery: 'index' });
    }
  }
  return {
    choice, snapshots, inventory, recentVersion, day, installed: choice.engine ? installedEngine(choice.engine) : false,
    public: {
      from: engineOf(module), to: choice.engine, carry,
      omitted: ['提供方线程、凭据、隐性记忆', '完整原始对话与未选择的资料'],
      fromCaps: engineCaps(engineOf(module)), toCaps: engineCaps(choice.engine),
      warnings: [permissionLabel({ ...module, engine: choice.engine }), '预览不连接模型；下一次本人提问才发送。'],
    },
  };
}

export async function applyEngineChange(module, plan, expectedVersion, guard) {
  assertVersion(plan.choice.expectedVersion, expectedVersion);
  return changeModule(module, expectedVersion, async (raw, current) => {
    if (localDay() !== plan.day || (plan.choice.engine ? installedEngine(plan.choice.engine) : false) !== plan.installed) {
      throw failure(409, 'STALE', '画像日期或本机引擎可用性已变化，请重新预览。');
    }
    if (plan.inventory && (JSON.stringify(await materialKeys(workspaceOf(module), current)) !== JSON.stringify(plan.inventory) ||
        versionOf(Buffer.from(await recentMaterial(current, plan.choice.engine))) !== plan.recentVersion)) {
      throw failure(409, 'STALE', '随身材料目录或接续片段已变化，请重新预览。');
    }
    for (const asset of plan.snapshots) {
      assertVersion((await snapshotFile(asset.root, asset.key)).version, asset.version);
    }
    // Removing an engine or a profile must never wash away an existing private classification.
    if (isPrivateModule(current)) raw.private = true;
    raw.engine = plan.choice.engine;
    delete raw.foreground;
    delete raw.privateGrant;
    if (plan.choice.model) {
      raw.foreground = { model: plan.choice.model, ...(plan.choice.effort ? { effort: plan.choice.effort } : {}) };
    }
    if (plan.choice.privateGrant) raw.privateGrant = plan.choice.privateGrant;
    return raw;
  }, { guard });
}
