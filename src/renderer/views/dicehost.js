'use strict';
/* 骰娘鉴定 / 骰娘板块（自 app.js 抽出 · P5-10）
 * 只搬 UI 编排：投骰面板 diceBoardHTML、事件委托 bindDice、历史与结果渲染、
 * 骰娘板块 renderDiceHost 与内核状态徽标的实时刷新（dhLivePaint / dhRefresh / 轮询）。
 * 骰娘指令语义、dice-core 解析与投掷、QQ / OneBot 通道全部留在原处，本模块一行未改。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - 投骰动作（rollExpr / rollQuick / cocJudgeBtn / dndJudgeBtn / setDiceRule / setDiceAi）
 *    仍在 app.js，由本模块按事件分发调用注入的入口。
 *  - 骰娘内核状态对象由 app.js 持有（QQ / 插件等面板同时读写），本模块以 DH 引用同一份。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.dicehost = function (KP) {
    const {
      q, esc, contentInner, S, toast, helpTip,
      readDiceAiPort, diceAiSwitches, diceAiActiveCfg, diceAiCapable,
      setDiceRule, setDiceAi, rollExpr, rollQuick, cocJudgeBtn, dndJudgeBtn,
      diceHostState
    } = KP;

  /* ========== 骰娘鉴定视图 ========== */
  /* 骰娘投骰面板（供 本地掷骰视图 与 骰娘板块共用）：含 规则库/自定义投掷/CoC·DnD 检定/
   * AI 定向判定/人物卡 Excel/独立 AI 端口/最近记录。交互统一走 bindDice 的常驻事件委托。 */
  function diceBoardHTML(title) {
    const sel = S.settings.dice || {};
    const rule = sel.rule || 'coc';
    /* 骰娘 AI 只认自己的总开关 + AI 中枢/独立端口，不再引用工作台 AI 凭证。 */
    const aiPort = readDiceAiPort();                       // 旧端口表单仍在 AI 判定区里（中枢的后备）
    const aiSw = diceAiSwitches();
    const aiReady = aiSw.enabled && !!diceAiActiveCfg();   // 中枢有启用模型 或 旧端口已启用
    const aiOn = aiSw.enabled;
    const hist = (S.settings.diceLog || []).slice(0, 12);
    let html = title || '';
    html += `<div class="dicepanel">`;
    // 规则切换（事件绑定见 bindDice，保证首次点击即生效）
    html += `<div class="toolbar"><b>规则库</b>
      <button class="dice-rule${rule === 'plain' ? '' : ' ghost'}" data-rule="plain">通用</button>
      <button class="dice-rule${rule === 'coc' ? '' : ' ghost'}" data-rule="coc">CoC 7th</button>
      <button class="dice-rule${rule === 'dnd' ? '' : ' ghost'}" data-rule="dnd">DnD 5e</button>
      <span class="grow"></span>
      <label class="ai-toggle"><input type="checkbox" id="diceAi" ${aiOn ? 'checked' : ''}> AI 判定</label></div>`;

    // 通用/自定义投掷区：任意规则下都可自定义输入并投掷，常见骰子点击即掷
    html += `<div class="dicebox"><div class="dsec">🎲 常用骰 · 自定义投掷</div>
      <div class="row"><label>自定义投掷（NdM±X，如 2d6、1d20+3、1d100、3d6+2）</label>
      <input id="diceExpr" value="${esc(sel.expr || '1d20')}" placeholder="NdM±X" style="font-family:monospace;font-size:15px"></div>
      <div class="toolbar"><button id="diceRollBtn">⚀ 投掷</button>
        <button class="ghost dicequick" data-die="1d4">d4</button>
        <button class="ghost dicequick" data-die="1d6">d6</button>
        <button class="ghost dicequick" data-die="1d8">d8</button>
        <button class="ghost dicequick" data-die="1d10">d10</button>
        <button class="ghost dicequick" data-die="1d12">d12</button>
        <button class="ghost dicequick" data-die="1d20">d20</button>
        <button class="ghost dicequick" data-die="1d100">d100</button>
        <span class="grow"></span><span class="hint">常见骰子点击即掷</span></div></div>`;

    // 规则定向检定
    if (rule === 'coc') {
      html += `<div class="dicebox"><div class="dsec">🎯 CoC 7th 检定</div>
        <div class="row" style="display:flex;gap:12px"><div style="flex:1"><label>技能/属性值（目标值 1-99）</label>
        <input id="diceCocTarget" type="number" min="1" max="99" value="${sel.cocTarget || 50}"></div>
        <div style="flex:1"><label>检定骰</label><input id="diceCocRoll" value="${esc(sel.cocRoll || '1d100')}"></div></div>
        <div class="toolbar"><button id="cocJudgeBtn">🎯 CoC 检定</button><span class="hint">1 大成功 · ≤1/5 极难 · ≤1/2 困难 · ≤目标普通 · ≥96 大失败</span></div></div>`;
    } else if (rule === 'dnd') {
      html += `<div class="dicebox"><div class="dsec">🎯 DnD 5e 检定</div>
        <div class="row" style="display:flex;gap:12px">
        <div style="flex:1"><label>属性调整值（mod，可为负）</label><input id="diceDndMod" type="number" value="${sel.dndMod != null ? sel.dndMod : 0}"></div>
        <div style="flex:1"><label>难度等级 DC</label><input id="diceDndDc" type="number" value="${sel.dndDc || 10}"></div>
        <div style="flex:1"><label>优势/劣势</label><select id="diceDndAdv"><option value="0" ${!sel.dndAdv ? 'selected' : ''}>普通</option><option value="1" ${sel.dndAdv === 1 ? 'selected' : ''}>优势</option><option value="-1" ${sel.dndAdv === -1 ? 'selected' : ''}>劣势</option></select></div></div>
        <div class="toolbar"><button id="dndJudgeBtn">🎯 DnD 检定</button><span class="hint">d20+mod ≥ DC；自然 20/1 大成功/大失败</span></div></div>`;
    }
    html += `</div>`;

    // 结果显示区
    html += `<div class="dsec" style="margin:14px 0 0">掷骰结果</div>
      <div id="diceOut" class="diceout">${S.settings.diceLast ? renderDiceResult(S.settings.diceLast) : '<div class="empty">投掷 / 检定结果将显示在这里</div>'}</div>`;

    // AI 定向判定 + 人物卡 Excel
    html += `<details class="diceai"><summary class="dsec" style="margin:0;cursor:pointer;list-style:none">🎭 AI 定向判定 <span class="hint" style="font-family:var(--font);font-weight:400;letter-spacing:0">可导入人物卡 Excel；模型在「AI 中枢」或下方独立端口配置</span></summary>
      <div class="airow"><label class="file-label"><input type="file" id="sheetFile" accept=".xlsx,.xls,.csv" hidden onchange="WB.readSheet(this)">
        <span class="ghost filebtn">📄 选择人物卡 Excel</span></label>
        <span id="sheetState" class="hint">${S.settings.sheetName ? '已加载：' + esc(S.settings.sheetName) : '未加载人物卡'}</span>
        <span class="grow"></span><button class="ghost" onclick="WB.sheetUsage()">字段说明</button></div>
      <div id="sheetPreview" class="sheetprev">${S.settings.sheetRow ? esc(S.settings.sheetRow) : ''}</div>
      <div class="airow"><label>本次要判定的事项（动作目标，如“潜行躲过守卫 / 对抗检定”）</label>
        <input id="diceTask" placeholder="例：守夜时用潜行溜过卫兵 / 使用力量推开石门" value="${esc(sel.task || '')}"></div>
      <div class="airow"><label>可选：人物卡匹配关键字（留空则让 AI 选）</label>
        <input id="diceChar" placeholder="例：李凡 / 默认人物" value="${esc(sel.char || '')}"></div>
      <div class="toolbar"><button ${aiReady ? '' : 'disabled title="需先在「AI 中枢」添加启用模型，或启用骰娘「独立 AI 端口」"'} onclick="WB.aiJudge()">🤖 AI 定向判定</button>
        <button class="ghost" onclick="WB.aiJudgeExplain()">📋 解释判定</button><span class="hint">接 AI 后按人物卡属性算调整值并针对性投骰</span></div>
      <div id="aiJudgeOut" class="diceout"></div>

      <!-- 独立 AI 端口（骰娘专用）：AI 中枢的后备通道，独立于工作台全局 AI -->
      <div class="airow ai-port" style="border-top:1px dashed var(--line);padding-top:10px;margin-top:6px">
        <b>🤖 独立 AI 端口（骰娘专用 · 后备）</b><span class="grow"></span>
        <label class="ai-toggle"><input type="checkbox" id="diceAiPortOn" ${aiPort.enabled ? 'checked' : ''} onchange="WB.diceAiPortSave()"> 启用</label></div>
      <div class="airow"><label>接口地址（OpenAI 兼容，本地如 Ollama http://127.0.0.1:11434/v1）</label>
        <input id="diceAiPortBase" placeholder="http://127.0.0.1:11434/v1" value="${esc(aiPort.base || '')}" style="font-family:monospace"></div>
      <div class="airow ai2"><label>API Key（本地可留空）</label>
        <input id="diceAiPortKey" type="password" value="${esc(aiPort.key || '')}">
        <label>模型名</label><input id="diceAiPortModel" value="${esc(aiPort.model || '')}" placeholder="模型名，" style="width:180px"></div>
      <div class="toolbar"><button class="ghost" onclick="WB.diceAiPortSave()">💾 保存端口</button>
        <button class="ghost" onclick="WB.diceAITest()">🔍 测试连接</button>
        <span id="diceAiPortState" class="hint">${aiPort.enabled && aiPort.base ? '已启用独立端口（AI 中枢有启用模型时仅作后备）' : '未启用；骰娘 AI 可改用「AI 中枢」的模型'}</span></div>
    </details>`;

    // 历史
    html += `<div class="dicehist"><h3>最近记录</h3><div id="diceHistList">${hist.length ? hist.map(diceHistRow).join('') : '<div class="empty">暂无投掷记录</div>'}</div></div>`;
    return html;
  }

  function renderDice() {
    contentInner(diceBoardHTML(`<div class="page-title"><h2>骰娘鉴定${helpTip('tools', '支持哪些规则、表达式怎么写、AI 判定怎么用')}</h2>
      <span class="hint">离线通用投掷 · 规则检定 · 可接 AI 或人物卡 Excel 定向判定</span></div>`));
    bindDice();
  }
  /* 当前所在视图刷新：在「骰娘板块」里操作时整体刷回骰娘板块(含引擎卡)，否则刷本地掷骰视图 */
  function diceViewRefresh() { if (S.view === 'dicehost') renderDiceHost(); else renderDice(); }

  /* 骰子交互统一采用「常驻容器事件委托」：只在首次进入骰娘视图时在 #content 上挂一次监听，
   * 之后由事件冒泡按目标 id/类名分发。避免了反复进出骰娘页对新建节点做逐元素重复查找与重复绑定。 */
  let _diceDeleg = false;
  function bindDice() {
    if (_diceDeleg) return; // #content 常驻，委托监听只挂一次
    _diceDeleg = true;
    const cont = q('content');
    cont.addEventListener('click', (e) => {
      const t = e.target; if (!t) return;
      const r = (t.closest && t.closest('.dice-rule')); if (r) { setDiceRule(r.dataset.rule); return; }
      const qk = (t.closest && t.closest('.dicequick')); if (qk) { rollQuick(qk.dataset.die); return; }
      const id = t.id || (t.closest && t.closest('[id]') && t.closest('[id]').id) || '';
      if (id === 'diceRollBtn') rollExpr();
      else if (id === 'cocJudgeBtn') cocJudgeBtn();
      else if (id === 'dndJudgeBtn') dndJudgeBtn();
    });
    cont.addEventListener('change', (e) => { if (e.target && e.target.id === 'diceAi') setDiceAi(e.target.checked); });
    cont.addEventListener('keydown', (e) => {
      const t = e.target; if (!t || !t.id) return;
      if (t.id === 'diceExpr' && e.key === 'Enter') { e.preventDefault(); rollExpr(); }
      else if ((t.id === 'diceCocTarget' || t.id === 'diceCocRoll') && e.key === 'Enter') { e.preventDefault(); cocJudgeBtn(); }
    });
  }
  function diceHistRow(e) {
    const t = new Date(e.t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    return `<div class="drow"><span class="dt">${t}</span><span class="dexpr">${esc(e.expr || '')}</span>
      <span class="dres">${esc(e.summary || '')}</span>${e.grade ? `<span class="dgrade ${gradeCls(e.grade)}">${esc(e.grade)}</span>` : ''}<span class="grow"></span>
      <button class="ghost small rmrow" onclick="WB.delDiceLog('${e.id}')">✕</button></div>`;
  }
  function gradeCls(g) {
    return (g && String(g).indexOf('大成功') !== -1) ? 'gok' : (g && String(g).indexOf('成功') !== -1) ? 'gwin' : ((g && String(g).indexOf('失败') !== -1) ? 'gfail' : '');
  }
  function renderDiceResult(r) {
    if (!r) return '';
    let m = `<div class="dreshead"><b>${esc(r.title || '结果')}</b><span class="grow"></span><span class="dexpr">${esc(r.expr || '')}</span></div>`;
    m += `<div class="drestotal">${esc(r.totalView || r.total || 0)}</div>`;
    if (r.rolls) m += `<div class="drolls">点数：${r.rolls.map(v => `<span class="dr">${v}</span>`).join('')}${r.mod ? ` <span class="hint">mod ${r.mod > 0 ? '+' : ''}${r.mod}</span>` : ''}</div>`;
    if (r.grade) m += `<div class="dgrade big ${gradeCls(r.grade)}">${esc(r.grade)}</div>`;
    if (r.note) m += `<div class="dnote">${esc(r.note)}</div>`;
    return m;
  }

  /* 骰娘板块的引擎状态对象仍由 app.js 持有（QQ / 插件面板同时读写），这里用同一份引用 */
  const DH = diceHostState;
  const DH_STATE = {
    stopped: ['stopped', '已停止', 'dim'],
    starting: ['starting', '启动中…', 'run'],
    running: ['running', '运行中', 'ok'],
    error: ['error', '异常', 'fail']
  };
  function dhState() {
    const st = (DH.status && DH.status.state) || 'stopped';
    return DH_STATE[st] || DH_STATE.stopped;
  }
  function dhClock(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function dhGlobalNow() {
    return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  async function dhRefresh(silent) {
    if (DH.refreshing) return;
    DH.refreshing = true;
    try {
      if (!window.api || !window.api.diceCore) return;
      const st = await window.api.diceCore.engine.status();
      DH.status = st;
      dhLivePaint();
    } catch (_) { DH.lastEvent = Date.now(); dhLivePaint(); }
    finally { DH.refreshing = false; }
  }
  /* 仅更新引擎状态徽标，不整体重绘正文 */
  function dhLivePaint() {
    const chip = q('dhStateChip');
    if (chip) {
      const [k, label, cls] = dhState();
      chip.className = 'dh-chip ' + cls;
      chip.innerHTML = `<i class="dh-dot ${cls}"></i>${esc(label)}`;
    }
  }
  function dhStartPoll() {
    if (DH.timer) return;
    DH.timer = setInterval(() => { if (S.view === 'dicehost' && window.api && window.api.diceCore) dhRefresh(true); }, 4000);
  }
  function renderDiceHost() {
    dhStartPoll();
    if (!DH._sub) {
      DH._sub = true;
      try {
        if (window.api && window.api.diceCore) {
          window.api.diceCore.onEngineEvent((v) => { DH.lastEvent = Date.now(); dhRefresh(true); });
          window.api.diceCore.onWorkspaceChanged((v) => { toast('骰娘已改写工作台数据（' + (v && v.action || '') + '），已同步', 'ok'); });
        }
      } catch (_) {}
    }
    const api = !!(window.api && window.api.diceCore);
    let html = `<div class="page-title"><h2>骰娘</h2>
      <span class="hint">内嵌骰娘内核 ＋ 本地投骰 / AI 定向判定 / 人物卡 / 插件工坊，全功能一体</span></div>`;
    if (!api) {
      html += `<div class="setcard"><div class="empty">当前环境未暴露骰娘接口（请通过桌面版打开本页面）。</div></div>`;
      contentInner(html); return;
    }
    const st = DH.status || {};

    html += `<div class="dhgrid">`;

    /* 左：内核状态（M3：内核内嵌、随应用自动启动，无独立托管进程） */
    html += `<div class="dh-card dh-main">
      <div class="dh-head"><b>🧠 骰娘内核</b><span class="grow"></span>
        <span class="dh-chip ${dhState()[2]}" id="dhStateChip"><i class="dh-dot ${dhState()[2]}"></i>${esc(dhState()[1])}</span></div>
      <div class="dh-row"><span class="lbl">引擎</span><span class="val">dice-core（内置 · 随应用运行）</span></div>
      <div class="dh-row"><span class="lbl">插件</span><span class="val">${st.plugins != null ? st.plugins + ' 个启用' : '—'}</span></div>
      <div class="dh-row"><span class="lbl">版本</span><span class="val">${esc(st.version || '—')}</span></div>
      ${st.error ? `<div class="dh-err">⚠ ${esc(st.error)}</div>` : ''}
      <div class="dh-note">M3 起骰娘内核<b>内嵌于应用</b>，随应用自动运行、无独立托管进程，不再需要单独定位内核目录或启动引擎。下方「本地投骰 / AI / 人物卡」与「分区 5 插件工坊 / AI 生成向导」即为全部功能。</div>
    </div>`;

    /* 右：本地掷骰端到端状态 */
    html += `<div class="dh-card">
      <div class="dh-head"><b>🎲 本地投骰 / AI / 人物卡</b><span class="grow"></span><span class="hint">下方面板即为全部功能</span></div>
      <div class="dh-row"><span class="lbl">规则库</span><span class="val">${esc((S.settings.dice && S.settings.dice.rule) || 'coc')}</span></div>
      <div class="dh-row"><span class="lbl">AI 判定</span><span class="val">${diceAiCapable() ? '可用' : '未配置（需启用骰娘独立 AI 端口）'}</span></div>
      <div class="dh-row"><span class="lbl">人物卡</span><span class="val">${S.settings.sheetName ? '已加载：' + esc(S.settings.sheetName) : '未加载'}</span></div>
      <div class="dh-row"><span class="lbl">累计投掷</span><span class="val">${(S.settings.diceLog || []).length} 次</span></div>
      <div class="dh-ctrl">
        <button class="ghost" onclick="WB.diceAiPortSave()">🤖 独立 AI 端口</button>
        <button class="ghost" onclick="WB.diceClearLog()" title="清空最近记录">🔄 清空记录</button>
      </div>
    </div></div>`;

    /* 完整掷骰面板（本地功能全套） */
    html += `<div class="dh-board">${diceBoardHTML('')}</div>`;

    /* 说明 */
    html += `<div class="dh-card" style="margin-top:14px"><ol class="dh-help">
      <li>「骰娘」板块分为<b>内嵌内核</b>与<b>本地投骰</b>两半：规则库（通用/CoC 7th/DnD 5e）、自定义与快捷投掷、定向检定、AI 定向判定、人物卡 Excel、独立 AI 端口、历史记录。</li>
      <li>独立 AI 端口：在下方「AI 定向判定 - 独立 AI 端口」配置一个 OpenAI 兼容端点（如本地 Ollama），启用后 AI 判定<b>独立走此端口</b>，不依赖工作台全局 AI。</li>
      <li>群内 <code>.kp</code> 指令读写工作台数据、<code>.ai</code> 指令定向判定均由内嵌内核处理，界面实时刷新。全部本地功能<b>完全离线可玩</b>。</li>
    </ol></div>`;

    contentInner(html);
    bindDice();
    dhLivePaint();
    dhRefresh(true); // 首次进入立即拉取一次真实状态
  }
    return {
      diceBoardHTML, renderDice, renderDiceHost, diceViewRefresh, bindDice,
      diceHistRow, gradeCls, renderDiceResult,
      DH_STATE, dhState, dhClock, dhGlobalNow, dhRefresh, dhLivePaint, dhStartPoll
    };
  };
})();
