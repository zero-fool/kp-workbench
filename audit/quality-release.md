# kp-workbench · 质量与发布域审计报告（只读）

- 审计日期：2026-12-15
- 审计角色：质量与发布保障（质量-测试发布）
- 仓库：kp-workbench（`origin = https://github.com/zero-fool/kp-workbench.git`）
- 审计范围：基线同步、测试体系与覆盖、质量门禁可运行性、构建与打包、自动更新与 GitHub Releases 脚本、CHANGELOG 与发版检查清单、data/ 污染与密钥入库、CI 缺口
- 审计性质：**只读**。未修改任何代码、配置、`data/` 业务数据，未执行任何 git 写操作（无 add/commit/checkout/stash）。

## 0. 环境与执行说明

| 项 | 值 |
| --- | --- |
| OS | Linux（Windows 打包不支持，仅能跑 Node 侧测试） |
| Node / npm | v22.23.4 / 10.9.9（应用内 Electron 31 自带 Node 20.18.0，见 `data/runlog/latest.log`） |
| 工具链 | `zip` 存在；`wine`/`wine64` **不存在**；`dist/`、`.ecache/` 均不存在 |
| GitHub 取证 | 使用 GitHub 插件只读查询分支 / Release / tag（未写任何远端） |

### 0.1 本次实际执行的命令与结果（含耗时）

| # | 命令 | 耗时 | 结果 | 备注 |
| --- | --- | --- | --- | --- |
| 1 | `npm ci --no-audit --no-fund` | 148s | **失败** | `node install.js`（electron 二进制）报 `RequestError: connect ETIMEDOUT 47.96.233.62:443`（`.npmrc` 指向 npmmirror） |
| 2 | `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund` | 5.9s | 通过（372 包） | 跳过 electron 运行时下载，仅装 Node 依赖 |
| 3 | `npm test` | 5.5s | **失败（exit 1）** | 577 用例：pass 566 / **cancelled 11** / fail 0；`&&` 短路导致 `tools/regress.test.js` **未执行** |
| 4 | `node --test tests/send-gate.test.js`（连跑 2 次） | 0.29s ×2 | 稳定复现 | 每次均 `pass 1 / cancelled 11`，非偶发抖动 |
| 5 | `node tools/regress.test.js` | 0.62s | 通过 | `GREEN 406 · RED 0` |
| 6 | `npm run verify` | 1.35s | 通过 | 接线审计 + 零第三方扫描 + 回归 406 + 全指令回归 30 条 |
| 7 | `npx eslint .` | 5.8s | 通过 | 0 error / 89 warning（lint 不在门禁内） |
| 8 | 仓库副本内 `node tools/build-renderer.js` + `cmp` | ~2s | 一致 | 副本产物与入库 `out/renderer/renderer.bundle.js` **字节相同**（823112 B） |

### 0.2 产生的临时/构建产物（如实列明）

| 路径 | 说明 | 是否受版本控制 |
| --- | --- | --- |
| `node_modules/`（372 包） | 依赖恢复产物 | 否（`.gitignore:1`） |
| `/tmp/kpchk/` | 仓库副本（排除 `.git`、`node_modules` 软链），用于验证 bundle 可重现，未写回工作区 | 否（工作区外） |
| `/tmp/npm-test.log`、`/tmp/verify.log`、`/tmp/regress.log`、`/tmp/lint.log`、`/tmp/unref-repro.test.js` | 取证日志与最小复现脚本 | 否（工作区外） |
| `out/renderer/{index.html,renderer.bundle.js,styles.css,assets/*}` | **被 `npm test` 内 `tests/build-renderer.test.js:12` 重写**（内容字节相同，`git status` 仍干净，仅 mtime 变化） | 是（见 Q-05） |

> 审计结束时 `git status` 为「无文件要提交，干净的工作区」：无任何受版本控制文件的内容变化，`data/` 未被写入。

---

## 1. 基线同步结论

### 1.1 分支 / HEAD / 提交 / 工作区

| 项 | 结论 |
| --- | --- |
| 当前分支 | `trae/agent-e836b3a5423dd035`（**不是** `master` 本体，见下） |
| HEAD | `a36f6eb07c10e4e25db856ae672d39c92a87a189` |
| 与 master 关系 | `master` 与 `origin/master` 同为 `a36f6eb`；当前分支与该提交**完全同点**（无本地提交、无差异） |
| 上游 | `origin/HEAD -> origin/master`，远端默认分支是 **master** |
| 提交历史 | `git rev-list --all --count = 1`，唯一提交 `a36f6eb feat: update workspace`（**历史被压缩为单提交**） |
| 工作区 | 干净（无 modified / 无 untracked） |
| 跟踪文件数 | 338 |
| 远端分支（GitHub） | `master`(a36f6eb)、`main`(815cb28，**落后/分叉**)、`feature/dice-core-M1`、`trae/agent-0HorZM`、`trae/agent-0fc823af843f09c9`、`trae/agent-Wn3Qy5`；`master` 未开启保护 |

**基线判定**：代码基线 = `a36f6eb`（master 同点），工作区干净，可作为本阶段审计基准。但**提交历史不可追溯**（单 squash 提交、无 tag 本地化），无法二分定位缺陷、无法把 Release 与提交对应（→ Q-20）。

### 1.2 四处版本号一致性

| 位置 | 值 | 证据 | 一致 |
| --- | --- | --- | --- |
| `package.json` version | `3.4.4` | [package.json](file:///workspace/kp-workbench-sndge4ad/package.json#L4) | ✅ |
| `app.js` APP_VERSION | `3.4.4` | [app.js](file:///workspace/kp-workbench-sndge4ad/src/renderer/app.js#L19) | ✅ |
| README 版本徽章 | `版本-3.4.4` | [README.md](file:///workspace/kp-workbench-sndge4ad/README.md#L6) | ✅ |
| CHANGELOG 最新条目 | `version: '3.4.4'`（date 2026-10-26） | [app.js](file:///workspace/kp-workbench-sndge4ad/src/renderer/app.js#L20)（`CHANGELOG` 数组首条） | ✅ |
| 附带：`package-lock.json` | `3.4.4` | `packages[""].version` | ✅ |
| 附带：入库构建产物 `out/renderer/renderer.bundle.js` | `P="3.4.4"` | 与 src 重建产物**字节一致** | ✅ |

**四处一致：通过（3.4.4 全对齐）**。两个补充事实：

1. 仓库内**不存在** `CHANGELOG.md`（`ls CHANGELOG*` 无此文件）——CHANGELOG 的唯一事实源是 `src/renderer/app.js` 的 `CHANGELOG` 数组，Release 正文由 `tools/release-notes.js` 从中生成。团队规范里「CHANGELOG 最新条目」应以此为准，报告中不按「缺 CHANGELOG.md」记缺陷。
2. 版本一致性由**两个不同 harness 拼起来**保证：README 徽章由 `tests/build-config.test.js:11-21` 校验；CHANGELOG ↔ package ↔ APP_VERSION 由 `tools/regress.test.js:2395-2399` 校验。二者无单一入口，任一 harness 被跳过（例如 Q-01 导致 `npm test` 在 `node --test` 阶段即退出）就会出现「只校验了一半」。

### 1.3 线上发布对齐（GitHub 只读查询）

| 项 | 结论 |
| --- | --- |
| 最新 Release | `v3.4.3`（2026-10-26，target `master`，非 draft / 非 prerelease） |
| 最新 tag | `v3.4.3`（tag 列表止于 3.4.3，无 v3.4.4） |
| v3.4.3 附件 | `KP-workbench-v3.4.3-green.zip` **112.3 MB**、`KP-workbench-v3.4.3-portable.exe` **71.8 MB**，状态 `uploaded` |
| Release 正文 | 由 CHANGELOG 自动生成，末尾链接 `https://github.com/zero-fool/kp-workbench/blob/**main**/DOWNLOAD.md` |

**基线不一致项**：仓库与 README 对外声明 3.4.4，线上可下载的最新版本仍是 3.4.3（→ Q-02）。

---

## 2. 问题表

> 级别定义：P0 阻断发布/门禁不可用；P1 高（可发版但违反质量门禁或对外一致性）；P2 中（风险可控但须排期）；P3 低（整洁性/可维护性）。
> 责任角色按团队规范划分：主进程数据层 / 骰娘内核 / 前端交互 / 玩法设计 / 产品 / 质量发布。

| 编号 | 级别 | 问题 | 证据（文件:行号 / 命令输出） | 影响 | 建议 | 责任角色 |
| --- | --- | --- | --- | --- | --- | --- |
| Q-01 | **P0** | `npm test` 在当前环境**必然失败**：`tests/send-gate.test.js` 11 条用例被判 `cancelledByParent`，退出码 1，`&&` 短路使 `tools/regress.test.js` 根本不执行 | `npm test` → `# pass 566 / # fail 0 / # cancelled 11`，`not ok 526-536`，`error: 'Promise resolution is still pending but the event loop has already resolved'`（`/tmp/npm-test.log`）；连跑 2 次结果一致；最小复现：unref 定时器 + `await` 的 Promise 在 `node --test` 下即 cancelled；触发点 [send-gate.js](file:///workspace/kp-workbench-sndge4ad/src/main/send-gate.js#L86) `if (timer && typeof timer.unref === 'function') timer.unref();`；用例侧 [send-gate.test.js](file:///workspace/kp-workbench-sndge4ad/tests/send-gate.test.js#L24-L36) | 质量门禁「验收前 npm test 必须通过」无法满足；且失败会连带跳过 406 条回归，等于**回归网在同一条命令里被静默摘掉**。当前 `docs/DEVLOG.md`「未发版批次：npm test 571 全绿」与实测 566/cancelled 11 不符 | 由骰娘内核/主进程负责人二选一修复：①`send-gate.js:86` 去掉 `unref()`（或仅在 production 下 unref）；②测试改为注入 `schedule`/使用 `gate.idle()` 轮询而非依赖 unref 定时器唤醒。修完必须复跑 `npm test` 3 次并附输出 | 骰娘内核 / 主进程；质量发布复验 |
| Q-02 | **P1** | 版本对外不一致：代码/README/CHANGELOG 已是 3.4.4，但 GitHub 最新 Release 与 tag 仍是 **v3.4.3**，3.4.4 未发布也无 tag | 插件查询：`releases` 最新 `v3.4.3`（2026-10-26）、`tags` 止于 `v3.4.3`；本地 [package.json:4](file:///workspace/kp-workbench-sndge4ad/package.json#L4) `3.4.4`、[README.md:6](file:///workspace/kp-workbench-sndge4ad/README.md#L6) `版本-3.4.4`；`CHANGELOG` 首条 `3.4.4 / 2026-10-26`（与 3.4.3 发布日期同日） | README 徽章对外宣称 3.4.4，但下载页只有 3.4.3：用户按徽章找不到对应版本；自更新器读 `releases/latest`(3.4.3) 与本地 3.4.4 比较后判「已是最新」，开发者无法感知 3.4.4 未放出 | 明确 3.4.4 的处置：要么按 DEPLOY §3 走完发版（打 tag → build → publish），要么把 README/package/APP_VERSION/CHANGELOG 一起回退到 3.4.3 的「已发布」口径。**不允许长期停留在此态** | 质量发布（主导）+ 产品确认 |
| Q-03 | **P1** | `data/` 业务数据与 `.uploads/` 用户上传物**已入库**（26 个 data 文件 + 3 个 .uploads 文件），违反发版门禁「无 data/ 污染」 | `git ls-files data` → `data/kp-main/*.json`(9)、`data/snapshots/*.json`(7)、`data/backups/*.json`(4)、`data/kp-data.json.legacy`、`data/last-session.json`、`data/qq/device.json`、`data/runlog/{latest.log,2026-10-27.log,latest.json}`；`git ls-files .uploads` → 1 个 `.docx`（真实模组《日夜行人》）+ 2 个 png；[.gitignore](file:///workspace/kp-workbench-sndge4ad/.gitignore#L1-L6) **未忽略** `data/`、`.uploads/`、`out/`、`*.docx` | 仓库携带运行期用户数据（真实团务内容、设备指纹 `data/qq/device.json`、含绝对路径与运行日志的 `runlog`）；后续每次开发态启动都会继续产生 diff，发版前必须人工甄别，容易把用户数据随源码分发 | `git rm -r --cached data .uploads`（保留本地文件）+ 在 `.gitignore` 增加 `data/`、`.uploads/`、`out/`、`*.docx`、`tmp-render/`、`*.tmp.js`、`.screenshots/`；发版检查表增加「`git ls-files data` 为空」硬检查 | 主进程数据层 + 质量发布 |
| Q-04 | **P1** | **无 CI**：仓库无 `.github/`（本地与远端 `main`/`master` 目录列表均无），所有门禁纯靠人工执行；而人工门禁当前已红（Q-01）且无人拦截 | `ls .github` → 不存在；GitHub 分支/目录只读查询结果无 workflows；`docs/audit-2026-11-22-full-analysis.md` 亦已把「无 CI」列为最大风险之一 | 回归网存在但不被强制执行：任何一次「忘了跑 verify」都可直接进入发版；Windows 侧打包/启动更是零自动验证（Q-10）；Q-01 这类红灯可长期潜伏 | 增加最小 CI（GitHub Actions）：job1 `ubuntu-latest` + Node 20 跑 `npm ci`/`npm test`/`npm run verify`/`npx eslint .`；job2 `windows-latest` 跑 `npm run build:portable` 并对产物做启动冒烟；PR 必过 | 质量发布 |
| Q-05 | **P2** | 测试**有副作用**：`npm test` 会实际重写受版本控制的构建产物 `out/renderer/*` | [build-renderer.test.js](file:///workspace/kp-workbench-sndge4ad/tests/build-renderer.test.js#L11-L20) 第 12 行 `execFileSync(node tools/build-renderer.js)`，`OUT = <repo>/out/renderer`；本次实测 `npm test` 后 `out/renderer/*` 7 个文件 mtime 被改（内容相同） | ①「只读校验」无法保持工作区干净，破坏「审计/评审只读」约定；②掩盖陈旧产物——源码改了忘记重建时，测试会**顺手把入库产物刷新**，流程上再也看不出「忘了 build:renderer」；③代码审阅时 diff 噪音大 | 测试改为在临时目录构建（给 `tools/build-renderer.js` 增加 `OUT_DIR` 环境变量）或断言「产物存在且 mtime 晚于 src 最新 mtime」；`out/` 从版本控制移除，由 `build:renderer` 生成 | 前端交互 / 主进程（构建脚本）+ 质量发布 |
| Q-06 | **P2** | 体积守卫存在**盲区**：只校验 `.exe`，绿色版 zip（112.3 MB）与「约 70MB」规格偏差无人拦截 | [build-config.test.js](file:///workspace/kp-workbench-sndge4ad/tests/build-config.test.js#L44-L54) 仅 `readdirSync(dist).filter(/\.exe$/)` 且 `< 100MB`；线上实测量：green.zip **112.3 MB**、portable.exe **71.8 MB**（GitHub Release v3.4.3 附件） | 绿色版体积已超守卫阈值 12MB 却仍全绿；`dist/` 不存在时该用例直接 `return`（本次即如此），守卫在审计环境等于不存在 | 守卫扩展到 `*_绿色版.zip` 与 `*_便携版.exe` 两类，并把阈值/预期写进 DEPLOY；同时把「未打包环境跳过」改为显式输出 `SKIP` 提示，避免假绿 | 质量发布 + 主进程（打包裁剪） |
| Q-07 | **P2** | 自更新**只校验完整性、不校验真实性**：无签名、无 SHA-256，只有「字节数 == API size」「zip 结构含主程序与 app.asar」「PE 头 MZ」；且下载地址可被用户配置的镜像前缀改写 | [index.js](file:///workspace/kp-workbench-sndge4ad/src/main/updater/index.js#L186) `github.download(github.applyMirror(url, s.mirror), …)`；[index.js:198-201](file:///workspace/kp-workbench-sndge4ad/src/main/updater/index.js#L198-L201) 仅比对 `res.size !== need`；[index.js:204-225](file:///workspace/kp-workbench-sndge4ad/src/main/updater/index.js#L204-L225) zip 结构 + CRC；[index.js:227-237](file:///workspace/kp-workbench-sndge4ad/src/main/updater/index.js#L227-L237) 仅 PE `MZ` 前两字节；`tests/updater.test.js` 未覆盖任何哈希校验 | GitHub 账号/Release 附件被篡改，或用户填了恶意「下载加速前缀」，即可向主机投放任意可执行文件并自动替换（`apply` 会 robocopy 覆盖程序目录并重启）；`signAndEditExecutable:false` + 无签名 = SmartScreen 与供应链双重裸露 | 发布脚本为每个产物生成 `KP-workbench-vX.Y.Z-checksums.txt`（sha256），更新器下载后必校验；镜像前缀仅允许 https 且提示风险；中期上代码签名 | 主进程数据层（updater）+ 发布脚本（质量发布） |
| Q-08 | **P2** | `tools/publish-github.sh` 无发版前置自检，缺 CHANGELOG 时**静默降级**为通用正文，全流程失败也多用「跳过/提示」而非非零退出 | [publish-github.sh:106-110](file:///workspace/kp-workbench-sndge4ad/tools/publish-github.sh#L106-L110) `release-notes.js … 2>/dev/null \|\| true`，空则退回通用说明且仅 echo；`create` 失败 `continue`；`PATCH` 失败 `\|\| echo`；`:149-154` latest 固定失败也只提示 | 发版可「看起来成功」而实际正文缺本版更新、附件缺失、latest 未指向最新；无版本号/CHANGELOG/tag 指向校验，`--dry-run` 只打印动作不做断言 | 发版前硬校验（任一失败 exit≠0）：①四处版本一致 ②CHANGELOG 含该版本 ③dist 同时存在 green.zip + portable.exe ④tag 与 HEAD 关系 ⑤上传后回读 `size` 与本地一致；把「缺 CHANGELOG」从降级改为报错 | 质量发布 |
| Q-09 | **P2** | 发布文档链接**默认分支错配**：生成正文用 `GH_BRANCH` 默认 `main`，而仓库默认分支是 `master`，且 `main` 停在 `815cb28`（落后于 master 的 `a36f6eb`） | [release-notes.js:59](file:///workspace/kp-workbench-sndge4ad/tools/release-notes.js#L59) `process.env.GH_BRANCH \|\| 'main'`；v3.4.3 线上正文实测链接 `…/blob/main/DOWNLOAD.md`；GitHub 分支列表 `main=815cb28`、`master=a36f6eb`；本地 `origin/HEAD -> origin/master` | 所有 Release 正文里的「完整下载须知」指向旧分支的状态，用户看到的是过期文档；若 `main` 被删除则成死链 | `GH_BRANCH` 默认改为从 `git symbolic-ref refs/remotes/origin/HEAD` 推断，或直接写死 `master`；同时删除/归档 `main` 分支消除歧义 | 质量发布 |
| Q-10 | **P2** | 构建**不可复现**且产物启动**无验证**：`electronDist: .ecache`（被 gitignore、当前不存在），`npm ci` 必须联网下载 electron 二进制（本次 148s 超时失败）；打包需 wine（本机无）；无任何「打包产物可启动」的自动化/人工记录 | [package.json:36-37](file:///workspace/kp-workbench-sndge4ad/package.json#L36-L37) `electronVersion 31.7.7` / `electronDist ".ecache"`；[.gitignore:5](file:///workspace/kp-workbench-sndge4ad/.gitignore#L5) `.ecache/`；`ls .ecache` 不存在；`which wine` 无输出；`ls dist` 不存在；[build-config.test.js:47](file:///workspace/kp-workbench-sndge4ad/tests/build-config.test.js#L47) `if (!fs.existsSync(dist)) return;` | 干净机器上「能否打出可运行的绿色版/便携版」无任何机器可验证结论；只能依赖发版人本地环境，是 Q-02/Q-06 之类问题漏检的根因之一 | 在 Windows runner 上固化打包（并把 `.ecache` 预热写进 CI 缓存）；补一条最小启动冒烟（`--version`/短时启动后退出并检查 `data/runlog/latest.log` 出现 `应用启动`） | 质量发布 + 主进程 |
| Q-11 | **P2** | 构建配置与「只发绿色版+便携版」政策**漂移**，`publish` 段仍是无关占位 | [package.json:88-97](file:///workspace/kp-workbench-sndge4ad/package.json#L88-L97) `win.target = nsis/x64`；[package.json:102-105](file:///workspace/kp-workbench-sndge4ad/package.json#L102-L105) `publish.provider=generic, url=https://your-update-host.example.com/updates/`；而 [DEPLOY.md:5](file:///workspace/kp-workbench-sndge4ad/DEPLOY.md#L5) 明确不再出安装版，实际更新走 GitHub Releases（`src/main/updater/github.js`） | 新人/自动化若跑 `electron-builder --win`（不带 target）会按 nsis 打出安装版并写 `latest.yml`，与政策冲突；`publish` 占位符易被误认为真实更新源 | 删除 `win.target` 的 nsis 或改为 `portable`；删除 `publish` 段（或改成 GitHub provider 并注释说明仅用于产物命名）；配置项与 DEPLOY 双向对齐 | 质量发布 |
| Q-12 | **P2** | 门禁的**测试运行时与运行时不匹配**：门禁跑在本机 Node 22，应用运行时是 Electron 31 内置 Node 20.18；文档写「Node 18+」，但 `node --test "tests/**/*.test.js"` 的**引号 glob 依赖 Node 21+** | [package.json:12](file:///workspace/kp-workbench-sndge4ad/package.json#L12)；`docs/wiki/10-运行构建与测试.md` §1「建议 Node 18+」；`data/runlog/latest.log` 首行 `node:"20.18.0"`；`node -v` = v22.23.4 | 在 Node 18 上 `npm test` 会因 glob 不被展开而直接失败（→ 待验证 V-4）；Node 22 与 20 的行为差异足以造成 Q-01 这类「环境相关红灯」，门禁结论不可跨机复用 | 门禁固定 Node 20（与 Electron 31 对齐）：`package.json` 加 `engines`、CI 指定 20.x；或把 test 脚本改成不依赖 glob 的显式文件列表/`node --test tests` | 质量发布 |
| Q-13 | **P3** | CHANGELOG 内联在渲染层源码并随 bundle 分发，是单文件里最大的静态数据块 | `src/renderer/app.js` 共 860,579 B；`CHANGELOG` 数组本体 **43,721 字符 / 96,605 B（75 条）**，占 app.js 的 11.2%、占 `out/renderer/renderer.bundle.js`（823,112 B）的 **11.7%**；`version: '3.0.0'` 位于数组内第 22,914 字符处 | 启动解析与内存开销、仓库膨胀；`release-notes.js`/`regress.test.js` 依赖对源码文本切片（见 Q-14），任何排版调整都可能误伤 | 中长期把 CHANGELOG 抽成 `src/renderer/changelog.json`（按需加载或仅保留近 10 版 + 外链旧版），发布脚本改为读 JSON | 前端交互 + 质量发布 |
| Q-14 | **P3** | 回归脚本用**硬编码字符窗口**定位历史条目，未来版本会误报 | [regress.test.js:2392](file:///workspace/kp-workbench-sndge4ad/tools/regress.test.js#L2392) `src.slice(indexOf('const CHANGELOG'), +30000)`；实测 `version: '3.0.0'` 位于自 `const CHANGELOG` 起第 **22,914** 个字符，窗口余量约 7,000 字符（按注释「每次发版约 +1.4KB」≈ **5 个版本后滑出**）；同类：[regress.test.js:239](file:///workspace/kp-workbench-sndge4ad/tools/regress.test.js#L239) 固定 55,000 | 到窗口边界后「M3 版本号 / v3.0 条目」检查会无端变 RED，或更糟——切到别的版本条目而「假绿」 | 改为按条目结构解析（如 `release-notes.js` 的括号配平提取器）或按版本号 `indexOf("version: '3.0.0'")` 无窗口定位 | 质量发布 |
| Q-15 | **P3** | 仓库根混入开发临时物与个人产物 | `git ls-files` 中：`pack-sim.tmp.js`（内含硬编码 `/workspace/node_modules/minimatch`）、`tmp-render/toggle.html`、`.tmp-req-parse.js`、根目录 `关系网测试.html`、`日夜行人模组3.23-真实AI分幕验证报告.docx`、`.screenshots/`（共 29 个，其中 `.tmp/` 下 28 个调试截图）、`.claude/artifacts/fixes/batch-bc-audit.md` | 干扰审计与打包语境（`build.files` 虽未含它们，但仓库整洁度与「无污染」门禁无从谈起）；`pack-sim.tmp.js` 硬编码他机路径，任何复用都会失败 | 出库并加 `.gitignore`（`*.tmp.js`、`tmp-render/`、`.screenshots/`、`.claude/`、`*.docx`、根目录一次性 html） | 质量发布（协作各角色共同遵守） |
| Q-16 | **P3** | 发布链路关键模块**无自动化测试**：`src/main/updater/index.js`（编排：检测/下载/暂存/替换/失败回读）、`tools/publish-github.sh`、`tools/package-green.js` 均零用例 | `grep -rn "updater/index\|createUpdater" tests/` 无结果；`tests/updater.test.js` 仅覆盖 `semver/github/zip/apply` 四个纯逻辑模块；`tests/build-config.test.js` 只断言 `build:renderer` 脚本存在 | 发布域最容易出事的三处（真实下载替换、上传、zip 打包）恰好是唯一没有回归保护的部分；Q-07/Q-08 因此无从自动发现 | 为 `createUpdater` 注入 fake 依赖写 6-8 条用例（无更新/有更新/尺寸不符/结构不符/落盘暂存/apply 失败回读）；`package-green.js` 用临时目录做 1 条冒烟 | 主进程数据层 + 质量发布 |
| Q-17 | **P3** | `lint` 不在任何门禁内（`verify` 不含 `eslint`），当前 89 warnings | `npx eslint .` → `✖ 89 problems (0 errors, 89 warnings)`，退出码 0；[package.json:16](file:///workspace/kp-workbench-sndge4ad/package.json#L16) `lint` 未被 test/verify 调用 | 死变量/漏用变量长期堆积（如 `tests/dice-port.test.js:65` 未用 `store`），降低用例可信度 | 把 `npm run lint` 并入 CI 与 `verify`（先以 warning 容忍，逐步清零） | 质量发布 |
| Q-18 | **P3** | 接线审计存在 1 个「主进程已注册但 preload 从未调用」的通道，需确认是否为死代码 | `npm run verify` 输出：`preload 调用 138 个通道｜main handle 139 个` / `ℹ️ handle 未被 preload 使用: diceReply:reload` | 潜在死代码或未完成的接线（若是刻意保留需注释说明），也会让「IPC 双向配对」结论带噪 | 确认后删除该 handle 或补 preload 暴露；在 wiring-audit 里把已知白名单显式列出 | 主进程数据层 |
| Q-19 | **P3** | `publish-github.sh` 用 `eval` 解析 API JSON；`release-notes.js` 用 `new Function` 求值 CHANGELOG 字面量 | [publish-github.sh:50](file:///workspace/kp-workbench-sndge4ad/tools/publish-github.sh#L50) `try{const o=JSON.parse(s);…eval(process.argv[1])…}`；[release-notes.js:39](file:///workspace/kp-workbench-sndge4ad/tools/release-notes.js#L39) `new Function('return ' + src.slice(start,end))()` | 目前输入均来自仓库自身或 GitHub 响应，实际可利用性低；但脚本会在发版人机器上以**持有 GH_TOKEN** 的身份执行，属可消除的隐患 | 改为 `JSON.parse` + 显式字段取值；CHANGELOG 改 JSON 后天然规避（见 Q-13） | 质量发布 |
| Q-20 | **P2** | 仓库历史被压缩为单一提交，**无法追溯发版内容**：无 v3.4.x tag 本地化，无法把 Release 对应到提交，也无法二分定位回归 | `git rev-list --all --count` = 1；`git log --oneline` 仅 `a36f6eb feat: update workspace`；GitHub tag `v3.4.3 → 274d6f3b…` 在本地不存在 | 出现线上缺陷时无法定位「哪个版本引入」；CHANGELOG 成为唯一变更记录，一旦与代码不符（如 Q-02）就没有第二信源 | 后续发版恢复「一版一提交 + 打 tag」（`git tag -a vX.Y.Z`）并 push tag；当前单提交基线在报告中显式声明为已知限制 | 质量发布（主导）+ 全角色配合 |

---

## 3. 优化方案清单（改动范围 / 风险 / 回滚）

> 只给方案，不含代码改动；每条均可独立回滚。

| 方案 | 改动范围 | 风险 | 回滚方式 | 建议顺序 |
| --- | --- | --- | --- | --- |
| S-1 修 Q-01 门禁红灯 | 二选一：`src/main/send-gate.js:86` 去掉 `unref()`；或 `tests/send-gate.test.js` 改用注入 `schedule` + `gate.idle()` | 去 unref 会让排队定时器在极端场景阻止进程退出（骰娘常驻本就不退出，影响小）；改测试则改动面更大 | 单文件 revert（`git revert`）即可；不改协议、不涉数据 | 1（立即） |
| S-2 处置 Q-02 版本口径 | 如发版：打 tag `v3.4.4` → Windows 构建 → `publish-github.sh 3.4.4`；如不发版：README/package/APP_VERSION/CHANGELOG 同步回 3.4.3 | 发版需 Q-01 先绿；回退版本号会让本地 3.4.4 用户不收到更新（需产品裁决） | 发版回滚=删除 Release/tag 并重发（附件可重传）；版本回退=单提交 revert | 2 |
| S-3 清 Q-03 data/ 污染 | `git rm -r --cached data .uploads` + `.gitignore` 增补 | 误删本地文件（用 `--cached` 不会删盘上文件）；需产品确认 `data/` 不作为示例模板分发 | `git add -A && git commit` 前的提交可整体 revert；本地文件始终在盘上 | 2 |
| S-4 建 Q-04 CI | 新增 `.github/workflows/quality.yml`（node20: ci/test/verify/lint）+ `package.yml`（windows-latest 打包冒烟） | 首次成功率低（Q-07/Q-10 的坑会暴露）；Actions 额度与私有依赖下载耗时 | 删除 workflow 文件即完全回滚，不影响仓库其他内容 | 3（S-1/S-2 之后） |
| S-5 解 Q-05 测试副作用 | `tools/build-renderer.js` 增加 `OUT_DIR` 支持；`tests/build-renderer.test.js` 指向临时目录；`out/` 出库 | 若忘记在打包前跑 `build:renderer`，会用到 src 回退（`window.js:53` 有回退，功能不受影响但打包产物会缺 `out/`） | 单文件 revert；`out/` 出库可在一次提交内恢复 | 3 |
| S-6 补 Q-06 体积守卫 | `tests/build-config.test.js` 增加 zip 断言（阈值建议先 120MB 预警/130MB 失败，再随裁剪收紧）；未打包环境打印 SKIP | 阈值定得过紧会在裁剪未完成时误红 | 单测文件 revert | 3 |
| S-7 加 Q-07 校验和 | `publish-github.sh` 生成 `*-checksums.txt` 并上传；`updater/index.js` 下载后校验 sha256；镜向前缀只允许 https | 旧版本更新器不认新附件（向后兼容：校验文件缺失时回退现有逻辑并提示）；需同步改 `DEPLOY.md` | 校验失败不阻断旧流程（灰度开关）；回滚删校验分支即可 | 4 |
| S-8 强 Q-08 发版自检 | `publish-github.sh` 前置断言（版本四处一致 / CHANGELOG 有该版 / 两类产物齐 / 附件回读 size）；缺 CHANGELOG 改为 exit 3 | 首次可能挡住「补传旧版」流程（旧版本就无 CHANGELOG，需允许 `--allow-missing-notes` 显式豁免） | 脚本单文件 revert | 4 |
| S-9 改 Q-09 链接分支 | `release-notes.js:59` 默认改 `master` 或 origin/HEAD 推断；归档 `main` | 无（仅文案链接） | 单文件 revert | 4 |
| S-10 清 Q-11/Q-15 配置与杂物 | `package.json` 删 nsis/publish 占位；出库临时文件并补 `.gitignore` | 若有人依赖 `electron-builder --win` 默认出安装版会失败（正是期望） | 提交级 revert | 5 |
| S-11 修 Q-14 窗口脆弱点 | `regress.test.js` 两处固定窗口改结构化定位 | 改断言本身有「放松校验」的诱惑，须保持断言语义等价 | 单文件 revert | 5 |
| S-12 拆 Q-13 CHANGELOG | 抽 `changelog.json` + 发布脚本/回归改读 JSON | 涉渲染层与发布脚本双向改动，须先立契约（JSON schema）再改 | 保留 app.js 旧数组一段时间做双读，回滚只需切回读数组 | 6（长期） |

---

## 4. 待验证项（本环境无法执行，明确标注原因）

| 编号 | 待验证内容 | 无法验证的原因 | 建议验证方式 |
| --- | --- | --- | --- |
| V-1 | `npm run build:portable` / `build:green` 能否产出可启动产物 | 无 wine、无 `dist/`、`.ecache/` 缺失；`npm ci` 的 electron 二进制下载在本环境超时失败 | Windows 10/11 x64 上执行 `npm ci && npm run build`，解压绿色版并双击启动，检查 `data/runlog/latest.log` 出现「应用启动」 |
| V-2 | 绿色版 zip 实际体积（线上 112.3 MB）与 100MB 规格偏差来源 | 同上（不能本地打包） | 在 Windows 构建后 `dir dist`，并用 `7z l` 看 pdfjs/xlsx 裁剪是否生效 |
| V-3 | `npm test` 在 Node 20 / Node 18 上是否同样红（Q-01 是否 Node 22 专属） | 本机仅 Node v22.23.4，无 nvm/多版本 | 用 Node 20.18 x64 复跑 `npm test`，记录 send-gate 12 条结果 |
| V-4 | Node 18 下 `node --test "tests/**/*.test.js"` 是否因引号 glob 直接失败 | 同上 | 用 Node 18 跑一次 `npm test`，确认是否报「Could not find」类错误 |
| V-5 | 自更新端到端（检测→下载→校验→暂存→替换→重启） | 需 Windows + 真实 Release 资产 + 运行中的 app；`createUpdater` 无单测（Q-16） | 在 Windows 用上上一版安装，改 hosts/镜像指向测试仓库，走完整流程并检查 `updates/apply-*.log` |
| V-6 | `data/` 出库是否影响「示例数据/首次启动模板」 | 需产品判定 `data/` 的预期用途（模板 vs 纯运行期数据） | 产品确认后由主进程开发确认首次启动是否依赖仓库内 `data/` 内容 |
| V-7 | v3.4.4 的 CHANGELOG 条目（2026-10-26）与 v3.4.3 同日，是否本应发布却漏发 | 需发布记录/发版人确认；本地只有单提交历史（Q-20） | 由发布负责人核对本地 `dist/` 时间戳与 Release 记录 |
| V-8 | `diceReply:reload` 通道是否为死代码（Q-18） | 需主进程作者确认设计意图 | 代码走查 + Windows 实机点一次「骰娘回复模板重载」 |
| V-9 | 网络相关用例（`tests/dice-net/*` 会 `listen(0)` 起本地服务）在受限 CI 中是否稳定 | 本环境未逐条重复压测 | CI 首周观察失败率；必要时对本地端口用例加 3 次重试 |

---

## 5. 发版检查清单（现状评估）

| 检查项 | 现状 | 结论 |
| --- | --- | --- |
| `npm test` 通过 | 实测 566 pass / 11 cancelled / exit 1 | ❌ 不通过（Q-01） |
| `npm run verify` 通过 | 实测全绿（接线审计含 1B、零第三方、406 回归、30 条全指令） | ✅ 通过 |
| `node tools/regress.test.js` | 406 GREEN · 0 RED（0.62s） | ✅ 通过 |
| IPC 双向配对 | invoke 138 / handle 139 全配对；send 2 / on 2；on 9 / send 9；1 个未用 handle | ✅ 通过（含 1 项信息） |
| 版本号四处一致 | package / APP_VERSION / README / CHANGELOG 均 3.4.4 | ✅ 通过 |
| 版本号与线上对齐 | 线上最新 v3.4.3，代码 3.4.4 | ❌ 不通过（Q-02） |
| CHANGELOG 已更新（本版条目） | 有 3.4.4 条目并带日期 | ✅ 通过 |
| 打包产物可启动 | 本环境无法打包，仓库无启动冒烟记录 | ⚠️ 待验证（V-1） |
| 产物体积符合规格 | 线上 green.zip 112.3MB（>100MB 规格）；守卫仅看 exe | ❌ 不通过（Q-06） |
| 无 `data/` 污染 | 26 个 data 文件 + 3 个 .uploads 文件已入库 | ❌ 不通过（Q-03） |
| 无密钥入库 | 全仓 tracked 文件 grep（`sk-*`/`api_key`/`Bearer`/`ghp_*`/`password`）仅命中测试里的假口令；`data/settings.json` 未入库；发布脚本只从 `GH_TOKEN` 环境变量取令牌 | ✅ 通过（`data/qq/device.json` 属设备指纹，见 Q-03） |
| 无临时/构建物入库 | `out/`、`tmp-render/`、`pack-sim.tmp.js`、`.tmp-req-parse.js`、`.screenshots/` 均在库里 | ❌ 不通过（Q-05/Q-15） |
| 可回滚 | 单提交历史、无 tag、无 CI 记录 → 回滚只能整仓重置 | ⚠️ 不满足（Q-20） |
| CI 强制执行 | 无 `.github/` | ❌ 缺失（Q-04） |

---

## 6. 关键结论（供总报告引用）

1. **代码基线与版本号本体是干净的**：HEAD `a36f6eb`（= master），工作区无改动；package / APP_VERSION / README 徽章 / CHANGELOG 首条四处均为 `3.4.4`，`verify` 四项审计与 406 条回归全绿。
2. **但质量门禁当前不可用（P0）**：`npm test` 因 `src/main/send-gate.js:86` 的 `timer.unref()` 使 11 条用例被判 `cancelledByParent`，稳定复现、退出码 1，并因 `&&` 短路把 406 条回归一起跳过——「验收前必须 npm test 通过」这条硬约束目前**无法满足**。
3. **对外版本口径断裂（P1）**：代码/README 已是 3.4.4，但 GitHub 最新 Release 与 tag 仍是 v3.4.3（2026-10-26），3.4.4 未发布；README 徽章会把用户导向一个不存在的下载版本。
4. **发布卫生不合规（P1）**：`data/` 业务数据（26 个文件，含真实模组、`qq/device.json` 设备指纹、runlog）与 `.uploads/` 用户上传物已入库，`.gitignore` 未覆盖 `data/`、`out/`、`.uploads/`；同时 `out/` 被 `npm test` 顺手重写（测试有副作用）。未发现硬编码密钥。
5. **缺少强制执行与真实性校验（P1/P2）**：仓库无 CI；打包不可复现（`.ecache` 被忽略、electron 二进制需联网、无 wine、无产物启动冒烟）；自更新只校验 size/MZ/zip 结构而无签名或 sha256，且下载地址可被用户配置的镜像前缀改写；发布脚本对「缺 CHANGELOG / 附件不全 / latest 指向」只提示不阻断，正文链接默认分支 `main` 与仓库默认 `master` 错配。

---

## 7. 复盘卡（本次审计沉淀，交团队助理归档）

- **场景**：以「只读审计 + 运行只读门禁」方式验收 kp-workbench 质量域。
- **现象**：`npm test` 报 `fail 0` 却 `exit 1`，11 条用例为 `cancelled`，且 406 条回归未执行；日志里的「pass 566」极容易被误读为「全绿」。
- **根因**：`node:test` 在事件循环清空时会把未决 Promise 判为 `cancelledByParent`；`send-gate` 用 `unref()` 定时器唤醒队列，正是「事件循环清空但 Promise 未决」的构造。另：`npm test` 用 `&&` 串联，第一段失败即静默跳过回归段。
- **正确做法**：验收只认**退出码 + fail/cancelled 双零**，不看 `pass` 数；任何被 `&&` 串联的门禁，失败时必须回读后续命令是否执行过；涉及时序的模块用注入时钟/`idle()` 轮询，不用 `unref` 定时器承载「必须发生」的逻辑。
- **预防检查项**：①门禁结果记录「命令 + 退出码 + cancelled/skipped 计数」三件套；②看到 `pass` 与用例总数不等即判红；③`node --test` 用例里禁止用 `unref` 定时器解析被测 Promise；④任何「只读校验」命令先确认不会写受版本控制文件（本次即发现 `npm test` 会重写 `out/`）。
