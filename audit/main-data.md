# kp-workbench 主进程/数据层域 · 只读审计报告

- 审计对象：`kp-workbench` 仓库 `master` 分支（HEAD `a36f6eb`，工作区干净，`git status --porcelain` 无输出）
- 审计角色：主进程数据层开发（本域负责人）
- 审计日期：2026-12-15
- 审计性质：**只读**。未修改任何代码、配置、`data/` 业务数据，未提交 git。唯一写入为 `/tmp` 下的临时探针脚本（仓库外）。
- 技能核查说明：本环境可用技能列表**不含 `security-best-practices`**（`Skill` 调用返回 `Skill 'security-best-practices' not found`），安全项改为按 Electron/OWASP 通用清单逐项人工核查，相关结论均附代码位置，未做任何猜测性推断。

---

## 一、审计范围与不看清单

### 1.1 覆盖范围（本域）

| 子域 | 文件 / 证据来源 |
| --- | --- |
| IPC 注册与 preload 契约 | [main.js](file:///workspace/kp-workbench-cbgtzezv/src/main/main.js)（139 个 `ipcMain.handle` + 2 个 `ipcMain.on`）、[preload.js](file:///workspace/kp-workbench-cbgtzezv/src/preload.js)（138 个 invoke 通道 / 9 个监听）、[window.js](file:///workspace/kp-workbench-cbgtzezv/src/main/window.js)、[wiring-audit.js](file:///workspace/kp-workbench-cbgtzezv/tools/wiring-audit.js) |
| DataStore 分片/快照/备份 | [store.js](file:///workspace/kp-workbench-cbgtzezv/src/main/store.js)、[dice-state-store.js](file:///workspace/kp-workbench-cbgtzezv/src/main/dice-state-store.js)、[dice-port.js](file:///workspace/kp-workbench-cbgtzezv/src/main/dice-port.js) |
| AI 集成 | [ai.js](file:///workspace/kp-workbench-cbgtzezv/src/main/ai.js)（2963 行）、[prompt-hub.js](file:///workspace/kp-workbench-cbgtzezv/src/main/prompt-hub.js)、[dice-ai-transport.js](file:///workspace/kp-workbench-cbgtzezv/src/main/dice-ai-transport.js)、[dice-ai-hub.js](file:///workspace/kp-workbench-cbgtzezv/src/main/dice-ai-hub.js) |
| 自动更新链路 | [updater/index.js](file:///workspace/kp-workbench-cbgtzezv/src/main/updater/index.js)、[updater/github.js](file:///workspace/kp-workbench-cbgtzezv/src/main/updater/github.js)、[updater/zip.js](file:///workspace/kp-workbench-cbgtzezv/src/main/updater/zip.js)、[updater/apply.js](file:///workspace/kp-workbench-cbgtzezv/src/main/updater/apply.js) |
| 骰娘运行时装配接口 | [dice-runtime.js](file:///workspace/kp-workbench-cbgtzezv/src/main/dice-runtime.js) 的 `createDiceRuntime(deps)` 装配面、[send-gate.js](file:///workspace/kp-workbench-cbgtzezv/src/main/send-gate.js) |
| 错误处理与日志 | [runlog.js](file:///workspace/kp-workbench-cbgtzezv/src/main/runlog.js)、main.js 全局异常钩子 |
| 跑团数据模型在存储层的形态 | `doc.entities` / `doc.relations` / `doc.maps` / `doc.scriptProg` / `doc.rawText` 的落盘路径与保存粒度 |

### 1.2 不看清单（明确排除）

1. `src/renderer` 的业务逻辑、Canvas、样式、主题——只在核对 preload 契约时读取调用点，不评价 UI 实现。
2. `src/dice-core`、`src/dice-net` 的指令语义、解析器、通道协议——属骰娘内核域；本报告仅覆盖 `src/main` 对它们的**装配接口**。
3. `data/` 下的运行期用户数据——未读取内容、未做任何写入。
4. 打包产物（`out/`、`dist/`）、发版流程（`tools/package-green.js`、`publish-github.sh`）、版本号四处一致性——属质量与发布域。
5. 性能压测、UI 像素级验收——不在本域范围。

### 1.3 本次执行的质量门禁（实跑证据）

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `node tools/wiring-audit.js` | `[接线审计汇总] 全部通过`（1/1B/2/3/4/5 全绿；`preload 调用 138 个通道｜main handle 139 个`，`handle 未被 preload 使用: diceReply:reload`） | 双向配对整体成立 |
| `node tools/scan-thirdparty.js` | `GREEN：零第三方残留` | 无退役内核回炉 |
| `npm test`（`node --test tests/**/*.test.js` + regress） | `tests 577 / pass 564 / fail 2 / cancelled 11` | 2 fail 与 1 RED 均为**本环境缺 `node_modules`（esbuild 未安装）**；11 cancelled 为真实缺陷，见 P2-9 |
| `node tools/regress.test.js` | `GREEN 405 · RED 1`，RED = `Cannot find module 'esbuild'` | 环境性红 |
| `node tools/dice-regression.js` | `全指令回归通过（30 条）` | — |
| `npm run build:renderer` | **未执行**（`node_modules` 为空，缺 esbuild） | 标注「待验证」 |

> 结论：接线门禁通过，但与「`npm test` / `npm run verify` 必须全绿」的团队口径存在差距（详见 P2-9 与待验证项 V5）。

---

## 二、问题表

> 级别口径：P0 = 静默丢数据/不可恢复；P1 = 高概率丢数据或安全可利用、核心链路失效；P2 = 功能缺陷、边界失控、质量门禁失效；P3 = 健壮性/一致性/可维护性问题。
> 责任角色：`主进程`（本域）、`前端`、`骰娘内核`、`质量`、`产品`。

| 编号 | 级别 | 问题 | 证据（文件:行 / 命令输出） | 影响 | 建议 | 责任角色 |
| --- | --- | --- | --- | --- | --- | --- |
| P0-1 | P0 | **分片模式下单个实体分片 JSON 损坏被静默清空，并在下次保存时覆盖原文件**（无留证、无自愈、无提示） | `store.js:266-274`（`catch → d.entities[k]=[]; _entityHashes[k]=null`）；`store.js:313-320`（分片分支无损坏检测）；探针 C：`损坏分片读回后 pcs 条数: 0｜_recoveredFrom: null`、`留存损坏分片副本: []`、`保存后 pcs.json 内容: []` | 该类资料（人物卡/NPC/线索…）整类消失且不可追溯；与 `store.js:352-366` 单文件路径的「损坏自愈」完全不对称 | `_loadSharded` 按分片校验，失败时把坏文件复制到 `backups/kp-<kind>.corrupt-<ts>.json`、置 `_recoveredFrom`、并在 `meta()` 暴露给渲染层提示；首写前禁止覆盖 | 主进程 |
| P0-2 | P0 | **`_meta.json` 损坏被静默降级为空 meta，settings/profiles/relations（以及大字段 rawText/scriptProg）全部丢失，随后被覆盖写回** | `store.js:263-264`（`catch (_) { meta = {} }`）；探针 D：`settings.appName: undefined`、`profiles: 0`、`relations.nodes: 0`、`_recoveredFrom: null`，保存后 `_meta.json` 变为 `{"version":3,...,"settings":{}}` | 档案设置、AI 角色卡、关系网、剧本进度一次性全丢，用户无任何感知 | 同 P0-1 的处理方式；meta 解析失败应走 `tryNearestRestore()`（备份/快照里的完整档） | 主进程 |
| P1-1 | P1 | **备份与快照写盘非原子，且自愈只尝试「最新一份」，最新一份损坏即放弃自愈** | `store.js:201`（快照直接 `writeFile` 到目标名，无 tmp+rename）；`store.js:462-464`、`474`（backup 同样直写）；`store.js:235-253`（只取 `b[0]` / `s[0]`，解析失败 `return null`）；探针 E2：`最新快照损坏时 tryNearestRestore: null（未回退到次新）` | 崩溃/断电恰好发生在写备份时，自愈链在最需要它的场景下失效，退化为空档启动 | 备份/快照改 `tmp + rename`；自愈按时间倒序逐个候选尝试，并记录最终采用来源 | 主进程 |
| P1-2 | P1 | **存在两份「权威文档」：`main.doc` 与 `store._doc`。`crud()` 内部 `load()` 会把 `_doc` 换成新对象，骰娘侧（`.kp` 指令 / workspace IPC）写入后 `main.doc` 仍是旧快照；下一次渲染层保存会把旧内容写回，回退骰娘侧新增/删除** | `store.js:495-497`（`crud` 内 `const d = this.load()`）、`store.js:458`（`_remember` 覆盖 `_doc`）；`main.js:883-885`（`ai:writeScript` 用 `crud` 后手工 `doc = store.load()` 补同步）；`dice-port.js:15-25`（`crud('read')` 全量读盘取数）；探针 A2：`_doc 是否被 crud 内部 load() 换成新对象: true` | 群内 `.kp` 写入的实体在用户下一次界面自动保存（300ms 级）后被静默回退；`doc` 与 `_doc` 分叉范围随调用点扩散 | 单一事实来源：`crud` 改用内存权威文档（`this._doc` 快照 + 写盘），删除 `main.js` 里的 `doc = store.load()` 补丁式同步；新增 `_doc` 修订号，保存前校验 | 主进程（需骰娘内核确认 workspace 写入语义） |
| P1-3 | P1 | **渲染层每次保存都整块下发 `settings`，主进程 `doc.settings = ns` 整体替换，覆盖主进程侧对 settings 的写入（骰娘 AI 中枢用量、更新检查时间、提示词中枢等）** | `app.js:1323`（`settings: d.settings` 恒携带）；`main.js:438-455`（patch 路径整体替换 `doc.settings`）；`main.js:1741-1752`（骰娘中枢 `stats` 累加后 `store.save(doc)`）；`main.js:1471-1476`（updater 写 `doc.settings.updates`）；`main.js:1515-1537`（promptHub 写入后 `doc = store.load()`） | 骰娘用量/费用统计、模型熔断计数、更新检查时间会被界面旧副本覆盖；表现为「用量统计莫名回退」「反复提示检查更新」 | settings 改为**子键白名单合并**（`ai` / `dice.aiHub` / `prompts` 由主进程独占），或渲染层只在真正变更子键时下发该子键 | 主进程 + 前端（契约共同定稿） |
| P1-4 | P1 | **自动更新链路无完整性校验（无 sha256、无签名），且下载地址可被用户镜像前缀整段替换** | `updater/index.js:198-201`（仅比对 `assetSize`）、`204-238`（仅校验包含主程序/app.asar 与 PE 头 `MZ`）、`github.js:237-241`（`applyMirror` 直接 `mirror + '/' + url`）；`package.json` 的 `build.publish` 仍是占位域名 | 下载链路被劫持/镜像被投毒即可让用户执行任意 exe，属供应链级风险（当前没有任何密码学校验兜底） | 发布侧产出 `sha256`（或复用 GitHub asset digest）并写入 release notes/资产名；主进程下载后强校验不符即删除；镜像仅允许白名单前缀 | 主进程 + 质量（发版） |
| P2-1 | P2 | **preload 对象字面量重复键 `openFolder`：后定义覆盖前定义，`store:openFolder` 成死通道；无参调用静默无操作却返回 `ok:true`** | `preload.js:171`（`openFolder: () => invoke('store:openFolder')`）与 `preload.js:242`（`openFolder: (p) => invoke('store:openPath', p)`）；`main.js:493-497`（handler 仅此处可达）；`app.js:7192`、`app.js:7282`（无参调用「打开数据文件夹」）；命令输出：`api 顶层键: 70 重复: ["openFolder"]` | 「打开数据文件夹」按钮点了没反应，且返回成功掩盖失败 | 删除 `preload.js:171` 或为其改名（如 `openDataFolder`），前端调用点同步；`wiring-audit` 增加「对象重复键」检查 | 主进程 + 前端 |
| P2-2 | P2 | **`file:importFile` 接受渲染层传入的任意 `userPath` 直接读盘并复制进 `data/uploads`，与其他文件通道的 `ensureUploadPath` 白名单不对称** | `main.js:1129-1140`（`fp = String(userPath||'')`，有值即用，不弹框不校验）、`1151-1160`（原样复制 + 写工作副本）；对比 `main.js:962-970`（`ensureUploadPath`）与 `1177`、`1203`、`1289` 均已校验 | 渲染层一旦被注入（CSP 含 `unsafe-inline`，见 P3-5），可读取任意本地文件并复制到数据目录外泄 | `file:importFile` 同样限制在用户显式选择的路径（保留 `dialog` 结果，或校验位于 `uploads/` 之下） | 主进程 |
| P2-3 | P2 | **`store:openPath` 把渲染层字符串直接交给 `shell.openPath`，无路径约束** | `main.js:1438` | 可被用于打开任意本地文件/可执行文件（Windows 下等价于启动程序） | 仅允许数据目录/导出目录前缀；或改为主进程侧维护「最近导出路径」白名单 | 主进程 |
| P2-4 | P2 | **备份/快照恢复的文件名校验只有前缀正则，可被 `../` 穿越读取数据目录外的任意 `.json` 并写入主档** | `store.js:170-181`（`restore`）、`store.js:222-232`（`restoreSnapshot`）；探针 F1 `restore('kp-backup-../../../outside.json') → {"ok":true}`；探针 I1/I2 `restoreSnapshot('snap-../../../outside2.json') → {"ok":true}`、恢复后 `appName: 外部` | 可把任意 JSON 注入为档案内容（数据污染），越权读面 | 一律 `path.basename(fileName)` 后再校验正则，并断言 `path.dirname(resolved) === backups/snapshots` | 主进程 |
| P2-5 | P2 | **每次 `store:getAll` 都把解密后的明文 API Key 下发渲染层**（`decryptSettingsClone`），渲染层用 `type=password` 输入框直接回填明文 | `main.js:342-350`（解密克隆）、`main.js:415-427`（`settings: decryptSettingsClone()`）；`app.js:4208`、`4220`（`value="${esc(ai.apiKey)}"`） | 与 P3-5（CSP `unsafe-inline`）叠加后，任意渲染层脚本注入即可完整读取用户密钥 | 下发掩码值（如 `sk-****abcd`）+ `keyTouched` 标志；未改动时不回写，仅在用户显式重填时更新 | 主进程 + 前端 |
| P2-6 | P2 | **`ai:writeScript` 的 `kind` 不做白名单，`crud` 对未知 kind 返回 `ok` 但永不落盘（假成功）** | `main.js:869`（`String(args.kind || 'lore')`）、`main.js:883`；`store.js:495-522`（`d.entities[kind]` 可为任意键，`NAME_FIELD[kind]` 为 `undefined`）；`store.js:416-426`（`write()` 只遍历 `KIND_LIST`）；探针 B：`crud 返回值 ok/op: true create`，重载后 `entities.foo: undefined`，磁盘无 `foo.json` | AI 生成的剧本「创建成功」但重启后消失，用户无从判断 | handler 侧限定 `KIND_LIST`；`crud` 对未知 kind 直接返回 `{ok:false, error:'BAD_KIND'}`（与 `dice-port.js:26` 口径一致） | 主进程 |
| P2-7 | P2 | **提示词中枢记忆文件路径由渲染层 `sceneKey` 直接拼接（`<data>/memories/<sceneKey>.md`），可穿越读写任意 `.md`** | `prompt-hub.js:229-233`（`filePathOf` 未做键白名单）、`295-304`（`writeMemory` 直接写）、`main.js:1540-1542`（IPC 透传 `sceneKey`） | 越权写/读文件（可覆盖数据目录内其他文件） | `sceneKey` 必须 ∈ `DEFAULT_SCENES` 键集合，否则拒绝；路径走 `path.resolve` 前缀校验 | 主进程 |
| P2-8 | P2 | **备份目录无任何清理策略；且备份/快照均内联底图 base64；`rawText/rawScript/scriptProg/maps` 等大字段全部塞在 `_meta.json`，一次改动整文件重写** | `store.js:460-480`（backup/backupAsync，无 prune）；`main.js:1952-1959`（30 分钟自动备份）+ `main.js:1420`、`1964`（关闭/退出各一次）；探针 G1：单张 20 万字符底图 → 备份 `200431 bytes`；探针 probe3：快照 `100318 bytes` 且 `含内联 base64: true`；`store.js:429-437`（meta 整写）；`main.js:457-461`（大字段进 `doc` → 进 meta） | 数据目录体积随使用线性膨胀（底图 × 快照 40 份 + 无限备份），且每次编辑都要重写数 MB 的 `_meta.json`，是「输入卡顿/磁盘写入放大」的结构性来源 | 备份保留策略（按天/份数裁切）；备份快照对 `maps` 只存 `$IMG_FILE` 引用；`rawText/rawScript` 拆独立分片文件 | 主进程 |
| P2-9 | P2 | **`send-gate` 的 `pump` 定时器被 `unref()`，导致 11 项发送节流单测永不收敛，`npm test` 恒为红** | `send-gate.js:85-86`（`timer = schedule(pump, …); if (timer && typeof timer.unref === 'function') timer.unref();`）；`node --test tests/send-gate.test.js` → `tests 12 / pass 1 / cancelled 11`；`npm test` → `cancelled 11` | 质量门禁无法转绿；节流逻辑（排队/退避/窗口）长期缺少有效回归保护 | 定时器不 `unref`（Electron 主进程不存在「定时器撑不住进程」问题），或测试注入 `schedule`；修好后把 3 条代表性用例纳入 `verify` | 主进程 + 质量 |
| P3-1 | P3 | JSON 兜底为贪心正则（`/\{[\s\S]*\}/`、`/\[[\s\S]*\]/`），多 JSON 对象/正文含 `}` 时解析失败；只有「去围栏 + 宽容尾逗号」一层兜底，无截断修复 | `ai.js:1025-1037`（`extractJsonObject`）、`ai.js:1506-1515`（`extractJson`，数组优先且贪心）、`ai.js:2238-2241` | 长 JSON 被截断时整段判废 → 重试即多倍 token（已有 `maxAppend` 续写部分缓解） | 改用「括号配平扫描 + 失败后按最后一个完整元素裁切」的确定性解析 | 主进程 |
| P3-2 | P3 | 预算熔断口径不一致：`budgetGuard` 的错误只带 `status=402` 而无 `budget` 标记，`rawJsonReply` 的 `isBudget` 只认 `e.budget`，会把它当可吞错误再走两次请求；预算按 500 条环形日志累计，且「清空本轮统计」即可重置 | `ai.js:579-589`、`ai.js:977`（`isBudget`）、`ai.js:1010-1021`、`ai.js:467-480`、`ai.js:573-577` | 已超预算时仍会多走流程（虽被 guard 拦下不发请求），且超支事实可被「清空统计」抹掉，熔断形同建议 | 统一给预算错误打 `err.budget = true`；预算累计改为独立持久化计数器，`resetUsage` 不得清零已花费 | 主进程 |
| P3-3 | P3 | AI IPC 错误契约不统一：`ai:parse` / `file:splitImport` 直接 `throw`（invoke reject），其余返回 `{ok:false,error}`；`ai:audit` 返回裸 `r.content`（`r` 为空即 `TypeError`） | `main.js:607-618`、`main.js:1173-1197`、`main.js:1545-1549` | 前端需两套错误处理；`ai:audit` 异常信息不可读 | 统一为 `{ok, error, data}`；`ai:audit` 包返回体 | 主进程 + 前端 |
| P3-4 | P3 | AI 端点未强制 https：`http://` base 时 `Authorization: Bearer <key>` 明文过网 | `ai.js:762-767`、`dice-ai-transport.js:31-54`（`u.protocol === 'https:' ? https : http`） | 用户误填 http 端点时密钥与全文在链路上可被嗅探 | 非 `localhost` 的 http 端点给出显式告警并要求二次确认 | 主进程 |
| P3-5 | P3 | 渲染窗口安全面偏宽：`sandbox:false` + `webviewTag:true`，且 CSP 的 `script-src` 含 `'unsafe-inline'` | `window.js:41-47`；`index.html:5`；渲染层目前**未使用** `<webview>`（grep 无命中） | 任意 HTML 注入可执行内联脚本，进而使用 `window.api` 全部能力（含 P2-2/P2-5） | 关闭 `webviewTag`（当前无使用）；把内联脚本改为外链以去掉 `unsafe-inline`；评估 `sandbox:true` 可行性 | 主进程 + 前端 |
| P3-6 | P3 | 死代码：`global.__workspacePort` 从未被赋值，KP 建议永远拿不到 PC/NPC/地区上下文 | `main.js:1776`（`const ws = (global.__workspacePort) || null`），全仓无赋值点（`wsPort` 为 `const` 局部） | KP 建议质量低于设计预期（上下文缺实体），且无人察觉 | 直接闭包引用 `wsPort` | 主进程 |
| P3-7 | P3 | 若干内存结构无上限：`NO_JSON_MODE`、`recentUploads`、`aiQueue`(20 上限除外) | `ai.js:954-958`、`main.js:229`/`1161`/`1282`（`recentUploads` 只 `push`，切档案才清空）、`preload.js:68-70` | 长会话下内存缓慢增长；`recentUploads` 使 AI 工具可读到旧上传 | 加容量上限/按档案清理 | 主进程 |
| P3-8 | P3 | 运行日志记录业务正文：骰娘 AI 日志把消息内容截断 300 字落盘；`runlog` 无脱敏层（密钥未出现在日志，已 grep 确认） | `main.js:1904`（`runlog.warn('AI chat '+kind, {info: …slice(0,300)})`）；`runlog.js:63-70`（明文 append，保留 14 天） | 用户跑团剧情/隐私内容随日志留档，导出分享时可能外泄 | 正文类日志改记长度/摘要哈希；`runlog:export` 前提供脱敏选项 | 主进程 |
| P3-9 | P3 | preload 只提供 `on(cb)`，无 `off`/去重；重复订阅会叠加回调 | `preload.js:203-209`、`224-226`、`280`、`361`、`393-395`（`ipcRenderer.on` 无对应移除） | 面板反复挂载会重复触发回调（重复 toast/重复刷新） | 返回取消函数或按通道去重 | 主进程 + 前端 |
| P3-10 | P3 | `safeStorage` 不可用时静默降级为明文保存密钥，仅置 `encrypted:false` | `main.js:302-307`（`encKey` 返回 `null`）、`321-323`、`442`（`encKey(kk) \|\| kk`） | 无 keyring 环境下密钥明文落盘且用户不知情 | 降级时置 `settings.ai.insecureKey = true` 并在设置页显著告警 | 主进程 + 前端 |

### 2.1 P0/P1 关键问题的复现证据（仓库外临时探针）

探针脚本 `/tmp/audit-probe.js`、`/tmp/audit-probe2.js`、`/tmp/audit-probe3.js` 仅使用 `os.tmpdir()`，未读写仓库与 `data/`：

```text
# C：单分片损坏
C1 损坏分片读回后 pcs 条数: 0 | _recoveredFrom: null
C2 是否留存损坏分片副本: []
C3 保存后 pcs.json 内容（原数据是否被空数组覆盖）: []

# D：_meta.json 损坏
D1 损坏 _meta 读回 settings.appName: undefined
D2 profiles: 0 | relations.nodes: 0
D3 _recoveredFrom: null
D4 保存后 _meta.json 前 120 字: {"version":3,"fields":null,"profiles":[],"relations":{"nodes":[],"edges":[]},"settings":{},"audit":[],"created":"2026-12

# E：最新快照损坏
E1 listSnapshots 顺序: snap-2026-01-02-...-200.json , snap-2026-01-01-...-100.json
E2 tryNearestRestore: null（未回退到次新可用快照）

# A：双权威文档
A2 _doc 是否被 crud 内部 load() 换成新对象: true

# B：未知 kind
B2 重载后 entities.foo: undefined
B3 磁盘上是否存在 foo.json: false

# F / I：恢复接口路径穿越
F1 restore('kp-backup-../../../outside.json') → {"ok":true}
I1 restoreSnapshot('snap-../../../outside2.json') → {"ok":true}
I2 恢复后 appName: 外部

# G / probe3：体积
G1 备份文件体积: 200431 bytes（原图 20 万字符 base64）
快照体积: [100318] ｜ 快照含内联 base64: true
```

### 2.2 安全项中未发现问题的部分（正向结论，避免过度渲染风险）

1. 渲染层无 Node 直连：`grep -rn "require(\|ipcRenderer\|process.versions\|webview" src/renderer` 无命中（仅一处注释文本），符合「renderer 只经 `window.api`」的边界。
2. 更新包解压有 zip-slip 防护与 CRC 校验：`updater/zip.js:116-126`（拒绝 `..`/绝对路径/盘符）、`163-166`（resolve 后前缀校验）、`168`（CRC 不符拒绝）。
3. 更新下载跟随重定向时跨主机剥离 `Authorization`：`updater/github.js:115-132`。
4. 上传路径白名单 `ensureUploadPath` 正确（`path.relative` + `isAbsolute` 双判）：`main.js:962-970`。
5. 密钥落盘走 `safeStorage` 加密并有启动期明文迁移：`main.js:300-341`；全仓 `grep` 未发现把 `apiKey/token/password` 写入日志的位置。
6. `zip`/`store` 原子写（分片级）与写失败留证机制存在：`store.js:371-383`（`tmp+rename`、失败留 `.failed-<ts>.tmp`）。

---

## 三、优化方案清单

> 原则：不改数据格式（避免迁移风险），优先「新增防御分支 + 修正写入路径」；每项独立可回滚。

| 编号 | 改动范围 | 具体动作 | 风险 | 回滚方式 |
| --- | --- | --- | --- | --- |
| O-1（对应 P0-1/P0-2/P1-1） | `store.js` 的 `_loadSharded` / `maybeSnapshot` / `backup` / `backupAsync` / `tryNearestRestore` | ①分片与 meta 解析失败 → 复制坏文件到 `backups/*.corrupt-<ts>` + 置 `_recoveredFrom` + 通过 `meta()` 上抛；②备份/快照改 `tmp+rename`；③自愈按时间倒序遍历候选 | 中：读取路径新增分支，可能出现「误判损坏」（如超大文件超时） | 纯代码改动，`git revert` 单提交；新增分支可用 `settings.strictLoad=false` 一键关回旧行为 |
| O-2（对应 P1-2） | `store.js:crud` + `main.js` 各处 `doc = store.load()` + `dice-port.js` | `crud` 改为使用内存权威文档（`this._doc`）并在写盘后回写同一对象；删除补丁式 `doc = store.load()`；新增修订号做保存前校验 | 高：影响所有写入路径，需覆盖 `.kp` 指令、workspace IPC、备份恢复、档案切换 | 保留旧实现于 `crudLegacy`，以开关切换；`git revert` 整体回退；不改数据结构，无迁移 |
| O-3（对应 P1-3） | `main.js:429-487` + `preload`/前端契约 | settings 按子键白名单合并（`ai`/`dice.aiHub`/`dice.aiPort`/`prompts`/`updates` 由主进程独占），渲染层只下发「用户改动的子键」 | 中高：契约变更，需与前端共同定稿；漏改会出现设置不回写 | 契约保留旧「整块下发」分支一个版本，开关切换；`git revert` |
| O-4（对应 P1-4） | `updater/index.js` + `tools/publish-github.sh`/`release-notes.js`（跨域协作） | 发布侧写入 `sha256`（资产名或 notes 元数据）；下载后强校验，不符即删除并报错；镜像前缀白名单 | 中：发版流程需同步改，否则新校验会拦下合法包 | 校验失败只告警不阻断的灰度开关保留一版；`git revert` |
| O-5（对应 P2-1、P2-4、P2-7） | `preload.js`、`store.js`、`prompt-hub.js`、`tools/wiring-audit.js` | ①删重复 `openFolder` 键并统一命名；②恢复接口一律 `path.basename` + 目录断言；③`sceneKey` 白名单；④wiring-audit 增加「对象重复键」与「路径参数白名单」检查 | 低 | 纯代码 + 工具改动，`git revert` |
| O-6（对应 P2-2、P2-3、P2-5、P3-5） | `main.js` 文件通道、`window.js`、`index.html` | ①`file:importFile` 与 `store:openPath` 加路径约束；②密钥改掩码下发；③关 `webviewTag`、去 `unsafe-inline` | 中：前端展示与用户操作路径需同步（密钥输入框语义变化） | 契约保留「明文下发」兼容开关一版；渲染层回退即可 |
| O-7（对应 P2-8） | `store.js` 备份策略 + `main.js:457-461` | 备份按份数/天数裁切；`maps` 在备份/快照中只存 `$IMG_FILE` 引用；`rawText/rawScript` 拆独立分片文件 | 中：备份内容结构变化，旧备份仍可读（读取侧兼容 `$IMG_FILE` 已有实现 `store.js:279-288`） | 新旧格式并存读取；`git revert` 后旧格式照常工作，无迁移 |
| O-8（对应 P2-9） | `send-gate.js:85-87` | 去掉 `unref()`；补齐节流/退避用例进 `verify` | 低（主进程常驻，无「定时器撑不住进程」问题） | 单行改动，`git revert` |
| O-9（对应 P2-6、P3-1、P3-2、P3-3、P3-6） | `main.js` AI handlers、`ai.js` | `kind` 白名单；JSON 解析换括号配平；预算错误统一打标并持久化计数；AI 返回体统一；KP 建议直接用 `wsPort` | 低-中：解析器替换需回归 `ai-*` 单测与 `tests/dice-*` | 解析器以 `parseJsonStrict` 新函数并行存在，开关切回旧实现 |
| O-10（对应 P3-4、P3-8、P3-9、P3-10） | `ai.js`、`dice-ai-transport.js`、`runlog.js`、`preload.js`、`main.js` | http 端点显式告警；日志脱敏层；preload 返回取消函数；明文降级告警 | 低 | 均为增量改动，`git revert` |

**整体回滚策略**：以上全部为代码级改动，不改 `data/` 目录结构与文件命名；每项独立提交，可单独 `git revert`。唯一涉及运行期行为的 O-2/O-3 需保留旧分支开关一个版本（`settings.compat.*`），确认稳定后再删除。

---

## 四、待验证项

| 编号 | 待验证内容 | 为什么未验证 | 建议验证方式 |
| --- | --- | --- | --- |
| V1 | P1-2「`.kp` 写入被下一次界面保存回退」在真实运行下的触发率与顺序 | 只读审计无法启动 Electron 主进程做交互复现；代码路径与探针 A2 已确认双权威文档存在 | 打包/开发态启动后：① 群内 `.kp` 新建 NPC → ② 界面改任一卡片触发自动保存 → ③ 重启检查该 NPC 是否仍在 |
| V2 | P0-1/P0-2 在真实断电/杀进程场景下的发生率（含 `_meta.json` 半截写） | 需真实崩溃注入（Windows 断电模拟/强杀于写盘瞬间） | 用 `ProcessMonitor`/杀进程脚本在 `_writeShardFile` 期间强杀，重复 50 次统计损坏率 |
| V3 | Windows 下 `safeStorage.isEncryptionAvailable()` 与降级明文路径的实际分布 | Linux 容器无 DPAPI，无法代表目标平台 | 在 Windows 10/11 打包版实测 `settings.ai.encrypted` 是否为 `true` |
| V4 | 骰娘 QQ 直连登录态落盘（`data/qq`，`main.js:1817`）中 token 是否明文 | 属 icqq 第三方实现；未读取运行期数据（禁止触碰 `data/`） | 骰娘内核负责人确认 icqq `dataDir` 内容形态；必要时加 `safeStorage` 包装 |
| V5 | `npm test` / `npm run verify` 在具备 `node_modules` 的环境下能否全绿 | 本环境 `node_modules` 为空，esbuild 缺失导致 2 fail + 1 RED；未安装依赖以保持只读 | 在完整依赖环境重跑 `npm test && npm run verify && npm run build:renderer` |
| V6 | P1-4 发布资产的 sha256 是否已存在于 GitHub Release（若已有，可低成本落地校验） | 需要网络访问 GitHub Release 元数据 | `gh release view --json assets` 或 API 查询 `assets[].digest` |
| V7 | `send-gate` 11 项 cancelled 在 CI（真实定时器 + 完整依赖）下是否同样复现 | 已在本环境独立复现（`tests 12 / pass 1 / cancelled 11`），但未在 CI 环境确认 | 修复 O-8 后在 CI 复跑对照 |
| V8 | AI JSON 兜底在真实长文本（4MB 级模组）下的判废率 | 需真实上游模型与 token 消耗 | 用 `tools/ai-eval.js` 样本集跑基线，统计 `未找到合法 JSON` 次数 |

---

## 五、结论摘要

1. **接线与边界整体健康**：`wiring-audit` 全绿（138 invoke ↔ 139 handle、9 推送全配对），渲染层无 Node 直连，`dice:*` 旧通道清零，`data/` 未被污染。
2. **最严重风险集中在 DataStore 的「损坏恢复」与「写者一致性」**：分片损坏与 meta 损坏会静默丢数据并覆盖原文件（P0-1/P0-2），备份/快照非原子且自愈只试最新一份（P1-1），`main.doc` 与 `store._doc` 双权威会造成骰娘侧写入被界面保存回退（P1-2）。
3. **AI 集成的守卫、重试、熔断、用量统计骨架齐全**（`requestOnce` 的预算/次数/取消/Retry-After/备用模型链路完整），主要问题在兜底解析健壮性、预算口径与 IPC 错误契约不统一（P3 组），不构成阻断。
4. **自动更新链路缺少密码学校验**（P1-4），是安全维度最应优先补的一环。
5. **质量门禁存在真实红灯**：`send-gate` 定时器 `unref` 导致 11 项单测恒 cancelled（P2-9）；本环境另有 2 fail / 1 RED 来自缺 `node_modules`，需在完整环境复跑确认（V5）。
