# ORDO 架构与落地规约

## 1. 定位、北极星与系统边界

ORDO 是本地优先的个人认知与工程卫生 Meta-Harness。**北极星：使用者独立能力的增长，必须快于对 ORDO 依赖的增长。** 收益看本人在新问题中的独立行动，不看对话量。

三起因是保姆化迎合、上下文失忆与慢性工程摩擦、工具喧宾夺主。取舍遵循秩序、克制、精密、高信噪比：按独立行动目的决定深度，区分事实、解释、推论与待验证项；解除实际阻塞后回主线。

- **Core** 是确定性 Node.js 状态机，负责发现、路由、装配、留存、核验与安全写入。模块 Agent 判断经验的意义，Core 不另找模型裁定。
- **Modules** 是独立领域 Harness。只统一最薄接入契约，不写死工作流、资料形态与证据格式。导航只认编号、精确 ID 和显式命令，不以关键词、aliases 或 LLM 猜意图。
- **纯文本主权**：src/ 代码、workspace/ 数据物理隔离；数据不入 Git，可脱离 ORDO 读取。禁数据库/通用 SDK/市场/DSL。
- **使用者**先看地图再深入；OS 借 xv6 建图、尽早写内核，卡点回查、取舍才对照 Linux。ops 培养工程判断，环境/Agent 故障不自动算本人的债；evolution 留给私谈。
- **跨屏**：Windows/PowerShell/WSL2/Zed 与 iPhone 私网接续同一状态；TUI 仅保留兼容终端入口。
- **节制**：不预建市场或大型切片平台；只接入本人选择的实用模块，扩展约占 20% 时间。阻断及时修、繁琐先减步骤，弃坑冷却 48 小时并保留数据。

## 2. 物理目录与模块隔离契约

```text
ordo/
├── AGENTS.md
├── docs/SPEC.md
├── src/
│   ├── core/
│   ├── adapters/
│   ├── tui/
│   └── web/
└── workspace/
    ├── global/
    │   ├── operator.md
    │   ├── memory.md         # 可选公理，≤35 有效非空行
    │   ├── focus.md          # 焦点 ≤20 行
    │   ├── hygiene.md        # 样本初稿 ≤30 行
    │   ├── incidents.json
    │   ├── quotes.md
    │   └── skills/
    └── modules/<id>/
        ├── module.yaml      # 必需：名称；可选提供方/模型/资源/档案
        ├── state.md         # 必需：STATUS 首行，≤30 行
        ├── goal.md
        ├── memory.md
        ├── memory/<topic>.md
        ├── sessions/active.jsonl
        ├── skills/
        ├── notes.md
        ├── quotes.md
        └── evidence/
```

- **最小契约**仅 module.yaml、state.md，其余自定；动态聚合 STATUS，坏文件保留有效视图并定位错误。
- **轻装配**：工程 Actor 接 operator、可选 global memory、focus、本模块状态/L1、未整理 L2 节选、L3 标题目录、Skill 与资源指针；仅 ops 前台接卫生/台账。L3 最多列 30 主题，名为 1～48 位小写字母数字或连字符，拒穿越、设备名、符号/硬链接。
- **目标**：goal.md 只载路径、围栏外 #/## 标题原行号与最多 15 行摘要；摘要取 ORDO:GOAL_DIGEST_START/END 注释锚点，缺锚点取末个有效二级章节或前 15 行。计划、出题、裁决核标准须局部读正文；目标仅本人编辑。
- **双层 Skill**：扫描 global 与模块 skills/，兼容 <name>/SKILL.md 与 <name>.md，同名模块优先。常驻只给清单，模型逐轮取正文。Codex 子进程关闭 hooks、apps、plugins、memories，临时线程禁用宿主全部 Skill 路径；不改宿主配置，不让野生插件/技能/记忆混入领域 Harness。
- **指针/热同步**：resources 指向原位源码/PDF/PPT；证据可引提交/输出/页码/答辩。空闲、发问、大厅、/brief 核变化，热同步不重开线程；provider/profile 漂移释放后重挂。
- **私域零外泄**：evolution、agy 或绑定档案者不进公共续接卡/工程检索/晋升/卫生/EXAM。独立 agy 不借开发会话/继承 Codex 模型，故障不换提供方。仅发主动消息/图片、本轮明确话题的有限档案摘录，不发工程提示/卫生/别模块记忆/聊天导出/整本档案/真实路径。
- **档案**：/profile 本地看身体/心情/学业/生活，不调用模型；自述带日期、问题标“曾问”、空白不推断。按本轮话题限量查登记档案，问候/一般知识/“不查档案”不主动取。写入须本人依据、预览确认，不采旧助手方案或推断。
- **语录/编辑器**：语录条目 - 正文 | 出处，去重、模块优先；/quote add [--global] 大厅须 global。/open state|memory|note|goal|repo 属模块，focus/hygiene 全局；首次 note/goal 可建骨架，引用只开已有路径/行列/PDF 页码/网页。

## 3. 同进程双脑与四层记忆自进化状态机

**原话落盘 → Actor 回答 → Steward 复盘 → 核验发布 → 下轮观察。** 双线程共用 App Server/RPC，Steward 首次复盘惰性建临时 threadId，不另启进程/提供方/定时审查。

- **Actor 左脑**：零标签纯自然语言流式直出，无尾标解析与动态写工具；仅两个只读领域工具 ordo_load_skill、ordo_read_memory。默认可直接答，特殊方法按需取。工程 Codex 保持原 Full Access 契约，工具能力不等于授权。
- **Steward 右脑**：独立只读、无网络、零工具，禁 shell/unified_exec/web_search/goals/view_image/multi_agent/用户提问等工具；effort: low、原生 JSON outputSchema。接目标/状态/记忆/卫生台账及分角色原话，Skill path@version 正文只首次投递。输出 posture/episode/steer/learningTarget/hygiene/evolution，不入正文或 Actor 模型回执。
- **纠偏**：仅错位、未升维、漏执行规则时 steer，下轮输入透明标出，正常 null。posture.layer 仅 overview/mechanism/local/skeleton/concept，assumed 是具体前提或 none；episode 仅真实 mismatch、显式临时 shift、可核验 transfer。非法子字段丢弃；复盘故障保留回复/原话，提示未完成、不自动重试。
- **防丢/暂离**：调用前写 sessions/active.jsonl 输入/时间/模式/附件，再记完成/中断、Skill 版本与投递。/list（左 <）在无 EXAM/待定范围/路由漂移/深审草案时只切大厅，保留唯一 parked dialogue/review/profile、双脑、历史、手选模型，重读概览/语录/卫生。同 ID、编号、@id 新问题恢复前核 provider/profile；未变热同步零重连，带问题接着发；漂移重挂，换模块或 quit/shutdown 完整释放，不付费代收尾。
- **收尾**：右「收尾」或 /close 用原 Steward 整理本场普通轮/已发布变更、只补漏；空会话不调用，EXAM/中断不归普通档，agy/简易适配器沿原 send 回退。失联/失败/证据无效保留原话、提示未完成，不建新线程补审；完成释放回大厅。parked 普通轮未收尾仍阻止更新重启。

四层记忆各司其职：

1. **L0 state.md**：已证实进度与下一步，STATUS 首行、最多 30 行，可据本场证据自动保存，不虚构完成。
2. **L1 memory.md 热核**：明确、长期、无冲突新记忆可在成功普通轮后追加，冲突替换需确认；一次纠正/选择不升为偏好。收尾可把散记与错位/迁移样本压成 1～6 条 When / Structure / When NOT 公理、最多 6 条硬规则，有效非注释内容最多 32 行；具体结构与否定边界须原话正反锚点。硬禁令保留，阶段限制可用本场新证据和最多 4 条 graduated（oldClause/reason/evidence）毕业；工具级禁令仅本人明确推翻才退役。退役原文与理由留历史，EXAM_GAP 原块附回，待审不覆盖、私域不归并。
3. **L2 原话**：完整留存、有界加载，记会话/轮次/角色/投递，不混别场。Core 核逐字引文/来源/归属/版本、本场新证据；模块锁内原子提交、拒漂移，无发现也可结束。
4. **L3 memory/<topic>.md 专题库**：同次收尾最多 3 主题、每主题 1～4 条本场引文支持经验，去重后追加 - [YYYY-MM-DD] summary，新文件加标题；目录常驻、正文按需取，私域不启用。沿用锁、回执与无损撤回。

- **方法**：本模块已有 Skill 可在成功普通轮自动局部修订，留差异/理由/生效回合/待观察行为；漏执行先纠正、不重复加规则。新 Skill 说明用途/现有不足后征询，不阻塞回答收尾；档案、冲突记忆、深审须确认。不改全局 Skill、他模块、目标、卫生、考核。
- **双模块晋升**：非私域收尾读最多 8 个同侪骨架、各 24 行、去 EXAM_GAP。globalPromotion 须两工程模块连续原句、本模块本场证据、具体同构/否定边界，拒口号/重复/超 35 行。scope:global 待审经 /evolve 确认，全局锁内核漂移保存。
- **/evolve / undo**：查看变化、待审、on/off/retry 沿原协议，不另开模型。undo 在无后续修改时撤回最近自动方法/归并/主题档案，恢复旧文件或删本次新文件。下一次可比任务投递对应版本且有相应行为才算变化；区分暂停/投放缺失/复发/证据不足/服务端改派。
- **/close review**：工程模块显式用本次完整分角色对话与最新 hygiene 提状态/记忆/方法及漏抓 Incident/样本，不静默截断。y 保存、n 放弃、other 修订再确认；漂移拒覆盖、修订失败留草案。不写 goal/虚构 evidence，新方法先征询、已记债不撤销。

## 4. 可选闭卷考核与工程卫生门禁

- **EXPLORE**：按目的定位关系/边界后选问题、产物或现象，可只问概念，无作业考试前提。learningTarget 为 ability/criterion/boundary；有意自测才预览，也可手选范围，不调模型/计时/丢草稿。包含不等于先修、暂放不等于掌握。
- **EXAM 琥珀空间**：/exam [30m|45m|1h] [主题] 默认 30m，ops/私域不用。有 goal 按正文蓝图/禁考项/标准出题裁决，无 goal 先确认范围再计时；强绑 active-gate，隐藏旧材料/输入/路线/变化，拒陈旧动作。超时仅提醒。
- **裁决真值**：/exam end（考场 /explain）仅据本场独立作答；y/n 确认 PASS 写 evidence/YYYY-MM-DD-topic.md，GAP 以 EXAM_GAP 追加 1～3 条盲区到 memory、不算 PASS。需实作但仅口述则“未裁决”、不写空回执；/exam abort 取消不写。结束/放弃/未裁决回普通态，真正离开清定时器，断开窗口不结束考核，普通产物不追认闭卷。
- **带外抓拍**：hygiene 是可指认选择的活样本，不是巡检机器。Steward 在成功普通工程轮最多两条 flags；Core 不从正文示例刮标签，仅结构化信号归一化去重，新增 source:auto，立刻 DIRTY 并展示 ID。EXAM、私域、中断不复盘入账；改样本不直接造债。
- **复发与驳回**：新报错/复测证据可由 reopens 重开已结同一 ID，未验证不算修复，不自动修配置。/incident add|list|reopen|dismiss 可在大厅或模块用，reopen/dismiss 要非空理由；驳回保留理由、时间、原记录，不计 DIRTY、不算修好，同描述不自动再加，人工仍可记入。
- **ops GATE**：有未结项即门禁，不走 EXAM。/incident close <ID> <回执> 仅在 ops 接受其 evidence 内非空正常文本，核原场景根因、修复、防复发；返工须新回执，不能复用旧证据，保留 ID/历史/路径，全部闭环才 CLEAN。

## 5. 研究工作簿界面与跨端鉴权契约

- **共享宿主**：Windows 登录启动常驻，PC 唤醒/私网在线时 iPhone Safari/主屏幕续接。ordo 打开已有状态，不切模块/提问；--web [id] 仅首次有效。旧 id [首问]、--tui、--attach、Alma --mobile 兼容；关窗口不收尾，非驻留宿主随终端退出。
- **工作簿非仪表盘**：680px 单栏正文、深炭黑/暖纸白双主题，桌面窄分屏与手机同语义。52px 顶栏左 < 暂离保活，右「收尾」确认结算。问题为 H2 笔记节、回答连续排版，右侧竖向游标尺锚定真实回合；流式不抢离底部阅读位置。变更卡片按 turnId 留在发生处，刷新/重连不被最新通知替代。
- **大厅 resumeCard**：优先挂载/parked 非私域模块，否则比较非私域 sessions/active.jsonl 与 state 的最大 mtime 选最近工作项，无工程模块为 null。字段 moduleId/name/status/checkpoint/goal/hasGoal/canExam/live/unsettledTurns；剥 STATUS，断点取状态正文首有效句、目标取摘要首有效句。live 为内存零重连，冷态未收尾数 0；EXAM/待定范围时 null。模块列表含 locked/live，私域永远 locked 且 status 空，绝不进入卡片。
- **命令**：桌面 Ctrl K、手机精简 ⋯；大厅放行 incident/quote，/open 仅鉴权本机桌面、远端 403。考核/审批/忙碌守共享门禁，拒陈旧模块/审批/模型/中止键。
- **本轮输入抽屉**：回答悬停/触屏看 ORDO→提供方实际交接，区分首次发送/更新/沿用、真实工具内容与姿态；清单/提及不算读取。按模块/挂载/轮次鉴权，有界内存、超限标截断，图片仅说明；不广播/缓存/另记持久正文，旧轮无原件不补造，不展示私有推理。
- **回执**区分原话/整理/待审/观察；归并卡给前后/出处及“归并压缩 · 可撤回”，私谈不公开。checking 已完成正文但仍忙碌、禁中止/重发；目标地图依原文，不按对话量算掌握率。
- **私网鉴权**：127.0.0.1:43171 + Tailscale Serve HTTPS，禁 Funnel/公网/LAN；核 Host/Origin、拒任意转发来源。指定 iPhone 核设备/账户，失败回退八位配对码，其它设备不自动受信；限流、HttpOnly/SameSite、HTTPS Secure。
- **桌面 30 天凭据**：当前用户维护管道签发短期一次性票据，同源回环/无转发标记兑换独立 Cookie；只存摘要/签发/到期，重授权轮换、过期重开。临时宿主不读常驻凭据，手机不升级；43171 保留 ordo_desktop/ordo_phone，其它端口独立后缀，网址/日志不留票据。
- **草稿/同步**：共享最近 30 轮、流式/模型/中止/重连/审批。草稿/照片仅网页内存、归原模块，401 保留待重授权；重连不重发。模型手选优先、下轮共享，目录失败可重试。
- **版本/缓存**：package.json 为 SemVer 真源，clientInfo 用 ORDO_VERSION。shell.js 递归对版本/排序路径/全部字节（含 sw 模板）取 SHA-256 前 8 位，注入 ordo-shell-<version>-<hash8> 及资源表；合法 JS 模板不手改号，清单含 /、排除 sw/desktop-login，API/SSE/令牌查询/对话不缓存。
- **附件/更新**：Web 每轮一张 JPEG/PNG/WebP/GIF、12 MiB，请求后清临时图，异常图 24 小时回收；终端保留筹码/多图。只更新核实宿主，等回复/校准/写入/审批/考核/未收尾轮结束，不强杀/代收尾；工程方隔离验收，用户日常试用。
