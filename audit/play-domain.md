# kp-workbench 跑团玩法域 · 只读审计报告

- 审计日期：2026-12-15
- 审计对象：`kp-workbench` 仓库 `master` 分支（`a36f6eb feat: update workspace`）
- 工作区状态：`HEAD` 与 `master` 同一提交；审计执行期 `git status --short` 为空，未修改源码、配置、`data/` 业务数据，未提交 git（交付报告副本另存于仓库 `audit/`，为未跟踪文件）
- 审计角色：跑团玩法设计（只读审计，不改代码）
- 方法：静态阅读 + 全仓检索 + 两个只读 Node 验证（规则分档对照、规则包单测）；**未启动 Electron GUI、未调用 AI、未登录 QQ、未跑全量测试**

---

## 一、审计范围与不看清单

### 1.1 在范围内

| 主题 | 具体检查点 |
|---|---|
| 分幕剧本 | AI 分幕链路、scene 数据结构、幕间切换与进度、线索兑现、单幕重写/版本、持久化与导入导出 |
| 判定与线索 | 桌面投骰/规则检定入口、dice-core 规则包与 `coc-grade` 的实际调用方、线索记录/检索/回溯 |
| 骰娘指令 | `.kp` / `.ra` / `.rdc` / `.sc` / `.drew` 等指令与工作台数据、QQ 通道、桌面 UI 的接线 |
| 地图与关系网 | Canvas 地图数据结构、关系网数据结构、与资料卡/剧本/遭遇的关联 |
| 备团与复盘 | 七类资料卡 + 遭遇、备团清单、导出、统计、战报/复盘产出 |

### 1.2 不看清单（明确不做）

- 像素级视觉、响应式、主题与动效（属 UI 审计域）
- AI 提示词产出质量、模型效果、token 成本（只看链路是否接通）
- QQ / OneBot 协议、签名、风控、重连与发送节流细节（属骰娘通道与质量域）
- 打包、自动更新、便携版、版本号一致性
- 密钥、隐私与安全合规
- `src/dice-next` 已退役，不在范围；本次确认未重新引入
- `data/` 业务数据只读抽样（仅读取 `_meta.json` 确认结构），不做任何写入

### 1.3 环境限制

当前为 headless 环境，无法验证 Electron 内实际交互、真实 QQ 群消息、真实模组 AI 分幕效果。凡代码证据不足以证明运行期行为的，均在问题表与第六节标注「待验证」，不虚构测试结果。

---

## 二、最关键结论（摘要）

1. **分幕是当前结合度最高的玩法域**：AI 长文本分块续写、跨段一致性锚点、去重、补跑、单幕重写、版本对比、每幕进度/线索勾选、开团舱当前幕面板都已落地（`src/main/ai.js:2590-2906`、`src/renderer/app.js:7369-7574`）。
2. **但分幕数据仍是「一次性稿件 + 轻量勾选」**：scene 只有标题/地点/时间/人物名/剧情/线索文本/道具/备注，没有目标、进入条件、判定 DC、分支、实体 ID；因此无法承载「判定触发—线索投放—幕间推进」的机制闭环（`src/main/ai.js:2641-2647`）。
3. **判定口径存在三套实现**：dice-core 规则包、`coc-grade` 八房规、桌面端 `cocJudge/dndJudge` 各自分档；实测同一出目/技能值在 `.ra` 与 `.sc` 可得出不同等级（见 7.1）。桌面端从未调用 `diceCore.check`，规则包没有真正参与桌面备团/开团判定。
4. **线索是两套互不相通的模型**：分幕内 `scene.clues + settings.scriptProg.clues[{text,done}]`，资料卡侧 `logs.hook`；两者无引用、无统一台账，全局搜索不索引任何一方，无法做跨场次回溯（`src/renderer/app.js:7409-7415`、`6822-6832`、`5145`）。
5. **P0：`.kp` 指令没有接到真实工作台数据**。骰娘内核拿到的是 hub 兜底的内存空库，而真实 `WorkspaceDataPort` 只挂在 IPC 上、从未注入 brain；因此 `.kp list/get/add/set/rm` 在运行期会读取空库或直接返回「读取失败」，界面也不会收到「已同步」。这与 CHANGELOG/帮助中「.kp 原生读写工作台数据并与界面实时双向刷新」的宣称相反（`src/main/dice-runtime.js:22`、`src/dice-core/hub/index.js:22`、`src/dice-core/ports/workspace.js:18-31`、`src/dice-core/brain/cmd/kp.js:32-60`）。
6. **跨模块引用普遍是显示名字符串**：分幕人物、关系网节点、地图标记都不带 `refKind/refId`；改名/删除后引用断裂，只有遭遇单位与地图令牌做了 `refId/mkId` 关联（`src/renderer/app.js:11720`、`8766`、`5255-5256`）。

---

## 三、分项实现度矩阵

判定口径：**已实现**＝有完整数据、入口与持久化；**半实现**＝能用但缺关键结构/联动/闭环；**缺失**＝无对应实现或运行期不可用。

| # | 子项 | 判定 | 依据与说明 |
|---|---|---|---|
| 1 | AI 剧本分幕（长文本分块、续写锚点、去重、补跑、单幕重写、版本对比） | 已实现 | `src/main/ai.js:2590-2906`、`src/main/main.js:664-768`、`src/renderer/app.js:7848-7892`、`8140-8190` |
| 2 | 分幕数据结构可承载玩法机制（目标/条件/判定/分支/实体引用） | 半实现 | scene 仅有 `title/location/time/characters/plot/clues/props/note`（`src/main/ai.js:2641-2647`）；无 DC、无进入/结束条件、无分支、无 ID |
| 3 | 幕间切换与推进 | 半实现 | 手动「上一幕/下一幕/设为当前/状态循环」已实现，切到进行中会把原当前幕收尾为已完成（`src/renderer/app.js:7597-7619`、`7728-7745`）；无自动/条件推进 |
| 4 | 线索投放与兑现 | 半实现 | 每幕线索可勾选「已兑现」，有未兑现汇总与定位（`src/renderer/app.js:7409-7428`、`7542`、`7487-7492`）；只有布尔状态，无投放对象、时间、来源、失败分支 |
| 5 | 线索记录、检索与回溯 | 缺失 | 分幕线索不在实体表/搜索索引；`logs.hook` 是另一套（`src/renderer/app.js:6822-6832`、`5145`）；无线索台账与历史 |
| 6 | 桌面规则判定入口 | 已实现 | 「骰娘鉴定」视图有通用投掷、CoC/DnD 定向检定、AI 定向判定（`src/renderer/app.js:9289-9374`、`9621-9639`） |
| 7 | CoC/DnD 规则包在流程中的实际使用 | 半实现 | 规则包只被 dice-core `.ra/.rdc` 使用（`src/dice-core/brain/cmd/ra.js:75-84`、`rd.js:36`）；桌面端自带 `cocJudge/dndJudge`，全仓 `diceCore.check` 在 renderer 无调用 |
| 8 | 规则与人物卡联动 | 半实现 | 骰娘 `.st` 卡存会话 `state.cards`（`src/dice-core/brain/cmd/st.js:19-32`、`CommandBrain.js:65-69`），与工作台 `pcs` 不是同一份；桌面 CoC 模板的「技能」是 tags（`src/main/ai.js:255`），不能直接给 `.ra 侦查` 提供数值 |
| 9 | 骰娘指令覆盖（骰点/检定/理智/成长/人物卡/日志/娱乐/管理） | 已实现 | 指令注册见 `src/dice-core/brain/cmd/index.js:35-39`；`.ra/.sc/.en/.rdc/.log/.pc/.st` 等均有实现 |
| 10 | `.kp` 指令与工作台数据联动 | 缺失（P0） | 见 PD-01；生产装配未注入真实 workspace，内存库方法形状也与 `.kp` 期望的 `{ok,items}` 不一致 |
| 11 | 分幕/线索相关骰娘指令 | 缺失 | 无 `.scene` / `.clue` / 剧本进度指令；`.sc` 是理智检定（`src/dice-core/brain/cmd/coc-adv.js:179`） |
| 12 | 桌面端与 QQ 通道协同（投放清单/线索、接收骰点回流） | 缺失 | preload 的 `diceNet` 只有 list/start/stop/status/sendMetrics，无主动发送（`src/preload.js:321-327`）；QQ 投骰记录不回写分幕/线索 |
| 13 | Canvas 地图（底图/网格/标记/区域/迷雾/导出 PNG） | 已实现 | `src/renderer/app.js:1413-1437`、`8272-8502`、`9046-9207` |
| 14 | 地图与资料/剧本关联 | 缺失 | 标记只有自由文本 `label/note/x/y`（`src/renderer/app.js:8766`），无 `refKind/refId`；只有遭遇令牌通过 `mkId` 与地图关联（`app.js:5256`） |
| 15 | 关系网交互（拖动/缩放/框选/AI 补全/整理/撤销/清单） | 已实现 | `src/renderer/app.js:10789-11756` |
| 16 | 关系网与资料/剧本关联 | 半实现 | 「从资料导入」按名称复制节点（`app.js:11712-11724`）；引用扫描按名称匹配（`3527-3540`）；无 entityId，改名断裂，也没有「本幕出场人物」高亮 |
| 17 | 七类资料卡与遭遇 | 已实现 | 渲染层 7 类（`app.js:16`），数据层 8 类含 `encounters`（`src/main/store.js:9-14`）；遭遇独立视图与结算 |
| 18 | 备团清单 | 半实现 | 能把当前幕要素/伏笔拼成提示词并填入 AI 对话（`app.js:7438-7465`、`7661-7673`），但不落库、不可勾选、不可复用 |
| 19 | 导出 | 半实现 | 资料卡多格式 + 玩家讲义 + 剧本 Markdown 已实现（`app.js:6911-7160`、`8015-8036`）；剧本导出不含进度/线索兑现/现场备注，资料包漏 `scriptProg` |
| 20 | 统计 | 半实现 | 只有资料构成、投骰热力、活跃曲线、遭遇场次（`src/renderer/views/stats.js:17-38`）；无幕完成率、线索兑现率、单场时长/投骰 |
| 21 | 复盘产出 | 半实现 | 「记录润色 / 战报」基于 logs 卡生成（`app.js:5063-5151`），不含分幕进度、线索状态、QQ 骰娘会话 |
| 22 | 遭遇战 | 已实现 | 单位引用卡 `refId/refKind`、地图令牌 `mkId`、回合/血量/状态/结算（`app.js:5234-5300`）；但与分幕无 `sceneId` 关联，且不进资料网格/搜索/关系网（`store.js:12-13` 注释） |

---

## 四、问题表

### 4.1 P0（阻断核心玩法/数据正确性）

| 编号 | 级别 | 问题 | 证据（文件:行） | 影响 | 建议 | 责任角色 |
|---|---|---|---|---|---|---|
| PD-01 | P0 | `.kp` 指令未接真实工作台数据：生产装配的 hub 使用内存空 workspace，真实 `WorkspaceDataPort` 只挂 IPC；且内存库方法返回数组/记录，`.kp` 期望 `{ok,items}`，子命令会报「读取失败/添加失败」 | `src/main/dice-runtime.js:22`（`createHub` 未传 workspace）；`src/dice-core/hub/index.js:22`（兜底 `createMemoryWorkspace()`）；`src/dice-core/ports/workspace.js:18-31`（`db={}`、`list` 返回数组）；`src/main/main.js:1655-1666`（真实 wsPort 仅注册 IPC）；`src/main/main.js:1644`（engineStatus 却报告 `workspace:true`）；`src/dice-core/brain/cmd/kp.js:32-60`（`r.ok/r.items`）；`src/main/main.js:1814-1819`（createDiceRuntime 未传 workspace）；`src/renderer/app.js:224/9525` 对外宣称「实时双向刷新」；测试用真实端口注入，掩盖了装配缺口（`tests/brain-kp.test.js:11-18`） | QQ 群 `.kp` 增删查改全部不可用；重启后无痕迹；`onMutate` 永不触发，界面提示「已同步」也不会出现；用户会误以为群内已改档 | 在 dice-runtime 注入真实端口（薄适配 `{ok,items}` ↔ brain 期望形状），启动自检 `.kp list`；写后广播并让渲染层重载实体；补一条「真 DataStore + 真 runtime」端到端测试 | 主进程数据层开发（主）、骰娘内核开发（配）、质量与发布保障（验收） |

### 4.2 P1（机制断裂/口径不一致，影响正常开团）

| 编号 | 级别 | 问题 | 证据（文件:行） | 影响 | 建议 | 责任角色 |
|---|---|---|---|---|---|---|
| PD-02 | P1 | CoC 分档存在三套实现且结果不一致；桌面端未复用 dice-core 规则包 | 规则包 `src/dice-core/rules/packs/coc7.json:8-16`；`src/dice-core/brain/coc-grade.js:32-39`；桌面 `src/renderer/app.js:9249-9260`；`.ra` 走规则包 `src/dice-core/brain/cmd/ra.js:75-84`；renderer 全仓无 `diceCore.check` 调用（证据 7.2） | 同一技能值/出目，桌面「CoC 检定」、群内 `.ra`、`.sc/.rx` 可能给出不同等级（实测 7.1：技能 60 出目 2，规则包=大成功，`coc-grade` 默认房规=极难成功）；规则插件在桌面备团/开团流程中实际未参与 | 指定唯一分档源（建议以 rules pack 为契约，`coc-grade` 房规作为可选覆盖）；桌面 `cocJudge` 改调 `window.diceCore.check`；补三端同出目对照测试 | 骰娘内核开发（主）、前端交互开发（配） |
| PD-03 | P1 | 线索两套模型互不相通，且无检索/回溯台账 | 分幕线索 `src/renderer/app.js:7409-7415`、`7621-7631`；资料卡钩子 `app.js:5145`、`748`；搜索索引只含 7 类实体/关系/地图/rawText/记忆，不含 scene/scriptProg（`app.js:6822-6832`） | 「埋了伏笔」在剧本页可见，但换到资料/搜索/复盘就找不到；同一线索可能在 logs 卡与 scene 各记一份，状态不一致 | 线索实体化（`clues` 分片或 `scene.clueRefs` + 线索表），统一 `{text,scene,status,deliveredTo,at}`；搜索/导出/战报接入；迁移现有 `scriptProg.clues` | 跑团玩法设计（字段/流程）、主进程数据层开发（存储）、前端交互开发（UI） |
| PD-04 | P1 | 分幕结构缺机制字段，无法承载判定与幕间条件 | `src/main/ai.js:2641-2647` 仅 8 个字段；AI 提示 `ai.js:2604-2613` 未要求 goal/check/branch；`app.js:7546-7571` 只展示这些字段 | 分幕只能「照着念」，不能在幕内挂判定 DC、成功/失败分支、必需线索、进入条件；「幕间切换」只能人工判断 | scene 增 `goal/entry/exit/checks[{skill,dc,onFail}]/branches/clueIds/npcIds/mapId`；AI schema 与 `normalizeScene` 兼容缺省；UI 展示判定与条件 | 跑团玩法设计（主）、主进程数据层开发（AI schema）、前端交互开发 |
| PD-05 | P1 | 跨模块引用全部是显示名，缺稳定 ID：分幕人物、关系网节点、地图标记均无 `refKind/refId` | 分幕人物 `src/main/ai.js:2632-2637` + `app.js:7530-7536`；关系节点 `app.js:11720`、`3536`；地图标记 `app.js:8766`；对照：遭遇单位有 `refId/refKind`（`app.js:5255`）、令牌 `mkId`（`5256`） | NPC/地区改名后，关系网节点与旧引用悬空；分幕人物无法一键跳卡；地图标记无法回到 NPC/地区/剧情点；AI 补关系只能靠名称猜测 | 给 scene.characters / relation.nodes / map.markers 增 `refKind/refId`；迁移按「同名 + 同类型」匹配，多候选交人工确认；点击可跳转，删除卡时标「悬空引用」 | 主进程数据层开发（契约）、前端交互开发（迁移与 UI） |
| PD-06 | P1 | 导出/导入不对称：导出资料包漏 `scriptProg`，导入却读取它 | 注释声称包含（`src/renderer/app.js:6915`），实际 bundle 无 `scriptProg`（`6916-6930`）；导入读取 `j.scriptProg`（`7182`） | 用户导出再导入后，分幕进度、线索兑现、现场备注全部丢失；换机交接与备份恢复不可靠 | bundle 增 `scriptProg`（或统一从 settings 读）；补 round-trip 测试；旧包缺字段按空处理 | 前端交互开发（主）、质量与发布保障（round-trip 验收） |
| PD-07 | P1 | 「KP 建议」的实体上下文实际永远为空 | `src/main/main.js:1776` 使用从未赋值的 `global.__workspacePort`（全仓仅此一处读取，证据 7.3）；即使赋值，`ws.list()` 返回 `{ok,items}`，`buildContextBrief` 用 `Array.isArray(ctx.pcs)` 判断，仍会丢弃（`src/main/dice-kp-advice.js:28`、`38-40`）；UI 却宣称含「出场角色 / NPC / 区域」（`app.js:10343`） | KP 建议只能看到最近指令日志与人设，无法结合 PC/NPC/地区，也无法结合当前幕与未兑现伏笔 | 直接使用真实 wsPort 的 `.items`；补当前幕/待兑现伏笔；去掉 `global`；补单测 | 主进程数据层开发（主）、骰娘内核开发（上下文组装） |
| PD-08 | P1 | 骰娘人物卡与工作台人物卡是两套，规则判定无法使用工作台 PC | `.st` 写入会话 `state.cards`（`src/dice-core/brain/cmd/st.js:19-32`）；`boundCard` 只读会话卡（`src/dice-core/brain/CommandBrain.js:65-69`）；工作台 CoC 模板技能为 tags（`src/main/ai.js:255`）；`.ra` 按同名字段取数值（`ra.js:34-39`） | 桌面上精心维护的 PC 卡不能直接支撑群内 `.ra 侦查`；玩家需在群里重新 `.st 录入`，两处数值易分叉 | 明确单一人物卡来源：`boundCard` 支持 `refKind=pcs, refId` 回读工作台；或提供 `.pc import <工作台名>`；字段映射（技能 tags → 数值）需产品定规则 | 跑团玩法设计（规则映射）、骰娘内核开发（读取）、主进程数据层开发（端口） |

### 4.3 P2（体验/链路缺口）

| 编号 | 级别 | 问题 | 证据（文件:行） | 影响 | 建议 | 责任角色 |
|---|---|---|---|---|---|---|
| PD-09 | P2 | 「剧本分幕」提示词可在提示词中枢编辑，但实际分幕不读它 | 中枢注册 `src/main/prompt-hub.js:65-69`；实际 `breakdownScenario` 用本地 `sceneSysPrompt()`（`src/main/ai.js:2746`）；`hubSystem`（工作台 AI 侧）全仓仅 chat/registration 两处（`ai.js:203`、`1688`）；骰娘侧另经 `systemFor` 注入（`main.js:1726`），同样不含 scenario | 用户改「剧本分幕」提示词完全无效，且中枢默认模板比实际提示词少多条细则，形成「两套真源」 | 让 `breakdownScenario` 走 `hubSystem('scenario', …)`，把现有细则作为默认模板；或从中枢移除该场景，避免误导 | 主进程数据层开发（主）、跑团玩法设计（提示词细则） |
| PD-10 | P2 | 开团模式快捷骰只记 `plain`，不能做 CoC/DnD 规则检定 | `src/renderer/app.js:7837` 固定 `rule:'plain'`；GM 面板无规则选择/目标值（`7783-7795`）；完整检定需切到「骰娘鉴定」 | 开团现场为了一次检定要离开驾驶舱，打断节奏；检定结果不带规则分档，复盘口径也不一致 | GM 快捷骰增 CoC/DnD 目标值 + 检定按钮（复用统一分档）；结果入本场流水 | 前端交互开发（主）、骰娘内核开发（统一分档） |
| PD-11 | P2 | 编辑原文会静默清空分幕与建议，无确认 | `src/renderer/app.js:7963`（每次输入 `S.rawScript=null`）；`7932`、`7951`、`7982` 同样直接清空 | 误触一次输入框/导入文件，整篇分幕与页面入口消失（进度虽留在 settings 但已失配），无撤销 | 原文变化时先确认；或保留旧分幕为「历史稿」可恢复；至少提供撤销 toast | 前端交互开发 |
| PD-12 | P2 | 统计与复盘不含玩法状态（幕完成率、线索兑现率、单场投骰/时长） | `src/renderer/views/stats.js:17-38` 只用 diceLog + 实体计数；战报只用 logs（`app.js:5131-5149`）；分幕进度未被引用 | 无法回答「这场跑到第几幕、伏笔兑现多少、卡了多久」；复盘只能靠手写战报 | 统计页增剧本维度；战报附「本场分幕摘要（完成幕/未兑现伏笔/现场备注）」；QQ 投骰会话按场聚合 | 跑团玩法设计（口径）、前端交互开发（展示） |
| PD-13 | P2 | 牌堆/随机事件表无数据来源，`.drew` 在真实运行时取不到表 | `src/dice-core/brain/cmd/drew.js:19` 直接取 `workspace.drewTables`；内存 workspace 无该字段（`src/dice-core/ports/workspace.js:18-21`）；全仓无 `drewTables` 写入方（证据 7.4） | `.drew` 会报错或空结果；CHANGELOG 宣称的「牌堆内容取自工作台随机事件表」没有可编辑入口 | 定义事件表实体/分片与 UI；或降级为内置示例表并明确说明 | 骰娘内核开发（主）、主进程数据层开发（存储） |
| PD-14 | P2 | 桌面端无法把开团清单/线索/讲义主动投放到 QQ 群 | `src/preload.js:321-327` 无 send；`src/main/main.js:1846-1849` 仅 list/start/stop/status | 「桌面备团 → 群内开团」仍靠人工复制粘贴；线索投放无法留痕 | 新增受控 `sendToSession`（走既有 send-gate、群白名单、预览确认），支持本幕清单/单条线索/讲义 | 产品路线规划（范围）、骰娘内核开发（通道）、前端交互开发（入口） |
| PD-15 | P2 | 单档案只有一份剧本与一份原文；重新分幕会重置全部进度与线索勾选 | `app.js:555` 单 `rawScript`；进度用「幕数+标题」指纹绑定（`7383-7399`）；重新分幕只归档旧 `scenes`，不迁移进度（`7863-7876`） | 想并存「初稿/修订稿」或改一幕标题，就会让整场进度作废；多团本只能靠多档案绕行 | 剧本按 `scriptId + version` 存；进度按 `scriptId` 绑定而非标题指纹；重新分幕时提示并保留旧进度为只读 | 主进程数据层开发（模型）、前端交互开发（迁移提示） |
| PD-16 | P2 | 备团清单不落库、不可勾选、不可复用 | `app.js:7438-7465` 只拼字符串；`7661-7673` 填入聊天框 + 剪贴板 | 每次开团都要重新生成；无法标记「已准备/已布置」；无法复盘「当时准备了什么」 | 增 `scene.checklist[]`（可勾选、可备注、可导出），生成时写入当前幕 | 跑团玩法设计（清单项）、前端交互开发 |

### 4.4 P3（结构/质量问题）

| 编号 | 级别 | 问题 | 证据（文件:行） | 影响 | 建议 | 责任角色 |
|---|---|---|---|---|---|---|
| PD-17 | P3 | `scriptProg` 双写：顶层 doc 与 `settings.scriptProg` 各一份，读只读 settings | `app.js:1251` 与 `1324` 同时写；`7389` 读 `S.settings.scriptProg`；`src/main/main.js:460` 接收顶层；实际 `data/kp-main/_meta.json` 有顶层 `scriptProg` 而 settings 内无（本次只读抽样） | 未来任一方读错源就会出现「进度明明有却不显示」；数据冗余 | 收敛为单一位置（建议 settings 或独立 `scriptProgress`），写迁移与兼容读 | 主进程数据层开发 |
| PD-18 | P3 | 遭遇不进资料网格/全局搜索/关系网 | `src/main/store.js:12-13` 注释明确「仅持久化与计数」；`app.js:16` KINDS 不含 encounters；搜索只遍历 KINDS（`6822`） | 遭遇记录在复盘时难被检索；关系网看不到「谁参加了哪场遭遇」 | 产品确认是否将遭遇作为一等资料；至少纳入全局搜索与战报 | 产品路线规划、前端交互开发 |
| PD-19 | P3 | 分幕/线索核心纯函数无自动化测试 | `scriptStats/scriptClueStates/scriptSig` 定义在 renderer IIFE 内（`app.js:7383-7435`），全文件无 `module.exports`；`tests/` 下无分幕/线索用例（仅有 `ai-usage-report` 的「分幕」字样） | 「指纹失配作废进度」「按文本匹配线索」这类高风险逻辑只能手测，回归无保障 | 抽出纯函数模块并导出，补：指纹变化、线索顺序变化、重开进度、导出 round-trip | 质量与发布保障（主）、前端交互开发（抽模块） |
| PD-20 | P3 | 分幕线索无跨幕去重与「必需/可选」区分，质量闸只针对空幕 | 去重只对 scene 标题+剧情（`src/main/ai.js:2651-2661`、`2894-2904`）；`mergeRoll` 只做上下文锚点（`2664-2679`）；prompt 未要求必需线索 | 同一伏笔在相邻幕重复出现；关键线索可能被模型漏标，开团清单无法判断「必须投」 | AI schema 增 `clue.critical/optional`；分幕后做线索跨幕归一与重复提示；质量闸增加「每 N 幕至少 1 条可推进线索」提示（非硬拦） | 跑团玩法设计（主）、主进程数据层开发（AI 归一） |

---

## 五、优化方案清单（改动范围 / 风险 / 回滚）

> 说明：以下为机制与契约层建议，不替代开发定稿；每项均包含「不做范围」，实施前需与产品/主进程确认字段与 IPC 契约。

### O1（对应 PD-01）打通 `.kp` 与真实工作台数据

- **改动范围**：`src/main/dice-runtime.js` 注入 workspace 端口；`src/main/main.js` 把 `wsPort` 传入并统一 `doc` 实例；新增薄适配层（brain 期望数组/记录 ↔ 端口 `{ok,items}`）；写后广播并让渲染层重载实体；补真端口端到端测试。
- **不做范围**：不改 `.kp` 指令语法与权限模型；不改 DataStore 分片格式。
- **风险**：QQ 写入与桌面保存的并发竞态；`store._doc` 与 main `doc` 可能已是两个对象（`dice-state-store.js:5-10` 的假设在 crud 路径不成立），直接注入会出现「一边写一边被覆盖」。
- **回滚方式**：新增 `settings.dice.workspaceBridge` 开关，默认开；异常时关闭即回退内存端口，IPC 层保持不动。
- **验收**：测试通道 `.kp add npc 测试` → 桌面 NPC 列表出现；重启仍在；`.kp rm` 同步；`.kp audit` 有记录；桌面端无覆盖丢失。

### O2（对应 PD-02）统一判定分档口径

- **改动范围**：确定唯一分档源；桌面 `cocJudge/dndJudge` 改调 `window.diceCore.check`（coc7/dnd5e）；`coc-grade` 作为房规覆盖层；补三端同出目对照测试（含 1/5/96/100 边界）。
- **不做范围**：不改规则数值与房规内容；不改变 `.ra` 指令语法。
- **风险**：既有玩家感知的出目判定变化（大成功/大失败线）；必须版本说明。
- **回滚方式**：保留 `settings.dice.legacyJudge=true` 一版旧实现；规则包版本可回退。
- **验收**：同一出目/技能值在桌面、`.ra`、`.sc` 至少默认房规下输出一致；单测覆盖 8 房规边界。

### O3（对应 PD-03）线索实体化与台账

- **改动范围**：新增 `clues` 分片或 `scene.clueRefs` + 线索表；统一 `{id,text,sceneIdx,critical,status,deliveredTo,at}`；迁移 `scriptProg.clues`；接入搜索、导出、战报、开团清单。
- **不做范围**：不重写已有剧本文本；不强制把历史线索全部补全。
- **风险**：迁移映射错误导致「勾选丢失」；两套线索合并时重名。
- **回滚方式**：保留旧 `scriptProg.clues` 只读兼容；新表可清空重建；迁移前自动快照。
- **验收**：幕内勾选 → 线索台账状态一致；跨幕可检索；导出含兑现状态；重开进度不影响线索文本。

### O4（对应 PD-04）分幕结构升级为「可运行剧本节点」

- **改动范围**：scene 增 `goal/entry/exit/checks/branches/clueIds/npcIds/mapId`；AI 提示与 JSON schema 升级；`normalizeScene` 补默认值；剧本页与开团舱展示判定与条件。
- **不做范围**：不做自动跑团/自动判定；不强制每幕都有判定。
- **风险**：输出 JSON 变大导致截断率上升；旧分幕缺字段。
- **回滚方式**：`schemaVersion=2`，渲染端对缺字段给默认值；旧分幕不改写；AI 提示可通过设置回退。
- **验收**：新分幕每幕至少有 goal；可选 check 能在开团舱显示技能/DC；缺字段不崩；旧剧本正常渲染。

### O5（对应 PD-05）建立稳定引用

- **改动范围**：`scene.characters`、`relation.nodes`、`map.markers` 增 `refKind/refId`；迁移按「同名+同类型」匹配；点击跳卡；删除卡时标「悬空引用」并可修复。
- **不做范围**：不做全库自动重链；不删除现有 label 字段。
- **风险**：同名实体歧义；迁移误链比不链更危险。
- **回滚方式**：迁移只加字段不删；保留 label 回退匹配；提供「重新扫描引用」。
- **验收**：改名后关系网/分幕人物仍可跳转；删除卡后显示悬空并可手动重指；地图标记可跳 NPC/地区。

### O6（对应 PD-06/PD-12/PD-16）导出与复盘闭环

- **改动范围**：bundle 增 `scriptProg`；剧本 Markdown 增进度/线索/现场备注；统计增幕完成率、线索兑现率、单场投骰/时长；战报附本场分幕摘要；备团清单落 `scene.checklist`。
- **不做范围**：不改现有资料卡导出格式；不改变战报文风。
- **风险**：低；旧导入包缺字段。
- **回滚方式**：字段全部可选，旧版本忽略；导出格式加 `schemaVersion`。
- **验收**：导出→导入 round-trip 进度一致；统计数字与剧本页一致；战报包含未兑现伏笔。

### O7（对应 PD-07/PD-09）修正 AI 上下文与提示词真源

- **改动范围**：KP 建议改用真实 wsPort `.items` 并补当前幕/伏笔；`breakdownScenario` 接入 `hubSystem('scenario')`，把现有细则作为默认模板；或从中枢移除未生效场景。
- **不做范围**：不调模型、不改温度/超时；不改变输出 JSON schema。
- **风险**：用户自定义提示词破坏 JSON 合规；上下文变长增加 token。
- **回滚方式**：`settings.aiSceneUseHub=false` 回退内置提示；KP 建议保留旧日志上下文。
- **验收**：修改中枢「剧本分幕」后请求 system 变化（日志/单测）；KP 建议能在输出中引用一个真实 NPC 名。

### O8（对应 PD-10/PD-12）开团舱补判定与复盘入口

- **改动范围**：GM 快捷骰增 CoC/DnD 目标值与检定按钮；显示最近一条规则检定结果；「本幕开团清单」旁增「本场记录」入口（现场备注/伏笔状态）。
- **不做范围**：不重做开团舱布局；不引入新状态。
- **风险**：小屏布局拥挤；快捷键冲突。
- **回滚方式**：功能开关 `settings.gmRuleDice`，默认开。
- **验收**：开团模式内完成一次 CoC 检定并记入本场流水；无需切页即可看到当前幕伏笔。

### O9（对应 PD-14/PD-15）投放与多稿剧本

- **改动范围**：新增受控 `sendToSession`（send-gate + 群白名单 + 预览）；剧本按 `scriptId + version` 存，进度按 `scriptId` 绑定；重新分幕提示并保留旧进度只读。
- **不做范围**：不做群管理机器人；不做自动发群。
- **风险**：误发/风控；数据迁移复杂。
- **回滚方式**：投放默认关闭、仅白名单群；剧本版本只增不删，旧读路径保留。
- **验收**：测试通道收到格式化本幕清单；重新分幕后旧进度仍可查看；新进度独立。

### O10（对应 PD-08/PD-13）人物卡与事件表的数据来源

- **改动范围**：`boundCard` 支持从工作台 `pcs` 按 `refId` 回读（或提供 `.pc import`）；补技能字段映射规则；定义随机事件表实体/分片与 UI，或明确 `.drew` 仅内置示例。
- **不做范围**：不自动同步全部字段（避免数值被覆盖）；不改 `.st` 语法。
- **风险**：两处数值冲突；映射规则不清导致误判。
- **回滚方式**：只读回退（不写回工作台卡）；事件表功能开关。
- **验收**：绑定工作台 PC 后 `.ra 侦查` 能取到值；修改工作台卡后群内检定使用新值；`.drew` 有可编辑表且能抽取。

---

## 六、待验证项

| 编号 | 待验证内容 | 为何未验证 | 建议验证方式 |
|---|---|---|---|
| V1 | `.kp` 在真实 Electron + QQ 测试通道中的实际回包（是否「读取失败」）与重启持久化 | 未启动 GUI、未登录 QQ；结论来自装配代码与方法形状比对 | 启动应用 → 骰娘测试通道发 `.kp list npc`、`.kp add npc 测试`，观察回包与桌面列表；重启再查 |
| V2 | 桌面 `cocJudge` 与 `.ra`/`.sc` 的分档差异在 UI 上的可见程度 | 未开 GUI；仅用 Node 验证纯函数差异 | 同一技能 60、出目 2/96 分别在桌面 CoC 检定与群内 `.ra/.sc` 执行，记录三端结果 |
| V3 | 提示词中枢 `scenario` 是否还有未检索到的调用路径 | 静态检索 `hubSystem` 仅 2 处，但可能存在间接拼接 | 在分幕请求处加临时日志（只读验证环境）或断点确认 system 内容；验证后移除 |
| V4 | 导出 → 导入 round-trip 是否真的丢进度 | 代码显示 bundle 缺 `scriptProg`，但未跑 UI | 造一份有进度/线索勾选的档案，导出 JSON，清空后导入，对比剧本页 |
| V5 | 真实长模组分幕的幕数、线索覆盖与 JSON 截断率 | 未调用 AI | 用 1 个 5 万字以上真实模组跑分幕，记录幕数、失败段、线索重复数、token |
| V6 | 旧档案迁移（含 `scriptProg` 指纹）后的行为 | 未做迁移演练；`data/` 只有空结构样本 | 复制一份旧 `kp-data.json` 到测试目录，启动观察进度是否显示、快照是否可回滚 |
| V7 | 关系网改名/删除后的实际断链表现 | 代码为名称匹配，未手测 | 建 NPC「甲」→ 导入关系网 → 改名为「乙」→ 观察节点/连线与「被引用」 |
| V8 | 遭遇与地图令牌在真实战斗中的同步 | 未开 GUI | 新建遭遇 → 绑定地图令牌 → 扣血/切回合，观察地图血条与置灰 |
| V9 | 用户导入规则插件在桌面端是否本应参与检定 | 代码未见桌面调用；可能是设计取舍 | 与产品/骰娘开发确认「插件仅服务群内指令」是否为既定范围 |
| V10 | 统计/复盘口径在真实多场数据下的可用性 | 未用真实团数据；统计仅投骰/资料计数 | 用 2~3 场真实记录，核对「幕完成率/线索兑现率/单场时长」是否可算 |

---

## 七、证据附录（只读命令与输出）

### 7.1 CoC 分档对照（规则包 vs `coc-grade` 默认房规）

命令（在仓库根执行，只读）：

```bash
node -e "
const rules=require('./src/dice-core/rules');
const {cocGrade}=require('./src/dice-core/brain/coc-grade');
for (const roll of [1,2,3,4,5,96,100]) {
  const r=rules.check({rng:{int:()=>roll}},{expr:'1d100',skill:60,rule:'coc7'});
  console.log('roll',roll,'pack:',r.level,'| coc-grade rule0:',cocGrade(roll,60,0));
}"
```

输出：

```text
roll 1 pack: 大成功 | coc-grade rule0: 大成功
roll 2 pack: 大成功 | coc-grade rule0: 极难成功
roll 3 pack: 大成功 | coc-grade rule0: 极难成功
roll 4 pack: 极难成功 | coc-grade rule0: 极难成功
roll 5 pack: 极难成功 | coc-grade rule0: 极难成功
roll 96 pack: 大失败 | coc-grade rule0: 失败
roll 100 pack: 大失败 | coc-grade rule0: 大失败
```

结论：规则包（`.ra` 使用）把 `R<=ceil(skill/20)` 记为「大成功」、`R>=96` 一律「大失败」；`coc-grade` 默认房规 0 只在 `R==1` 记大成功、且技能 <50 时 96+ 才算大失败。两套口径在技能 60、出目 2/96 时结论不同。

### 7.2 桌面端没有调用 `diceCore.check`

```bash
grep -rn "diceCore.check" src
# 无输出（NO_HITS）
```

`window.diceCore.check` 只在 `src/preload.js:14` 暴露；renderer 的 `cocJudge/dndJudge` 为独立实现（`src/renderer/app.js:9250-9276`）。

### 7.3 `global.__workspacePort` 只读不写

```bash
grep -rn "__workspacePort" src
# src/main/main.js:1776:      const ws = (global.__workspacePort) || null;
```

无任何赋值点，故 `src/main/main.js:1778-1780` 永远不会执行。

### 7.4 分幕新增/删除/移动幕不存在

```bash
grep -rn "sceneAdd\|sceneDel\|sceneInsert\|sceneMove" src
# 无输出（NO_HITS）
```

现有能力只有状态切换、设为当前、单幕重写（`app.js:7597-7619`、`8140`）。

### 7.5 只读单测（规则包）

```bash
node --test tests/dice-core/rules-packs.test.js
# tests 6 / pass 6 / fail 0
```

该测试只验证「数据包齐备与字段存在」，**未覆盖**规则包与 `coc-grade`/桌面分档的一致性。

### 7.6 仓库基线

```bash
git rev-parse HEAD master
# a36f6eb07c10e4e25db856ae672d39c92a87a189
# a36f6eb07c10e4e25db856ae672d39c92a87a189
git symbolic-ref -q HEAD
# refs/heads/trae/agent-bc426b8abb2e5ad6
```

审计执行期间 `git status --short` 为空，未改动任何源码、配置、`data/` 业务数据，未产生 git 提交。交付报告副本另存于仓库 `audit/play-domain.md`（未跟踪的交付物，便于预览），不影响上述结论。

---

## 八、给下一阶段的建议顺序

1. 先修 PD-01（`.kp` 数据桥），否则「骰娘 × 工作台」所有玩法设计都没有数据基础。
2. 同步定 PD-02 判定契约（唯一分档源），这是判定/线索/复盘所有口径的前提。
3. 再做 PD-03/PD-04/PD-05 的「线索实体 + 分幕机制字段 + 稳定引用」三件套，它们共同决定分幕能否从「可读稿」升级为「可运行剧本」。
4. 最后补 PD-06/PD-12/PD-16 的导出与复盘闭环，让每一次开团都能沉淀为下一次的备团资产。
