'use strict';
/* 总览看板 / 设置侧零碎绘制（自 app.js 抽出）：总览、快捷键列表、随手便签列表、
 * 底部状态条、页签计数与统计报表区块。
 *
 * 契约：加载期只注册工厂；app.js 在 DOMContentLoaded 时以共享上下文 KP 水合，
 * 因此 S / q / esc / contentInner 等与 app.js 是同一份运行期状态（S 为只读视图）。
 * 总览的子块渲染（头图 / 今日待办 / 战局概览 / 开团向导 / 拖拽排序 / 档案列表）
 * 仍留在 app.js，经 KP 注入调用——它们与闭包内的持久化、AI 就绪判定耦合更紧。
 * 渲染体与原实现逐字一致，仅把共享依赖改为从 KP 解构注入。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.dash = function (KP) {
    const {
      q, esc, contentInner, S, KINDS, DATA_TYPE, THEMES, APP_VERSION,
      SHORTCUT_ACTIONS, SINGLE_KEY_VIEWS, shortcutOf, favIds, quickNotes,
      dashHeroHTML, dashTodayHTML, dashOverviewHTML, wizardHTML, bindDashDrag, paintHomeArchives
    } = KP;

  function paintShortcuts() {
    const box = q('shortcutList'); if (!box) return;
    box.innerHTML = SHORTCUT_ACTIONS.map(a => `<div class="sc-row"><b>${esc(a.label)}</b><span class="grow"></span>
      <code class="sc-cap">${esc(shortcutOf(a.id))}</code>
      <button class="ghost small" onclick="WB.shortcutEdit('${a.id}')">修改</button>
      <button class="ghost small" onclick="WB.shortcutReset('${a.id}')" title="恢复默认">↺</button></div>`).join('');
    const hint = q('singleKeyHint');
    if (hint) hint.innerHTML = '当前映射：' + SINGLE_KEY_VIEWS.map(([k, , l]) => `<code class="sc-cap">${esc(k)}</code> ${esc(l)}`).join(' · ');
  }

  function paintQuickNotes() {
    const box = q('noteList'); if (!box) return;
    const list = quickNotes();
    if (!list.length) { box.innerHTML = '<div class="note-empty">还没有便签。开团中想到什么就记一句，团后一键归档。</div>'; return; }
    box.innerHTML = list.map(n => `<div class="note-row">
      <div class="note-txt">${esc(n.text)}</div>
      <div class="note-acts">
        <button class="ghost small" onclick="WB.quickNoteArchive('${n.id}','log')" title="归档为战役日志（摘要=这条便签）">→ 日志</button>
        <button class="ghost small" onclick="WB.quickNoteArchive('${n.id}','hook')" title="归档为日志的「当前钩子/任务」，状态置为待跟进">→ 伏笔</button>
        <button class="ghost small" onclick="WB.quickNoteArchive('${n.id}','npc')" title="归档为 NPC（名称取首行，正文进备注）">→ NPC</button>
        <button class="ghost small" onclick="WB.quickNoteDel('${n.id}')" title="删除这条便签">✕</button>
      </div></div>`).join('');
  }

  /* 二级页签「资料库」各项右侧显示该类资料条目数（0 条时隐藏，见 .navc:empty）
   * P2 M3：旧侧栏行已移除，计数只刷新当前页签组里的 data-nc */
  function paintNavCounts() {
    const ent = (S.data && S.data.entities) || {};
    document.querySelectorAll('#viewTabs [data-nc]').forEach(el => {
      const n = (ent[el.dataset.nc] || []).length;
      el.textContent = n ? String(n) : '';
    });
  }
  /* 底部状态条：档案 / 主题 / 版本（同步，随视图与设置即时刷新） */
  function paintStatusBar() {
    const set = (id, txt) => { const el = q(id); if (el) el.textContent = txt; };
    const arch = (S.settings && S.settings.archiveLabel) || (S.meta && S.meta.archive) || 'main';
    set('sbArchive', '档案：' + arch);
    const th = THEMES.find(t => t[0] === (S.settings && S.settings.theme));
    set('sbTheme', '主题：' + (th ? th[1] : '—'));
    set('sbVersion', 'v' + APP_VERSION);
  }

  /* ========== 总览看板 ========== */
  function renderDash() {
    const order = (S.settings.layout && S.settings.layout.dashOrder) || [];
    const hidden = (S.settings.layout && Array.isArray(S.settings.layout.dashHidden)) ? S.settings.layout.dashHidden : [];
    const tiles = [
      ['pcs', '人物卡', '⛧'], ['npcs', 'NPC', '🧙'], ['regions', '地区', '⛰'],
      ['logs', '日志', '🕮'], ['mobs', '怪物', '☠'],
      ['ai', 'AI 助手', '✧'], ['persona', 'AI 设定', '♜']
    ];
    const get = (k) => tiles.find(t => t[0] === k);
    const ord = order.filter(k => get(k)).concat(tiles.filter(t => !order.includes(t[0])).map(t => t[0]));
    const shown = ord.filter(k => !hidden.includes(k));

    let html = dashHeroHTML();
    html += `<div class="page-title"><h2>总览</h2><span class="hint">资料总计：${KINDS.map(k => `${DATA_TYPE[k]} ${(S.data.entities[k] || []).length}`).join(' · ')}　拖拽卡片可自由排序</span></div>`;
    html += dashTodayHTML();
    html += dashOverviewHTML();
    html += `<div class="homearch setcard"><div class="home-sh">
        <div><b style="font-size:15px">开始使用 · 选择或新建档案</b><div class="hint">数据按“主题名”开档，多套团可各自独立；开档是第一步</div></div>
        <span class="grow"></span>
        <button class="ghost" onclick="WB.go('settings')">管理档案</button>
      </div>
      <div id="homeArList" style="margin:6px 0 8px"></div>
      <div class="toolbar" style="margin:0">
        <input id="homeNewAr" placeholder="新档案名（留空则用当前主题名：${esc(S.settings.appName || '残火纪')}）" style="flex:1;min-width:140px">
        <button onclick="WB.createArchiveHome()">＋ 新建档案并进入</button>
      </div></div>`;
    html += wizardHTML();
    const favChips = [];
    for (const k of KINDS) for (const id of favIds(k)) {
      const it = (S.data.entities[k] || []).find(x => x.id === id);
      if (!it) continue;
      favChips.push(`<div class="favchip" onclick="WB.go('${k}');" tabindex="0" role="button" title="${esc(DATA_TYPE[k])} · ${esc(it.name || '未命名')}"><span class="fc-x" onclick="event.stopPropagation();WB.toggleFav('${k}','${id}')" tabindex="0" role="button" title="取消收藏">×</span>${esc(it.name || '未命名')}</div>`);
    }
    if (favChips.length) html += `<div class="setcard" style="margin-top:10px"><div><b style="font-size:13px">★ 常用收藏</b><span class="hint"> · 共 ${favChips.length} 条</span></div><div class="favtiles">${favChips.join('')}</div></div>`;
    html += `<div class="tiles" id="dashTiles">`;
    const all = S.data.entities;
    for (const k of shown) {
      const t = get(k);
      const cnt = all[k] ? all[k].length : '—';
      const sub = t[0].indexOf('persona') === 0 ? (S.activeProfile ? S.activeProfile.name : '未配置人设')
        : t[0].indexOf('ai') === 0 ? (S.activeProfile ? S.activeProfile.name + ' 待命' : '配置角色卡')
        : t[0].indexOf('script') === 0 ? '导入剧本自动登记'
        : DATA_TYPE[t[0]] + ' 登记';
      html += `<div class="tile" data-k="${t[0]}"><div class="tname">${t[2]} ${t[1]}</div>
        <div class="tnum">${cnt}</div><div class="tsub">${sub}</div><div class="handle">⠿ 拖拽排序</div></div>`;
    }
    html += `</div>`;
    html += `<div class="toolbar" style="margin-top:8px">
      <button class="ghost" onclick="WB.go('settings')">⇄ 自定义看板面板</button></div>`;
    /* 遭遇速查：有「进行中」遭遇时在总览顶部给快捷入口 */
    const encInActive = (S.data.entities.encounters || []).filter(x => x && x._open);
    if (encInActive.length) {
      html += `<div class="setcard" style="margin-top:10px"><div class="wizard-head"><b>⚔ 正在进行的遭遇</b>
        <span class="hint"> · 投骰会自动并入其流水</span><span class="grow"></span>
        <button class="ghost small" onclick="WB.go('encounter')">进入临场战斗 ▸</button></div>
        <div class="favtiles">${encInActive.map(e => `<div class="favchip" onclick="WB.go('encounter')" tabindex="0" role="button" title="${esc(e.name || '未命名遭遇')}">⚔ ${esc(e.name || '未命名遭遇')} <span class="fc-x">${(e.units || []).length} 单位</span></div>`).join('')}</div></div>`;
    }
    if (!hidden.includes('stats')) html += statsReportHTML();
    contentInner(html);
    bindDashDrag(shown);
    paintHomeArchives();
  }

  /* ========== 统计报表（主页区块） ========== */
  function statsReportHTML() {
    const ents = S.data.entities;
    const log = S.settings.diceLog || [];
    let html = `<div class="dash-stats block"><div class="block-title">统计报表 <span class="hint">资料规模 · 投骰概况 · 活动痕迹</span></div>`;
    // 资料卡总数
    html += `<div class="statcards">${KINDS.map(k => {
      const arr = ents[k] || [];
      const n = arr.length;
      return `<div class="statcard" style="background:color-mix(in srgb,var(--accent) ${Math.min(30, 14 + n * 4)}%,var(--card))"><div class="stn">${n}</div><div class="stl">${DATA_TYPE[k]}</div></div>`;
    }).join('')}</div>`;
    // 总对象
    const total = KINDS.reduce((s, k) => s + (ents[k] || []).length, 0);
    html += `<div class="statline">资料对象总数 <b>${total}</b> · 最近 30 天操作 <b>${(S.data.audit || []).filter(a => Date.now() - new Date(a.t).getTime() < 30 * 86400000).length}</b> 次</div>`;
    // 投骰统计
    if (log.length) {
      const success = log.filter(x => String(x.grade || '').indexOf('成功') !== -1).length;
      const crit = log.filter(x => String(x.grade || '').indexOf('大成功') !== -1).length;
      const fail = log.filter(x => String(x.grade || '').indexOf('失败') !== -1 || String(x.grade || '') === '失败').length;
      const ruleCount = {};
      log.forEach(x => { ruleCount[x.rule || 'plain'] = (ruleCount[x.rule || 'plain'] || 0) + 1; });
      html += `<div class="statcards">
        <div class="statcard"><div class="stn" style="color:var(--accent2)">${log.length}</div><div class="stl">总投骰次数</div></div>
        <div class="statcard"><div class="stn" style="color:var(--ok)">${success}</div><div class="stl">成功</div></div>
        <div class="statcard"><div class="stn" style="color:var(--warn)">${crit}</div><div class="stl">大成功</div></div>
        <div class="statcard"><div class="stn" style="color:var(--danger-ink)">${fail}</div><div class="stl">失败</div></div>
      </div>`;
      html += `<div class="statline">按规则：` + Object.entries(ruleCount).map(([k, v]) => `${k} ${v} 次`).join(' · ') + `</div>`;
      const top = {};
      log.slice(0, 200).forEach(x => { const k = x.expr || 'x'; top[k] = (top[k] || 0) + 1; });
      const top3 = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 3);
      html += `<div class="statline">高频投法：` + top3.map(([k, v]) => `<code>${esc(k)}</code>×${v}`).join(' · ') + `</div>`;
    } else {
      html += `<div class="empty">暂无投骰记录，去「骰娘鉴定」投一次吧。</div>`;
    }
    // 各实体最新活动
    html += `<div class="statline"><h3>最近操作</h3></div><div class="recentaudit">${(S.data.audit || []).slice(0, 10).map(a =>
      `<div class="rrow">${esc(a.op)} · <b>${esc(a.name)}</b> <span class="hint">${new Date(a.t).toLocaleString('zh-CN')}</span></div>`).join('') || '<div class="empty">暂无记录</div>'}</div></div>`;
    return html;
  }

    return { renderDash, paintShortcuts, paintQuickNotes, paintStatusBar, paintNavCounts, statsReportHTML };
  };
})();
