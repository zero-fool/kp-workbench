# KP 跑团工作台 · 全量分析报告（2026-11-22）

> 范围：内核架构 / 骰娘引擎与 AI / 网络层 / UI·UX·设计 / 产品用法 / 工程质量 / 安全。
> 性质：纯研究，不含任何代码改动。所有问题均给出可执行方案与优先级（P0/P1/P2）。

## 0. 总览

| 维度 | 数据 |
| --- | --- |
| 技术栈 | Electron 31.7.7 + 原生 JS（无前端框架）+ esbuild + node:test |
| 源码规模 | src 共 31,600 行；最大单文件 [app.js](file:///workspace/src/renderer/app.js) 12,476 行（占 39%） |
| IPC 面 | ipcMain.handle 139 + on 2；preload invoke 138 + send 2（约 141 通道） |
| 测试 | 72 个测试文件，577 单测；回归 406 条（源码文本断言+函数抽取）；verify 四项审计；30 条全指令回归 |
| 文档 | docs/wiki 11 篇（架构/主进程/内核/网络/渲染/存储/AI/更新/依赖/构建） |
| 产物 | 绿色版 zip 112.3 MB / 便携 exe 75.2 MB，仅 Windows |

**一句话结论**：内核与数据层扎实（自研引擎、声明式插件、差量持久化、快照自愈、测试密度在同类项目中罕见）；最大的**风险**是 icqq 单点依赖与无 CI，最大的**技术债**是 12.5k 行单体渲染层与其 innerHTML 全量重绘模式（近期「没回馈」类 bug 均源于此）。

---

## 1. 架构与内核（src/main）

### 现状与亮点
- 安全基线良好：[window.js:41-47](file:///workspace/src/main/window.js#L41-L47) `contextIsolation:true`、`nodeIntegration:false`；[window.js:64-65](file:///workspace/src/main/window.js#L64-L65) 拦截 will-navigate、外链走系统浏览器；无边框自绘标题栏 + 托盘常驻（[window.js:56-63](file:///workspace/src/main/window.js#L56-L63)）。
- 启动链路：窗口先建、`bootData()` 后台异步（迁移/读取/补齐/模板注入），[main.js:91-120](file:///workspace/src/main/main.js#L91-L120)；`store:getAll/save` 等待数据就绪。
- 崩溃兜底：[main.js:207-217](file:///workspace/src/main/main.js#L207-L217) 注册 uncaughtException/unhandledRejection，记录后走默认致命退出（不吞错）。
- 数据层（[store.js](file:///workspace/src/main/store.js)）：主档 + 8 实体分片 + backups/ + snapshots/（40 份、内容哈希去重、时间节流、`_snapBusy` 并发保护，[store.js:183-208](file:///workspace/src/main/store.js#L183-L208)）；读档失败自动回退备份/快照（自愈）；差量持久化（大字段值判等/引用判等/内容签名）已消除输入卡顿主因。
- 数据目录按便携版/安装版/开发态解析（[main.js:9-23](file:///workspace/src/main/main.js#L9-L23)），原地升级不丢数据。

### 不足与方案
| # | 不足 | 证据 | 方案 |
| --- | --- | --- | --- |
| A1 | 渲染层单体 app.js 12,476 行，所有视图状态与渲染耦合，回归靠 406 条文本断言兜底 | [app.js](file:///workspace/src/renderer/app.js) | **P2** 渐进拆分：以 `switchView` 分发边界（[app.js:1552-1591](file:///workspace/src/renderer/app.js#L1552-L1591)）为切面，按视图抽成 dice-ui 同款 UMD 工厂模块（已有 conn-center 等六分区先例），每抽一个视图减一层风险 |
| A2 | 主进程 [ai.js](file:///workspace/src/main/ai.js) 2,963 行巨石（AI 网关+各能力混杂） | wc 统计 | **P2** 按 provider 客户端 / chat 上下文 / 工具调用 / 润色翻译拆四模块，接口不动画小改 |
| A3 | 141 个 IPC 通道无统一入参校验层，渲染层传参直接落盘/执行 | preload/main 计数 | **P1** 写一个 `handle()` 包装器：统一校验（类型/大小上限/白名单字段），逐步迁移高频通道（store:save、diceQq*） |
| A4 | `sandbox:false` + `webviewTag:true`，但全仓**没有**任何 `<webview>` 使用——纯冗余攻击面 | [window.js:45-46](file:///workspace/src/main/window.js#L45-L46)；grep 无 webview | **P0** 直接删 `webviewTag:true`；评估 `sandbox:true`（preload 若不用 Node API 即可开） |
| A5 | GUI 与骰娘常驻服务同进程同生命周期：主进程崩溃 = 骰娘掉线；关窗到托盘能缓解但根治无 | dice-runtime 由 main 直接托管 | **P2** 骰娘引擎迁 `utilityProcess` 子进程，主进程做看门狗+自动重启，状态经 IPC 心跳同步 |
| A6 | 无单实例锁证据（重复启动双开风险，便携版尤其） | 未见 requestSingleInstanceLock | **P1** 加 `app.requestSingleInstanceLock()`，二次启动聚焦已有窗口 |

---

## 2. 骰娘引擎与 AI（src/dice-core、src/main/ai*）

### 现状与亮点
- 指令注册表 Map + 别名（[registry.js:2-30](file:///workspace/src/dice-core/brain/registry.js#L2-L30)），扩展新指令 = 注册项 + handle 模块，成本低；分发核心 [CommandBrain.js:151-218](file:///workspace/src/dice-core/brain/CommandBrain.js#L151-L218)。
- 骰式求值是**手写递归下降**（[expr/parser.js:2-115](file:///workspace/src/dice-core/expr/parser.js#L2-L115)）+ AST 求值（[roll.js:8-101](file:///workspace/src/dice-core/expr/roll.js#L8-L101)），支持 kh/kl、爆炸、双骰、括号，**无 eval/new Function**（全仓 grep 为 0），有骰数/面数上限——安全与正确性姿态好。
- 规则集分档 + 插件 checks 可插拔（[rules/index.js:92-175](file:///workspace/src/dice-core/rules/index.js#L92-L175)）。
- 插件系统是**声明式**：[plugin/host.js](file:///workspace/src/dice-core/plugin/host.js) 走 validatePlugin/sanitizePlugin，不执行插件代码——无沙箱逃逸风险（代价是表达力受限）。
- AI 能力栈完整：AI 中枢多模型/费用熔断（[dice-ai-hub.js](file:///workspace/src/main/dice-ai-hub.js)）、NPC 扮演、润色（硬约束保数字）、.lang 翻译、群记忆摘要、长期记忆、工具调用、识图；prompt 中枢（[prompt-hub.js](file:///workspace/src/main/prompt-hub.js)）。
- 30 条全指令回归防退化。

### 不足与方案
| # | 不足 | 证据/推断 | 方案 |
| --- | --- | --- | --- |
| B1 | Prompt 注入面：群友消息原文进上下文并参与工具调用决策；白名单只管会话准入，不管内容 | dice-ai-chat 上下文拼装 | **P1** 工具调用前加「指令性语句启发式检测 + 工具白名单每会话确认」；工具调用全量审计日志（谁、何时、调了什么）入指令日志面板 |
| B2 | 长期记忆向量检索在无 Embedding 服务时退化为关键词——本机无真向量 | 既有实现描述 | **P2** 可选本地 embedding（ONNX bge-small，~30MB）做离线真向量；保持现有关键词兜底 |
| B3 | 规则分档硬编码在 rules/index.js，新规则要改内核；声明式插件表达力有限 | [rules/index.js:92-129](file:///workspace/src/dice-core/rules/index.js#L92-L129) | **P2** 规则包数据化：把分档曲线/成功等级表外置 JSON，纳入 .kp 插件格式，内核只留通用执行器 |
| B4 | AI 请求无结果缓存/去重（相同 prompt 重复烧钱） | 未见缓存层 | **P2** 以 (model+messages hash) 做 LRU 缓存，润色/翻译类短请求收益最大 |
| B5 | 表达式求值器的除零/超大中间值边界未见专门测试标注 | tests 抽查 | **P1** 补 5-6 个边界单测（除零、0d0、嵌套爆炸、上限截断提示语） |

---

## 3. 网络层（src/dice-net、send-gate）

### 现状与亮点
- 四通道统一契约装配（[index.js:13-18](file:///workspace/src/dice-net/index.js#L13-L18)）：qqdirect / onebot11 / qqofficial / sim（内建模拟通道，测试友好）。
- qqdirect（768 行）：扫码/账密/短信/slider/device 全流程 + safeQuit 修复 + 指数退避重连（[qqdirect/index.js:270-310](file:///workspace/src/dice-net/qqdirect/index.js#L270-L310)、[486-505](file:///workspace/src/dice-net/qqdirect/index.js#L486-L505)）。
- OneBot 11：正/反连双模式、诚实状态机、socket 身份守卫（本轮真机 E2E 46 项验证）、access_token 鉴权（[onebot11/index.js](file:///workspace/src/dice-net/onebot11/index.js)）。
- 自研零依赖 WsServer：握手/ping-pong/心跳超时/关闭清理/路径+token 校验（[ws/index.js:18-89](file:///workspace/src/dice-net/ws/index.js#L18-L89)）。
- qqofficial：TokenKeeper + Hello/Identify/Resume + 被动回复窗口 + 401 失效重试（[qqofficial/index.js:42-129](file:///workspace/src/dice-net/qqofficial/index.js#L42-L129)）。
- send-gate：会话间隔 + 全局滑窗 + 排队超时 + 错误退避 + 发送观测（[send-gate.js:59-88](file:///workspace/src/main/send-gate.js#L59-L88)）。

### 不足与方案
| # | 不足 | 证据/影响 | 方案 |
| --- | --- | --- | --- |
| C1 | **icqq 是全局最大单点**：非官方协议端，上游活跃度低，腾讯协议/风控一变即全挂（3.4.3 的安全提示断链、风控治理皆为征兆） | package.json 依赖；icqq 库状态 | **P0** 把「QQ 直连」降级为兼容模式，主推 OneBot 11：内置 NapCat/Lagrange 接入向导（检测本机协议端、一键生成反向 WS 配置、扫码引导），连接中心给三条路线的对比说明 |
| C2 | OneBot 仅覆盖正向+反向 WS，缺 HTTP API / HTTP 上报（部分协议端只开 HTTP） | 适配器只有 WS | **P2** 补 HTTP 上报监听（收事件）即可覆盖最小场景；HTTP API 出站可后置 |
| C3 | WsServer 无连接数上限、无背压；access_token 允许为空（E2E 用空 token 连入成功）——部署到局域网即裸奔 | [ws/index.js:18-49](file:///workspace/src/dice-net/ws/index.js#L18-L89) | **P0** 启动时若无 token 则生成随机 token 并展示在连接中心（协议端配置同步给全量）；加并发上限（如 16）与单帧大小上限 |
| C4 | settle 固定 3s 超时无重试；重连固定 5s 无 jitter——多通道同断时重连风暴 | [onebot11/index.js:141-164](file:///workspace/src/dice-net/onebot11/index.js#L141-L164) | **P1** 退避加随机抖动 + 上限；重要 action（回复）失败进 send-gate 队列重排一次 |
| C5 | 网络诊断只有状态灯+发送观测，缺「测试连通」动作（测 token、测协议端握手） | conn-center diagBlock | **P1** 连接中心加「测试连接」按钮：对协议端发 get_login_info 并回显耗时/错误 |

---

## 4. UI / UX / 设计（src/renderer）

### 现状与亮点
- v3「现代卷宗」设计系统：CSS 变量令牌（[styles.css:1-50](file:///workspace/src/renderer/styles.css#L1-L50)）、五主题、毛玻璃分层（blur 14/10/6/4 + saturate）、动效三档时长令牌 + 22 keyframes 五族动效、`prefers-reduced-motion` 全关（[styles.css:1441-1651](file:///workspace/src/renderer/styles.css#L1441-L1651)）。
- 性能工具齐：debounce/rafThrottle（[app.js:1457-1475](file:///workspace/src/renderer/app.js#L1457-L1475)）、分级防抖、内容哈希短路、状态灯槽位外科刷新（dlight-slot）。
- 交互体系：命令面板 Ctrl+K、全局快捷键 Ctrl+E/T/N/D、Esc 关浮层、aria-* 59 处。
- dice-ui 六分区 UMD 工厂 + Node/浏览器双通道挂载，是渲染层模块化的正确先例。

### 不足与方案
| # | 不足 | 证据/影响 | 方案 |
| --- | --- | --- | --- |
| D1 | **innerHTML 全量重绘是反复出 bug 的根因**：按钮死绑定、details 折叠、输入失焦（本轮四断链全是这一族）；哈希短路/槽位刷新都是手补丁 | 本轮修复记录 | **P1** 把「定点更新」模式制度化：所有高频重绘卡片（连接中心/QQ 面板/会话中心）改为状态→DOM diff 的定点写（推广 dlight-slot 经验）；中期可引入 lit-html（~10KB）做模板级 diff，esbuild 链路现成 |
| D2 | 无虚拟滚动：几千张卡片的资料视图全量 DOM | grep 无 virtual | **P1** 列表视图窗口化（可视区 ±N 渲染），已有 `npm run bench` 可做前后对照 |
| D3 | a11y 薄：role 仅 1 处、浮层无焦点陷阱、色对比未审计 | grep 统计 | **P2** 浮层焦点陷阱 + Esc 恢复焦点；对五主题跑一次对比度审计（工具化进 verify 可选） |
| D4 | 无 i18n，文案硬编码中文 | 全仓 | **P2** 长线：字符串表抽取成本高，建议仅在确有海外需求时启动 |
| D5 | minWidth 1000px 以下无适配 | [window.js:35-36](file:///workspace/src/main/window.js#L35-L36) | **P2** 允许缩到 ~800px：侧栏自动折叠 + 资料网格降列（现有折叠机制可复用） |
| D6 | 反馈动效不成体系：busy 态文案有了，但进度/骨架屏/成功回弹无统一组件 | 本轮 busy 修复 | **P2** 沉淀 `<busy-button>`/骨架屏/成功打勾三个统一单元，接动效令牌 |

---

## 5. 产品用法与能力面

### 亮点
视图全景完整：仪表盘、7 类资料卡片+模板系统、原始文本、地图、关系网、剧本分幕+进度状态机、临场战斗、统计分析、骰娘工作台（会话中心/连接中心/指令日志）、AI 中枢、设置、帮助中心；导出 8 格式；备份/快照/回滚；自动更新器（[updater/](file:///workspace/src/main/updater/index.js)）。

### 不足与方案
| # | 不足 | 方案 |
| --- | --- | --- |
| E1 | 仅 Windows 打包 | **P2** mac/linux 打包需先审计 icqq 原生依赖与托盘 API 差异；若 C1 路线落地（OneBot 为主），跨平台成本大降 |
| E2 | OneBot 生态对接无引导：新用户不知道 NapCat 是什么、反向 WS 怎么填 | **P1** 帮助中心加「协议端接入指南」（NapCat/Lagrange/LLC 三篇）+ 连接中心内嵌向导 |
| E3 | 规则包/插件无分发渠道（.kp 只能手动导入） | **P2** GitHub 仓库作社区源 + 应用内一键导入 |
| E4 | 骰娘与 GUI 同开同关，无「仅骰娘后台模式」 | **P2** 托盘菜单加「仅骰娘模式」（隐藏窗口停渲染层，主进程通道常驻）——与 A5 呼应 |

---

## 6. 工程质量

### 现状与亮点
- 测试密度高：577 单测 + 406 回归 + 30 指令回归 + verify 四项审计（wiring-audit 接线配对是同类项目少有的自检）；lockfile 在；git 工作区干净；docs/wiki 11 篇成体系。
- 构建链清晰：esbuild 聚合 12 脚本 → 单 bundle（[build-renderer.js:15-68](file:///workspace/tools/build-renderer.js#L15-L68)）；electron-builder files 白名单含排除项。

### 不足与方案
| # | 不足 | 证据 | 方案 |
| --- | --- | --- | --- |
| F1 | **无 CI**：所有质量门靠本地手跑，坏提交可静默入库 | 无 .github/workflows | **P0** GitHub Actions 单 workflow 三 job：`npm test`、`npm run verify`、构建产物附 artifact；发版 job 手动触发调 publish 脚本 |
| F2 | lint 不可复现：`lint` 脚本与 eslint.config.mjs 存在，但 eslint 不在 devDependencies | package.json L16、devDeps | **P1** 补 devDependency + 跑一遍存量告警清零或基线豁免 |
| F3 | 无 sourcemap：用户报错栈是压缩后行号（本轮用户提供堆栈即不可读） | build-renderer 无 sourcemap | **P0** esbuild 开 sourcemap 并随产物发布（zip 内附 .map 或内嵌）——直接提升远程排障效率 |
| F4 | 回归 406 条中大量源码文本断言，重构即碎（改写法不改编译产物就 RED） | regress.test.js 机制 | **P1** 新增断言一律写行为断言（抽纯函数/构造假 DOM），存量文本断言随重构逐步迁移 |
| F5 | CHANGELOG 三处手工同步（app.js CHANGELOG 数组、package.json versionNote、Release 文案） | 本轮就同步了两处 | **P1** 单一来源：changelog.json 由脚本生成三处输出，版本 bump 一条命令 |
| F6 | Electron 31 已过官方支持期（每版约支持 8 个月），Chromium 安全补丁停更 | electron ^31.7.7 | **P1** 升级到受支持版本（34/35+）并重点回归 icqq 与托盘/无边框行为 |
| F7 | 打包 112MB：node_modules 全量进 asar | build.files L47 | **P2** 依赖树审计（icqq 的传递依赖、log4js 类），纯 JS 依赖可入 esbuild bundle 减运行时依赖 |
| F8 | E2E 能力未入库：真机验证脚本在 /tmp，换环境即丢 | /tmp/e2e.js 等 | **P1** 抽 `tools/e2e-smoke.js`（Xvfb+CDP+假协议端）入库，接入 CI 可选执行 |

---

## 7. 安全面专项

| 项 | 现状 | 评级 | 方案 |
| --- | --- | --- | --- |
| AI API Key | keyring 加密（ENC_PREFIX），极端环境回退明文并打标 | 良好 | 保持；明文回退时界面提示 |
| QQ 登录凭证（sig/session） | 落盘 data/qq 未加密 | **中风险** | **P1** 用与 apiKey 同一套 keyring 方案加密 sig 存储 |
| WS 鉴权 | token 可空即连入 | **中风险** | 见 C3 |
| XSS | esc/escJs 体系化，抽查未发现漏转义热点 | 良好 | 新增渲染点保持纪律，可加 grep 审计进 verify |
| 表达式/插件 | 无 eval、插件声明式 | 良好 | 见 B3（数据化时保持无代码执行） |
| IPC 输入 | 无统一校验层 | **中风险** | 见 A3 |
| webviewTag | 开启但零使用 | 低风险冗余 | 见 A4 |

---

## 8. 优先级路线图（建议执行顺序）

**P0 · 可靠性与止血（建议最先做）**
1. GitHub Actions CI（F1）
2. sourcemap + lint 可用（F3、F2）
3. WsServer 鉴权强制 + 连接上限（C3）
4. 删 webviewTag（A4）
5. OneBot 主推路线启动：NapCat 接入向导 + 帮助中心三篇（C1+E2）

**P1 · 体验与健壮（中期）**
6. 渲染层「定点更新」制度化，消灭 innerHTML 重绘族 bug（D1）
7. QQ sig 凭证加密（安全）
8. IPC 统一校验包装器（A3）
9. 重连 jitter + action 失败重排 + 「测试连接」按钮（C4、C5）
10. Electron 升级验证（F6）
11. 大列表虚拟滚动（D2）
12. E2E smoke 入库（F8）
13. Prompt 注入缓解 + 工具审计日志（B1）
14. 单实例锁（A6）

**P2 · 长线演进**
15. app.js 按视图渐进拆分（A1）、ai.js 拆分（A2）
16. 骰娘引擎 utilityProcess 化 + 仅骰娘后台模式（A5、E4）
17. 规则包数据化 + 插件社区源（B3、E3）
18. 本地 embedding 真向量（B2）、AI 请求缓存（B4）
19. a11y 审计、小窗口适配、反馈动效组件化（D3/D5/D6）
20. mac/linux 打包（E1）、i18n（D4）、打包体积治理（F7）

---

*本报告基于静态阅读 + 命令核查（wc/grep/ls/git），未执行任何修改；行号以当日工作区为准。*
