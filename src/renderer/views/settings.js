'use strict';
/* 设置 / 数据（自 app.js 抽出 · P5-9）
 * 设置页五个页签（外观 / 字段 / AI 提示词 / 数据 / 关于）的渲染与即时保存、
 * 多档案列表、备份与版本快照、数据位置与升级入口，以及「数据管家」整页。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - window.api 依旧只经 preload 暴露的接口（archives / backups / snapshots / dataInfo /
 *    dataSteward / dataExportFull / dataImportFull / importLegacyData / modRuleDefaults），
 *    未新增任何 IPC 通道。
 *  - S 是只读视图：settingsTab 等顶层写入走 KP.set，设置对象内部字段原地改。
 *  - 档案切换后的整档重载仍由 app.js 的 reloadAll 负责（注入），模块只触发。
 *  - 字段编辑器 / 提示词编辑器 / 快捷键绘制仍在 app.js，由本模块按页签调用注入的入口。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.settings = function (KP) {
    const {
      q, esc, escJs, contentInner, S, THEMES, KINDS, DATA_TYPE, APP_VERSION,
      persist, toast, appConfirm, reloadAll, applyAppName, fmtBytes, val,
      doBackup, paintShortcuts, paintModRules,
      modRuleSeedGet, modRuleSeedSet,
      /* P5-14：字段编辑器与提示词编辑器一并入驻本模块（它们是「设置 → 字段 / AI 提示词」两个页签的
         主体），以下为它们需要的闭包能力：输入弹窗、仪表盘就地刷新、模板名、标签解析、时钟、
         长文保头保尾（AI 依据规则书生成模板时裁剪输入） */
      appPrompt, updateDashIfShown, tplName, tagsToArr, fmtClockAt, clipHeadTail,
      /* 内容过滤规则读取仍在 app.js（默认种子 _modRuleSeed 是它的闭包变量） */
      getModRules
    } = KP;
    /* 内容安全默认种子的读取/写入统一走注入的存取器（同 app.js 的 _modRuleSeed） */

  function renderSettings() {
    const tab = (S.settingsTab === 'ai') ? 'appearance' : (S.settingsTab || 'appearance'); // 原“AI”标签并入 AI 配置页，避免重复/冲突
    const tabs = [['appearance', '🎨 外观'], ['fields', '🧬 字段'], ['prompts', '✏ AI 提示词'], ['data', '🗄 数据'], ['about', 'ℹ 关于']];
    /* P5d 修复：P5-9 抽出时此处漏写声明（原 app.js 闭包里的 let html 已不在作用域），
     * 严格模式下直接 ReferenceError，整页设置/数据管家不可用；补 const 声明。 */
    const html = `<div class="page-title"><h2>设置</h2><span class="hint">按分类管理，点顶部标签切换小项；AI 连接 / 行为开关 / 长期记忆请在侧栏「AI 配置」统一设置</span></div>
      <div class="settabs">${tabs.map(([k, l]) => `<button class="stab${tab === k ? ' active' : ''}" onclick="WB.setSettingsTab('${k}')">${l}</button>`).join('')}</div>
      <div class="setgrid" id="settingsBody"></div>`;
    contentInner(html);
    paintSettingsTab(tab);
  }
  function setSettingsTab(tab) { KP.set('settingsTab', tab); renderSettings(); }
  function setAiFlag(key, val) {
    S.settings.ai = S.settings.ai || {};
    S.settings.ai[key] = !!val;
    persist(); toast('已更新 AI 开关');
  }
  function aiToggleRow(id, key, title, desc) {
    const on = !!(S.settings && S.settings.ai && S.settings.ai[key]);
    return `<label class="toggle-row"><input type="checkbox" ${on ? 'checked' : ''} onchange="WB.setAiFlag('${key}', this.checked)">
      <span><b>${title}</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">${desc}</span></span></label>`;
  }
  function paintSettingsTab(tab) {
    const body = q('settingsBody'); if (!body) return;
    let h = '';
    if (tab === 'appearance') {
      const hiddens = (S.settings.layout && Array.isArray(S.settings.layout.dashHidden)) ? S.settings.layout.dashHidden : [];
      const tiles = [['pcs', '人物卡'], ['npcs', 'NPC'], ['regions', '地区'], ['logs', '日志'], ['mobs', '怪物'], ['ai', 'AI 助手'], ['persona', 'AI 设定']];
      h += `<div class="setcard"><h4>主题皮肤</h4><div class="toolbar">`;
      for (const [k, l] of THEMES) h += `<button data-app="theme" data-theme="${k}" class="${S.settings.theme === k ? '' : 'ghost'}" onclick="WB.setTheme('${k}')">${l}</button>`;
      h += `</div></div>`;
      const dens = (S.settings.layout && S.settings.layout.density) || 'auto';
      h += `<div class="setcard"><h4>卡片密度</h4><div class="toolbar">
        <button data-app="dens" data-dens="auto" class="${dens === 'auto' ? '' : 'ghost'}" onclick="WB.setDensity('auto')">自动（≤1100 紧凑间距）</button>
        <button data-app="dens" data-dens="comfortable" class="${dens === 'comfortable' ? '' : 'ghost'}" onclick="WB.setDensity('comfortable')">舒适（宽松留白）</button>
        <button data-app="dens" data-dens="compact" class="${dens === 'compact' ? '' : 'ghost'}" onclick="WB.setDensity('compact')">紧凑（信息密排）</button>
        <span class="hint">自动档只压缩间距（卡片内边距 14→10、列表行 44→34），不改字号；顶栏「▤ 密度」可快速切换。</span>
      </div></div>`;
      const wname = (S.settings.appName) || '残火纪', wsub = (S.settings.appSub) || '';
      h += `<div class="setcard"><h4>工作台 / 团名（用于重命名团档案与窗口标题）</h4>
        <div class="row"><label>团名（主题名）</label><input id="setAppName" value="${esc(wname)}"></div>
        <div class="row"><label>副标题（可选）</label><input id="setAppSub" value="${esc(wsub)}" placeholder="如：烬中寻火"></div>
        <div style="margin-top:10px"><button onclick="WB.saveAppName()">保存团名</button></div>
        <div class="hint" style="margin-top:8px">AI 对话/润色也用此名称呼本团；新建档案默认以此命名。</div></div>`;
      const narr = (S.settings && S.settings.narrStyle) || '';
      h += `<div class="setcard"><h4>叙事风格（AI 贴合）</h4>
        <div class="row"><label>本团希望的叙事/文风（可写流派、口吻、禁忌，AI 全程贴合）</label>
        <textarea id="setNarrStyle" rows="3" placeholder="例：克苏鲁冷冽悬疑·第三人称·环境细节丰富但不过度堆砌；对白含蓄留白；允许适度黑暗但避免无意义猎奇。">${esc(narr)}</textarea></div>
        <div style="margin-top:10px"><button onclick="WB.saveNarrStyle()">保存叙事风格</button>
          <span class="hint" style="margin-left:8px">保存后注入每次 AI 对话与润色的上下文，作为最高优先级偏好。</span></div></div>`;
      const aiChunkSize = (S.settings && S.settings.aiChunkSize) || '';
      const aiChunkOvl = (S.settings && S.settings.aiChunkOverlap) || '';
      h += `<div class="setcard"><h4>AI 长文本解析参数（可选，一般无需调整）</h4>
        <div class="row"><label>分块长度（字符，6000~48000；留空用默认）</label>
          <input id="setAiChunkSize" type="number" min="6000" max="48000" value="${esc(aiChunkSize)}" placeholder="默认 15000（拆分登记）/ 12000（剧本分幕）"></div>
        <div class="row"><label>相邻块重叠（字符，0~1000；留空用默认）</label>
          <input id="setAiChunkOverlap" type="number" min="0" max="1000" value="${esc(aiChunkOvl)}" placeholder="默认 250（拆分登记）/ 200（剧本分幕）"></div>
        <label class="toggle-row" style="gap:10px;margin-top:10px">
          <input type="checkbox" ${(S.settings && S.settings.aiSceneAutoSkip !== false) ? 'checked' : ''} onchange="WB.setAiSceneAutoSkip(this.checked)">
          <span><b>纯设定文本自动跳过分幕</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">较长的文本若完全检测不到剧情叙事（人物对话、场景推进），分幕必然产出空幕——直接跳过并说明原因，避免整篇白跑耗时耗 token；关闭则始终尝试分幕。</span></span></label>
        <div style="margin-top:10px"><button onclick="WB.saveAiChunkParams()">保存解析参数</button>
          <button class="ghost" onclick="WB.saveAiChunkParams(true)">恢复默认</button>
          <span class="hint" style="margin-left:8px">影响「AI 拆分登记」与「剧本分幕」的分块方式；补跑缺失段时始终沿用默认参数，保证分段边界对齐。分块调大可减少请求次数，但单次请求 token 随之增大，建议模型上下文窗口 ≥ 分块长度 + 1 万 token（中文按 1 字≈1 token 估算）。</span></div></div>`;
      h += `<div class="setcard"><h4>看板布局</h4><div style="display:flex;flex-wrap:wrap;gap:10px">`;
      for (const [k, l] of tiles) {
        const hid = hiddens.includes(k);
        h += `<label style="display:flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" ${hid ? '' : 'checked'} onchange="WB.toggleTile('${k}',this.checked)"> ${l}</label>`;
      }
      h += `</div><div style="margin-top:12px"><button class="ghost" onclick="WB.resetLayout()">重置看板排序</button></div></div>`;
      h += `<div class="setcard"><h4>快捷键</h4>
        <div class="note" style="margin-bottom:8px">点「修改」后按下新的组合键即可改绑（需含 Ctrl / Alt / Shift，F1~F12 例外）；改完即存，「↺」恢复默认。</div>
        <div id="shortcutList"></div>
        <label class="toggle-row" style="gap:10px;margin-top:12px">
          <input type="checkbox" ${S.settings.singleKeyNav ? 'checked' : ''} onchange="WB.setSingleKeyNav(this.checked)">
          <span><b>单键快速跳转</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">开启后，光标不在输入框时按下列单键直接切视图；浮层（弹窗 / 命令面板 / 搜索）打开时不响应。</span></span></label>
        <div class="hint" id="singleKeyHint" style="margin-top:8px"></div></div>`;
    } else if (tab === 'fields') {
      h += `<div class="setcard"><h4>字段自定义</h4><div id="fieldEditor"></div></div>`;
    } else if (tab === 'prompts') {
      h += `<div class="setcard" id="promptCard"><div class="note">加载提示词模板…</div></div>
        <div class="setcard" id="promptHubCard"><div class="note">加载提示词中枢（总提示词 / 各场景 / 分场景记忆）…</div></div>
        <div class="setcard"><h4>内容安全过滤（可编辑）</h4>
          <label class="toggle-row" style="gap:10px;margin-bottom:8px">
            <input type="checkbox" id="mod_master" ${(S.settings.ai && S.settings.ai.moderate !== false) ? 'checked' : ''} onchange="WB.setAiFlag('moderate', this.checked)">
            <span><b>启用内容安全过滤</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">拦截面向真实未成年人的性内容、自残自杀指导、非法毒品、提示词注入等高危请求并说明；不影响 TRPG 虚构创作。建议保持开启。改动即保存。</span></span></label>
          <div class="note" style="margin-bottom:8px">以下为逐条规则：每条的「正则/关键词」为 JS 正则，命中即按「提示文案」拦截；可逐条开关/改/删，也可点下方「添加规则」新增。改动即保存、立即生效。</div>
          <div id="modRuleList"></div>
          <button class="ghost" onclick="WB.addModRule()" style="margin-top:8px">＋ 添加规则</button></div>`;
    } else if (tab === 'data') {
      const archiveLabel = (S.settings && S.settings.archiveLabel) || (S.meta && S.meta.archive) || 'main';
      h += `<div class="setcard"><h4>数据（多档案 / 备份）</h4>
        <div class="row"><label>当前档案：${esc(archiveLabel)}</label><span class="hint">支持多套团/世界独立开档</span></div>
        <div id="archiveList" style="margin:6px 0 2px"></div>
        <div class="toolbar"><input id="newAr" placeholder="新档案名（默认用主题名）" style="flex:1;min-width:90px">
          <button onclick="WB.createArchive()">新建档案</button>
          <button class="ghost" onclick="WB.doBackup()">立即备份</button>
          <button class="ghost" onclick="WB.runAudit()">AI 检查数据</button></div>
        <div class="row" style="margin-top:8px"><label>自动备份间隔（分钟）</label>
          <input id="setAutoBackup" type="number" min="1" max="1440" value="${esc(S.settings.autoBackupMinutes || 30)}" placeholder="默认 30">
          <button class="ghost" onclick="WB.saveAutoBackup()">保存</button>
          <span class="hint">退出应用前始终自动备份一次；此处 1~1440 分钟，保存后即时生效</span></div>
        <div class="toolbar" style="margin-top:10px;flex-wrap:wrap">
          <button class="ghost" onclick="WB.aiOpenUsagePanel()">🧮 AI 用量（token / 耗时）</button>
          <button class="ghost" onclick="WB.aiCancelCurrent()">✕ 取消在飞 AI 任务</button>
        </div>
        <div id="backupList" style="margin-top:8px"></div>
        <h4 style="margin-top:14px">自动版本快照（数据每次变更自动沉淀，随时可回滚）</h4>
        <div id="snapshotList" style="margin-top:6px"></div>
        <div class="toolbar"><button class="ghost" onclick="WB.exportData()">导出 JSON</button>
          <button class="ghost" onclick="q('imp').click()">导入 JSON</button>
          <input type="file" id="imp" accept=".json" hidden onchange="WB.importData(this)">
          <button class="ghost" onclick="WB.openFolder()">打开数据文件夹</button></div>
        <div class="hint" style="margin-top:6px">「导出 JSON」为“资料 + AI 内容”打包：含全部资料、字段、关系网、AI 角色卡、卡片模板、长期记忆、AI 提示词与原始文本及建议；不含主题/布局/AI 连接密钥等设定。导入同款 JSON 即可换机交接。</div>
        <h4 style="margin-top:16px">数据位置与升级</h4>
        <div class="row"><label>当前数据目录</label><span id="dataFolderLabel" class="hint">读取中…</span></div>
        <div class="row"><label>升级方式</label><span id="dataModeLabel" class="hint">…</span></div>
        <div class="toolbar"><button class="ghost" onclick="WB.importLegacy()">⇥ 从旧版数据文件夹迁移…</button></div>
        <div class="hint" style="margin-top:8px">安装版数据保存在系统用户目录（独立于安装位置），用新安装包原地覆盖升级不会丢失任何内容；从旧的绿色版换到安装版时，点上方按钮一次选定旧 data 文件夹即可无缝搬移，无需重填。</div></div>`;
    } else if (tab === 'about') {
      const updc = (S.settings.updates || {});
      h += `<div class="setcard"><h4>更新设置</h4>
        <div class="note" style="margin-bottom:8px">自更新会从 GitHub Releases 检测新版本，并按当前运行形态（绿色版 / 便携版 / 安装版）自动下载与替换。当前版本 v${APP_VERSION}。</div>
        <label class="toggle-row"><input type="checkbox" id="updAutoCheck" ${updc.autoCheck !== false ? 'checked' : ''}>
          <span><b>启动时自动检查更新</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">应用启动约 1 分钟后静默检查，失败不打扰；勾选间隔内的重复启动会跳过检查。</span></span></label>
        <label class="toggle-row"><input type="checkbox" id="updAutoDownload" ${updc.autoDownload !== false ? 'checked' : ''}>
          <span><b>检测到新版本后自动下载</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">下载完成后会弹窗询问是否立即重启更新；取消则稍后可在「更新公告」页手动重启。</span></span></label>
        <div class="row" style="margin-top:8px"><label>检查间隔（小时）</label><input id="updInterval" type="number" min="1" max="720" value="${Number(updc.checkIntervalHours) || 24}"></div>
        <div class="row"><label>下载加速前缀<span class="hint" style="margin-left:8px;color:var(--ink-faint);font-size:12px">留空为直连 GitHub；可填镜像/加速前缀，如 https://ghproxy.com/</span></label><input id="updMirror" value="${esc(updc.mirror || '')}" placeholder="留空使用直连"></div>
        <div style="margin-top:10px"><button onclick="WB.saveUpdateSettings()">💾 保存更新设置</button>
        <button class="ghost" onclick="WB.checkUpdate()">↻ 立即检查更新</button>
        <button class="ghost" onclick="WB.openReleasePage()">打开发布页</button></div></div>
      <div class="setcard"><h4>关于</h4>
      <div class="note" style="white-space:normal;line-height:1.7">KP 跑团工作台 v${APP_VERSION}（Electron 桌面版）<br>
      一款专为 TRPG 主持人（KP/守密人）打造的桌面辅助工具，涵盖资料管理、AI 辅助创作、地图、骰娘检定、记录润色、关系网等功能。<br><br>
      🎨 制作人：零弈秋<br>
      🐞 Bug / 建议反馈 QQ：247910428<br><br>
      <b>数据与隐私</b>：安装版数据保存在系统用户目录（可整体拷贝迁移）；绿色版则在 EXE 同目录 data/ 内。备份默认每 30 分钟与退出前各一次。<br><br>
      <b>借鉴与第三方说明</b>：本项目整体为自研实现；骰娘指令的名称与写法参照开源项目 <b>DiceZone / Dice-Next</b>（AGPL-3.0）公开指令表对齐，CoC 房规分档与疯狂症状表均依据 CoC 7th 公开规则自行实现；其余参考对象（枭雄、OneBot 11、QQ 官方机器人 API、CoC 7th / DnD 5e、Electron 等）均未复制其代码与素材。<b>完整清单与侵权联系删除办法见侧栏「系统 → 帮助中心 → 关于与反馈」。</b></div></div>
      <div class="setcard"><h4>免责声明</h4>
      <div class="note" style="white-space:normal;line-height:1.7">本工作台为个人独立开发的免费辅助工具，所有数据由用户自行录入与保管，请务必定期备份。本软件免费发布，使用过程中产生的任何损失（含数据丢失）作者概不负责。内容仅供 TRPG 跑团与创作参考，请勿用于商业用途或违反所在平台规则。<br><br>本项目尊重一切在先权利：若你认为本软件中有任何内容侵犯了你的合法权益，请联系 QQ 247910428 并附权利证明，核实后我们会立即删除或修改、必要时下架对应版本。<br><br>查看各功能的使用说明，请前往侧栏「系统 → 帮助中心」。</div></div>`;
    }
    body.innerHTML = h;
    if (tab === 'appearance') paintShortcuts();
    if (tab === 'fields') { KP.set('editFieldKind', 'pcs'); paintFieldEditor('pcs'); }
    if (tab === 'prompts') {
      loadPromptEditor();
      loadPromptHub();
      paintModRules();
      if (modRuleSeedGet() === null && !(S.settings.ai && Array.isArray(S.settings.ai.modRules) && S.settings.ai.modRules.length)) {
        window.api.modRuleDefaults().then(r => { modRuleSeedSet((r && Array.isArray(r.rules)) ? r.rules : []); paintModRules(); }).catch(() => { modRuleSeedSet([]); });
      }
    }
    if (tab === 'data') { paintArchives(); paintBackups(); paintSnapshots(); paintDataInfo(); }
  }

  async function paintArchives() {
    const box = q('archiveList'); if (!box) return;
    let list; try { list = await window.api.archives.list(); } catch (_) { box.innerHTML = ''; return; }
    if (!Array.isArray(list)) list = [];   /* IPC 返回空值/异常结构时不抛错，走空态而不是留白 */
    const cur = (S.meta && S.meta.archive) || storeName_Fallback();
    let h = '';
    for (const a of list) {
      const active = a.name === cur;
      const label = a.name === 'main' ? '主档案' : a.name;
      const when = a.modified ? new Date(a.modified).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      h += `<div class="arow" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;${active ? 'background:color-mix(in srgb,var(--accent) 14%,transparent)' : ''}">
        <span style="font-weight:600">${esc(label)}</span><span class="hint">${when} ${active ? '· 当前' : ''}</span>
        <span class="grow"></span>
        ${!active ? `<button class="ghost" data-ar="${esc(a.name)}" data-open>打开</button>` : ''}
        <button class="ghost" data-ar="${esc(a.name)}" data-dup>复制</button>
        <button class="danger" data-ar="${esc(a.name)}" data-del>删除</button></div>`;
    }
    box.innerHTML = h;
  }
  function storeName_Fallback() { return (S.settings && S.settings.archiveLabel) || 'main'; }

  async function createArchive(name) {
    let nm = String(name || '').trim();
    if (!nm) nm = String((q('newAr') && q('newAr').value) || '').trim();
    if (!nm) nm = String(S.settings.appName || '').trim();     // 数据默认用主题名命名
    if (!nm) nm = 'main';
    const r = await window.api.archives.create(nm);
    if (!r.ok) { toast('新建失败：' + (r.error || ''), 'err'); return; }
    toast('已新建档案「' + r.name + '」，正在打开…', 'ok');
    const sw = await window.api.archives.switch(r.name);
    if (sw && sw.data) KP.set('data', sw.data);
    await reloadAll();
  }
  async function switchArchive(name) {
    if (name === storeName_Fallback()) return;
    if (!(await appConfirm('切换档案', '切换到档案「' + name + '」？当前未保存的改动会被保留。'))) return;
    const r = await window.api.archives.switch(name);
    if (r && r.data) KP.set('data', r.data);
    await reloadAll();
  }
  async function dupArchive(name) {
    const r = await window.api.archives.duplicate(name);
    if (!r.ok) { toast('复制失败：' + (r.error || ''), 'err'); return; }
    toast('已复制为档案「' + r.name + '」', 'ok'); paintArchives();
  }
  async function delArchive(name) {
    if (name === 'main') { toast('主档案不可删除', 'err'); return; }
    if (!(await appConfirm('删除档案', '删除档案「' + name + '」？其数据文件将一并删除，不可恢复。请先备份！'))) return;
    const r = await window.api.archives.del(name);
    if (!r.ok) { toast('删除失败：' + (r.error || ''), 'err'); return; }
    if (name === storeName_Fallback()) { await reloadAll(); }
    else paintArchives();
  }
  /* ---- 备份列表与恢复 ---- */
  async function paintBackups() {
    const box = q('backupList'); if (!box) return;
    let list; try { list = await window.api.backups.list(); } catch (_) { box.innerHTML = ''; return; }
    if (!list.length) { box.innerHTML = '<div class="hint">尚无备份，可点「立即备份」或等待自动备份（每 30 分钟 + 退出前）。</div>'; return; }
    let h = `<div class="hint" style="margin-bottom:4px">自动备份每 30 分钟 + 退出应用各一次。点击可从头还原该快照。</div>`;
    for (const b of list.slice(0, 12)) {
      const when = new Date(b.modified).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      h += `<div style="display:flex;align-items:center;gap:8px;padding:5px 8px;border-bottom:1px solid var(--line)">
        <span>${when}</span><span class="hint">${(b.size / 1024).toFixed(0)}KB</span><span class="grow"></span>
        <button class="ghost" onclick="WB.restoreBackup('${b.file}')">还原</button></div>`;
    }
    box.innerHTML = h;
  }
  async function restoreBackup(file) {
    if (!(await appConfirm('还原备份', '将从备份「' + file + '」还原当前档案，当前数据会被覆盖。确定？'))) return;
    const r = await window.api.backups.restore(file);
    if (!r.ok) { toast('还原失败：' + (r.error || ''), 'err'); return; }
    await reloadAll(); toast('已从备份还原', 'ok');
  }
  /* ---- 自动版本快照：列表与回滚 ---- */
  async function paintSnapshots() {
    const box = q('snapshotList'); if (!box) return;
    let list; try { list = await window.api.snapshots.list(); } catch (_) { box.innerHTML = ''; return; }
    if (!list.length) { box.innerHTML = '<div class="hint">尚无快照：每次编辑数据后会自动沉淀一个版本，供误改误删时回滚（保留最近 40 份）。</div>'; return; }
    let h = `<div class="hint" style="margin-bottom:4px">按时间倒序（最近 40 份）。点击可回滚到该版本。若不确定，先用「立即备份」留一份再回滚。</div>`;
    for (const b of list) {
      const when = new Date(b.modified).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      h += `<div style="display:flex;align-items:center;gap:8px;padding:5px 8px;border-bottom:1px solid var(--line)">
        <span>${when}</span><span class="hint">${(b.size / 1024).toFixed(0)}KB</span><span class="grow"></span>
        <button class="ghost" onclick="WB.restoreSnapshot('${b.file}')">回滚到此</button></div>`;
    }
    box.innerHTML = h;
  }
  async function restoreSnapshot(file) {
    if (!(await appConfirm('回滚快照', '将回滚到版本快照「' + file + '」，当前未备份的改动会丢失。确定？'))) return;
    const r = await window.api.snapshots.restore(file);
    if (!r.ok) { toast('回滚失败：' + (r.error || ''), 'err'); return; }
    await reloadAll(); toast('已回滚到该版本快照', 'ok');
  }
  function saveAppName() {
    S.settings.appName = (val('setAppName') || '残火纪').trim();
    S.settings.appSub = val('setAppSub').trim();
    persist(); applyAppName(); toast('主题名已更新', 'ok');
  }
  function saveNarrStyle() {
    S.settings.narrStyle = (q('setNarrStyle') ? q('setNarrStyle').value : '').trim();
    persist(); toast('叙事风格已保存，将注入后续 AI 对话与润色', 'ok');
  }
  /* U3-11 迭代：AI 长文本解析参数（分块长度/重叠 + 纯设定跳过开关）。留空=用默认（ai.js 端 clamp）。 */
  function saveAiChunkParams(reset) {
    if (reset) { if (q('setAiChunkSize')) q('setAiChunkSize').value = ''; if (q('setAiChunkOverlap')) q('setAiChunkOverlap').value = ''; }
    S.settings.aiChunkSize = (val('setAiChunkSize') || '').trim();
    S.settings.aiChunkOverlap = (val('setAiChunkOverlap') || '').trim();
    persist();
    toast(reset ? '已恢复默认解析参数' : 'AI 解析参数已保存，下次解析/分幕生效', 'ok');
  }
  function setAiSceneAutoSkip(on) {
    S.settings.aiSceneAutoSkip = !!on;
    persist();
  }

  function saveAutoBackup() {
    const v = parseInt(q('setAutoBackup').value, 10);
    if (!v || v < 1 || v > 1440) { toast('间隔需为 1~1440 分钟', 'err'); return; }
    S.settings.autoBackupMinutes = v;
    persist(); toast('自动备份间隔已设为 ' + v + ' 分钟', 'ok');
  }

  async function paintDataInfo() {
    try {
      const info = await window.api.dataInfo();
      const fl = q('dataFolderLabel'); if (fl) fl.textContent = info.folder;
      const ml = q('dataModeLabel');
      if (ml) ml.textContent = info.portable ? '绿色版（数据随包存放在 EXE 旁，可整个文件夹拷贝搬迁）' : '安装版（数据在系统用户目录，用新安装包覆盖升级不丢数据）';
    } catch (_) {}
  }
  async function importLegacy() {
    if (!(await appConfirm('迁移旧数据', '将选择旧版的数据文件夹并把它迁移到当前数据目录。\n\n注意：这会把旧文件夹内容复制并入当前数据目录（不删除旧文件）。继续？'))) return;
    const r = await window.api.importLegacyData();
    if (!r) { toast('未完成', 'err'); return; }
    if (r.canceled) return;
    if (!r.ok) { toast(r.error || '迁移失败', 'err'); return; }
    toast('已迁移 ' + r.copied + ' 项数据文件，正在刷新…', 'ok');
    setTimeout(() => location.reload(), 900);
  }

  /* ========== U1-10 数据管家 ==========
   * 把此前散落在顶栏 / 设置 / 状态条的「数据在哪」集中成一页：数据路径 + 占用体积 +
   * 备份时间线 + 一键全量导出 / 恢复。降低「找不到、不敢动」的迁移焦虑。 */
  /* 顶层条目 → 中文分桶名（未识别的归入其它，不丢信息） */
  function dsKindLabel(e) {
    const MAP = { backups: '自动备份', snapshots: '版本快照', maps: '地图底图', memories: '场景记忆', logs: '运行记录', uploads: '上传附件' };
    if (MAP[e.name]) return MAP[e.name];
    if (e.name === 'kp-data.json') return '主档案数据';
    if (/^kp-/.test(e.name)) return '团档案数据';
    return e.dir ? '其它文件夹' : '配置文件';
  }
  async function renderDataSteward() {
    contentInner(`<div class="page-title"><h2>数据管家</h2><span class="hint">数据存放在哪、占多大、有哪些备份、如何整包带走或恢复，一页看全</span></div>
      <div class="toolbar"><button class="ghost" onclick="WB.go('datasteward')">↻ 刷新</button>
        <button class="ghost" onclick="WB.dsBackupNow()">🛟 立即备份</button>
        <span class="grow"></span>
        <button class="ghost" onclick="WB.dsOpenFolder()">📂 打开数据文件夹</button>
        <button onclick="WB.dsExportFull()">📦 一键全量导出</button>
        <button class="ghost" onclick="WB.dsImportFull()">↥ 从全量备份恢复…</button>
      </div>
      <div id="dsBody"><div class="note">读取中…</div></div>`);
    dsRefresh();
  }
  async function dsRefresh() {
    const box = q('dsBody'); if (!box) return;
    let info; try { info = await window.api.dataSteward(); } catch (_) { info = null; }
    if (!info) { box.innerHTML = '<div class="note">读取数据信息失败</div>'; return; }
    const mode = info.portable ? '绿色版 / 便携版（数据随包，可整个文件夹拷贝搬迁）' : '安装版（数据在系统用户目录，用新安装包覆盖升级不丢数据）';
    const total = info.total || 0;
    const rows = (info.entries || []).map(e => {
      const pct = total ? Math.max(1, Math.round(e.bytes / total * 100)) : 0;
      return `<div class="ds-row"><span class="ds-name">${esc(dsKindLabel(e))}<span class="hint"> · ${esc(e.name)}</span></span>
        <span class="ds-bar"><i style="width:${pct}%"></i></span>
        <span class="ds-size">${fmtBytes(e.bytes)}</span></div>`;
    }).join('') || '<div class="hint">暂无数据文件</div>';
    const tlRow = (b, kind) => {
      const fn = 'WB.' + (kind === 'backup' ? 'dsRestoreBackup' : 'dsRestoreSnapshot');
      const label = kind === 'backup' ? '还原' : '回滚到此';
      return `<div class="ds-tl-row"><span class="ds-tl-dot ${kind}"></span>
      <span class="ds-tl-time">${new Date(b.modified).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
      <span class="hint">${fmtBytes(b.size)}</span><span class="grow"></span>
      <button class="ghost small" onclick="${fn}('${escJs(b.file)}')">${label}</button></div>`;
    };
    const bkRows = (info.backups || []).slice(0, 15).map(b => tlRow(b, 'backup')).join('')
      || '<div class="hint">尚无自动备份，可点上方「立即备份」或等待自动备份。</div>';
    const snRows = (info.snapshots || []).slice(0, 15).map(b => tlRow(b, 'snap')).join('')
      || '<div class="hint">尚无版本快照：编辑数据后会自动沉淀（保留最近 40 份）。</div>';
    const lastBk = info.lastBackupAt ? new Date(info.lastBackupAt).toLocaleString('zh-CN') : '—';
    const cnt = info.counts || {};
    const cntHtml = KINDS.map(k => `<span class="ds-chip">${esc(DATA_TYPE[k])} <b>${cnt[k] || 0}</b></span>`).join('');
    box.innerHTML = `
      <div class="setcard"><h4>① 数据在哪</h4>
        <div class="ds-path"><code>${esc(info.folder)}</code></div>
        <div class="hint" style="margin-top:6px">${esc(mode)}</div>
        <div class="hint" style="margin-top:6px">当前档案：<b>${esc(info.archive || 'main')}</b> · 自动备份间隔 ${info.autoBackupMinutes || 30} 分钟 · 最近备份 ${esc(lastBk)}</div>
        ${info.writeError ? `<div class="ds-warn">⚠️ 上次写盘失败：${esc(info.writeError.error || '')} —— 建议立即「一键全量导出」留档，并检查磁盘空间。</div>` : ''}
      </div>
      <div class="setcard"><h4>② 占用体积 <span class="hint">合计 ${fmtBytes(total)}</span></h4>${rows}</div>
      <div class="setcard"><h4>③ 备份时间线 <span class="hint">各显示最近 15 份</span></h4>
        <div class="ds-tl"><div class="ds-tl-title">自动备份（整档还原）</div>${bkRows}
          <div class="ds-tl-title" style="margin-top:12px">版本快照（回滚到某一版）</div>${snRows}</div></div>
      <div class="setcard"><h4>④ 一键全量导出 / 恢复</h4>
        <div class="note">「全量导出」把整个数据目录（含团档案、备份、快照、底图、场景记忆）原样打包到你选定的位置，换机交接或整包留档都靠它；「从全量备份恢复」选定一个备份文件夹整包并回，恢复前会自动为当前数据留一份安全备份。</div>
        <div class="toolbar" style="margin-top:10px"><button onclick="WB.dsExportFull()">📦 一键全量导出</button>
          <button class="ghost" onclick="WB.dsImportFull()">↥ 从全量备份恢复…</button>
          <button class="ghost" onclick="WB.dsOpenFolder()">📂 打开数据文件夹</button></div>
        <div class="hint" style="margin-top:8px">只想带走/合并「资料 + AI 内容」时，可继续用「偏好设置 → 数据」里的「导出 JSON / 导入 JSON」。</div>
      </div>
      <div class="setcard"><h4>数据构成</h4><div class="ds-chips">${cntHtml}</div></div>`;
  }
  async function dsBackupNow() { await doBackup(); dsRefresh(); }
  async function dsOpenFolder() { try { await window.api.openFolder(); } catch (_) {} }
  async function dsExportFull() {
    const r = await window.api.dataExportFull();
    if (!r) { toast('导出失败', 'err'); return; }
    if (r.canceled) return;
    if (!r.ok) { toast(r.error || '导出失败', 'err'); return; }
    toast('已导出全量备份（' + r.files + ' 个文件）到：' + r.target, 'ok');
  }
  async function dsImportFull() {
    if (!(await appConfirm('从全量备份恢复', '将选定一个全量备份文件夹并把内容并入当前数据目录，当前档案会被覆盖。\n\n恢复前会自动为当前数据留一份安全备份。确定继续？'))) return;
    const r = await window.api.dataImportFull();
    if (!r) { toast('恢复失败', 'err'); return; }
    if (r.canceled) return;
    if (!r.ok) { toast(r.error || '恢复失败', 'err'); return; }
    toast('已从全量备份恢复 ' + r.copied + ' 个文件，正在刷新…' + (r.safety ? '（已为原数据留安全备份）' : ''), 'ok');
    setTimeout(() => location.reload(), 900);
  }
  async function dsRestoreBackup(file) {
    if (!(await appConfirm('还原备份', '将从备份「' + file + '」还原当前档案，当前数据会被覆盖。确定？'))) return;
    const r = await window.api.backups.restore(file);
    if (!r.ok) { toast('还原失败：' + (r.error || ''), 'err'); return; }
    await reloadAll(); toast('已从备份还原', 'ok');
  }
  async function dsRestoreSnapshot(file) {
    if (!(await appConfirm('回滚快照', '将回滚到版本快照「' + file + '」，当前未备份的改动会丢失。确定？'))) return;
    const r = await window.api.snapshots.restore(file);
    if (!r.ok) { toast('回滚失败：' + (r.error || ''), 'err'); return; }
    await reloadAll(); toast('已回滚到该版本快照', 'ok');
  }
  /* ---- AI 提示词模板编辑（设置页） ---- */
  const PMETA = [
    { key: 'registration', label: '拆分登记（导入 → 7 类资料卡）', rows: 12, hint: '用于「AI 拆分登记」「剧本解析」把导入文本拆成 PC/NPC/地区/日志/怪物/规则/背景。' },
    { key: 'digest', label: '大文件整理（分块汇总提纲）', rows: 9, hint: '用于大文件「AI 分析整理」逐段汇总为结构化中文提纲。' },
    { key: 'generate', label: '清单生成（生成全新资料卡内容）', rows: 8, hint: '用于资料页「生成」新建 NPC/怪物等卡片的创作风格。' }
  ];
  function getLocalPromptDefaults() {
    return S.promptDefaults || {
      registration: '你是一个 TRPG 跑团剧本「拆分登记」助手。请把下面这段导入资料拆解为 7 类结构化实体，登记到工作台。\n【实体类别】pcs=人物卡(玩家角色)、npcs=非玩家角色、regions=地区/地点、logs=事件/线索/剧情点、mobs=怪物/敌人、rules=规则/设定条目、lore=世界观/背景。\n【字段】只使用以下可用字段，缺失的留空或忽略，名称类(name/title)必须给出：{schema}；现有同名：{existing}，同名不重复新增、合并建议写入 updates。\n【输出格式】只输出一个合法 JSON，无解释文字：{"entities":{"pcs":[],"npcs":[],"regions":[],"logs":[],"mobs":[],"rules":[],"lore":[]},"updates":[]}。{mode_note}\n【导入文本】\n{fragment}',
      digest: '把下列导入资料整理成结构化中文提纲，覆盖：核心设定/规则要点/人物角色/地点/剧情关键点（有则详述、无则略过）。{mode_note}\n按条目简洁列出、保留关键细节、专有名词与数值，800 字内。\n【片段】\n{fragment}',
      generate: '为 TRPG《{world}》生成一条新内容。类型要求：{kind_tip}。字段：{schema}。人物/怪物须含身份、性格、外貌、经历；日志/线索须含时间、地点、经过、结果；忠于世界观，直接用自然语言输出可采用文本。{mode_note}'
    };
  }
  async function loadPromptEditor() {
    const box = q('promptCard'); if (!box) return;
    let DEF = S.promptDefaults;
    if (!DEF) {
      try { DEF = await window.api.promptDefaults(); KP.set('promptDefaults', DEF); }
      catch (_) { DEF = getLocalPromptDefaults(); KP.set('promptDefaults', DEF); }
    }
    const cur = S.settings.prompts || {};
    let h = `<h4>AI 提示词模板</h4>
      <div class="note" style="margin-bottom:8px">以下提示词用于「导入 / 剧本解析 / AI 拆分登记 / 大文件整理」时驱动 AI。支持占位符：{schema}、{existing}、{fragment}、{title}、{kind_tip}、{world}、{mode_note}（{mode_note} 会自动按「是否勾选允许补充」填入严格/补充说明）。修改后点「保存」生效；点「恢复默认」还原内置模板。</div>`;
    for (const m of PMETA) {
      const val = (cur[m.key] && String(cur[m.key]).trim()) ? cur[m.key] : (DEF[m.key] || '');
      h += `<div class="row full" style="margin-top:10px">
        <label>${m.label}<span class="hint" style="margin-left:8px;color:var(--ink-faint);font-size:12px">${m.hint}</span></label>
        <textarea id="pfp_${m.key}" rows="${m.rows}" placeholder="${esc(DEF[m.key] || '默认提示词')}">${esc(val)}</textarea>
        <div style="margin-top:6px"><button class="ghost small" onclick="WB.promptVersionList('${m.key}')">📜 历史版本</button>
        <button class="danger small" onclick="WB.resetPrompt('${m.key}')">恢复默认</button></div>
      </div>`;
    }
    h += `<div style="margin-top:12px"><button onclick="WB.savePrompts()">💾 保存提示词</button>
      <span class="hint" style="margin-left:8px">留空的模板自动使用内置默认</span></div>`;
    box.innerHTML = h;
  }
  function savePrompts() {
    const cur = (S.settings.prompts = (S.settings.prompts || {}));
    const changed = [];
    for (const m of PMETA) {
      const ta = q('pfp_' + m.key); if (!ta) continue;
      const val = ta.value.trim();
      const prev = cur[m.key] || '';
      if (val !== prev) changed.push(m.key);
      cur[m.key] = val;
    }
    /* 版本化：凡本次确有改动的模板，把改动前版本登记进历史（含时间/摘要），供查看与两版对比 */
    if (changed.length) {
      if (!S.settings.promptVersions) S.settings.promptVersions = {};
      for (const key of changed) {
        const list = Array.isArray(S.settings.promptVersions[key]) ? S.settings.promptVersions[key] : (S.settings.promptVersions[key] = []);
        const prev = cur[key];
        list.unshift({
          at: Date.now(),
          prev,
          preview: String(prev || '').slice(0, 60),
          length: String(prev || '').length
        });
        if (list.length > 30) list.length = 30;
      }
    }
    // 内容过滤规则在同页编辑，一并收集保存
    const mr = getModRules().map((r, i) => {
      const pat = q('mrpat_' + i) ? q('mrpat_' + i).value : r.pattern;
      const reason = q('mrres_' + i) ? q('mrres_' + i).value : r.reason;
      const enabled = q('mron_' + i) ? q('mron_' + i).checked : (r.enabled !== false);
      return { id: r.id || ('r' + Date.now() + '_' + i), pattern: pat, reason, enabled, flags: r.flags || '' };
    }).filter(r => true);
    if (mr.length) S.settings.ai = Object.assign({}, S.settings.ai || {}, { modRules: mr });
    persist(); const n = changed.length; toast(n ? ('AI 提示词已保存，' + n + ' 项有改动并录入历史版本' ) : 'AI 提示词已保存（无改动）', 'ok'); renderSettings();
  }
  /* ---- 提示词中枢：总提示词 + 各场景可编辑提示词 + 分场景记忆文件（AI 每次运行都会注入总提示词+本场景记忆） ---- */
  async function loadPromptHub() {
    const box = q('promptHubCard'); if (!box || !window.api.promptHubListScenes) return;
    try {
      const [scenes, masterInfo, memories] = await Promise.all([
        window.api.promptHubListScenes(),
        window.api.promptHubMaster(),
        window.api.promptHubListMemories().catch(() => [])
      ]);
      KP.set('_hubScenes', Array.isArray(scenes) ? scenes : []);
      KP.set('_hubMasterDefault', (masterInfo && masterInfo.default) || ''); // 供「恢复默认」填入
      const masterVal = (S.settings.prompts && S.settings.prompts.master) || (masterInfo && masterInfo.master) || '';
      const memMap = {};
      (Array.isArray(memories) ? memories : []).forEach(m => { memMap[m.key] = m; });
      KP.set('_hubMemories', memMap);
      /* U2-4 叙事风格包：预置文风一键切换，注入所有 AI 场景的最前面（优先级最高） */
      KP.set('_stylePacks', Array.isArray(masterInfo && masterInfo.stylePacks) ? masterInfo.stylePacks : []);
      const styleNow = ((S.settings.prompts && S.settings.prompts.style) || (masterInfo && masterInfo.style) || {}) || {};
      const styleKey = styleNow.key || 'none';
      const styleText = styleNow.text || '';
      let h = `<h4>总提示词（每次 AI 运行都会注入）</h4>
        <div class="note" style="margin-bottom:8px">以下为总则，出现在<strong>每一次</strong> AI 调用（工作台助手、资料生成、剧本解析、骰娘对话/优化/插话、KP 建议）的最前面。留空则使用内置默认。</div>
        <textarea id="hubMaster" rows="4" placeholder="${esc((masterInfo && masterInfo.default) || '')}">${esc(masterVal)}</textarea>
        <div style="margin-top:6px"><button class="ghost small" onclick="WB.hubResetMaster()">恢复默认</button></div>
        <h4 style="margin-top:20px">叙事风格包（一键切换整体文风）</h4>
        <div class="note" style="margin-bottom:8px">选一个预设即可让所有 AI 按该文风作答——会作为<strong>最高优先级</strong>偏好注入到每次 AI 运行的最前面。下方文本框可微调，保存后生效；选「不使用」即关闭。</div>
        <div class="row full">
          <label>风格预设${helpTip('ai', '风格包会覆盖各场景里的文风描述，适合不熟悉提示词的用户快速切换整体叙事口吻。')}</label>
          <select id="hubStyle" onchange="WB.hubStyleChange()">${(S._stylePacks || []).map(p => `<option value="${esc(p.key)}"${p.key === styleKey ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
          <textarea id="hubStyleText" rows="2" style="margin-top:6px" placeholder="将注入的叙事风格（可自定义）">${esc(styleText)}</textarea>
        </div>
        <h4 style="margin-top:20px">各场景提示词</h4>
        <div class="note" style="margin-bottom:8px">每个使用 AI 的地方对应一个场景。留空 = 使用内置模板；修改后点下方「保存总提示词 + 场景提示词」生效。占位符（如 {world}、{label}）运行时会自动替换。</div>`;
      for (const sc of S._hubScenes) {
        const ov = (S.settings.prompts && S.settings.prompts.scenes && S.settings.prompts.scenes[sc.key]) || {};
        const val = (typeof ov.sys === 'string' && String(ov.sys).trim()) ? ov.sys : (sc.sys || '');
        h += `<div class="row full" style="margin-top:8px">
          <label>${esc(sc.label)}<span style="font-size:11px;color:var(--ink-faint);margin-left:6px">场景 ${esc(sc.key)} · 记忆文件 ${esc(sc.mem || (sc.key + '.md'))}</span></label>
          <textarea id="hub_${sc.key}" rows="${(sc.key === 'chat' ? 3 : 4)}" placeholder="${esc(sc.label + '（留空用内置模板）')}">${esc(val)}</textarea>
          <div style="margin-top:6px"><button class="ghost small" onclick="WB.hubResetScene('${sc.key}')">恢复默认</button>
          ${memMap[sc.key] && memMap[sc.key].exists ? `<button class="ghost small" onclick="WB.hubViewMemory('${sc.key}')">📄 本场景记忆（${memMap[sc.key].chars} 字节）</button>` : `<button class="ghost small" onclick="WB.hubViewMemory('${sc.key}')">📄 本场景记忆（空）</button>`}</div>
        </div>`;
      }
      h += `<div style="margin-top:12px"><button onclick="WB.hubSave()">💾 保存总提示词 + 场景提示词</button>
        <span class="hint" style="margin-left:8px">留空场景自动用内置模板；记忆文件另有入口单独编辑。</span></div>`;
      box.innerHTML = h;
      if (S._hubMasterLoaded) { /* 已在输入框填过则不动 */ }
    } catch (_) {
      box.innerHTML = `<div class="note">提示词中枢加载失败：${esc((_.message) || _)}</div>`;
    }
  }
  function hubResetMaster() {
    const ta = q('hubMaster'); if (!ta) return;
    const def = (S._hubMasterDefault) || '';
    ta.value = def;
    toast('已填入默认总提示词（可再编辑后保存）');
  }
  function hubResetScene(key) {
    const ta = q('hub_' + key); if (!ta) return;
    const sc = (S._hubScenes || []).find(s => s.key === key);
    ta.value = (sc && sc.sys) || '';
    toast('已恢复「' + ((sc && sc.label) || key) + '」内置模板（保存后生效）');
  }
  /* U2-4 切换风格预设：把预置文本填入可编辑文本框（保存后才生效） */
  function hubStyleChange() {
    const sel = q('hubStyle'); const ta = q('hubStyleText');
    if (!sel || !ta) return;
    const pack = (S._stylePacks || []).find(p => p.key === sel.value);
    ta.value = (pack && pack.text) || '';
  }
  async function hubSave() {
    const scenes = {};
    for (const sc of (S._hubScenes || [])) {
      const ta = q('hub_' + sc.key); if (!ta) continue;
      scenes[sc.key] = { sys: ta.value.trim() };
    }
    const masterTa = q('hubMaster');
    const master = masterTa ? masterTa.value.trim() : '';
    const styleSel = q('hubStyle'); const styleTa = q('hubStyleText');
    const style = { key: styleSel ? styleSel.value : 'none', text: styleTa ? styleTa.value.trim() : '' };
    try {
      await window.api.promptHubSave({ master, scenes, style });
      S.settings.prompts = S.settings.prompts || {};
      S.settings.prompts.master = master;
      S.settings.prompts.style = style;
      S.settings.prompts.scenes = Object.assign(S.settings.prompts.scenes || {}, scenes);
      toast(style.text ? ('提示词中枢已保存，风格包「' + ((S._stylePacks || []).find(p => p.key === style.key) || {}).label + '」已生效') : '提示词中枢已保存（总提示词 + 各场景提示词）', 'ok');
    } catch (e) { toast('保存失败：' + ((e && e.message) || e), 'bad'); }
  }
  async function hubViewMemory(key) {
    const sc = (S._hubScenes || []).find(s => s.key === key);
    const label = (sc && sc.label) || key;
    let raw = '';
    try { raw = await window.api.promptHubRawMemory(key); } catch (_) {}
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>📄 ${esc(label)} · 本场景记忆</h3>
      <div class="note">此场景每次 AI 运行都会把「本场景记忆」的尾部注入，帮助 AI 保持连贯、无需通读全量上下文。运行中神经会自动追加要点；也可在此手动查看 / 写入 / 清空。</div>
      <textarea id="hubMemEdit" rows="12" style="width:100%;box-sizing:border-box" placeholder="为空表示尚无记忆。手动写入要点（每行一条），保存即覆盖。">${esc(raw)}</textarea>
      <div class="foot" style="margin-top:10px">
        <button onclick="WB.hubSaveMemory('${key}')">💾 保存记忆</button>
        <button class="danger" onclick="WB.hubClearMemory('${key}')">🗑 清空记忆</button>
        <button class="ghost" onclick="WB.closeModal()">关闭</button>
      </div>`;
    mask.hidden = false;
  }
  async function hubSaveMemory(key) {
    const ta = q('hubMemEdit'); if (!ta) return;
    const text = ta.value;
    try { await window.api.promptHubWriteMemory(key, text); toast('本场景记忆已保存', 'ok'); loadPromptHub(); closeModal(); } catch (e) { toast('保存失败：' + ((e && e.message) || e), 'bad'); }
  }
  async function hubClearMemory(key) {
    try { await window.api.promptHubClearMemory(key); toast('本场景记忆已清空', 'ok'); loadPromptHub(); closeModal(); } catch (e) { toast('清空失败', 'bad'); }
  }
  /* 查看某模板的历史版本：时间 + 改动摘要 + 内容预览，可对相邻两版做差异对比 */
  function promptVersionList(key) {
    const v = (S.settings && S.settings.promptVersions && Array.isArray(S.settings.promptVersions[key])) ? S.settings.promptVersions[key] : [];
    if (!v.length) return '<div class="empty">该模板还没有历史版本。每次保存若有改动，改动前的版本会自动登记在此。</div>';
    const mask = q('modalMask'); const box = q('modalBox');
    const curVal = (S.settings.prompts && S.settings.prompts[key]) || '';
    const rows = v.map((r, i) => `<div class="pver-row" style="display:flex;gap:10px;align-items:flex-start;padding:8px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px">
      <div style="flex:0 0 120px"><b>${fmtClockAt(r.at)}</b><div class="hint">${r.length} 字符</div></div>
      <div style="flex:1;font-size:12px;color:var(--ink-faint);white-space:pre-wrap;word-break:break-word">${esc(r.preview || '（空）')}</div>
      <div style="flex:0 0 auto;white-space:nowrap">
        <button class="ghost small" onclick="WB.promptCompare('${key}',${i})">⟷ 对比上一版</button>
        <button class="ghost small" onclick="WB.promptRestoreVersion('${key}',${i})">↩ 恢复到此次</button>
      </div></div>`).join('');
    box.innerHTML = `<h3>📜 ${esc((PMETA.find(m => m.key === key) || {}).label || key)} · 历史版本</h3>
      <div class="note">改动前的版本按时间倒序排列。可对比「此次与上一版」的差异，或一键恢复到某一版本。当前生效值 ${curVal.length} 字符。</div>
      <div style="max-height:46vh;overflow:auto">${rows}</div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">关闭</button></div>`;
    mask.hidden = false;
  }
  /* 两版对比：此次(保存后) vs 上一版，用逐行 diff 标注新增/删除 */
  function promptCompare(key, i) {
    const v = (S.settings && S.settings.promptVersions && Array.isArray(S.settings.promptVersions[key])) ? S.settings.promptVersions[key] : [];
    const rec = v[i]; if (!rec) return;
    const labelA = '上一版（' + fmtClockAt(rec.at) + '）', contentA = rec.prev || '';
    const contentB = (S.settings.prompts && S.settings.prompts[key]) || '';
    const mask = q('modalMask'); const box = q('modalBox');
    const d = diffLines(contentA, contentB);
    box.innerHTML = `<h3>⟷ ${esc((PMETA.find(m => m.key === key) || {}).label || key)} · 版本对比</h3>
      <div class="note">红 = 删除（上一版独有），绿 = 新增（当前保存后）。仅对相邻两版：上一版 vs 本次保存结果。</div>
      <div style="display:flex;gap:10px;font-family:ui-monospace,monospace;font-size:12px">
        <div style="flex:1"><b>上一版</b><pre style="background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px;max-height:40vh;overflow:auto;white-space:pre-wrap;word-break:break-word">${d.a || '（空）'}</pre></div>
        <div style="flex:1"><b>当前</b><pre style="background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px;max-height:40vh;overflow:auto;white-space:pre-wrap;word-break:break-word">${d.b || '（空）'}</pre></div>
      </div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">关闭</button></div>`;
    mask.hidden = false;
  }
  /* 恢复某一历史版本到输入框（不自动保存，用户确认后再点保存） */
  function promptRestoreVersion(key, i) {
    const v = (S.settings && S.settings.promptVersions && Array.isArray(S.settings.promptVersions[key])) ? S.settings.promptVersions[key] : [];
    const rec = v[i]; if (!rec) return;
    const ta = q('pfp_' + key); if (!ta) return;
    ta.value = rec.prev || '';
    toast('已把「' + ((PMETA.find(m => m.key === key) || {}).label || key) + '」恢复到 ' + fmtClockAt(rec.at) + ' 的版本，请点「保存提示词」生效');
  }
  /* 简单逐行 diff：返回 {a,b} 两个 HTML 块，标注行级增删 */
  function diffLines(x, y) {
    const A = String(x || '').split('\n'), B = String(y || '').split('\n');
    const ha = new Set(A), hb = new Set(B);
    let outA = '', outB = '';
    // 保守 diff：把只在一侧出现的行标记为删除/新增，其余对齐显示
    for (const l of A) { const onlyB = !hb.has(l); outA += (onlyB ? '<span style="background:color-mix(in srgb,var(--danger) 18%,transparent)">− ' : '&nbsp;&nbsp; ') + esc(l) + (onlyB ? '</span>' : '') + '\n'; }
    for (const l2 of B) { const onlyA = !ha.has(l2); outB += (onlyA ? '<span style="background:color-mix(in srgb,var(--ok) 20%,transparent)">＋ ' : '&nbsp;&nbsp; ') + esc(l2) + (onlyA ? '</span>' : '') + '\n'; }
    return { a: outA || '（空）', b: outB || '（空）' };
  }
  function resetPrompt(key) {
    const DEF = S.promptDefaults || getLocalPromptDefaults();
    const ta = q('pfp_' + key); if (!ta) return;
    ta.value = DEF[key] || '';
    const m = PMETA.find(x => x.key === key);
    toast('「' + (m ? m.label : key) + '」已恢复默认', 'ok');
  }

  /* 字段编辑器：取到「kind + 模板」对应的字段集；模板未定义某类别时回落全局字段 */
  function fldSchema(kind, tplId) {
    if (tplId && S.settings && Array.isArray(S.settings.templates)) {
      const t = S.settings.templates.find(x => x.id === tplId);
      if (t && t.fields && t.fields[kind] && t.fields[kind].length) return t.fields[kind];
    }
    return S.fields[kind] || [];
  }
  function fldWrite(kind, tplId, schema) {
    if (tplId) {
      if (!S.settings.templates) S.settings.templates = [];
      let t = S.settings.templates.find(x => x.id === tplId);
      if (!t) { t = { id: tplId, name: tplId, fields: {} }; S.settings.templates.push(t); }
      if (!t.fields) t.fields = {};
      t.fields[kind] = schema;
    } else {
      S.fields[kind] = schema;
    }
  }
  function readFieldsRows() {
    const newSchema = [];
    document.querySelectorAll('#fieldEditor .fieldrow').forEach(row => {
      const k = ((row.querySelector('[data-f="k"]') || {}).value || '').trim();
      if (!k) return;
      const l = (row.querySelector('[data-f="l"]') || {}).value || k;
      const t = (row.querySelector('[data-f="t"]') || {}).value || 'text';
      const optsEl = row.querySelector('[data-f="opts"]');
      const gmEl = row.querySelector('[data-f="gm"]');
      newSchema.push({ k, l, t, opts: optsEl ? tagsToArr(optsEl.value) : [], gm: !!(gmEl && gmEl.checked) });
    });
    return newSchema.filter(f => f.k);
  }
  function editorTemplates() { return (S.settings && Array.isArray(S.settings.templates)) ? S.settings.templates : []; }
  function paintFieldEditor(kind) {
    const box = q('fieldEditor'); if (!box) return;
    const tplId = S.editFieldTpl || '';
    const schema = fldSchema(kind, tplId);
    let sel = `<div class="toolbar">编辑实体：<select onchange="WB.setFieldKind(this.value)">`;
    for (const k of KINDS) sel += `<option ${k === kind ? 'selected' : ''} value="${k}">${DATA_TYPE[k]}</option>`;
    sel += `</select><span style="margin-left:8px">模板：</span>
      <select onchange="WB.setFieldTpl(this.value)" title="编辑哪套字段集；选模板后点「保存字段」会写回该模板">
        <option value=""${!tplId ? ' selected' : ''}>基础（全局字段）</option>
        ${editorTemplates().map(t => `<option value="${esc(t.id)}"${t.id === tplId ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
      </select><span class="grow"></span>
      <button class="ghost" onclick="WB.saveAsTemplate()" title="把当前字段集另存为一个新的可选模板">另存为模板</button>
      <button onclick="WB.addField()">＋ 添加字段</button></div>`;
    let rows = '';
    for (let i = 0; i < schema.length; i++) {
      const f = schema[i];
      const optsHTML = `<input style="flex:0 0 110px" placeholder="枚举用校验" value="${esc((f.opts || []).join(','))}" data-f="opts">`;
      rows += `<div class="fieldrow" data-fid="${esc(f.k)}">
        <input style="flex:0 0 84px" value="${esc(f.l)}" data-f="l" placeholder="显示名">
        <input style="flex:0 0 92px" value="${esc(f.k)}" data-f="k" placeholder="键(英文)">
        <select data-f="t" style="flex:0 0 92px">
          ${['text','textarea','number','select','tags'].map(t => `<option ${f.t === t ? 'selected' : ''} value="${t}">${t}</option>`).join('')}
        </select>
        ${f.t === 'select' ? optsHTML : '<span style="flex:0 0 110px"></span>'}
        <label style="flex:0 0 96px;font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" data-f="gm" ${f.gm ? 'checked' : ''} title="勾选后此字段为 GM 专属，玩家投放物（讲义）会隐藏">GM 专属</label>
        <button class="ghost" onclick="WB.fieldUp(${i})">↑</button>
        <button class="ghost" onclick="WB.fieldDown(${i})">↓</button>
        <button class="danger" onclick="WB.delField(${i})">删</button></div>`;
    }
    box.innerHTML = sel + (rows || '<div class="empty">该模板未定义此类别字段，将回落「基础（全局字段）」；可在下方添加后保存到此模板。</div>')
      + `<div style="margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button onclick="WB.saveFields()">保存字段</button>
        <button class="ghost" onclick="WB.aiBuildTemplate('${kind}')" title="依据当前「规则/背景」实体内容归纳出新人物卡模板">⚡ AI 依据规则书生成模板</button>
        <span class="hint" style="color:var(--ink-faint)">${tplId ? '正在编辑模板「' + esc((S.settings.templates.find(t => t.id === tplId) || {}).name || tplId) + '」' : '正在编辑基础全局字段'} · select 需在“枚举”填逗号分隔选项。</span></div>`;
    // 切换 select 时显示/隐藏 opts
    box.querySelectorAll('select[data-f="t"]').forEach(s => {
      s.addEventListener('change', () => {
        const row = s.closest('.fieldrow');
        const optsEl = row.querySelector('[data-f="opts"]');
        if (optsEl) optsEl.style.display = s.value === 'select' ? '' : 'none';
      });
    });
  }
  function setFieldTpl(v) { KP.set('editFieldTpl', v || ''); paintFieldEditor(S.editFieldKind); }
  function saveFields() {
    const cur = S.editFieldKind; const tplId = S.editFieldTpl || '';
    fldWrite(cur, tplId, readFieldsRows());
    persist(); toast(tplId ? '已把字段保存到模板「' + (tplName(tplId) || tplId) + '」' : '字段已保存', 'ok');
    updateDashIfShown();
  }
  /* 把当前字段集另存为新的可选模板 */
  function saveAsTemplate() {
    const cur = S.editFieldKind;
    let schema = readFieldsRows();
    if (!schema.some(f => f.k === 'name') && cur !== 'logs') schema = [{ k: 'name', l: '姓名', t: 'text' }].concat(schema);
    appPrompt({ title: '另存为模板', label: '模板名称（留空则用「自定义模板」）', placeholder: '自定义模板', okText: '保存' }, (nm) => {
      if (nm == null) return;
      nm = String(nm).trim(); if (!nm) nm = '自定义模板';
      if (!S.settings.templates) S.settings.templates = [];
      const id = 'tpl_' + Date.now().toString(36);
      S.settings.templates.push({ id, name: nm, note: '自定义模板', builtin: false, fields: { [cur]: schema } });
      KP.set('editFieldTpl', id);
      persist(); paintFieldEditor(cur);
      toast('已另存为模板「' + nm + '」，新建/编辑卡片或 AI 生成时可直接选用', 'ok');
    });
  }
  /* 让 AI 依据现有「规则/背景」内容归纳出一套人物卡模板 */
  async function aiBuildTemplate(kind) {
    const parts = [];
    for (const r of ((S.data.entities.rules) || []).slice(0, 25)) { const t = [r.name, r.summary, r.detail, r.content, r.text, r.note].filter(Boolean).join(' · '); if (t) parts.push('· ' + t); }
    for (const l of ((S.data.entities.lore) || []).slice(0, 12)) { const t = [l.name, l.summary, l.content, l.note].filter(Boolean).join(' · '); if (t) parts.push('· ' + t); }
    const rulesText = parts.join('\n').trim();
    if (!rulesText) { toast('请先在「规则 / 背景」导入若干规则书或设定内容，再让 AI 依据它生成模板', 'err'); return; }
    toast('AI 正在依据现有规则/设定归纳人物卡模板…');
    try {
      const r = await window.api.aiGenTemplateForRules(clipHeadTail(rulesText, 16000));
      if (!r || !r.ok) { toast((r && r.error) || '生成失败，请检查 AI 配置', 'err'); return; }
      const t = r.template || {};
      if (!t.fields || !Array.isArray(t.fields.pcs) || !t.fields.pcs.length) { toast('AI 未归纳出有效字段集', 'err'); return; }
      if (!S.settings.templates) S.settings.templates = [];
      const id = 'tpl_' + Date.now().toString(36);
      t.id = id; t.builtin = false;
      S.settings.templates.push(t);
      KP.set('editFieldTpl', id);
      persist(); paintFieldEditor(kind || S.editFieldKind);
      toast('已生成模板「' + (t.name || '自定义模板') + '」（' + t.fields.pcs.length + ' 个字段），可在新建/编辑卡片或 AI 生成时选用', 'ok');
    } catch (e) { toast('生成模板失败：' + ((e && e.message) || e), 'err'); }
  }
  function fieldOptsChanged() {}

  let _selSeq = 0;
  function _newKey() { _selSeq++; return 'field' + _selSeq; }
  function _rfRow() {
    const k = _newKey();
    return `<div class="fieldrow" data-fid="x${k}">
      <input style="flex:0 0 84px" data-f="l" placeholder="显示名">
      <input style="flex:0 0 92px" data-f="k" placeholder="键(英文)">
      <select data-f="t" style="flex:0 0 92px">${['text','textarea','number','select','tags'].map(t => `<option value="${t}">${t}</option>`).join('')}</select>
      <input style="flex:0 0 132px" data-f="opts" placeholder="枚举用校验(逗号分隔)">
      <label style="flex:0 0 96px;font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" data-f="gm" title="勾选后此字段为 GM 专属，玩家投放物会隐藏">GM 专属</label>
      <button class="ghost" onclick="WB.delField(-1)">删</button></div>`;
  }
  function delField(i) {
    const rows = Array.from(document.querySelectorAll('#fieldEditor .fieldrow'));
    const row = i === -1 ? rows[rows.length - 1] : rows[i];
    if (row) row.remove();
  }
  function fieldUp(i) {
    const rows = Array.from(document.querySelectorAll('#fieldEditor .fieldrow'));
    if (i <= 0) return; const r = rows[i]; const p = rows[i - 1];
    p.parentNode.insertBefore(r, p);
  }
  function fieldDown(i) {
    const rows = Array.from(document.querySelectorAll('#fieldEditor .fieldrow'));
    if (i >= rows.length - 1) return; const r = rows[i]; const n = rows[i + 1];
    n.parentNode.insertBefore(n, r);
  }

    return { renderSettings, setSettingsTab, setAiFlag, paintArchives, paintBackups, paintSnapshots, paintDataInfo, storeName_Fallback, createArchive, switchArchive, dupArchive, delArchive, restoreBackup, restoreSnapshot, saveAppName, saveNarrStyle, saveAiChunkParams, setAiSceneAutoSkip, saveAutoBackup, importLegacy, renderDataSteward, dsRefresh, dsBackupNow, dsOpenFolder, dsExportFull, dsImportFull, dsRestoreBackup, dsRestoreSnapshot, getLocalPromptDefaults, loadPromptEditor, savePrompts, loadPromptHub, hubResetMaster, hubResetScene, hubStyleChange, hubSave, hubViewMemory, hubSaveMemory, hubClearMemory, promptVersionList, promptCompare, promptRestoreVersion, diffLines, resetPrompt, fldSchema, fldWrite, readFieldsRows, editorTemplates, paintFieldEditor, setFieldTpl, saveFields, saveAsTemplate, aiBuildTemplate, fieldOptsChanged, _newKey, _rfRow, delField, fieldUp, fieldDown };
  };
})();
