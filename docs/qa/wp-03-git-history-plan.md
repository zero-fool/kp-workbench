# WP-03 · `data/` 与 `.uploads/` 入库问题的 Git 历史处理方案

- 文档性质：**方案设计（供决策）**，不包含任何已执行操作
- 编写角色：质量与发布保障
- 编写日期：2026-12-15
- 仓库基线：`master` = `a36f6eb`（本地与 `origin/master` 同点，工作树干净）
- 本次执行范围：**只读检查**。未做任何 commit / reset / filter-repo / push / tag 变更；未修改任何已存在文件；本文档是本任务唯一新增产物（未跟踪文件，实施前可删除或提交）

---

## 0. 结论摘要

1. **严重度确认为 P0，且比原判断更重的一点是：仓库是公开的（`private: false`）**，不是内网/私有仓库。已入库的 19.4 MB 真实模组 docx 自 `v3.3.0` 起就随着公开 tag 与 Release 一起对外可见。
2. 但"密钥泄露"这一项**经实测不成立**：`data/` 内 AI `apiKey`、OneBot `accessToken`、QQ `uin` 均为空；`data/qq/device.json` 是 QQ 直连协议的**设备指纹**（15 个字段，内网私有 IP），不含账号、密码、会话 token。因此**不需要轮换任何 Token/密码**，只需重建设备指纹（低风险动作）。
3. `data/` 的 26 个 JSON 经核实**不含真实模组正文**（`entities` 全为空，只有字段定义 `k/l/t`、设置与模板），真实内容泄露集中在两处 docx 与一个测试 html：`.uploads/*.docx`（19.4 MB 模组原件）、根目录 `日夜行人模组3.23-真实AI分幕验证报告.docx`（约 4.8 万字派生报告）、`关系网测试.html`（含模组词）。
4. **本轮本地 clone 是 shallow（depth=1）**，`git rev-parse --is-shallow-repository` = `true`，父提交 `5c6133b` 不在本地 —— 因此方案 B **无法在本工作区直接执行**，必须先做全量克隆。
5. 推荐：**方案 C（分层处置）**= 立即执行 C1（当前树移除 + `.gitignore` + 同步 wp/01、wp/02）+ C2（重建 device.json）+ C4（把"禁入清单"并入 `npm run verify`，交开发落地），把 C3（历史彻底清除）作为**需要用户单独授权的可选项**，附条件与窗口。

---

## 1. 只读核实结果

### 1.1 环境与远端事实（实测）

| 项目 | 实测值 | 命令 |
| --- | --- | --- |
| 远端 | `https://github.com/zero-fool/kp-workbench.git` | `git remote -v` |
| 可见性 | **public**（`"private":false`，"一个完全由ai制作的跑团工具！"） | GitHub API 仓库检索 |
| fork 数 | 1（fork 名称未能定位，可能为私有 fork 或已删除，**需人工确认**） | GitHub API |
| 远端分支 | **14** 个 head | `git ls-remote --heads origin \| wc -l` |
| 远端 tag | **39** 个 tag，仅指向 **14** 个不同 commit | GitHub API 标签列表 |
| Release | **10** 个（`v3.2.7` … `v3.4.3`），最新 `v3.4.3` | GitHub API |
| 本地 clone | **shallow，depth=1**，`.git/shallow` 存在，HEAD 父提交 `5c6133b` 缺失 | `git rev-parse --is-shallow-repository` |
| 本地分支 | `master`、`trae/agent-cb994b4bcf8d5766`，均在 `a36f6eb` | `git show-ref` |
| 工作树 | 干净（0 处修改） | `git status --porcelain \| wc -l` |
| 入库文件总数 | 338，合计 **29.4 MB** | `git ls-tree -r -l HEAD` |
| 版本 | `kp-workbench` 3.4.4 | `package.json` |

补充事实：

- 远端**没有** `.github/`（无 CI，无 workflow 缓存产物），本地**没有**自定义 git hooks → 历史改写不会触发自动化流水线连坐，但也没有现成的防复发门禁。
- 更新器写死仓库坐标：`src/main/updater/github.js` 的 `OWNER='zero-fool'`、`REPO='kp-workbench'`，走 `api.github.com/repos/.../releases/latest` 与 `github.com/.../releases/latest` 的 302 探测。**它只读 tag 名与附件名，不校验 commit SHA**。
- 打包不包含 `data/`：`package.json` 的 `build.files` 仅 `src/**`、`out/**`、`node_modules/**`、`package.json`；`tools/package-green.js` 不涉及 `data`。**发布产物（绿色版 zip / 便携版 exe）不含用户数据**，泄露面仅限 GitHub 仓库本体（网页浏览、clone、zip 下载、第三方镜像、GH Archive）。

### 1.2 入库清单与体积

`data/`：**26 个文件，223,250 B（218 KiB）**

| 分组 | 文件数 | 体积 | 说明 |
| --- | --- | --- | --- |
| `data/backups/*.json` | 4 | 92,414 B | 含 `kp-legacy-*`；快照式全量备份 |
| `data/kp-data.json.legacy` | 1 | 21,111 B | 旧单文件格式残留 |
| `data/kp-main/_meta.json` | 1 | 10,779 B | **含 `settings`（含 AI / diceNet / prompts / templates）** |
| `data/kp-main/{pcs,npcs,regions,logs,mobs,rules,lore,encounters}.json` | 8 | 各 2 B | 空壳 `[]` |
| `data/snapshots/*.json` | 7 | 95,489 B | 含设置快照 |
| `data/qq/device.json` | 1 | 596 B | **设备指纹（见 1.3）** |
| `data/runlog/{latest.json,latest.log,2026-10-27.log}` | 3 | 2,813 B | 运行日志，含本机路径 `/workspace/data`、node/electron 版本 |
| `data/last-session.json` | 1 | 32 B | 会话残留 |

`.uploads/`：**3 个文件，19,512,356 B（18.61 MiB）**

| 文件 | 体积 | 性质 |
| --- | --- | --- |
| `1c6c6a10-…_03.日夜行人模组3.23.docx` | **19,427,082 B** | **真实模组原件（正文）** |
| `a915778e-…_image.png` | 58,881 B | 模组配图/截图 |
| `e7c21fc0-…_image.png` | 26,393 B | 模组配图/截图 |

`.uploads/` 是工作区上传目录（附件只读区），本质是"用户资产"，不属于产品代码。

### 1.3 敏感类型判定（不含任何明文）

按类型归并，均只描述类型与位置：

| 类型 | 位置 | 判定 | 依据（不含值） |
| --- | --- | --- | --- |
| 真实模组正文（自有/第三方版权内容） | `.uploads/…日夜行人模组3.23.docx` | **高**（内容泄露 + 版权风险） | 19.4 MB docx；公开仓库自 `v3.3.0` 起可见 |
| 模组派生文档 | 根 `日夜行人模组3.23-真实AI分幕验证报告.docx`（102,139 B） | **中高** | 解压得正文约 48,073 字符，模组名出现 2 次，含大量角色代号 |
| 模组派生测试页 | 根 `关系网测试.html`（33,183 B） | 中 | 4,188 个汉字，"模组"出现 5 次，内嵌 1 张 data URI 图 |
| QQ 直连设备指纹 | `data/qq/device.json` | **中**（身份指纹，非账号凭据） | 15 字段：`product/device/board/brand/model/wifi_ssid/bootloader/display/boot_id/proc_version/mac_address/ip_address/android_id/incremental`；`ip_address` 为 **RFC1918 内网地址**；**无 `uin`、无密码、无 token** |
| AI 服务凭据 | `data/kp-main/_meta.json` → `settings.ai.apiKey` | **无泄露** | 字段存在但**长度为 0**（未填） |
| OneBot 凭据 | `settings.diceNet.onebot11.accessToken` | **无泄露** | 长度 0；仅 `host/port/mode/url` 有值，`url` 主机为内网/环回 |
| QQ 账号 | `settings.diceNet.qqdirect.uin` | **无泄露** | 长度 0 |
| 可复用密钥模式（云 AK、GitHub PAT、私钥块、Slack token、Bearer） | 全树 | **未命中** | 对 `HEAD` 全树做模式扫描，命中文件数均为 0 |
| npm registry 凭据 | `.npmrc`（187 B） | 无 | 仅 `registry` / `electron_mirror` / `electron_builder_binaries_mirror` 三项镜像地址，无 `_authToken` |

> 结论修正：原审计"P0 敏感物泄露面"中**"凭据泄露"部分不成立**，"真实内容泄露 + 公开仓库"部分成立且优先级确实最高。

### 1.4 暴露面矩阵（哪些 ref 携带什么）

| Ref | `data/` | `data/qq/device.json` | `.uploads/` |
| --- | --- | --- | --- |
| `master`（a36f6eb） | 26 文件全量 | **有** | 3 文件全量 |
| `trae/agent-0fc823af843f09c9`、`trae/agent-7f7e16c2daeefe16`、`trae/agent-d511c48bc7f7b09c`（同一 commit a36f6eb） | 全量 | **有** | 全量 |
| `wp/01-test-red`（165b48d） | 全量 | **有** | 全量 |
| `wp/02-datastore-safety`（1426ded） | 全量 | **有** | 全量 |
| `main`（815cb28） | 部分（backups / kp-data.json.legacy / kp-main / snapshots） | 无 | 无 |
| `tag v3.4.3`（274d6f3，当前最新 Release） | 部分 | 无 | 全量（含 19.4 MB docx） |
| `tag v3.3.0`（d3b2feb） | 有 | 无 | 2 文件（docx + 1 png） |
| `tag v3.2.0`（3580e0a） | 有 | 无 | 无 |
| `tag ≤ v3.1.6` | **无** | 无 | 无 |
| `feature/dice-core-M1`、其余 6 个 `trae/agent-*` | **未逐个核实**（待补） | 未核实 | 未核实 |

关键推论：**`data/` 最早出现在 `v3.2.0`，`.uploads/` 最早出现在 `v3.3.0`，`data/qq/device.json` 只存在于 `master` 与工作分支（未进入任何已发布 tag）**。这决定了"要不要改历史"的真实代价：改 history 要动的是 14 个不同 commit 目标上的 39 个 tag，其中只有 `v3.2.0` 及之后的 15 个 tag 与本次泄露有关。

### 1.5 `.gitignore` 缺口

现有 `.gitignore` 仅 68 字节：`node_modules/`、`dist/`、`resources/dice-next/`、`tools/wine/`、`.ecache/`、`*.zip`。

未覆盖且当前**已被跟踪**的目录：

| 缺口 | 现状 | 建议 |
| --- | --- | --- |
| `data/` | 26 文件已入库（开发态数据目录，`src/main/main.js:22` 默认指向仓库 `data/`） | 必须忽略 |
| `.uploads/` | 3 文件已入库（工作区上传附件） | 必须忽略 |
| 根目录 `*.docx` 派生报告 | 已入库 | 需逐个决策，或加白名单式门禁 |
| `关系网测试.html` / `tmp-render/` / `.tmp-req-parse.js` / `pack-sim.tmp.js` | 已入库（临时产物） | 建议忽略 |
| `.screenshots/`（含 `.tmp/` 29 张 png） | 已入库 | 建议忽略（仓库体积噪音） |
| `out/` | 8 文件已入库（构建产物） | 可选：移出跟踪（与 WP-03 无强关联，单独评估） |

> 注：`data/` 从版本库移除后，应用启动会自行重建（`src/main/store.js` 第 49-52、112、295、395、414 行均为 `fs.mkdirSync(..., {recursive:true})`），**不会**因缺目录崩溃；`npm test` 也不依赖 `data/`（仅 `tests/updater.test.js` 出现一处字符串，为临时夹具路径）。

---

## 2. 可选方案

### 方案 A｜仅从当前树移除 + 补 `.gitignore` + 轮换凭据（保留历史）

**做法**：把 `data/`、`.uploads/` 从索引移除（本地文件保留），补 `.gitignore`，一次提交推到 `master`，并在 `wp/01`、`wp/02` 各自落一次同样提交。

**关键命令（仅记录，未执行）**

```bash
# 1) 停止跟踪，保留本地文件
git rm -r --cached data .uploads

# 2) 补 .gitignore（追加，勿覆盖现有 6 行）
cat >> .gitignore <<'EOF'

# 运行期用户数据与工作区上传物，禁止入库
data/
.uploads/
.screenshots/
tmp-render/
*.tmp.js
EOF

# 3) 提交并推送当前分支
git add .gitignore
git commit -m "chore(repo): 停止跟踪 data/ 与 .uploads/ 并补齐 .gitignore"
git push origin master

# 4) 工作分支各自同步（避免 rebase 冲突，用独立提交更稳）
git fetch origin
git switch wp/01-test-red && git rm -r --cached data .uploads \
  && git checkout master -- .gitignore \
  && git commit -m "chore(repo): 同步停止跟踪 data/ 与 .uploads/" && git push origin wp/01-test-red
# wp/02-datastore-safety 同理

# 5) 验收
git ls-files data .uploads | wc -l   # 期望 0
ls data/kp-main/_meta.json .uploads/  # 本地文件仍在（期望存在）
```

| 维度 | 评估 |
| --- | --- |
| 影响范围 | 仅新增 1 个提交；`master` 前进一格，历史不变；`wp/01`、`wp/02` 各新增 1 个提交 |
| 是否影响 tag / Release | **不影响**（tag 仍指向旧 commit，Release 与 updater 完全不受影响） |
| 是否影响协作者 | 中等：本地已有 clone 的协作者 `git pull` 即可；**新 clone 拿不到 `data/`**，首次启动由应用重建（需提前告知，避免有人误以为"数据丢了"） |
| 协作成本 | 低：半天内可完成，无需维护窗口 |
| 残留风险 | **高残留**：公开仓库的历史仍完整保留 19.4 MB docx，任何人可用 `git log --all -- data` / 访问 `v3.3.0` tag 下载；第三方镜像与 GH Archive 早已复制 |
| 回滚 | 容易：`git revert <commit>`，历史未被改写，`git rm --cached` 反向 `git add` 即可恢复跟踪 |
| 适用判定 | 只应作为**止血第一步**，不能作为终局 |

---

### 方案 B｜连同历史彻底清除（`git filter-repo` / BFG + force-push）

**前置条件（当前不满足）**：本工作区 clone 是 shallow，且缺父提交 `5c6133b`，无法改写。必须先做**全量克隆**，且必须获得 `master` 与全部 tag 的强推授权。

**关键命令（仅记录，未执行）**

```bash
# 0) 备份 + 全量镜像（当前 shallow，不能原地改写）
git bundle create ../kp-before-rewrite.bundle --all
git clone --no-local https://github.com/zero-fool/kp-workbench.git kp-mirror
cd kp-mirror && git fetch --unshallow --tags

# 1) 在干净副本上重写
cd .. && git clone --no-local kp-mirror kp-rewrite && cd kp-rewrite
git filter-repo --invert-paths \
  --path data/ \
  --path .uploads/ \
  --path '日夜行人模组3.23-真实AI分幕验证报告.docx' \
  --path '关系网测试.html'

# 2) 重写后自检：commit 数、tag 是否全部映射、目标路径是否归零
git rev-list --count HEAD
git for-each-ref --format='%(refname)' refs/tags | wc -l     # 期望仍为 39
git log --all --oneline -- data .uploads | wc -l             # 期望 0

# 3) 维护窗口内强推（逐 ref，先 master 后其余分支与 tag）
git push --force-with-lease origin master
git push --force --tags origin
for b in $(git for-each-ref --format='%(refname:short)' refs/heads); do
  [ "$b" = master ] || git push --force-with-lease origin "$b"
done

# 4) 校验 Release 仍挂在 tag 上（tag 被删重建会导致 release 变 untagged）
gh release list --limit 10
gh release view v3.4.3 --json tagName,targetCommitish

# BFG 等价路线（若偏好 BFG）
# java -jar bfg.jar --delete-folders data --delete-folders .uploads kp-mirror.git
# git reflog expire --expire=now --all && git gc --prune=now --aggressive
```

| 维度 | 评估 |
| --- | --- |
| 影响范围 | **全域**：14 个远端分支 + 39 个 tag（14 个不同目标 commit）全部 SHA 改变；10 个 Release 的 tag 关联需要逐一校正；所有 `a36f6eb` 这类 SHA 引用（文档、审计记录、对话、PR 描述）全部失效 |
| 协作成本 | **高**：所有协作者必须 re-clone（或 reset --hard 到新基线）；`wp/01`、`wp/02` 必须 `rebase --onto` 或 cherry-pick 到新基线后再强推；需要一个明确的维护窗口与"停止推送"公告 |
| 风险 1（update 链） | 中高：`src/main/updater/github.js` 走 `releases/latest` 与 `/releases/tag/vX.Y.Z` 的 302 探测。tag 若被删除后重建，GitHub Release 与 tag 会短暂解绑，`releases/latest` 可能 404，已装用户的"检查更新"直接失败 |
| 风险 2（"彻底"是伪命题） | 高：**存在 1 个 fork**，fork 网络会保留旧历史（上游重写后 fork 变 detached，内容不消失）；GitHub 旧对象在服务端 GC 前仍可凭 SHA 直接访问；GH Archive 与第三方镜像不可撤回。要真正清除需另开工单请 GitHub Support 清缓存，且仍无法覆盖镜像 |
| 风险 3（不可逆） | 高：改写后若发现漏改路径（例如某个 `trae/agent-*` 分支上的 docx），需再跑一轮全量重写 |
| 回滚 | 困难但有路径：靠第 0 步的 bundle。回滚示例：<br>`git fetch ../kp-before-rewrite.bundle 'refs/*:refs/restore/*'`<br>`git push --force origin refs/restore/heads/master:refs/heads/master`<br>`git push --force origin 'refs/restore/tags/*:refs/tags/*'`<br>**一旦 GitHub 侧对象被 GC，回滚即失败** |
| 适用判定 | 仅当"泄露物价值 > 改写成本"时采用。本例泄露物是**自有模组 + 无账号凭据**，收益主要是"体面与合规"，不是"止损真实凭据" |

---

### 方案 C｜分层处置（推荐）

把"止血"与"清除历史"解耦，分四步，其中只有 C3 需要额外授权：

**C1｜止血（当天，低风险）**
按方案 A 执行到 `master` 与 `wp/01`、`wp/02`；同时按 C1-b 处置根目录两份派生物。
C1-b：`日夜行人模组3.23-真实AI分幕验证报告.docx`、`关系网测试.html` 二选一 —— 移出版本库（同时补 `.gitignore`）或保留并明确"可公开"。
验收：`git ls-files data .uploads | wc -l` = 0；`master` 最新树不含这两处。

**C2｜凭据与资产处置（当天，低风险）**
- 删除 `data/qq/device.json` 并让应用重新生成设备指纹（见第 3 节：**无需轮换任何 Token/密码**，因为文件内无账号凭据）。
- 复核结论记录在案：`settings.ai.apiKey`、`onebot11.accessToken`、`qqdirect.uin` 均为空，**无凭据轮换项**。
- 若确曾在其他场合使用过这些设备的 QQ 账号，可按常规习惯修改一次 QQ 密码（可选、非必须）。

**C3｜历史清除（择机，需授权）**
范围**只覆盖与泄露相关的 ref**，而不是"全部历史"：
- 目标 tag：`v3.2.0` 及之后的 15 个（`v3.2.0`/`v3.2.2`-`v3.2.7`/`v3.3.0`-`v3.4.3` 区间），更早的 `v2.2.1`–`v3.1.6` **无 data/、无 .uploads，不需动**。
- 目标分支：`master`、`wp/01`、`wp/02`、`main`、同一 commit 上的 3 个 `trae/agent-*`，以及待核实的其余 agent 分支。
- 前置：全量 clone（`--unshallow`）、`git bundle` 备份、维护窗口、强推授权、tag 全量映射校验、Release 校正脚本（`gh release edit`）。
- 若排不上窗口：**明确书面风险接受**"历史留存 + 依赖 C1/C4 防复发"，并在 CHANGELOG/内部文档标注该决定。

**C4｜防复发（与 C3 并行，交开发落地）**
在 `npm run verify` 中新增仓库卫生断言（建议 `tools/repo-hygiene.js`，与 `tools/scan-thirdparty.js` 同风格，非本次改动）：
- `git ls-files data`、`git ls-files .uploads` 必须为空；
- 全树禁止 `*.docx`（`docs/` 白名单除外）；
- `.gitignore` 必须包含 `data/`、`.uploads/`；
- 命中即退出码 1。
同时把"开工前核对禁入清单"写进《团队规范》第十一节预防检查清单。

| 维度 | 评估 |
| --- | --- |
| 影响范围 | C1/C2 仅 1-2 个普通提交，无强推；C3 影响同方案 B，但**范围收窄到 15 个 tag + 相关分支** |
| 协作成本 | C1/C2 低（半天）；C3 中高（一次窗口） |
| 风险 | C1/C2 低（可 revert）；C3 中高（同 B，但可控） |
| 回滚 | C1/C2：`git revert`；C3：bundle 回灌（同 B） |
| 优势 | 先切断"最新可见面"且不阻塞发版；历史清除从"必须一次成功"变成"可选、可排期、可只做相关 ref" |

---

## 3. `qq/device.json` 轮换判定 + 发版与 patch 链影响

### 3.1 `data/qq/device.json` 是否需要轮换

**结论：不需要"轮换凭据"，需要"重建设备指纹"（低风险、低成本、建议做）。**

理由（均为实测）：
- 文件只含 15 个**设备指纹字段**（机型/主板/品牌/显示/`android_id`/`boot_id`/`proc_version`/`mac_address`/`ip_address`/`wifi_ssid` 等），**不含 `uin`、不含密码、不含 `password_md5`、不含任何 token**。
- `ip_address` 为 RFC1918 **内网地址**，不是公网可定位 IP。
- 因此它不能直接用于登录或冒充会话；风险主要是"设备身份可被复用"，理论上会被用于协议侧风控对抗/碰撞，属**中危**而非高危。
- 动作建议：删除 `data/qq/device.json`，由应用重新生成；顺带确认 `settings.diceNet.qqdirect.uin` 与 `onebot11.accessToken` 保持为空（当前即为空）。
- 明确写入结论：**无 GitHub PAT / AI Key / OneBot Token 需要轮换**（`.npmrc`、全树模式扫描、`data/` 设置项三处均已核实）。

### 3.2 发版影响

| 环节 | 方案 A / C1 | 方案 B / C3 |
| --- | --- | --- |
| 打包产物内容 | **无影响**：`build.files` 不含 `data/`、`.uploads/` | 无影响 |
| `tools/publish-github.sh` | 无影响（按版本号建 Release、传附件；不读 `data/`） | 无影响 |
| Release 与 tag 关联 | 无影响 | **有影响**：tag 被删除/重建会让 Release 变 untagged，须用 `gh release edit <tag> --target <new-sha>` 校正；窗口内 `releases/latest` 可能短暂 404 |
| 客户端 `updater` | 无影响（只读 tag 名与附件名，不校验 SHA） | 中风险：若 tag 名保留且仅移动指向，兼容；若删 tag 或改 tag 名，则已装用户"检查更新"失败 |
| 版本号四处一致校验 | 无影响 | 无影响，但重写后需重跑 `npm run verify` 与 build-config 校验，确认基线 commit 变更未带入其他改动 |

### 3.3 后续 patch 链（`wp/01`、`wp/02`）影响

- 现状：`wp/01-test-red`（`165b48d`）与 `wp/02-datastore-safety`（`1426ded`）**都携带完整 `data/` 与 `.uploads/`**，且 `.gitignore` 与 master 完全相同（同样 6 行，同样未覆盖 `data/`、`.uploads/`）。两条分支都没有改动 `data/` 内文件内容，只是"继承了同一批 blob"。
- **方案 A / C1**：建议不 rebase，而是在每条分支各打一个独立提交（`git rm -r --cached data .uploads` + 同步 `.gitignore`）。理由：rebase 会把 master 的删除提交带进分支，虽然 git 能自动合并没有内容冲突的删除，但一旦分支后续又新增了 `data/` 下的文件，容易出现"删了又回来"的反复；独立提交语义更清晰、可单独 revert。
- **方案 B / C3**：`a36f6eb` 会被重写，`wp/01`、`wp/02` 的基底提交不复存在 → 必须 `git rebase --onto <新master> a36f6eb <branchname>` 或 cherry-pick 到新基线，并各自强推。分支上的 PR 评审记录、评论锚点、外部引用的 SHA 全部失效，**这是 patch 链最主要的一次性成本**。
- 无论哪种方案，两条 patch 分支合入前都应重跑 `npm test`、`npm run verify`、`node tools/regress.test.js` 与 build-config 版本号四处一致性检查。

---

## 4. 推荐方案与决策点

### 4.1 推荐

**推荐方案 C**，执行顺序：

1. **C1（立即）**：`master` 停止跟踪 `data/`、`.uploads/`，补 `.gitignore`；`wp/01`、`wp/02` 各打独立提交；根目录两份模组派生物一并处置。→ 切断"最新树可见面"，零强推、零发版风险。
2. **C2（立即）**：删除 `data/qq/device.json` 让应用重建；记录"无凭据轮换项"。
3. **C4（并行，交开发）**：`npm run verify` 增加仓库卫生断言，作为防复发门禁；《团队规范》补检查项。
4. **C3（择机，需授权）**：仅对 `v3.2.0` 及之后的 15 个 tag + 5 条相关分支做 `filter-repo`，维护窗口内强推，bundle 备份、tag 全量映射、Release 校正。若排不上窗口，则书面接受"历史留存"。

不推荐直接上 B 的原因：本例**没有可被冒用的账号凭据**，主要泄露物是自有模组正文；而 B 要重写 14 个 head + 39 个 tag、动 10 个 Release 关联，且因公开仓库 + 1 个 fork + GH Archive，**"彻底"客观上做不到**，性价比不成立。

### 4.2 需要用户拍板的决策点

| # | 决策点 | 选项 | 我的建议 | 影响面 |
| --- | --- | --- | --- | --- |
| D1 | 泄露的模组归属：自有还是第三方版权模组？ | 自有 / 第三方 / 混合 | 需你确认 | 决定 C3 是否必须做（第三方版权模组被公开，清除历史的意义显著上升） |
| D2 | 是否接受"历史留存"（选 C 的 C1，暂不做 C3） | 接受 / 不接受则需排窗口 | 先 C1，再评估 | 决定是否需要 force-push 维护窗口 |
| D3 | 仓库是否**临时转 private** 止血 | 转 private / 保持 public | 不建议（会直接中断 `updater` 的匿名访问与 Release 下载，影响全部已装用户） | 一旦执行，更新链全断，恢复需再公开发布 |
| D4 | 是否一并处置根目录 `日夜行人模组3.23-真实AI分幕验证报告.docx` 与 `关系网测试.html` | 移出 / 保留 | 移出（内容派生自模组） | 与 C1 同批提交即可 |
| D5 | `data/qq/device.json` 是否重建 | 重建 / 忽略 | 重建（成本低） | 无需轮换 Token |
| D6 | 是否在 `npm run verify` 加仓库卫生门禁 | 加 / 不加 | 加（交开发落地） | 会改变 verify 输出，需开发配合；可防第二次同类事故 |
| D7 | `wp/01`、`wp/02` 处置方式 | 各打独立提交 / rebase onto 新基线 | 独立提交 | 仅方案 B 才必须 rebase |
| D8 | C3 的执行授权与窗口（谁可强推 `master` 与 tag、是否允许删 tag） | 授权 / 不授权 | 若 D1=第三方，则授权 | 高风险动作，须单一负责人执行 |
| D9 | 是否需要向 GitHub Support 申请清缓存、是否联系 fork 持有者 | 需要 / 不需要 | 若 D1=第三方则建议提工单 | 只能降低、不能消除镜像留存 |

---

## 5. 复核命令清单（任何人可复跑，全部只读）

```bash
# 入库清单与体积
git -c core.quotepath=false ls-tree -r -l HEAD -- data .uploads
git ls-files data | wc -l                          # 26
git ls-files .uploads | wc -l                      # 3

# 数据内容性质（entities 应为空、apiKey/accessToken/uin 应为空）
node -e "const d=require('./data/kp-main/_meta.json');console.log(Object.fromEntries(Object.entries(d.fields).map(([k,v])=>[k,v.length])), d.settings.ai.apiKey.length, d.settings.diceNet.onebot11.accessToken.length)"

# clone 形态（决定能否直接 filter-repo）
git rev-parse --is-shallow-repository               # true（当前）
cat .git/shallow

# 远端规模
git ls-remote --heads origin | wc -l                # 14
git ls-remote --tags origin | wc -l                 # 39

# 密钥模式扫描（命中 0 即无硬编码凭据）
git grep -I -l -E 'ghp_|gho_|sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY' HEAD -- .

# 打包是否包含 data/（应为否）
node -e "console.log(require('./package.json').build.files)"
```

---

## 6. 未执行项与能力边界（如实标注）

- 本工作区为 **Linux**：**未执行** Windows 打包相关的"产物可启动"验证；本文档不对此下任何结论。
- 本次**未执行**任何 git 写操作（无 commit / reset / filter-repo / push / tag 操作），也**未修改**任何已存在文件。文中所有命令均为建议，未经运行。
- **未逐个核实**的分支：`feature/dice-core-M1` 与 6 个 `trae/agent-*` 分支的 `data/`、`.uploads/` 携带情况；fork 的具体仓库名亦未定位。这两项建议在 C1 执行前补齐，以免遗漏 ref。
- 历史最早引入点由 tag 树比对推断（`v3.2.0` 起有 `data/`、`v3.3.0` 起有 `.uploads/`）；**精确的引入 commit** 需全量 clone 后用 `git log --diff-filter=A -- data/` 确认，当前 shallow clone 无法给出。
- 本文档为**方案设计产物**，不含实施动作；C4 的门禁脚本属于代码改动，应由主进程/工具负责人落地，质量角色只提供验收标准。

---

### 附：本次核实暴露出的次要问题（不属 WP-03，建议另立条目）

| 级别 | 问题 | 证据 |
| --- | --- | --- |
| P2 | 临时产物入库：`.screenshots/.tmp/`（29 张 png）、`tmp-render/toggle.html`、`.tmp-req-parse.js`、`pack-sim.tmp.js` | `git ls-files` 命中 |
| P2 | 构建产物入库：`out/`（8 文件） | `git ls-files out` |
| P3 | `data/runlog/latest.log` 含开发机绝对路径 `/workspace/data` 与运行时版本信息 | `head data/runlog/latest.log` |
