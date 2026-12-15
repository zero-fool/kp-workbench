# 骰娘内核域只读审计报告（kp-workbench · 全流程第一阶段）

- 审计对象：`kp-workbench` 仓库 `src/dice-core`、`src/dice-net`，以及 `tests/dice-core`、`tests/dice-net`、`tools/dice-regression.js`、`tools/scan-thirdparty.js`
- 基线：commit `a36f6eb`（`master` 与当前工作区分支 `trae/agent-c51abc2ddfcf68ac` 指向同一 commit）；审计开始时 `git status` 干净
- 日期：2026-12-15
- 方式：手动只读审计（无可用审计类插件/技能）+ 只读命令取证
- 结论口径：凡未取得运行证据的推断，一律标注「待验证」，不作结论

## 一、审计范围与不看清单

### 1.1 看（本域范围）

| 范围 | 关注点 |
| --- | --- |
| `src/dice-core/expr`、`calc` | 词法/语法/求值、骰式上限、随机源、错误定位 |
| `src/dice-core/rules`、`brain/coc-grade.js`、`plugin` | CoC/DnD 规则插件、分档语义、插件校验沙箱 |
| `src/dice-core/perm`、`brain/CommandBrain.js`、`brain/registry.js`、`brain/parser.js` | 权限模型、指令分发、指令语法 |
| `src/dice-core/brain/cmd/*`、`brain/state` | 指令语义、会话状态与持久化 |
| `src/dice-core/hub`、`ports` | 消息总线、MessageIn/ReplyOut/Store/Workspace 契约 |
| `src/dice-net/onebot11`、`qqofficial`、`qqdirect`、`sim`、`ws` | 通道适配、鉴权、重连、限流、消息安全 |
| `tests/dice-core`、`tests/dice-net`、`tools/dice-regression.js`、`tools/scan-thirdparty.js` | 覆盖盲区、回归基线、第三方残留守卫 |
| 与左列相关的 `src/main/dice-runtime.js`、`dice-port.js`、`send-gate.js` | 仅核对装配契约与限流落点，不评审实现细节 |

### 1.2 不看（本域范围外，留给其他分域）

- `src/renderer` 全部 UI、主题、Canvas、视图模块与 `wiring-audit` 的界面配对细节
- `src/main` 的 DataStore 实现、备份/自愈、AI 中枢与提示词、自动更新、窗口与托盘
- `data/` 业务数据内容本身（未读写、未修改）
- 打包产物（`out/`、`dist/`）与发版脚本
- 真机 QQ 协议端联调（NapCat / icq​q 真环境）——本沙箱无凭据，列为待验证
- 第三方网络服务（QQ 开放平台、签名服务）可用性

## 二、基线与测试取证

以下命令均在仓库根目录执行；未改动任何受版本控制文件与 `data/`，临时日志写入 `/tmp`（见 2.3）。

| 命令 | 结果 |
| --- | --- |
| `node --test "tests/dice-core/*.test.js" "tests/dice-net/*.test.js"` | **303 tests / 303 pass / 0 fail**（3.0s） |
| `node tools/dice-regression.js` | **全指令回归通过（30 条）**，退出码 0 |
| `node tools/scan-thirdparty.js` | GREEN，退出码 0（`resources/dice-next/`、`bridge/kp-workspace-bridge.js` 均不存在） |
| `node tools/regress.test.js` | **GREEN 405 · RED 1**，退出码 1；RED 项为「骰娘工作台六分区空白：UMD 双通道挂载」，原因 `Cannot find module 'esbuild'` |
| `npm run verify` | **中断于 `regress.test.js`（退出码 1）**，`dice-regression` 未被执行；`wiring-audit`、`scan-thirdparty` 在其之前已通过 |
| `node --test "tests/**/*.test.js"` | tests 577 / pass 564 / fail 2，另有 8 条 `send-gate` 子用例以 `cancelledByParent`（`Promise resolution is still pending but the event loop has already resolved`）报错 |

说明与限定：

- 本沙箱 `node_modules/` 未安装 `esbuild`（`ls node_modules/esbuild` → 不存在），RED 1 与 2 条构建类失败属**依赖未装**；`send-gate` 的 8 条失败与 `send-gate.js` 对定时器 `unref()` 有关（事件循环提前结束，Promise 未决）。两者均**不是骰娘内核实证缺陷**，但说明「npm test / npm run verify 全绿」的门禁结论在当前环境不可复现，见 DC-10 与第五节待验证项。
- 未执行 `npm install`（会改动 `node_modules` 与锁文件状态），故不宣称基线全绿。

### 2.3 临时产物声明

仅在 `/tmp` 生成命令日志：`/tmp/regress.log`、`/tmp/dicereg.log`、`/tmp/alltests.log`。仓库内未生成临时文件（本报告副本除外，见文末）。

## 三、问题表

级别定义：P0 阻断跑团/数据损坏；P1 核心机制或主要通道语义失效；P2 明显偏差、可绕过或门禁失效；P3 打磨项。

| 编号 | 级别 | 问题 | 证据（文件:行 / 命令输出） | 影响 | 建议 | 责任角色 |
| --- | --- | --- | --- | --- | --- | --- |
| DC-01 | P1 | 会话状态（人物卡、绑定、SAN、成长、先攻、牌堆、自定义指令、`.set` 设置）只在内存，`dice:sessions` 不落盘 | `brain/state/index.js:46-51`（`persist()` 仅由 `setRule`/`deleteSession`/显式调用触发）；`src/main/dice-runtime.js:196`（仅 `sessionSet` 落盘）；`cmd/st.js:36-40`、`cmd/coc-adv.js:57-60`、`cmd/init.js:25-33` 均无 persist。实测：`.st 录入 阿琳 侦查=60 理智=50` → `store keys after card ops: []`；新建 brain 复用同一 store → `重启后 cards = {}  bind = null` | 跑团中途重启/崩溃后人物卡、理智、成长、先攻全部丢失；与团队规范「数据统一写 DataStore 分片」不符 | 在 hub `handleInbound` 后按会话做 dirty 标记 + 防抖 `sessions.persist()`（主进程侧统一），或由 `CommandBrain` 暴露 `markDirty()` 交由 main 落盘 | 骰娘内核 + 主进程数据层（契约由主进程定） |
| DC-02 | P1 | 暗骰不保密：`.rah/.rch/.rsh/.rx` 把完整点数写在**同一条群消息正文**里，只加「（暗骰·仅 KP 可见）」标签 | 实测 `.rah 侦查 60` → `（暗骰·仅 KP 可见）检定「侦查」（60 · 普通）：1d100 → 28 → 困难成功\n群里回执：玩家 进行了一次暗检定。`；`.rx` 同理。代码：`cmd/ra.js:127-129`、`cmd/check-adv.js:77`、`cmd/r.js:36-38`；`ReplyOut` 无收件人字段（`ports/message.js:13-17`） | QQ 群场景下玩家能看到 KP 暗骰结果，暗骰机制实质失效；`tests/dice-core/cmd-dice-ext.test.js:160` 还把该文案固化为期望，回归无法发现 | `ReplyOut` 增 `privateTo`，onebot11 走 `send_private_msg`、qqdirect 走 `sendPrivateMsg`，sim/qqofficial 降级为「仅回执」并显式标注；同步改该用例断言为「群消息不含点数」 | 骰娘内核（通道由 dice-net 协同） |
| DC-03 | P1 | 同一 CoC 检定存在两套分档实现且结论冲突：`.ra` 走规则包 `coc7.json` 的 calc，`.rav/.sc/.rx/.rad` 走 `coc-grade.js`；`.ra` 的「预览」与「实投」也分属两套 | `rules/packs/coc7.json:12`（`if(R==1 or R<=ceil(skill/20),'大成功', if(R>=96,'大失败', ...))`）对 `coc-grade.js:32-39`（房规 0：仅 `R==1` 大成功；`R>=96` 且技能<50 才大失败）。实测对拍：`R=2,S=25` → 规则包「大成功」/ coc-grade「极难成功」；`R=96,S=90` → 规则包「大失败」/ coc-grade「失败」。`cmd/ra.js:67`（预览用 cocGrade）与 `cmd/ra.js:77`（实投用规则包） | 同一角色同一技能，`.ra 侦查 25` 与 `.ra(2)25` 可给出不同结论；高技能角色 96 被误判大失败，偏离 CoC 7e 公开规则；KP 与玩家会看到互相矛盾的判定 | 二选一收敛：推荐把 `coc7.json` 的 calc 改为与 `coc-grade` 房规 0 等效的表达式（或让规则包 calc 引用同一实现），并补「规则包 ↔ coc-grade 对拍」用例 | 骰娘内核（规则语义由跑团玩法设计裁决） |
| DC-04 | P1 | QQ 官方通道 `msg_id` 断链：`MessageIn.id` 未回填到 `ReplyOut`，被动回复窗口与 `msg_id` 全部失效 | `hub/index.js:52-54` 仅传 `{sessionId, segments}`；`CommandBrain.js:181-187` 构造 reply 无 `msgId`；`qqofficial/index.js:114-122` 依赖 `reply.msgId`，缺失时 `planQqMessages` 的 `body.msg_id` 为 `undefined` 被 `JSON.stringify` 丢弃（`qqofficial/normalize.js:76`） | 官方通道每条回复都走「无 msg_id 的主动消息」，极易被平台拒绝或计费受限；5 分钟被动窗口逻辑永不触发，状态灯指标失真 | 在 `CommandBrain.reply()` 带出 `msgId: messageIn.id`，并让各通道按需消费；`qqofficial.send` 对无 `msgId` 的回复显式记 `sendFails` 与可读原因 | 骰娘内核（契约）+ dice-net |
| DC-05 | P2 | 权限模型两套口径：中央闸只拦 `group === 'admin'` 的 `manage`，黑名单的 `use` 分支从不被调用；若干部指令用数字或自定义分组绕过中央闸 | `CommandBrain.js:202`（唯一的中央检查点）；`wiring`：`cmd/log.js:34` `group: 3`、`cmd/custom.js:15` `group: 3`、`cmd/drew.js:16` `group: 2`、`cmd/jrrp.js:41` `group: 2`、`cmd/sign.js:7` `group: 2`、`cmd/kp.js:88` 与 `cmd/ai.js:83` `group: '④工作台联动'`；`cmd/kp.js:19-22,62` 自建 `owner/admin` 判定（`gm/kp` 与白名单用户反而被拒）。实测：`s.perm.blacklist=['u9']` 后 `u9` 发 `.r 1d6` → 正常出结果 | `.admin black` 名义封禁实际不生效；`.kp` 与 `.admin` 权限口径不一致，KP 角色（`gm`）无法用 `.kp` 改档案；分组字段类型混乱使任何「按组」策略都不可靠 | `registry` 收敛为枚举字符串分组 + 中央闸对 `use` 也查黑名单（`perm.can` 已实现但无人调用）；`.kp` 改用 `ctx.perm.check(sender,'manage')` | 骰娘内核 |
| DC-06 | P2 | 功能开关空转：`.set fun/admin on\|off` 与 `.group on\|off` 写入后没有任何消费者 | `cmd/set.js:40-41` 写入 `switches.fun/admin`；全仓 `grep switches.fun` 无读取点（仅 hub 读 `bot`、`cmd/ai.js:50-54` 读 `ai`）；`cmd/platform.js:114` 写 `switches.groupOn` 同样无读取点。实测：`switches.fun=false` 后 `.jrrp` 仍正常返回；`switches.admin=false` 后权限行为不变 | `.set show` 会展示「关闭的功能」，但实际未关闭；KP 以为关掉了趣味/管理功能 | 要么在 `CommandBrain.handle` 分发前按 `cmd.group` 统一短路，要么删掉这些开关并在文案中说明「暂不支持」 | 骰娘内核 |
| DC-07 | P2 | 通道 `send` 语义不一致，失败可观测性断裂 | `qqdirect/index.js:697-707`：`if (!client) return;` 且 `catch` 内只记 `lastError`，不抛错；`onebot11/index.js:153-156` 服务端模式把同一条回复广播给**所有**连入连接；`start()` 返回类型分别为端口号/`null`（onebot11:120-122）、`true`（qqofficial:100）、`status()`（qqdirect:572）、`self`（sim:27） | `src/main/send-gate.js:94-111` 把「未抛错」记为 `sent`，未连接时产生假成功指标；多个协议端同时连入会重复刷同一条回复；装配层无法依赖 `start()` 返回值 | 统一契约：`send` 在无法投递时必须抛错；服务端模式按「最近活跃连接」或显式 `selfId` 路由；`start()` 返回值在 `ports/channel.js` 中写死 | dice-net + 主进程（契约） |
| DC-08 | P2 | 入站消息未清洗与无边界：CQ 码原样进入指令解析、缺字段直接抛错、WS/表达式无长度上限、无消息幂等 | `onebot11/normalize.js:10-12`、`qqdirect/normalize.js:27-29` 直接透传 `raw_message`；`brain/parser.js:46-52` 要求文本以 `.`/`。` 开头；`onebot11/normalize.js:7`、`qqdirect/normalize.js:32` 缺 `user_id` 直接 `throw`（在 socket 回调内）；`ws/frame.js:32-52` 与 `ws/index.js:18-49` 无帧长/头长上限；`expr/parser.js` 递归无深度上限（实测 5000 层括号 → 回复正文 `Maximum call stack size exceeded`）；hub 未按 `message.id` 去重 | 群内「@骰娘 + 指令」因 `[CQ:at,qq=...]` 前缀而不命中（真机形态待验证）；协议端重投会导致重复掷骰；恶意长消息可拖慢主进程 | 归一化层剥离 CQ 码并识别 at-bot；`normalize*` 改为返回 `null` 而非抛错；WS 加最大帧/头限制；指令入口加长度上限（如 2KB）；按 `channel+message.id` 做 LRU 去重 | dice-net + 骰娘内核 |
| DC-09 | P2 | 跑团机制缺口：`.kp` 档案类型只有 `pcs/npcs/regions/logs/mobs`，无线索/分幕/道具；疯狂症状 `.ti/.li` 归 `fun` 组；`.sc` 无 INT 检定与永久疯狂判定 | `cmd/kp.js:6`、`ports/workspace.js:15`、`src/main/dice-port.js:6` 三处 KINDS 一致但均缺线索/分幕；`cmd/coc-adv.js:181-182`（`group:'fun'`）；`cmd/coc-adv.js:65-69` 仅提示「建议 .ti」，未做 `1d100 > 智力` 的临时疯狂判定，也无「单场累计 ≥20% 永久疯狂」 | 工作台的「分幕/线索」在骰娘侧无对应指令，开团时只能用 UI；关掉 fun 组后疯狂机制一并失效；SAN 流程与规则书不完整 | 增 `.kp` 类型（`clues`/`acts`/`items`）并同步 `dice-port.js` 与契约文档；`.ti/.li` 移入 `core`（或新增 `coc` 组）；`.sc` 增可选 INT 检定与累计损失提示 | 骰娘内核 + 跑团玩法设计（类型由玩法定） |
| DC-10 | P2 | 回归门禁在当前环境不可复现全绿 | 见第二节：`npm run verify` 退出码 1（`regress.test.js` RED 1，`Cannot find module 'esbuild'`）；`node --test "tests/**/*.test.js"` fail 2 + 8 条 `cancelledByParent` | 无法用一条命令证明「内核域全绿」，与团队质量门禁「npm test / npm run verify 通过」存在差距；`send-gate` 用例的事件循环问题可能掩盖真实回归 | 安装 devDependencies 后复跑；修 `send-gate` 用例（等待 `idle()` 或注入 `schedule`），避免 `unref()` 让测试提前收尾 | 质量与发布保障（骰娘内核提供用例） |
| DC-11 | P2 | 测试覆盖盲区（均未找到用例） | 无多字符前缀用例（实测 `settings.prefix='!!'` 后 `!!r 1d6` → `[]` 静默）；无持久化用例（`grep persist tests/dice-core` 空）；无 CQ 码/at-bot 用例（`tests/dice-net/*normalize*` 只用干净文本）；无「暗骰群消息不含点数」断言（反而固化泄露，`cmd-dice-ext.test.js:160`）；无默认内存 workspace 下的 `.kp` 用例（实测 `读取失败：undefined`）；无规则包 ↔ coc-grade 对拍用例 | 上述 P1/P2 缺陷均可长期存在而不被回归发现 | 按 DC-01/02/03/05/08/17 各补 1-2 条「反例优先」用例，并入 `dice-regression.js` 基线 | 骰娘内核 |
| DC-12 | P3 | 第三方残留守卫面偏窄、大小写敏感 | `tools/scan-thirdparty.js:12` 关键字全小写，`:12,30` 用 `includes` 大小写敏感；只扫 `src/`（`:13`）与根 `package.json`，不扫 `tools/`、`tests/`、`scripts`；实测 `src` 内存在 15+ 处 `Dice-Next` 文本引用未被拦截（`grep -i dice-next src`） | 若有人以 `Dice-Next`/`diceNext` 形式引入或改回路径，守卫可能漏判；守卫不覆盖脚本目录 | 关键字改大小写不敏感、扫描目录扩到 `tools/`、`tests/`；`require('...dice-next')` 类路径再做一次 AST/正则专项检查 | 骰娘内核 |
| DC-13 | P3 | 错误文案会把原始 JS 异常直接回给群 | `CommandBrain.js:71-77` 的 `friendlyError` 兜底为 `err.message`。实测：未注入 workspace 时 `.kp list npc` → `Cannot read properties of null (reading 'list')`；深嵌套 → `Maximum call stack size exceeded` | 玩家看到英文堆栈信息；不利于 KP 现场排障 | 增加「非预期异常」兜底文案（含 `err.name` 分类与「请把这条发给 KP」），原始信息仅写日志 | 骰娘内核 |
| DC-14 | P3 | 会话随机种子可预测 | `brain/state/index.js:24`（`rngSeed: 'session:' + id`）、`CommandBrain.js:80`（`seed + ':' + counter++`）；会话 id 形如 `onebot11:<群号>` 公开可见 | 知道群号与已掷次数的玩家理论上可推断后续骰值，影响跑团公平性（非密码学场景，风险中低） | 会话首次创建时用 `crypto.randomUUID()`/`randomBytes` 生成 seed，并随会话持久化 | 骰娘内核 |
| DC-15 | P3 | 多字符前缀静默失效（潜在） | `brain/parser.js:51-52` 固定 `s.slice(1)`；`CommandBrain.js:163` 的回退切片表达式恒等于 `slice(sPrefix.length)`，逻辑绕但仅对单字符正确。实测 `prefix='!!'` → `.r` 类指令返回空数组，无任何提示。当前写入侧两处都限制为单字符（`cmd/set.js:26`、`src/main/dice-runtime.js:191`），故为潜在缺陷 | 一旦放开多字符前缀（如 `/r`、`!!`），所有指令静默失联且无报错 | `parseCommand` 改为 `s.slice(prefix.length)`，并对 `。` 单独判定；补多字符前缀用例 | 骰娘内核 |
| DC-16 | P3 | 端口契约文档与真实实现不一致 | `ports/workspace.js:5-11` 声明 `list→Array`、`get→Object\|null`、`remove→boolean`；`src/main/dice-port.js:34-75` 实际返回 `{ok, kind, items}`、`{ok, error}`。实测默认 hub（注入 `createMemoryWorkspace`）执行 `.kp list npc` → `读取失败：undefined` | 单测/回归若用内存端口会得到与生产不同的行为；新接入方按文档实现必然不兼容 | 以 `dice-port.js` 为准更新 `ports/workspace.js` 契约与 JSDoc，并让内存实现同形返回 | 骰娘内核 |
| DC-17 | P3 | 表达式边界不一致：骰式 `/` 无除零守卫、`calc` 有；`%` 仅 calc 支持 | `expr/roll.js:36`（`return l / r;`）；实测 `.r 1/0` → `total = Infinity`；`calc/index.js:239-241` 显式报「除数不能为 0」 | 玩家可掷出 `Infinity`/`NaN` 结果，污染投骰记录与统计 | 骰式求值对 `/` 与 `%` 复用同一除零守卫，返回 `ExprError` | 骰娘内核 |
| DC-18 | P3 | dice-net 自身无出站限流，完全依赖 `src/main/send-gate.js` 包裹 | `src/main/dice-runtime.js:34-40`（仅对非 sim 的原位包裹）；`src/dice-net/*` 内无节流/重试；`sim` 显式免闸 | 内核作为独立模块被复用时（单测、脚本、其他宿主）没有任何限流保护；契约未写明天花板 | 在 `ports/channel.js` 注明「限流由宿主负责」，或给通道加可选 `sendGate` 注入点 | dice-net + 主进程（契约） |
| DC-19 | P3 | `.set prefix` 接受任意单字符，包含字母/数字 | `cmd/set.js:26`（`/^prefix\s+(\S)$/`）；`src/main/dice-runtime.js:191` 仅限 `[.。/#*！!]` | 若从指令侧设为 `r`/`1`，群内所有以该字符开头的闲聊都会被当指令；两处白名单不一致 | 统一为 `src/main` 那份字符集合，或在 `set.js` 复用同一常量 | 骰娘内核 |

## 四、优化方案清单

按「先止血、再收敛、后补能力」排序。每项均可在不改动数据格式的前提下回滚。

### 方案 A（P1 止血，建议同批）

| 项 | 内容 |
| --- | --- |
| A1 凭证透传 `msgId` | 改动：`CommandBrain.reply()` 增加 `msgId: messageIn.id`；`qqofficial.send` 记录无 `msgId` 的降级原因。范围：`brain/CommandBrain.js`、`dice-net/qqofficial/index.js`。风险：低（新增字段，旧消费方忽略）。回滚：删除字段 |
| A2 会话状态落盘 | 改动：`createStateStore` 暴露 `markDirty()`；hub 在 `handleInbound` 末尾防抖 300ms 调 `persist()`；`src/main` 启动时复位定时器。范围：`brain/state/index.js`、`hub/index.js`、`src/main/dice-runtime.js`。风险：中（写放大、退出时丢最后一次写 → 配合 `before-quit` 同步 flush）。回滚：去掉 hub 调用即恢复旧行为 |
| A3 暗骰改私聊 | 改动：`ReplyOut` 增 `privateTo`；`ra/check-adv/r` 的隐藏分支只产出回执段 + 私聊段；onebot11/qqdirect 按 `privateTo` 分流；sim/qqofficial 仅显示回执。范围：`ports/message.js`、`brain/cmd/{ra,check-adv,r}.js`、`dice-net/{onebot11/qqdirect}`。风险：中（通道能力差异；官方通道无私聊则退化为「回执」）。回滚：忽略 `privateTo`（回到当前行为） |
| A4 分档收敛 | 改动：`rules/packs/coc7.json` 的 calc 改为房规 0 等价式（或改为引用 `coc-grade` 结果）；新增对拍测试。范围：规则包 + `tests/dice-core`。风险：中高（会改变既有 `.ra` 输出文案/结论，需变更说明与版本号同步）。回滚：还原 JSON + 移除对拍用例 |

### 方案 B（P2 收敛）

| 项 | 内容 |
| --- | --- |
| B1 权限统一 | `registry` 只允许枚举分组（`core/fun/admin/ws`）；`CommandBrain` 对 `use` 也查黑名单；`.log/.custom/.drew/.jrrp/.sign` 分组改字符串；`.kp/.ai` 改用 `ctx.perm`。风险：中（可能拒绝现有白名单用户，需保留一次性兼容开关）。回滚：还原分组与检查点 |
| B2 开关落地或下架 | 给 `switches.fun/admin/groupOn` 增加统一消费点（分发前按组分流），或删除并在 `.set show` 中标注不支持。风险：低。回滚：删除消费点 |
| B3 通道契约统一 | `send` 失败必须抛错；onebot11 服务端单连接路由；`start()` 返回值写进契约。风险：中（`send-gate` 指标口径变化，需同批更新断言）。回滚：按适配器逐个还原 |
| B4 入站清洗 | CQ 码剥离 + at-bot 识别 + 2KB 长度上限 + `message.id` LRU 去重 + WS 帧上限。风险：中（需真机验证 at 文案形态）。回滚：清洗函数加开关 |
| B5 机制补齐 | `.kp` 增 `clues/acts` 类型（同步 `dice-port.js` 与回归内存桩）；`.ti/.li` 移入 `core`；`.sc` 增 INT 检定与累计损失提示。风险：中（数据分片新增类型，需迁移空数组）。回滚：类型白名单回退 |
| B6 门禁用例修复 | 安装 devDependencies 复跑；修 `send-gate` 用例的定时器/`idle()` 等待。风险：低。回滚：不涉及产品代码 |

### 方案 C（P3 打磨）

`friendlyError` 兜底文案；会话 seed 随机化；`parseCommand` 前缀切片修复；端口契约文档对齐；骰式除零守卫；`scan-thirdparty` 大小写不敏感 + 扫 `tools/tests`；`set prefix` 白名单统一。

## 五、待验证项

| 编号 | 待验证内容 | 验证方式 | 当前判断依据 |
| --- | --- | --- | --- |
| V1 | QQ 官方通道在缺 `msg_id` 时，平台是否确实拒收/记为主动消息 | 真机 + 开放平台后台日志 | 代码层已确证 `msg_id` 未透传（DC-04），平台侧行为未实测 |
| V2 | 群内「@骰娘 + 指令」在 NapCat/icq​q 下 `raw_message` 是否带 `[CQ:at,...]` 前缀并导致不命中 | 真机抓一条入站事件 | 代码层确认未剥离 CQ 码（DC-08），真实报文形态未实测 |
| V3 | `npm test` 的 2 条 fail + 8 条 `cancelledByParent` 是否为环境所致 | `npm install` 后复跑 `npm test` 与 `npm run verify` | 缺 `esbuild`；`send-gate` 用例 `unref` 计时器 |
| V4 | 打包版（绿色版/便携版）中 `.kp`、暗骰、会话持久化的实际表现 | 打包产物启动 + 口令走查 | 源码层结论已具备，打包链路未验证 |
| V5 | CoC 房规 0 的目标语义：是否要保留 Dice-Next 的 `R<=ceil(skill/20)` 大成功口径 | 玩法设计裁决 | 现行两套实现冲突（DC-03），需产品口径 |
| V6 | `.log/.custom/.drew/.jrrp/.sign` 的数字分组（2/3）是历史遗留还是有意「玩家可用」 | 研发 + 玩法确认 | 与 `cmd/index.js` 中 admin 清单不一致 |
| V7 | 多字符前缀是否在产品规划内（当前两处写入侧均限制单字符） | 产品确认 | 潜在缺陷 DC-15 |

## 六、结论摘要

1. 内核表达式求值、沙箱 calc、插件校验的整体工程质量较高，`tests/dice-core` + `tests/dice-net` 303 条用例全绿，`dice-regression` 30 条基线全过，`src/dice-next` 已彻底退役且扫描守卫生效。
2. 四个 P1 集中在「状态不落盘、暗骰不保密、分档双实现冲突、QQ 官方 msgId 断链」——都会直接影响一场真实跑团的可用性，建议同批止血。
3. 权限与开关存在「文案承诺 ≠ 实际生效」的系统性问题（黑名单、`fun/admin` 开关、数字分组），根因是指令分组字段未收敛为受控枚举。
4. 回归基线虽覆盖广，但缺「反例」用例，导致上述缺陷全部逃过回归；`npm test / npm run verify` 在当前沙箱不可复现全绿，属环境+用例健壮性问题。

---

本报告为只读审计产物，未修改任何代码、配置或 `data/` 业务数据，未执行 git 提交。
