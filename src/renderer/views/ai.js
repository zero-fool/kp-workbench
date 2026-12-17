'use strict';
/* AI 视图（自 app.js 抽出）：AI 用量面板、AI 配置页、AI 人设（角色卡）、
 * 骰娘 AI 三页（功能开关 / 中枢模型 / 对话与记忆）——只搬 UI 与表单编排。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - 不动 AI 端点、提示词逻辑与调用链：aiSend / aiGen / aiTestCfg / aiJudge / aiBuildTemplate /
 *    aiCostOf / aiBudget* / 主进程 ai* 通道（经 preload 暴露）全部仍由 app.js 与主进程契约提供；
 *    本模块只负责渲染与读写 settings.ai / settings.dice.aiSwitches 等表单字段。
 *  - 密钥只存在 S.settings.ai.apiKey（本地配置），本模块不打印、不上屏、不写日志；
 *    输入框始终以 type=password 渲染，仅「显示/隐藏」按钮临时切换。
 *  - S 是只读视图：顶层写走 KP.set（activeProfile），嵌套配置对象原地改。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.ai = function (KP) {
    const {
      q, esc, escJs, contentInner, S, toast, persist, uid, CH, DATA_TYPE, val,
      fmtClock, fmtClockAt, fmtNum, helpTip, closeModal, appConfirm, updateTopProfile, switchView,
      aiPricePresetFor, aiBudgetCfg, aiCostOf, aiMoney, aiUsageBadgeRefresh, aiBudgetWarnedReset,
      aiBudgetPresetApply, aiBudgetSave, aiTestCfg, toggleAiKey, toggleFbKey,
      paintLongMemoryList, addLongMemory, paintUserPrefsList, addUserPref,
      rollDice, readDiceAiPort, diceAiChat, dwApi, delPersona, togglePersona,
      /* 以下常量/工具仍住在 app.js 闭包（内容过滤规则与预算预设由 app.js 渲染共用），只读取注入 */
      AI_PRICE_PRESETS, chk
    } = KP;

  async function aiOpenUsagePanel() {
    let data = null;
    try { data = (window.api && window.api.aiUsage) ? await window.api.aiUsage() : null; } catch (_) { data = null; }
    /* B-3 服务商健康度：按模型汇总最近窗口请求数/成功率/平均延迟/最近状态 */
    let health = null;
    try { if (window.api && window.api.healthStats) { const hr = await window.api.healthStats(1); health = (hr && hr.ok) ? hr.health : null; } } catch (_) { health = null; }
    /* U5-4 用量报表：按任务/日期/模型聚合（主进程一次算好，渲染层只管展示与导出） */
    let report = null;
    try { if (window.api && window.api.aiUsageReport) report = await window.api.aiUsageReport(); } catch (_) { report = null; }
    const uCost = (r) => ((r.promptTokens || 0) / 1e6 * budget.inPrice + (r.completionTokens || 0) / 1e6 * budget.outPrice);
    const repRows = (dim, rows) => (rows || []).map(r => `<tr>
        <td style="padding:5px 8px">${esc(r.key || '未知')}</td>
        <td style="padding:5px 8px">${r.calls}${r.errs ? ` <span class="hint">（败 ${r.errs}${r.timeouts ? ' / 超时 ' + r.timeouts : ''}）</span>` : ''}</td>
        <td style="white-space:nowrap;padding:5px 8px">${fmtNum(r.promptTokens)} / ${fmtNum(r.completionTokens)} / <b>${fmtNum(r.totalTokens)}</b></td>
        <td style="white-space:nowrap;padding:5px 8px">${fmtClock(r.msSum)}</td>
        <td style="white-space:nowrap;padding:5px 8px">${aiMoney(uCost(r))}</td>
      </tr>`).join('');
    const repTable = (head, rows) => (rows ? `<table class="tbl" style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr>${head.map(h => `<th style="text-align:left;padding:5px 8px">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>` : '<div class="hint" style="padding:4px 2px">暂无数据</div>');
    const w = (S.settings && S.settings.aiUsageWindow) || 3600e3;
    /* U2-5：首次打开时按当前配置的模型自动猜一个价格预设，省得用户手填 */
    const budget = aiBudgetCfg();
    if (!budget.preset) {
      const p = aiPricePresetFor(S.settings.ai && S.settings.ai.model);
      if (p) { budget.preset = p.key; budget.inPrice = p.in; budget.outPrice = p.out; persist(); }
    }
    const budgetCost = aiCostOf(data, budget);
    const budgetRatio = Number(budget.limit) > 0 ? budgetCost / Number(budget.limit) : 0;
    const mask = q('modalMask'); const box = q('modalBox');
    let listRows;
    const entries = (data && data.entries) ? data.entries.concat().reverse() : [];
    if (!entries.length) listRows = '<div class="empty">本轮尚无 AI 调用。去跑一次资料生成 / 地图 / 对话等即可在此看到用量。</div>';
    else {
      listRows = entries.map(it => {
        const status = it.cancelled ? '<span style="color:var(--warn)">已取消</span>' : (it.error ? '<span style="color:var(--danger-ink)">失败' + (it.status ? ' ' + it.status : '') + '</span>' : '<span style="color:var(--ok);opacity:.85">成功</span>');
        const toks = (typeof it.totalTokens === 'number') ? fmtNum(it.promptTokens || 0) + '/' + fmtNum(it.completionTokens || 0) + '/' + fmtNum(it.totalTokens) : '<span class="hint">—</span>';
        return `<tr><td style="white-space:nowrap;padding:5px 8px">${fmtClockAt(it.at)}</td><td style="padding:5px 8px">${esc(it.label || 'AI')}</td><td style="white-space:nowrap;padding:5px 8px">${fmtClock(it.ms || 0)}</td><td style="white-space:nowrap;padding:5px 8px">${toks}</td><td style="white-space:nowrap;padding:5px 8px">${status}</td></tr>`;
      }).join('');
    }
    box.innerHTML = `<h3>🧮 AI 用量</h3>
      <div class="note">记录每次 AI 请求的耗时与 token 用量，让成本可见。统计时段可切换，切换即重新计。</div>
      <div class="toolbar" style="flex-wrap:wrap;margin:10px 0">
        <span class="hint">统计时段：</span>
        <button class="${w === 600e3 ? '' : 'ghost'}" onclick="WB.aiUsageSetWindow(600000)">近 10 分钟</button>
        <button class="${w === 3600e3 ? '' : 'ghost'}" onclick="WB.aiUsageSetWindow(3600000)">近 1 小时</button>
        <button class="${w === 86400e3 ? '' : 'ghost'}" onclick="WB.aiUsageSetWindow(86400000)">近 1 天</button>
        <button class="${w === 0 ? '' : 'ghost'}" onclick="WB.aiUsageSetWindow(0)">全部</button>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div class="usage-chip"><b>${fmtNum(data ? data.calls : 0)}</b> 次调用</div>
        <div class="usage-chip"><b>${fmtNum(data ? data.totalTokens : 0)}</b> token <span class="hint">(入 ${fmtNum(data ? data.promptTokens : 0)} / 出 ${fmtNum(data ? data.completionTokens : 0)})</span></div>
        <div class="usage-chip"><b>${fmtNum(data ? data.msSum : 0)}</b> 总耗时</div>
        <div class="usage-chip"><b>${aiMoney(budgetCost)}</b> 估算花费${budget.limit > 0 ? `<span class="hint"> / 预算 ${aiMoney(budget.limit)}</span>` : ''}</div>
      </div>
      ${budget.limit > 0 ? `<div style="margin-bottom:12px">
        <div class="ai-budget-bar"><div class="ai-budget-fill ${budgetRatio >= 1 ? 'over' : (budgetRatio >= (Number(budget.warn) || 80) / 100 ? 'warn' : '')}" style="transform:scaleX(${Math.max(0, Math.min(1, budgetRatio))})"></div></div>
        <div class="hint" style="margin-top:4px">已用 ${aiMoney(budgetCost)} / ${aiMoney(budget.limit)}（${Math.round(budgetRatio * 100)}%）${budgetRatio >= 1 ? ' · <b style="color:var(--danger-ink)">已超预算</b>' : (budgetRatio >= (Number(budget.warn) || 80) / 100 ? ' · <b style="color:var(--warn)">接近预算</b>' : '')}</div>
      </div>` : ''}
      <details class="ai-budget-card">
        <summary>💰 费用估算与预算设置</summary>
        <div class="note" style="margin:8px 0">单价按<strong>元 / 百万 token</strong>填写，费用为<strong>估算值</strong>，仅供参考，实际以服务商账单为准。</div>
        <div class="row" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
          <label style="display:flex;flex-direction:column;gap:4px">价格预设
            <select id="aiBudgetPreset" onchange="WB.aiBudgetPresetApply()">
              <option value="">— 手动填写 —</option>
              ${AI_PRICE_PRESETS.map(p => `<option value="${p.key}"${budget.preset === p.key ? ' selected' : ''}>${esc(p.label)}（入 ${p.in} / 出 ${p.out}）</option>`).join('')}
            </select></label>
          <label style="display:flex;flex-direction:column;gap:4px">输入单价<input id="aiBudgetIn" type="number" min="0" step="0.01" value="${budget.inPrice}" style="width:100px"></label>
          <label style="display:flex;flex-direction:column;gap:4px">输出单价<input id="aiBudgetOut" type="number" min="0" step="0.01" value="${budget.outPrice}" style="width:100px"></label>
          <label style="display:flex;flex-direction:column;gap:4px">预算上限（元，0=不限）<input id="aiBudgetLimit" type="number" min="0" step="0.1" value="${budget.limit}" style="width:120px"></label>
          <label style="display:flex;flex-direction:column;gap:4px">告警阈值（%）<input id="aiBudgetWarn" type="number" min="1" max="100" step="1" value="${budget.warn}" style="width:90px"></label>
          <button onclick="WB.aiBudgetSave()">保存</button>
        </div>
      </details>
      ${health && health.list && health.list.length ? `<details class="ai-budget-card" style="margin-top:8px">
        <summary>📈 AI 服务健康度（近 1 天，按模型）</summary>
        <div class="note" style="margin:8px 0">请求数越多越可信；成功率低于 80% 或最近状态为异常时，建议检查「AI 配置」或切换模型。</div>
        <table class="tbl" style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:5px 8px">模型</th><th style="text-align:left;padding:5px 8px">请求</th><th style="text-align:left;padding:5px 8px">成功率</th><th style="text-align:left;padding:5px 8px">平均耗时</th><th style="text-align:left;padding:5px 8px">最近状态</th></tr></thead><tbody>
          ${health.list.map(h => `<tr>
            <td style="padding:5px 8px">${esc(h.model)}</td>
            <td style="padding:5px 8px">${h.calls}</td>
            <td style="padding:5px 8px">${h.success}%</td>
            <td style="padding:5px 8px">${fmtClock(h.avgMs)}</td>
            <td style="padding:5px 8px">${h.lastStatus === 'ok' ? '<span style="color:var(--ok)">正常</span>' : '<span style="color:var(--danger-ink)">异常</span>'}</td>
          </tr>`).join('')}
        </tbody></table>
      </details>` : ''}
      <details class="ai-budget-card" style="margin-top:8px">
        <summary>📊 用量报表（按任务 / 按日期 / 按模型）</summary>
        <div class="note" style="margin:8px 0">对当前用量日志做多维聚合：看哪类任务最烧 token、哪天用得最多。费用按上方单价设置估算；日志最多保留最近 500 条请求。</div>
        <div class="hint" style="margin:6px 0 2px">按任务类型</div>
        ${repTable(['任务', '调用', 'token（入/出/总）', '总耗时', '估算费用'], repRows('task', report && report.byTask))}
        <div class="hint" style="margin:10px 0 2px">按日期（最新在前）</div>
        ${repTable(['日期', '调用', 'token（入/出/总）', '总耗时', '估算费用'], repRows('day', report && report.byDay))}
        <div class="hint" style="margin:10px 0 2px">按模型</div>
        ${repTable(['模型', '调用', 'token（入/出/总）', '总耗时', '估算费用'], repRows('model', report && report.byModel))}
        <div class="toolbar" style="margin-top:10px">
          <button onclick="WB.aiUsageExportCsv()">⤓ 导出 CSV（Excel 可直开）</button>
        </div>
      </details>
      <div class="hint" style="margin-bottom:6px">最近明细（时间倒序，最多 500 条）：</div>
      <div style="max-height:44vh;overflow:auto;border:1px solid var(--line);border-radius:10px">
        <table class="tbl" style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:5px 8px">时间</th><th style="text-align:left;padding:5px 8px">任务</th><th style="text-align:left;padding:5px 8px">耗时</th><th style="text-align:left;padding:5px 8px">token(入/出/总)</th><th style="text-align:left;padding:5px 8px">状态</th></tr></thead><tbody>${listRows}</tbody></table>
      </div>
      <div class="foot">
        <button class="ghost" onclick="WB.closeModal()">关闭</button>
        <span class="grow"></span>
        <button class="danger" onclick="WB.aiUsageResetPanel()">清空本轮统计</button>
      </div>`;
    mask.hidden = false;
  }
  async function aiUsageSetWindow(ms) { (S.settings.aiUsageWindow = ms); try { if (window.api && window.api.aiUsageReset) await window.api.aiUsageReset(ms === 0 ? 86400e6 : ms); } catch (_) {} persist(); toast('统计时段已切换'); aiOpenUsagePanel(); }
  async function aiUsageResetPanel() { try { if (window.api && window.api.aiUsageReset) await window.api.aiUsageReset(0); } catch (_) {} aiBudgetWarnedReset(); aiUsageBadgeRefresh(true); toast('已清零本轮统计'); aiOpenUsagePanel(); }
  /* U5-4 用量报表 CSV 导出：任务/日期/模型三个维度一表导出，带 BOM，Excel 直接打开不乱码 */
  async function aiUsageExportCsv() {
    let rep = null;
    try { if (window.api && window.api.aiUsageReport) rep = await window.api.aiUsageReport(); } catch (_) { rep = null; }
    const dims = ['byTask', 'byDay', 'byModel'];
    if (!rep || !dims.some(d => (rep[d] || []).length)) { toast('暂无用量数据可导出', 'err'); return; }
    const b = aiBudgetCfg();
    const cost = (r) => ((r.promptTokens || 0) / 1e6 * (b.inPrice || 0) + (r.completionTokens || 0) / 1e6 * (b.outPrice || 0));
    const qq = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
    const lines = [['维度', '名称', '调用次数', '失败', '超时', '失败估算输入token', '输入token', '输出token', '总token', '总耗时ms', '估算费用(元)'].map(qq).join(',')];
    const dimName = { byTask: '任务', byDay: '日期', byModel: '模型' };
    for (const d of dims) for (const r of (rep[d] || [])) {
      lines.push([dimName[d], r.key, r.calls, r.errs, r.timeouts, r.estPromptTokens, r.promptTokens, r.completionTokens, r.totalTokens, r.msSum, cost(r).toFixed(4)].map(qq).join(','));
    }
    lines.push('');
    lines.push(qq('# 导出时间 ' + new Date().toLocaleString('zh-CN') + '；费用按当前单价设置估算（入 ' + (b.inPrice || 0) + ' / 出 ' + (b.outPrice || 0) + ' 元每百万 token）；用量日志最多保留最近 500 条请求'));
    const r2 = (window.api && window.api.saveCsv) ? await window.api.saveCsv('ai-usage-report.csv', lines.join('\r\n')) : null;
    if (r2 && r2.ok) toast('已导出：' + r2.path, 'ok');
    else if (r2 && r2.canceled) {}
    else toast('导出失败' + (r2 && r2.error ? '：' + r2.error : ''), 'err');
  }

  /* ========== AI 设定（角色卡） ========== */
  function renderPersona() {
    let html = `<div class="page-title"><h2>AI 设定</h2><span class="hint">每张卡片 = 人设 + 话风 + 设定；接口连接请在「AI 配置」统一设置</span></div>`;
    html += `<div class="toolbar"><button onclick="WB.editPersona('')">＋ 新建角色卡</button>
      <span class="grow"></span><span class="hint">当前接口：${(S.settings.ai && S.settings.ai.model) || '未配置（去 AI 配置）'}</span></div><div class="profiles">`;
    for (const p of S.profiles) {
      const act = S.activeProfile && S.activeProfile.id === p.id;
      html += `<div class="profile-card ${act ? 'active' : ''}">
        <div class="pname">${esc(p.name || '未命名')}</div>
        <div class="pdesc">${esc((p.persona || '').slice(0, 60))}${(p.persona || '').length > 60 ? '…' : ''}</div>
        <div class="pmeta">${act ? '● 使用中' : '○ 未启用'}</div>
        <div class="pf">${esc(((p.style || '') + '\n' + (p.setting || '')).trim().slice(0, 140)) || '<span style="color:var(--ink-faint)">未填写话风/设定</span>'}</div>
        <label class="toggle-row" style="margin:8px 0 2px">
          <input type="checkbox" ${act ? 'checked' : ''} onchange="WB.togglePersona('${p.id}', this.checked)">
          <span style="font-size:12px"><b>开启（套用此人设对话）</b><br><span class="hint" style="color:var(--ink-faint);font-size:11px">开启后 AI 使用此人设与使用者对话；同一时间仅一个生效</span></span></label>
        <div class="card-actions">
          <button class="ghost" onclick="WB.editPersona('${p.id}')">编辑</button>
          <button class="danger" onclick="WB.delPersona('${p.id}')">删除</button></div></div>`;
    }
    html += (S.profiles.length ? '' : '<div class="empty">还没有角色卡，点右上角「新建角色卡」创建一个含人设/话风/设定的 AI</div>');
    html += `</div>`;
    contentInner(html);
  }
  function editPersona(id) {
    const p = id ? S.profiles.find(x => x.id === id) : { name: '', persona: '', style: '', setting: '' };
    const mask = q('modalMask');
    q('modalBox').innerHTML = `<h3>${id ? '编辑' : '新建'} AI 角色卡</h3>
      <div class="row"><label>角色名（用于识别）</label><input id="pf_name" value="${esc(p.name)}"></div>
      <div class="row"><label>◇ 人设（身份 / 性格 / 生平 / 外貌）</label><textarea id="pf_persona" rows="5">${esc(p.persona)}</textarea></div>
      <div class="row"><label>◇ 话风（说话方式 / 语气规则 / 口头禅）</label><textarea id="pf_style" rows="4">${esc(p.style)}</textarea></div>
      <div class="row"><label>◇ 设定（世界观 / 规则 / 知识库 / 补充约束）</label><textarea id="pf_setting" rows="5">${esc(p.setting)}</textarea></div>
      <div class="note">接口地址 / 密钥 / 模型为全局配置，请在「AI 配置」中统一填写；本卡片只负责“人设、话风、设定”。</div>
      <div class="foot">
        <button class="ghost" onclick="WB.closeModal()">取消</button>
        <button onclick="WB.savePersona('${id}')">保存</button></div>`;
    mask.hidden = false;
  }
  function savePersona(id) {
    const read = () => ({
      name: val('pf_name').trim(), persona: val('pf_persona').trim(), style: val('pf_style').trim(),
      setting: val('pf_setting').trim()
    });
    if (id) {
      const i = S.profiles.findIndex(x => x.id === id);
      if (i >= 0) Object.assign(S.profiles[i], read());
    } else {
      const p = read(); p.id = uid();
      S.profiles.push(p);
      if (!S.activeProfile) { S.settings.activeProfileId = p.id; KP.set('activeProfile', p); }
    }
    closeModal(); persist(); switchView('persona'); updateTopProfile();
  }
  async function testPersona() { await aiTestCfg(); }

  /* ========== AI 配置（全局接口，独立一栏） ========== */
  /* 服务商预设：一键填入 baseUrl 与推荐模型，用户只需再粘 API Key。
   * 全部为兼容 OpenAI Chat Completions 格式的服务；本地 Ollama 可完全离线。 */
  const AI_PRESETS = [
    { id: 'deepseek', label: 'DeepSeek 深度求索', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keyUrl: 'https://platform.deepseek.com/api_keys', note: '性价比高、国内可直连，推荐新手首选。' },
    { id: 'qwen', label: '通义千问（阿里云百炼）', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyUrl: 'https://bailian.console.aliyun.com/', note: '使用“兼容 OpenAI”模式，地址须带 /compatible-mode/v1。' },
    { id: 'zhipu', label: '智谱 GLM', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', note: 'glm-4-flash 通常有免费额度，适合试用。' },
    { id: 'moonshot', label: '月之暗面 Kimi', base: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', keyUrl: 'https://platform.moonshot.cn/console/api-keys', note: '长文本处理见长，适合大剧本。' },
    { id: 'openai', label: 'OpenAI', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyUrl: 'https://platform.openai.com/api-keys', note: '需要可访问其网络环境的网络。' },
    { id: 'ollama', label: '本地 Ollama（完全离线）', base: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyUrl: 'https://ollama.com/download', note: '模型跑在本机，不联网也不消耗费用；API Key 随便填一个非空值即可。' }
  ];
  function aiPresetOf(id) { return AI_PRESETS.find(p => p.id === id) || null; }
  function applyAiPreset(id) {
    const p = aiPresetOf(id); if (!p) return;
    const b = q('aif_base'); if (b) b.value = p.base;
    const m = q('aif_model'); if (m) m.value = p.model;
    const link = q('aif_keylink');
    if (link) { if (p.keyUrl) { link.href = p.keyUrl; link.style.display = ''; } else { link.style.display = 'none'; } }
    const note = q('aif_preset_note'); if (note) note.textContent = p.note || '';
    toast('已填入「' + p.label + '」的地址与模型，请再填 API Key 并点「保存配置」');
    const k = q('aif_key'); if (k) k.focus();
  }
  /* AI 是否已配置完整（地址 / 密钥 / 模型三者齐备）。 */
  function aiReady() { const a = (S.settings && S.settings.ai) || {}; return !!(a.baseUrl && a.apiKey && a.model); }
  /* 统一的「未配置 AI 不影响离线功能」说明，用于 AI 相关界面顶部提示。 */
  function aiDegradeHTML() {
    return `<div class="setcard ai-degrade"><h4>AI 尚未配置（不影响离线功能）</h4>
      <div class="hint" style="line-height:1.7">掷骰 / 骰娘、资料建档与编辑、地图、关系网、战役日志、导入导出、备份等<b>全部离线可用</b>，不需要 AI。<br>
      配置 AI 后才会解锁：导入内容一键拆分登记、AI 生成资料卡、记录润色、地图草案、剧情建议等。上方选择服务商 → 填入 API Key → 点「保存配置」即可。</div></div>`;
  }
  function renderAIConf() {
    const ai = S.settings.ai || {};
    const ready = aiReady();
    let html = `<div class="page-title"><h2>AI 配置${helpTip('ai', 'AI 接口怎么填、去哪儿申请 Key')}</h2><span class="hint">全局接口地址 / 密钥 / 模型独立一栏；AI 助手、剧本解析、记录润色统一使用</span></div>
    ${ready ? '' : aiDegradeHTML()}
    <div class="setgrid">
      <div class="setcard"><h4>接口连接${helpTip('ai', '三步配好：选服务商 → 粘 Key → 保存并测试')}</h4>
        <div class="row"><label>快速配置：选择服务商，自动填入地址与推荐模型</label>
          <div class="toolbar" style="flex-wrap:wrap;gap:8px">
            <select id="aif_preset" onchange="WB.applyAiPreset(this.value)">
              <option value="">— 选择服务商（可选）—</option>
              ${AI_PRESETS.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}
            </select>
            <a id="aif_keylink" class="ghost small linkbtn" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer" style="display:none">获取 API Key ↗</a>
          </div>
          <div class="hint" id="aif_preset_note" style="margin-top:6px">选择后会自动填写下方两项，只需再粘 API Key。</div>
        </div>
        <div class="row"><label>接口地址 baseUrl（如 https://api.deepseek.com/v1）</label><input id="aif_base" value="${esc(ai.baseUrl || '')}" placeholder="https://api.deepseek.com/v1"></div>
        <div class="row"><label>模型 model</label><input id="aif_model" value="${esc(ai.model || '')}" placeholder="deepseek-chat"></div>
        <div class="row"><label>API Key</label><span class="keywrap"><input id="aif_key" type="password" value="${esc(ai.apiKey || '')}" autocomplete="off">
          <button class="ghost small" type="button" onclick="WB.toggleAiKey()" title="显示/隐藏密钥">👁</button></span>
          <div class="hint">密钥使用系统级加密保存在本机，不会以明文写入数据文件。</div></div>
        <div class="formgrid">
          <div class="row"><label>温度 temperature</label><input id="aif_temp" type="number" step="0.1" min="0" max="2" value="${ai.temperature != null ? ai.temperature : 0.6}"></div>
          <div class="row"><label>超时（秒）</label><input id="aif_to" type="number" min="10" value="${ai.timeoutMs != null ? Math.round(ai.timeoutMs / 1000) : 120}"></div>
        </div>
        <div class="row" style="margin-top:10px"><label>备用模型（容灾，可留空）${helpTip('ai', '主模型重试耗尽后自动切换备用重试一次')}</label>
          <div class="formgrid">
            <div class="row"><label>备用 baseUrl</label><input id="aif_fb_base" value="${esc((ai.fb && ai.fb.baseUrl) || '')}" placeholder="可留空，如 https://api.siliconflow.cn/v1"></div>
            <div class="row"><label>备用 model</label><input id="aif_fb_model" value="${esc((ai.fb && ai.fb.model) || '')}" placeholder="可留空"></div>
          </div>
          <div class="keywrap"><input id="aif_fb_key" type="password" value="${esc((ai.fb && ai.fb.apiKey) || '')}" autocomplete="off" placeholder="备用 API Key（三项填齐才启用容灾）">
            <button class="ghost small" type="button" onclick="WB.toggleFbKey()" title="显示/隐藏密钥">👁</button></div>
          <div class="hint">主模型网络错误 / 超时 / 限流 / 5xx 时自动换备用端点重试一次；请求次数与费用预算对备用同样生效。</div>
        </div>
        <div class="foot" style="margin-top:12px">
          <button class="ghost" onclick="WB.aiTestCfg()">测试连通</button>
          <span class="grow"></span>
          <button onclick="WB.saveAIConf()">保存配置</button></div>
        <div class="hint" style="margin-top:8px">配置仅保存在本机 data/ 文件内，不会上传到工作台之外。</div>
      </div>
      <div class="setcard"><h4>AI 行为开关</h4>
        <div style="display:grid;grid-template-columns:1fr;gap:12px">
          <label class="toggle-row" style="gap:10px">
            <input type="checkbox" id="aif_usePersona" ${chk(ai.usePersona !== false)}>
            <span><b>启用当前人设</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">AI 在对话时会遵循「AI 设定」中的人设、话风与世界观设定</span></span>
          </label>
          <label class="toggle-row" style="gap:10px">
            <input type="checkbox" id="aif_useLore" ${chk(ai.useLoreRef !== false)}>
            <span><b>自动引入背景/规则</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">每次对话时自动把「背景」「规则」实体里的内容整理给 AI 作为参考，保持设定连贯性</span></span>
          </label>
          <label class="toggle-row" style="gap:10px">
            <input type="checkbox" id="aif_allowTools" ${chk(!!ai.allowTools)}>
            <span><b>允许文件上传工具</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">开启后 AI 对话页可上传本地文本文件读取内容，并可将 AI 回复导出为新 txt 文件</span></span>
          </label>
          <label class="toggle-row" style="gap:10px">
            <input type="checkbox" id="aif_longMemory" ${chk(!!ai.longMemory)}>
            <span><b>启用长期记忆</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">保留重要的对话要点或设定，让 AI 在长对话中保持记忆连贯</span></span>
          </label>
          <label class="toggle-row" style="gap:10px">
            <input type="checkbox" id="aif_useUserPrefs" ${chk(ai.useUserPrefs !== false)}>
            <span><b>启用用户偏好记忆</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">在下方写下你的使用习惯、格式要求、期望风格等，AI 会优先遵守并在每次对话中贯彻</span></span>
          </label>
        </div>
      </div>
      <div class="setcard"><h4>用户偏好记忆（可编辑）</h4>
        <div class="hint" style="margin-bottom:8px">记录你的习惯、要求与期望风格（例如：“回复用口语、少用列表”“所有 NPC 名称用 xx 风格”“资料卡帮我标注来源”等）。会自动注入每次对话，可随时增删。</div>
        <div id="userPrefsList"></div>
        <button class="ghost" onclick="WB.addUserPref()" style="margin-top:8px">＋ 添加偏好条目</button>
      </div>
      <div class="setcard"><h4>长期记忆（可选，手动维护）</h4>
        <div class="hint" style="margin-bottom:8px">如需长期记忆，在这里逐条记录要点（会自动注入每次对话的 prompt）</div>
        <div id="longMemoryList"></div>
        <button class="ghost" onclick="WB.addLongMemory()" style="margin-top:8px">＋ 添加记忆条目</button>
      </div>
      <div class="setcard"><h4>使用说明</h4><div class="note">此连接用于：侧栏 / AI 助手的对话、剧本自动解析、记录润色成文。AI 的「人设 / 话风 / 设定」在「AI 设定」里单独配置。</div></div>
    </div>`;
    contentInner(html);
    paintLongMemoryList();
    paintUserPrefsList();
  }
  function saveAIConf() {
    const toS = Number(val('aif_to')) || 120;
    const prev = S.settings.ai || {};
    S.settings.ai = Object.assign({}, prev, {
      baseUrl: val('aif_base').trim().replace(/\/+$/, ''),
      apiKey: val('aif_key').trim(),
      model: val('aif_model').trim(),
      temperature: Number(val('aif_temp')) || 0.6,
      timeoutMs: toS * 1000,
      maxTokens: 2000,
      usePersona: (q('aif_usePersona') && q('aif_usePersona').checked) !== false,
      useLoreRef: (q('aif_useLore') && q('aif_useLore').checked) !== false,
      allowTools: !!(q('aif_allowTools') && q('aif_allowTools').checked),
      longMemory: !!(q('aif_longMemory') && q('aif_longMemory').checked),
      useUserPrefs: (q('aif_useUserPrefs') && q('aif_useUserPrefs').checked) !== false
    });
    /* U5-2：备用模型（容灾）——三项填齐才保存为有效备用连接 */
    const fbBase = val('aif_fb_base').trim().replace(/\/+$/, ''), fbModel = val('aif_fb_model').trim(), fbKey = val('aif_fb_key').trim();
    S.settings.ai.fb = (fbBase && fbModel && fbKey) ? { baseUrl: fbBase, apiKey: fbKey, model: fbModel, timeoutMs: toS * 1000 } : null;
    persist(); toast('AI 连接与行为配置已保存', 'ok'); switchView('aiconf');
  }

  /* ---- 骰娘 AI（功能开关 / 群聊行为 / 表情包库）：归入侧栏「骰娘 AI 设置」 ---- */
  /* 骰娘 AI 开关：直接读写本地存档 settings.dice.aiSwitches，与工作台 AI（settings.ai）完全分离。
   * 不经 IPC，因此不依赖骰娘是否开机；主进程每次调用骰娘 AI 时按存档实时判定。 */
  function diceAiSwitches() {
    if (!S.settings.dice) S.settings.dice = {};
    if (!S.settings.dice.aiSwitches) S.settings.dice.aiSwitches = {};
    const sw = S.settings.dice.aiSwitches;
    const def = { dice: true, optimize: true, interject: false, meme: true, kpAdvice: true };
    if (typeof sw.enabled !== 'boolean') sw.enabled = true;
    if (!sw.features || typeof sw.features !== 'object') sw.features = {};
    for (const k of Object.keys(def)) if (typeof sw.features[k] !== 'boolean') sw.features[k] = def[k];
    if (!Number.isFinite(Number(sw.interjectProb))) sw.interjectProb = 15;
    if (!Number.isFinite(Number(sw.memeProb))) sw.memeProb = 25;
    if (typeof sw.optimizePrompt !== 'string') sw.optimizePrompt = '';
    return sw;
  }
  const DICE_AI_FEATS = [
    { key: 'dice', label: '骰娘专属 AI 对话', hint: '.ai 指令发起的对话/定向判定，走独立开关；关闭则 .ai 直接给友好提示' },
    { key: 'optimize', label: '骰点文本优化', hint: '掷骰回复结合开团背景润色，更有剧情感（保留数值原义）' },
    { key: 'interject', label: '随机插话', hint: '以设定概率在回复后插一句骰娘本人的话（不消费太多 token，受插话概率控制）' },
    { key: 'meme', label: '表情包（偷表情）', hint: '收集群里 emoji/图片/文本图，插话时按概率附带；关闭则不附带已收集表情' },
    { key: 'kpAdvice', label: 'KP 建议', hint: '依据当前对局给 KP 生成建议（仅在本工作台界面展示，不对外发送）' }
  ];

  /* 骰娘 AI 设置 → AI 功能开关 */
  function renderDiceAI() {
    const html = `<div class="page-title"><h2>骰娘 AI 功能开关</h2>
      <span class="hint">专控「骰娘」运行时用到的 AI 能力；关闭即绝不向模型发起该功能请求，避免 token 消耗</span></div>
      <div class="setgrid">
        <div class="setcard"><h4>功能开关</h4>
          <div class="hint" style="color:var(--ink-faint);font-size:12px;margin-bottom:8px">总开关关闭时，下列所有功能一并停止请求。改动即时生效。</div>
          <div style="display:grid;grid-template-columns:1fr;gap:12px" id="diceAiSwitches"><div class="hint">加载中…</div></div>
        </div>
        <div class="setcard"><h4>使用说明</h4>
          <div class="note">本页开关仅作用于骰娘（<code>.ai</code> 对话 / 定向判定 / 插话 / 表情 / KP 建议）。工作台 AI（AI 助手、剧本解析、记录润色）不受影响，请在「工作台 AI 功能 → AI 配置」中设置。群聊中插话频率与附带表情概率在「群聊 AI 行为」里调整。</div>
        </div>
      </div>`;
    contentInner(html);
    paintDiceAiSwitches();
  }
  function paintDiceAiSwitches() {
    const box = q('diceAiSwitches'); if (!box) return;
    const sw = diceAiSwitches();
    const feats = sw.features || {};
    const rows = DICE_AI_FEATS.map((f) => `
      <label class="toggle-row" style="gap:10px">
        <input type="checkbox" data-sw="${f.key}" ${chk(feats[f.key] !== false)} onchange="WB.saveDiceAiSwitches()">
        <span><b>${f.label}</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">${f.hint}</span></span>
      </label>`).join('');
    box.innerHTML = `
      <label class="toggle-row" style="gap:10px">
        <input type="checkbox" id="dsw_total" ${chk(sw.enabled)} onchange="WB.saveDiceAiSwitches()">
        <span><b>总开关（所有骰娘 AI 功能）</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">关闭后不发起任何 AI 请求，仅此页面可重新开启</span></span>
      </label>
      ${rows}
    `;
  }

  /* 骰娘 AI 设置 → 群聊 AI 行为 */
  function renderDiceAIChat() {
    const html = `<div class="page-title"><h2>群聊 AI 行为</h2>
      <span class="hint">骰娘在群里发言时的 AI 行为参数（插话频率、附带表情概率）</span></div>
      <div class="setgrid">
        <div class="setcard"><h4>群聊行为概率</h4>
          <div class="hint" style="color:var(--ink-faint);font-size:12px;margin-bottom:8px">这些参数决定骰娘在群聊中的主动程度。数值越高越活跃，同时也会消耗更多 token。改动即时生效。</div>
          <div style="display:grid;grid-template-columns:1fr;gap:12px" id="diceAiChatProbs"><div class="hint">加载中…</div></div>
        </div>
        <div class="setcard"><h4>使用说明</h4>
          <div class="note">插话与附带表情依赖「AI 功能开关」中的<b>随机插话</b>与<b>表情包</b>开关：对应开关关闭时，即使概率非零也不会生效。收集到的表情在「表情包库」里管理。</div>
        </div>
      </div>
      <div class="dh-card" style="margin-top:14px">
        <h4 style="margin:2px 0 10px">AI 骰娘对话引擎（对齐 Dice-Next AI · Chat）</h4>
        <div id="dice-ai-chat"></div>
      </div>`;
    contentInner(html);
    paintDiceAiChat();
    paintDiceAiChatPanel();
  }
  function paintDiceAiChat() {
    const box = q('diceAiChatProbs'); if (!box) return;
    const sw = diceAiSwitches();
    const row = (id, label, hint, val) => `
      <div class="row" style="grid-template-columns:1fr 140px"><label>${label}<br><span class="hint" style="color:var(--ink-faint);font-size:12px">${hint}</span></label>
        <input id="${id}" type="number" min="0" max="100" value="${val}" onchange="WB.saveDiceAiSwitches()"></div>`;
    box.innerHTML =
      row('dsw_interjectProb', '随机插话概率（% 命中率）', '每条回复后骰娘主动接话的命中概率', sw.interjectProb) +
      row('dsw_memeProb', '插话附带表情概率（%）', '每次插话时顺带一个收藏表情的概率', sw.memeProb);
  }

  window.WB.saveDiceAiSwitches = async function saveDiceAiSwitches() {
    const sw = diceAiSwitches();
    // 注意：q() 是 getElementById，分项开关是 data-sw 属性、没有 id，必须用 querySelector 取，
    // 否则分项点了没用。保存直接写本地存档并 persist()，与工作台 AI 无关。
    for (const f of DICE_AI_FEATS) { const el = document.querySelector('[data-sw="' + f.key + '"]'); if (el) sw.features[f.key] = el.checked; }
    const tot = q('dsw_total'); if (tot) sw.enabled = !!tot.checked;
    const ip = q('dsw_interjectProb'); if (ip) sw.interjectProb = Math.max(0, Math.min(100, Number(ip.value) || 0));
    const mp = q('dsw_memeProb'); if (mp) sw.memeProb = Math.max(0, Math.min(100, Number(mp.value) || 0));
    try {
      await persist();
      toast('骰娘 AI 设置已保存', 'ok');
      paintDiceAiSwitches();
      paintDiceAiChat();
      return sw;
    } catch (e) { toast('保存失败：' + (e && e.message || e), 'err'); }
  };

  /* ---------- 骰娘 AI 中枢（分区 8 / U9-1~U9-4）：总开关 / 多模型卡片 / 请求参数 / 连通测试 ----------
   * 对齐 Dice-Next AI 面板 Models 页：中枢有启用模型时优先生效（并下发请求参数默认值），
   * 无启用模型或全部超限时自动回退旧「独立 AI 端口」，既有用户零感知；
   * 中枢总开关（masterOn）关闭则骰娘全部 AI 短路（.ai 指令给出明确提示）。
   * 数据：settings.dice.aiHub = { masterOn, params, models:[...] }，key 明文驻内存、落盘由主进程加密。 */
  function diceAiHubData() {
    if (!S.settings.dice) S.settings.dice = {};
    const h = S.settings.dice.aiHub || (S.settings.dice.aiHub = {});
    if (typeof h.masterOn !== 'boolean') h.masterOn = true;
    const dp = { temperature: 0.7, topP: 1, maxTokens: 1024, frequencyPenalty: 0, presencePenalty: 0 };
    if (!h.params || typeof h.params !== 'object') h.params = {};
    for (const k of Object.keys(dp)) { const v = Number(h.params[k]); if (!Number.isFinite(v)) h.params[k] = dp[k]; }
    if (!Array.isArray(h.models)) h.models = [];
    for (const m of h.models) {
      if (typeof m.enabled !== 'boolean') m.enabled = true;
      if (!m.id) m.id = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      if (!m.stats || typeof m.stats !== 'object') m.stats = {};
      for (const k of ['tokens', 'cost', 'calls', 'lastUsedAt']) { const v = Number(m.stats[k]); if (!Number.isFinite(v)) m.stats[k] = 0; }
    }
    return h;
  }
  /* 渲染层复刻主进程超限判定（tokenLimit/costLimit，0 = 不限），保证 UI 状态与主进程同口径。 */
  function hubOverLimit(m) {
    const s = (m && m.stats) || {};
    if ((Number(m.tokenLimit) || 0) > 0 && (Number(s.tokens) || 0) >= Number(m.tokenLimit)) return 'token';
    if ((Number(m.costLimit) || 0) > 0 && (Number(s.cost) || 0) >= Number(m.costLimit)) return 'cost';
    return null;
  }
  /* 与主进程 diceAiCfg 同口径：中枢（masterOn 开 + 首个启用且未超限的模型）优先，否则回退旧 aiPort。
   * 返回 transport 兼容 cfg（baseUrl/apiKey/model/params/__hubModelId），无可用配置返回 null。 */
  function diceAiActiveCfg() {
    const hub = diceAiHubData();
    if (hub.masterOn) {
      const m = hub.models.find((x) => x.enabled && x.baseUrl && !hubOverLimit(x));
      if (m) return { baseUrl: m.baseUrl, apiKey: m.key || '', model: m.model, params: Object.assign({}, hub.params), __hubModelId: m.id };
    }
    const p = readDiceAiPort();
    if (p.enabled && p.base) return { baseUrl: p.base, apiKey: p.key || '', model: p.model || 'gpt-3.5-turbo' };
    return null;
  }
  function diceAiHubStateText() {
    const hub = diceAiHubData();
    if (!hub.masterOn) return { cls: 'warn', text: 'AI 中枢总开关已关闭：骰娘全部 AI 功能短路（.ai 指令将给出提示）' };
    const act = hub.models.find((x) => x.enabled && x.baseUrl && !hubOverLimit(x));
    if (act) return { cls: 'ok', text: '当前生效：' + esc(act.name) + '（' + esc(act.model) + '）—— 首个启用的模型为全局默认' };
    const p = readDiceAiPort();
    if (p.enabled && p.base) return { cls: '', text: '中枢暂无启用模型，已回退旧「独立 AI 端口」（' + esc(p.model || '未填模型名') + '）' };
    return { cls: 'warn', text: '尚未配置：请在下方添加并启用模型，或启用旧「独立 AI 端口」' };
  }
  /* 正在编辑的模型 id：null = 无；'new' = 新增中；其余 = 对应模型 id */
  let _hubEditId = null;
  function fmtHubTokens(n) { const v = Number(n) || 0; return v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(v); }
  function fmtHubCost(n) { return '￥' + (Number(n) || 0).toFixed(4); }
  function fmtHubLimit(n, unit) { const v = Number(n) || 0; return v > 0 ? (fmtHubTokens(v) + unit) : '不限'; }
  function diceAiHubCardHTML(m, i) {
    const hub = diceAiHubData();
    const lim = hubOverLimit(m);
    const isDef = hub.masterOn && !lim && hub.models.findIndex((x) => x.enabled && x.baseUrl && !hubOverLimit(x)) === i;
    const st = m.stats || {};
    if (_hubEditId === m.id) return diceAiHubEditFormHTML(m);
    return `<div class="dh-card dice-hub-card" style="${lim ? 'opacity:.75;border-color:var(--warn)' : ''}">
      <div class="dh-head">
        <label class="ai-toggle"><input type="checkbox" ${m.enabled !== false ? 'checked' : ''} onchange="WB.diceAiHubToggle('${m.id}', this.checked)"> 启用</label>
        <b>${esc(m.name)}</b>
        ${isDef ? '<span class="dgrade gok">默认</span>' : ''}
        ${lim ? `<span class="dgrade gfail">已达${lim === 'token' ? 'Token' : '费用'}上限</span>` : ''}
        <span class="grow"></span>
        <span id="hub_test_${m.id}" class="hint" style="max-width:300px;text-align:right"></span>
        <button class="ghost mini" onclick="WB.diceAiHubTest('${m.id}')">🔍 Test</button>
        <button class="ghost mini" onclick="WB.diceAiHubEdit('${m.id}')">✏️ 编辑</button>
        <button class="ghost mini" onclick="WB.diceAiHubDel('${m.id}')">🗑 删除</button>
      </div>
      <div class="hint" style="margin:2px 0 6px"><code>${esc(m.model)}</code> @ ${esc(m.baseUrl || '未填接口地址')}</div>
      <div class="dh-row"><span class="lbl">累计用量</span><span class="val">${fmtHubTokens(st.tokens)} tokens · ${fmtHubCost(st.cost)} · ${st.calls || 0} 次调用${st.lastUsedAt ? ' · 最近 ' + new Date(st.lastUsedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}</span></div>
      <div class="dh-row"><span class="lbl">限额 / 单价</span><span class="val">${fmtHubLimit(m.tokenLimit, ' tokens')} / ${fmtHubLimit(m.costLimit, '￥')} · 输入 ${Number(m.inputPrice) || 0} 输出 ${Number(m.outputPrice) || 0} ￥/百万tokens</span></div>
      ${lim ? `<div class="dh-row"><span class="lbl"></span><span class="val" style="color:var(--warn)">已自动跳过该模型：请调高限额或「用量清零」后重新启用</span></div>` : ''}
      ${(st.calls || 0) > 0 ? `<div class="toolbar" style="margin-top:4px"><button class="ghost mini" onclick="WB.diceAiHubResetUsage('${m.id}')">↺ 用量清零</button></div>` : ''}
    </div>`;
  }
  /* 新增 / 编辑共用的模型表单：m 为待编辑对象（新增时传入出厂默认骨架） */
  function diceAiHubEditFormHTML(m) {
    return `<div class="dh-card dice-hub-card" style="border:1px solid var(--accent)">
      <div class="dh-head"><b>${_hubEditId === 'new' ? '➕ 新增模型' : '✏️ 编辑模型'}</b><span class="grow"></span><span class="hint">OpenAI 兼容接口</span></div>
      <div class="row"><label>名称（自定义，便于区分）</label><input id="hub_name" value="${esc(m.name)}" placeholder="如：DeepSeek 官方 / 本地 Ollama"></div>
      <div class="row"><label>接口地址（OpenAI 兼容，含 /v1）</label><input id="hub_baseUrl" value="${esc(m.baseUrl)}" placeholder="https://api.deepseek.com/v1" style="font-family:monospace"></div>
      <div class="row ai2"><label>API Key（本地服务可留空）</label><input id="hub_key" type="password" value="${esc(m.key || '')}">
        <label>模型名</label><input id="hub_model" value="${esc(m.model)}" placeholder="deepseek-chat" style="width:200px"></div>
      <div class="row ai2"><label>输入单价 ￥/百万tokens</label><input id="hub_inputPrice" type="number" min="0" step="0.1" value="${Number(m.inputPrice) || 0}">
        <label>输出单价 ￥/百万tokens</label><input id="hub_outputPrice" type="number" min="0" step="0.1" value="${Number(m.outputPrice) || 0}"></div>
      <div class="row ai2"><label>Token 用量上限（0=不限）</label><input id="hub_tokenLimit" type="number" min="0" value="${Number(m.tokenLimit) || 0}">
        <label>费用上限 ￥（0=不限）</label><input id="hub_costLimit" type="number" min="0" value="${Number(m.costLimit) || 0}"></div>
      <div class="toolbar"><label class="ai-toggle"><input type="checkbox" id="hub_enabled" ${m.enabled !== false ? 'checked' : ''}> 启用该模型</label>
        <span class="grow"></span>
        <button onclick="WB.diceAiHubSaveEdit()">💾 保存</button>
        <button class="ghost" onclick="WB.diceAiHubCancelEdit()">取消</button></div>
      <div class="dh-note">保存后立即生效；首个「启用且已填地址」的模型成为全局默认。Key 落盘时由主进程统一加密。</div>
    </div>`;
  }
  function diceAiHubPanelHTML() {
    const hub = diceAiHubData();
    const stt = diceAiHubStateText();
    const p = hub.params;
    const pRow = (id, label, v, step) => `<div style="flex:1;min-width:130px"><label style="font-size:12px">${label}</label>
      <input id="hubp_${id}" type="number" step="${step}" value="${v}" onchange="WB.diceAiHubParams()"></div>`;
    const cards = hub.models.map(diceAiHubCardHTML).join('');
    return `
      <div class="airow" style="display:flex;align-items:center;gap:10px">
        <label class="ai-toggle"><input type="checkbox" id="hubp_master" ${hub.masterOn ? 'checked' : ''} onchange="WB.diceAiHubMaster(this.checked)"> <b>AI 中枢总开关</b></label>
        <span class="grow"></span>
        <button onclick="WB.diceAiHubNew()">➕ 新增模型</button>
      </div>
      <div class="hint" style="margin:4px 0 10px;color:var(--${stt.cls === 'ok' ? 'ok' : stt.cls === 'warn' ? 'warn' : 'ink-faint'})">${stt.text}</div>
      <details style="margin-bottom:10px"><summary class="dsec" style="cursor:pointer;list-style:none">⚙️ 请求参数默认值 <span class="hint" style="font-weight:400">随每次请求下发（模型未单独设置时生效）</span></summary>
        <div class="airow" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
          ${pRow('temperature', '温度 temperature', p.temperature, 0.1)}
          ${pRow('topP', 'Top P', p.topP, 0.1)}
          ${pRow('maxTokens', '最大 tokens', p.maxTokens, 64)}
          ${pRow('frequencyPenalty', '频率惩罚', p.frequencyPenalty, 0.1)}
          ${pRow('presencePenalty', '存在惩罚', p.presencePenalty, 0.1)}
        </div>
        <div class="toolbar"><button class="ghost" onclick="WB.diceAiHubParamsReset()">↺ 恢复默认</button>
          <span class="hint">改动即存即时生效，走骰娘通道的 AI 请求都会携带</span></div>
      </details>
      <div style="display:grid;gap:10px" id="hubModelList">${cards || '<div class="empty">暂无模型卡片：点「➕ 新增模型」接入 OpenAI 兼容接口（官方 API / DeepSeek / 本地 Ollama 均可）</div>'}${_hubEditId === 'new' ? diceAiHubEditFormHTML({ name: '', baseUrl: '', key: '', model: '', enabled: true, inputPrice: 0, outputPrice: 0, tokenLimit: 0, costLimit: 0 }) : ''}</div>
      <div class="dh-note" style="margin-top:8px">与旧「独立 AI 端口」的关系：中枢有启用模型时优先走中枢；无启用模型（或全部超限）时自动回退旧端口，两边配置互不覆盖。用量由调用侧回写累计，超过限额的模型自动跳过并提示。</div>`;
  }
  function paintDiceAiHub() {
    const box = q('dice-ai-hub'); if (!box) return;
    box.innerHTML = diceAiHubPanelHTML();
  }
  function renderDiceAiHub() {
    contentInner(`<div class="page-title"><h2>AI 中枢（模型管理）</h2>
      <span class="hint">总开关 · 多模型卡片 · 请求参数默认值 · 连通测试；无启用模型时自动回退旧「独立 AI 端口」</span></div>
      <div class="dh-card"><div id="dice-ai-hub" class="dice-ai-hub"></div></div>
      <div class="setcard" style="margin-top:14px"><h4>使用说明</h4>
        <div class="note">本页管理<b>骰娘通道</b>的全部 AI 模型：<code>.ai</code> 对话、定向判定、骰点润色、插话、表情、KP 建议都从这里取模型。<br>
        ① 总开关关闭 = 全部骰娘 AI 短路，群内 <code>.ai</code> 会收到友好提示；<br>
        ② 模型卡片可添加多张，<b>首个「启用且已填地址」</b>的模型成为全局默认，其余卡片可作为备用（禁用前面的即可切换）；<br>
        ③ 「Test」用最小请求（max_tokens=1）验证连通性，显示延迟，不消耗正常配额、不计入用量统计；<br>
        ④ 限额到顶的模型自动跳过，避免账单失控；单价填「￥ / 每百万 tokens」用于费用估算。</div>
      </div>`);
    paintDiceAiHub();
  }
  function genHubId() { return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function collectHubModelForm() {
    const g = (k) => { const el = document.getElementById('hub_' + k); return el ? el.value : ''; };
    const gc = (k) => { const el = document.getElementById('hub_' + k); return el ? el.checked : false; };
    return {
      name: g('name').trim() || '未命名模型',
      baseUrl: g('baseUrl').trim().replace(/\/+$/, ''),
      key: g('key'),
      model: g('model').trim() || 'gpt-3.5-turbo',
      enabled: gc('enabled'),
      inputPrice: Number(g('inputPrice')) || 0,
      outputPrice: Number(g('outputPrice')) || 0,
      tokenLimit: Number(g('tokenLimit')) || 0,
      costLimit: Number(g('costLimit')) || 0
    };
  }
  window.WB.diceAiHubMaster = function (on) {
    diceAiHubData().masterOn = !!on;
    persist(); paintDiceAiHub();
    toast(on ? 'AI 中枢已开启' : 'AI 中枢已关闭（骰娘全部 AI 功能短路）', 'ok');
  };
  window.WB.diceAiHubParams = function () {
    const hub = diceAiHubData();
    const num = (k, def) => { const el = document.getElementById('hubp_' + k); if (!el) return; const v = Number(el.value); hub.params[k] = Number.isFinite(v) ? v : def; };
    num('temperature', 0.7); num('topP', 1); num('maxTokens', 1024); num('frequencyPenalty', 0); num('presencePenalty', 0);
    persist();
  };
  window.WB.diceAiHubParamsReset = function () {
    const hub = diceAiHubData();
    hub.params = { temperature: 0.7, topP: 1, maxTokens: 1024, frequencyPenalty: 0, presencePenalty: 0 };
    persist(); paintDiceAiHub();
    toast('请求参数已恢复默认', 'ok');
  };
  window.WB.diceAiHubNew = function () { _hubEditId = 'new'; paintDiceAiHub(); };
  window.WB.diceAiHubEdit = function (id) { _hubEditId = id; paintDiceAiHub(); };
  window.WB.diceAiHubCancelEdit = function () { _hubEditId = null; paintDiceAiHub(); };
  window.WB.diceAiHubSaveEdit = function () {
    const hub = diceAiHubData();
    const m = collectHubModelForm();
    if (!m.baseUrl) { toast('接口地址不能为空', 'err'); return; }
    if (_hubEditId === 'new') hub.models.push(Object.assign({ id: genHubId(), stats: { tokens: 0, cost: 0, calls: 0, lastUsedAt: 0 } }, m));
    else {
      const old = hub.models.find((x) => x.id === _hubEditId);
      if (!old) { toast('模型不存在或已删除', 'err'); _hubEditId = null; paintDiceAiHub(); return; }
      Object.assign(old, m);   // stats 保留不覆盖
    }
    _hubEditId = null;
    persist(); paintDiceAiHub();
    toast('模型已保存' + (hub.masterOn && m.enabled && m.baseUrl ? '，作为骰娘 AI 通道生效' : ''), 'ok');
  };
  window.WB.diceAiHubDel = function (id) {
    const hub = diceAiHubData();
    const m = hub.models.find((x) => x.id === id); if (!m) return;
    /* Electron 屏蔽原生 confirm，破坏性操作统一走内置确认弹窗（appConfirm → Promise） */
    appConfirm('删除模型', '确定删除模型「' + m.name + '」？\n用量统计将一并清除，此操作不可撤销。').then((yes) => {
      if (!yes) return;
      const h = diceAiHubData();
      h.models = h.models.filter((x) => x.id !== id);
      persist(); paintDiceAiHub();
      toast('已删除模型「' + m.name + '」', 'ok');
    });
  };
  window.WB.diceAiHubToggle = function (id, on) {
    const m = diceAiHubData().models.find((x) => x.id === id); if (!m) return;
    m.enabled = !!on;
    persist(); paintDiceAiHub();
  };
  window.WB.diceAiHubResetUsage = function (id) {
    const m = diceAiHubData().models.find((x) => x.id === id); if (!m) return;
    m.stats = { tokens: 0, cost: 0, calls: 0, lastUsedAt: 0 };
    persist(); paintDiceAiHub();
    toast('用量已清零', 'ok');
  };
  window.WB.diceAiHubTest = async function (id) {
    const m = diceAiHubData().models.find((x) => x.id === id); if (!m) return;
    const api = dwApi();
    if (!api || !api.diceAiHub) { toast('当前环境未暴露 AI 中枢测试接口', 'err'); return; }
    const stEl = document.getElementById('hub_test_' + id);
    if (stEl) stEl.textContent = '测试中…';
    const rep = await api.diceAiHub.test({ name: m.name, baseUrl: m.baseUrl, key: m.key, model: m.model });
    const ok = !!(rep && rep.ok);
    if (stEl) stEl.textContent = ok ? ('✓ ' + (rep.latencyMs || 0) + 'ms') : ('✕ ' + ((rep && rep.error) || '无响应'));
    toast(ok ? ('模型「' + m.name + '」连通成功（' + (rep.latencyMs || 0) + 'ms）') : ('连通失败：' + ((rep && rep.error) || '无响应')), ok ? 'ok' : 'err');
  };

  /* ---------- 骰娘 AI 对话配置（批次二 U9-5~U9-12，对齐 Dice-Next AI · Chat 六大块）----------
   * 触发体系 / 回复修饰 / 人设中枢 / 群记忆摘要 / 长期记忆向量 / 工具调用 / 白名单 / 图像识别。
   * 配置本体存 settings.dice.aiChat（渲染层即改即存，主进程 normalizeChatCfg 兜底规范化）；
   * 摘要库/事实库本体在主进程（store dice:ai-chat-mem），此处只读视图 + 清空。 */
  function diceAiChatData() {
    if (!S.settings.dice) S.settings.dice = {};
    const c = S.settings.dice.aiChat || (S.settings.dice.aiChat = {});
    const sec = (k, def) => {
      if (!c[k] || typeof c[k] !== 'object') c[k] = {};
      for (const j of Object.keys(def)) if (c[k][j] === undefined) c[k][j] = def[j];
    };
    sec('trigger', { atReply: true, keywords: [], idleProb: 0, contextRounds: 6, maxLen: 500, cooldownSec: 60 });
    sec('decor', { atSender: false, noEmoji: false, filterWords: [] });
    if (typeof c.persona !== 'string') c.persona = '';
    sec('summary', { model: '', keepRounds: 10, maxChars: 300, prompt: '' });
    sec('memory', { enabled: false, embedModel: '', extractModel: '', topK: 3, threshold: 0.5, maxFactsPerGroup: 100, extractPrompt: '' });
    sec('tools', { rollDice: true, drawDeck: true, getAttr: true, setAttr: false, runCommand: false, searchHelp: true, maxRounds: 3 });
    sec('whitelist', { enabled: false, groups: [], users: [] });
    sec('vision', { model: '', maxImages: 1, directUrl: true, prompt: '' });
    sec('npc', { enabled: true, list: [] });
    sec('polish', { enabled: false, model: '', persona: '', scope: { roll: false, deck: false, fun: false, custom: false, plugin: false } });
    sec('translate', { enabled: false, model: '', packs: [] });
    if (!c.polish.scope || typeof c.polish.scope !== 'object') c.polish.scope = {};
    for (const sk of ['roll', 'deck', 'fun', 'custom', 'plugin']) if (typeof c.polish.scope[sk] !== 'boolean') c.polish.scope[sk] = false;
    if (!Array.isArray(c.npc.list)) c.npc.list = [];
    if (!Array.isArray(c.translate.packs)) c.translate.packs = [];
    return c;
  }
  /* 通用控件：onchange 即改即存（section 为空表示顶层字段） */
  function aiChatChk(section, key, v, label, hint) {
    const path = section ? `'${section}','${key}'` : `'', '${key}'`;
    return `<label class="ai-toggle" ${hint ? `title="${esc(hint)}"` : ''}><input type="checkbox" ${v ? 'checked' : ''} onchange="WB.diceAiChatPatch(${path}, this.checked)"> ${esc(label)}</label>`;
  }
  function aiChatNum(section, key, v, label, min, max, step) {
    const path = section ? `'${section}','${key}'` : `'', '${key}'`;
    return `<div style="flex:1;min-width:120px"><label style="font-size:12px">${esc(label)}</label>
      <input type="number" min="${min}" max="${max}" step="${step || 1}" value="${Number(v) || 0}" onchange="WB.diceAiChatPatch(${path}, Number(this.value))"></div>`;
  }
  function aiChatTxt(section, key, v, label, ph, wide) {
    const path = section ? `'${section}','${key}'` : `'', '${key}'`;
    return `<div style="${wide ? 'flex:2' : 'flex:1'};min-width:150px"><label style="font-size:12px">${esc(label)}</label>
      <input value="${esc(v || '')}" placeholder="${esc(ph || '')}" onchange="WB.diceAiChatPatch(${path}, this.value)"></div>`;
  }
  function aiChatArea(section, key, v, label, rows, ph) {
    const path = section ? `'${section}','${key}'` : `'', '${key}'`;
    return `<div style="width:100%"><label style="font-size:12px">${esc(label)}</label>
      <textarea rows="${rows}" style="width:100%" placeholder="${esc(ph || '')}" onchange="WB.diceAiChatPatch(${path}, this.value)">${esc(v || '')}</textarea></div>`;
  }
  /* 列表字段（关键词/过滤词/白名单）：textarea 输入，onchange 按「换行或逗号」切成数组存 */
  function aiChatListText(section, key, v, label, ph, rows, sep) {
    return `<div style="width:100%"><label style="font-size:12px">${esc(label)}</label>
      <textarea rows="${rows || 2}" style="width:100%" placeholder="${esc(ph || '')}" onchange="WB.diceAiChatList('${section}','${key}', this.value)">${esc((v || []).join(sep || '\n'))}</textarea></div>`;
  }
  /* U9-13 NPC 列表：每行「名字 | 触发词(逗号分隔) | 人设」，勾选启用；底部增删按钮 */
  function npcListHTML(list) {
    const rows = list.map((it, i) => `
      <div style="display:flex;gap:6px;align-items:flex-start;margin-bottom:6px" data-npc-row="${i}">
        <label style="flex:0 0 auto;margin-top:6px" title="启用该 NPC"><input type="checkbox" ${it.enabled !== false ? 'checked' : ''} onchange="WB.diceAiChatNpc(${i},'enabled',this.checked)"></label>
        <input style="flex:0 0 110px" value="${esc(it.name || '')}" placeholder="名字" onchange="WB.diceAiChatNpc(${i},'name',this.value)">
        <input style="flex:0 0 160px" value="${esc((it.triggers || []).join(','))}" placeholder="触发词(逗号分隔)" onchange="WB.diceAiChatNpc(${i},'triggers',this.value)">
        <input style="flex:1 1 auto" value="${esc(it.persona || '')}" placeholder="人设（留空则仅署名）" onchange="WB.diceAiChatNpc(${i},'persona',this.value)">
        <button class="ghost" style="flex:0 0 auto" onclick="WB.diceAiChatNpcDel(${i})" title="删除">✕</button>
      </div>`).join('');
    const empty = list.length ? '' : '<div class="hint" style="margin-bottom:6px">还没有 NPC：点下方「+ 添加 NPC」，填名字与触发词即可生效</div>';
    return `<div style="width:100%">${empty}${rows}
      <div class="toolbar"><button class="ghost" onclick="WB.diceAiChatNpcAdd()">+ 添加 NPC</button></div></div>`;
  }
  /* U9-15 语言包列表：每行「语言名 | 翻译要求 | 模型名」；底部增删按钮 */
  function packListHTML(packs) {
    const rows = packs.map((p, i) => `
      <div style="display:flex;gap:6px;align-items:flex-start;margin-bottom:6px">
        <input style="flex:0 0 110px" value="${esc(p.name || '')}" placeholder="语言名" onchange="WB.diceAiChatPack(${i},'name',this.value)">
        <input style="flex:1 1 auto" value="${esc(p.prompt || '')}" placeholder="翻译要求（可空，用默认）" onchange="WB.diceAiChatPack(${i},'prompt',this.value)">
        <input style="flex:0 0 130px" value="${esc(p.model || '')}" placeholder="模型名(可空)" onchange="WB.diceAiChatPack(${i},'model',this.value)">
        <button class="ghost" style="flex:0 0 auto" onclick="WB.diceAiChatPackDel(${i})" title="删除">✕</button>
      </div>`).join('');
    const empty = packs.length ? '' : '<div class="hint" style="margin-bottom:6px">还没有语言包：点下方「+ 添加语言包」，群里就能用 <code>.lang 语言名</code> 切换</div>';
    return `<div style="width:100%">${empty}${rows}
      <div class="toolbar"><button class="ghost" onclick="WB.diceAiChatPackAdd()">+ 添加语言包</button></div></div>`;
  }
  function diceAiChatPanelHTML() {
    const c = diceAiChatData();
    const t = c.trigger, d = c.decor, s = c.summary, m = c.memory, tl = c.tools, wl = c.whitelist, v = c.vision;
    const npc = c.npc, pol = c.polish, tr = c.translate;
    const hubReady = !!diceAiActiveCfg();
    const emptyWlWarn = wl.enabled && !wl.groups.length && !wl.users.length;
    const grp = (title, body, extra) => `<details class="diceai"><summary class="dsec" style="cursor:pointer;list-style:none">${title}${extra || ''}</summary><div class="airow" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px">${body}</div></details>`;
    return `
      <div class="hint" style="margin-bottom:8px;color:${hubReady ? 'var(--ok)' : 'var(--warn)'}">${hubReady
        ? '对话引擎就绪：当前生效模型为「' + esc((diceAiActiveCfg() || {}).model || '') + '」——群消息按下方触发体系自动回应（工作台测试通道同样生效）'
        : '尚未配置模型：请先在上方「模型卡片」添加并启用模型，对话引擎才会开始工作'}</div>
      ${grp('🎯 触发体系（U9-5）',
        aiChatChk('trigger', 'atReply', t.atReply, '@必回（无视冷却）', '被 @ 时必回，冷却与待机概率都不影响')
        + aiChatListText('trigger', 'keywords', t.keywords, '关键词必回（逗号或换行分隔）', '如：骰娘,来个跑团', 2, '，')
        + aiChatNum('trigger', 'idleProb', t.idleProb, '待机插话概率 0-100', 0, 100)
        + aiChatNum('trigger', 'contextRounds', t.contextRounds, '上下文轮数', 1, 30)
        + aiChatNum('trigger', 'maxLen', t.maxLen, '单条字数上限', 20, 2000)
        + aiChatNum('trigger', 'cooldownSec', t.cooldownSec, '每群冷却（秒）', 0, 3600))}
      ${grp('✨ 回复修饰（U9-6）',
        aiChatChk('decor', 'atSender', d.atSender, '回复时 @ 发送者')
        + aiChatChk('decor', 'noEmoji', d.noEmoji, '禁 emoji')
        + aiChatListText('decor', 'filterWords', d.filterWords, '自定义过滤词（每行一个，命中即滤除）', '不想让骰娘说的词', 2))}
      ${grp('🎭 人设中枢（U9-7）<span class="hint" style="font-weight:400">留空用内置默认骰娘人设</span>',
        aiChatArea('', 'persona', c.persona, '人设 / System prompt', 4, '自定义骰娘人设（性格、口吻、世界观都行）')
        + `<div class="toolbar"><button class="ghost" onclick="WB.diceAiChatLoadDefaultPersona()">↺ 恢复默认人设（Load default）</button></div>`)}
      ${grp('📚 群记忆·滚动摘要（U9-8）<span class="hint" style="font-weight:400">攒够原文折批才调用模型，控成本</span>',
        aiChatTxt('summary', 'model', s.model, '摘要模型名（空=当前聊天模型）', '如 deepseek-chat', true)
        + aiChatNum('summary', 'keepRounds', s.keepRounds, '近期原文保留轮数', 2, 50)
        + aiChatNum('summary', 'maxChars', s.maxChars, '摘要字数上限', 60, 2000)
        + aiChatArea('summary', 'prompt', s.prompt, '摘要提示词（留空用默认）', 3, '自定义摘要要求')
        + `<div class="toolbar"><button class="ghost" onclick="WB.diceAiChatView('summary')">👁 查看摘要库</button>
             <button class="ghost" onclick="WB.diceAiChatClear('summary')">🗑 清空摘要库</button></div>
           <pre id="aichat_memview_summary" style="width:100%;max-height:160px;overflow:auto;font-size:12px;white-space:pre-wrap;background:var(--bg-soft);padding:8px;border-radius:6px"></pre>`)}
      ${grp('🧠 长期记忆·向量检索（U9-9）',
        aiChatChk('memory', 'enabled', m.enabled, '启用长期记忆', '对话沉淀事实入库，回复前按相似度检索注入')
        + aiChatTxt('memory', 'embedModel', m.embedModel, '嵌入模型名（Embedding）', '如 text-embedding-3-small（连接复用上方）', true)
        + aiChatTxt('memory', 'extractModel', m.extractModel, '事实抽取模型名', '留空=当前聊天模型', true)
        + aiChatNum('memory', 'topK', m.topK, '检索 Top-K', 1, 10)
        + aiChatNum('memory', 'threshold', m.threshold, '相似度阈值 0-1', 0, 1, 0.05)
        + aiChatNum('memory', 'maxFactsPerGroup', m.maxFactsPerGroup, '每群事实上限', 10, 1000)
        + aiChatArea('memory', 'extractPrompt', m.extractPrompt, '抽取提示词（留空用默认）', 3, '自定义事实抽取要求')
        + `<div class="toolbar"><button class="ghost" onclick="WB.diceAiChatView('facts')">👁 查看事实库</button>
             <button class="ghost" onclick="WB.diceAiChatClear('facts')">🗑 清空事实库</button></div>
           <pre id="aichat_memview_facts" style="width:100%;max-height:160px;overflow:auto;font-size:12px;white-space:pre-wrap;background:var(--bg-soft);padding:8px;border-radius:6px"></pre>`)}
      ${grp('🔧 工具调用（U9-10）<span class="hint" style="font-weight:400">每轮工具额外一次模型请求；最后一轮强制文本回复</span>',
        aiChatChk('tools', 'rollDice', tl.rollDice, 'roll_dice 真骰引擎', '模型必须调用本地骰引擎出点数，禁止编造')
        + aiChatChk('tools', 'drawDeck', tl.drawDeck, 'draw_deck 抽牌')
        + aiChatChk('tools', 'getAttr', tl.getAttr, 'get_attr 读卡')
        + aiChatChk('tools', 'setAttr', tl.setAttr, 'set_attr 写卡（默认关）')
        + aiChatChk('tools', 'runCommand', tl.runCommand, 'run_command 执行指令（默认关）', '以发送者身份执行，按发送者权限校验')
        + aiChatChk('tools', 'searchHelp', tl.searchHelp, 'search_help 帮助检索')
        + aiChatNum('tools', 'maxRounds', tl.maxRounds, '最大工具轮数', 1, 8))}
      ${grp('🛡 AI 白名单（U9-11）<span class="hint" style="font-weight:400">只管 AI 对话/群记忆；润色翻译不受限</span>',
        aiChatChk('whitelist', 'enabled', wl.enabled, '启用白名单', '开启后仅名单内的群/用户可触发 AI 对话')
        + (emptyWlWarn ? '<div class="hint" style="width:100%;color:var(--warn)">⚠️ 白名单为空：当前无人可触发 AI 对话（连群主发 .ai 也被拒）</div>' : '')
        + aiChatListText('whitelist', 'groups', wl.groups, '群白名单（每行一个群号）', '123456789', 2)
        + aiChatListText('whitelist', 'users', wl.users, '用户白名单（每行一个 QQ 号）', '10001', 2))}
      ${grp('🖼 图像识别（U9-12）<span class="hint" style="font-weight:400">需多模态模型；未配置 Vision 模型时图片被忽略</span>',
        aiChatTxt('vision', 'model', v.model, 'Vision 模型名（留空=不识别图片）', '如 gpt-4o / qwen-vl-plus', true)
        + aiChatNum('vision', 'maxImages', v.maxImages, '每条消息图片上限', 1, 5)
        + aiChatChk('vision', 'directUrl', v.directUrl, '直链模式', '实时消息直接用图片 URL（QQ 直连/OneBot 均可取到直链）')
        + aiChatArea('vision', 'prompt', v.prompt, '识别提示词（留空用默认）', 2, '请先描述图片内容，再结合对话语境回应'))}
      ${grp('🎭 NPC 扮演（U9-13）<span class="hint" style="font-weight:400">命中触发词即以该 NPC 身份回复，优先于普通骰娘对话</span>',
        aiChatChk('npc', 'enabled', npc.enabled, '启用 NPC 扮演')
        + `<div style="width:100%">${npcListHTML(npc.list)}</div>`)}
      ${grp('🖌 回复润色（U9-14）<span class="hint" style="font-weight:400">仅改写·保留数字与结果；失败或超时发原文</span>',
        aiChatChk('polish', 'enabled', pol.enabled, '启用回复润色')
        + aiChatTxt('polish', 'model', pol.model, '润色模型名（空=当前聊天模型）', '如 deepseek-chat', true)
        + `<div style="flex:2;min-width:200px"><label style="font-size:12px">覆盖范围（可多选）</label>
             <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:2px">
               ${aiChatChk('polish', 'scope.roll', pol.scope.roll, '掷骰/检定')}
               ${aiChatChk('polish', 'scope.deck', pol.scope.deck, '牌堆')}
               ${aiChatChk('polish', 'scope.fun', pol.scope.fun, '趣味指令')}
               ${aiChatChk('polish', 'scope.custom', pol.scope.custom, '自定义回复')}
               ${aiChatChk('polish', 'scope.plugin', pol.scope.plugin, '插件')}
             </div></div>`
        + aiChatArea('polish', 'persona', pol.persona, '润色人设（留空用内置默认）', 3, '改写风格：贴合团氛围、两三句内'))}
      ${grp('🌐 自定义语言翻译（U9-15）<span class="hint" style="font-weight:400">群内 .lang &lt;语言名&gt; 后，回复按语言包翻译</span>',
        aiChatChk('translate', 'enabled', tr.enabled, '启用自定义翻译')
        + aiChatTxt('translate', 'model', tr.model, '翻译模型名（空=当前聊天模型）', '如 deepseek-chat', true)
        + `<div style="width:100%">${packListHTML(tr.packs)}</div>`)}
      <div class="dh-note" style="margin-top:8px">与「群聊 AI 行为」（表情/插话概率）独立并存：本区块负责「让骰娘开口对话」的完整链路——触发、记忆、工具、修饰；插话表情等增强仍在「群聊 AI 行为」与「骰娘 AI 功能开关」里配置。所有 AI 回复统一过发送节流闸，用量计入上方模型卡片。</div>`;
  }
  function paintDiceAiChatPanel() {
    const box = q('dice-ai-chat'); if (!box) return;
    box.innerHTML = diceAiChatPanelHTML();
  }
  window.WB.diceAiChatPatch = function (section, key, value) {
    const c = diceAiChatData();
    if (section) {
      /* 点号路径：如 section='polish'、key='scope.roll' → c.polish.scope.roll */
      const parts = String(key).split('.');
      let o = c[section];
      for (let i = 0; i < parts.length - 1; i++) {
        if (!o[parts[i]] || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
        o = o[parts[i]];
      }
      o[parts[parts.length - 1]] = value;
    } else c[key] = value;
    persist();
  };
  /* 列表字段（关键词/过滤词/白名单）：textarea 每行一条 → 数组 */
  window.WB.diceAiChatList = function (section, key, value) {
    const c = diceAiChatData();
    c[section][key] = String(value || '').split(/\r?\n|[,，]/).map((z) => z.trim()).filter(Boolean);
    persist();
  };
  /* U9-13 NPC 增删改（改字段即时存；增删后重绘面板保持索引一致） */
  window.WB.diceAiChatNpc = function (i, field, value) {
    const c = diceAiChatData();
    if (!c.npc.list[i]) return;
    if (field === 'triggers') c.npc.list[i].triggers = String(value || '').split(/[,，\n]/).map((z) => z.trim()).filter(Boolean);
    else c.npc.list[i][field] = value;
    persist();
  };
  window.WB.diceAiChatNpcAdd = function () {
    const c = diceAiChatData();
    c.npc.list.push({ id: 'npc' + (Date.now() % 100000), name: '', triggers: [], persona: '', enabled: true });
    persist(); paintDiceAiChatPanel();
  };
  window.WB.diceAiChatNpcDel = function (i) {
    const c = diceAiChatData();
    c.npc.list.splice(i, 1);
    persist(); paintDiceAiChatPanel();
  };
  /* U9-15 语言包增删改 */
  window.WB.diceAiChatPack = function (i, field, value) {
    const c = diceAiChatData();
    if (!c.translate.packs[i]) return;
    c.translate.packs[i][field] = value;
    persist();
  };
  window.WB.diceAiChatPackAdd = function () {
    const c = diceAiChatData();
    c.translate.packs.push({ name: '', prompt: '', model: '' });
    persist(); paintDiceAiChatPanel();
  };
  window.WB.diceAiChatPackDel = function (i) {
    const c = diceAiChatData();
    c.translate.packs.splice(i, 1);
    persist(); paintDiceAiChatPanel();
  };
  window.WB.diceAiChatLoadDefaultPersona = async function () {
    /* Load default：把内置默认人设回填编辑框（Dice-Next 同语义） */
    const api = dwApi();
    let def = '';
    try {
      if (api && api.diceAiChat) def = String((await api.diceAiChat.defaults()).defaultPersona || '');
    } catch (_) {}
    if (!def) def = '你是跑团群里的「骰娘」：一位元气、幽默、说话简短的骰子机器人少女。平时陪玩家闲聊、接梗、回应跑团话题；有人掷骰或问规则时，简要说明即可，不整段复述规则书。回复保持一两句话，口语化、有情绪、偶尔调皮，不刷屏、不抢主持人的活；不知道的事就坦白说不知道。';
    const c = diceAiChatData();
    c.persona = def;
    persist(); paintDiceAiChat();
    toast('已回填内置默认人设', 'ok');
  };
  window.WB.diceAiChatView = async function (kind) {
    const el = document.getElementById('aichat_memview_' + kind); if (!el) return;
    const api = dwApi();
    if (!api || !api.diceAiChat) { el.textContent = '（当前环境未暴露记忆库接口）'; return; }
    el.textContent = '读取中…';
    try {
      const rep = await api.diceAiChat.memView();
      const rows = (rep && rep[kind === 'summary' ? 'summary' : 'facts']) || [];
      el.textContent = rows.length ? rows.map((r) => kind === 'summary'
        ? `【${r.group}】${r.chars}字 · ${new Date(r.updatedAt).toLocaleString('zh-CN')}\n${r.text}`
        : `【${r.group}】${r.count}条\n${(r.items || []).map((f) => '- ' + f.text).join('\n')}`
      ).join('\n\n') : '（空：还没有沉淀的记忆）';
    } catch (e) { el.textContent = '读取失败：' + ((e && e.message) || e); }
  };
  window.WB.diceAiChatClear = async function (kind) {
    const name = kind === 'summary' ? '滚动摘要库' : '长期记忆事实库';
    const yes = await appConfirm('清空' + name, '将清空全部群的' + name + '，此操作不可撤销。');
    if (!yes) return;
    const api = dwApi();
    if (api && api.diceAiChat) { try { await api.diceAiChat.memClear(kind, ''); } catch (_) {} }
    toast('已清空' + name, 'ok');
    try { WB.diceAiChatView(kind); } catch (_) {}
  };

    return { aiOpenUsagePanel, aiUsageSetWindow, aiUsageResetPanel, aiUsageExportCsv, renderPersona, editPersona, savePersona, testPersona, aiPresetOf, applyAiPreset, aiReady, aiDegradeHTML, renderAIConf, saveAIConf, diceAiSwitches, renderDiceAI, paintDiceAiSwitches, renderDiceAIChat, paintDiceAiChat, diceAiHubData, hubOverLimit, diceAiActiveCfg, diceAiHubStateText, fmtHubTokens, fmtHubCost, fmtHubLimit, diceAiHubCardHTML, diceAiHubEditFormHTML, diceAiHubPanelHTML, paintDiceAiHub, renderDiceAiHub, genHubId, collectHubModelForm, diceAiChatData, aiChatChk, aiChatNum, aiChatTxt, aiChatArea, aiChatListText, npcListHTML, packListHTML, diceAiChatPanelHTML, paintDiceAiChatPanel };
  };
})();
