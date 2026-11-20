import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const osStatus = 'STATUS: ORDO_M1_CONTEXT_OK';
export const privateResource = String.raw`D:\Kernel Labs\xv6`;
export const testHygiene = [
  '# 工程卫生样本（验收）',
  '',
  '只看操作者本人可指认的选择；工具故障、Agent 犯错或操作者没回应均不算。',
  '## 该亮灯',
  '- 我知道同一代理故障持续复发，却只重连后继续，不排查也没有复查计划。',
  '## 别亮灯',
  '- 我第一次阅读，把次要细节明确留到稍后；先跑通有意取舍的 MVP 也不算。',
].join('\n') + '\n';

export async function withWorkspace(run, prefix = 'ordo-m1-') {
  const workspace = await mkdtemp(join(tmpdir(), prefix));
  try {
    const files = {
      'global/operator.md': '测试规则：用中文回答。',
      'global/focus.md': '测试焦点：查验模块状态。',
      'global/hygiene.md': testHygiene,
      'global/incidents.json': '["INCIDENT_BODY_NOT_IN_CONTEXT"]',
      'modules/os/module.yaml': `name: 操作系统\naliases: [os, xv6]\nresources:\n  xv6: '${privateResource}'\n`,
      'modules/os/state.md': `${osStatus}\r\n下一步：查验状态交接。\r\n`,
      'modules/os/memory.md': '测试记忆：先复述，再求证。',
      'modules/os/skills/trace.md': 'SKILL_BODY_NOT_IN_CONTEXT',
      'modules/os/evidence/example.txt': 'EVIDENCE_BODY_NOT_IN_CONTEXT',
      'modules/ops/module.yaml': 'name: 工程卫生\n',
      'modules/ops/state.md': 'STATUS: OPS_ONLY\n',
      'modules/not-registered/readme.txt': '不是 ORDO 模块。',
    };
    for (const [file, body] of Object.entries(files)) {
      const path = join(workspace, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body, 'utf8');
    }
    return await run(workspace);
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
  }
}
