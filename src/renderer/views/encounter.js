'use strict';
/* 临场战斗 / 遭遇视图（自 app.js 抽出 · P5-7）
 * 遭遇列表、战斗面板（单位 / 回合 / 血量 / 状态 / 流水）、结算、令牌联动与投骰即记。
 * 数据仍存于 S.data.entities.encounters（主进程持久化类型不变），骰子语义仍走 dice-core，
 * 本模块只做界面编排与遭遇数据读写，不改任何投骰规则。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - S 是只读视图：顶层写入（S.view / S.mapOpenId）一律走 KP.set，嵌套对象原地改。
 *  - 地图联动（mapsData / mapFind / mapTypeInfo / mapDraw / renderMapBoard / mapCanvas）
 *    与开团台重绘（renderGM）由 app.js 注入，模块不直接读 app.js 闭包变量。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.encounter = function (KP) {
    const {
      q, esc, escJs, contentInner, S, DATA_TYPE, persist, toast, uid, appConfirm, appPrompt,
      closeModal, helpTip, goToEntity, renderGM, mapCanvas, mapDraw,
      mapsData, mapFind, mapTypeInfo, renderMapBoard
    } = KP;

  const ENC_STATUS = [
    ['ok', '正常'], ['down', '昏迷'], ['blood', '血流'], ['poison', '中毒'], ['rage', '狂暴'], ['stun', '眩晕'], ['fear', '恐慌'], ['guard', '防御'], ['other', '其他']
  ];
  function encData() { if (!S.data.entities) S.data.entities = {}; if (!Array.isArray(S.data.entities.encounters)) S.data.entities.encounters = []; return S.data.entities.encounters; }
  function encCur() { return encData().find(x => x._open) || null; }
  /* 遭遇操作后的重绘入口：开团模式内嵌了遭遇面板，需就地刷新驾驶舱而非切回遭遇视图 */
  function encRefresh() {
    if (S.view === 'gm' && typeof renderGM === 'function') renderGM(); else renderEncounter();
    /* U7-3：遭遇数据变化（回合/血量/状态/令牌绑定）时，若地图画板正开着就同步刷新战斗令牌层 */
    if (mapCanvas() && S.mapOpenId) mapDraw();
  }

  function renderEncounter() {
    const list = encData();
    const cur = encCur();
    let html = `<div class="page-title"><h2>临场战斗</h2>
      <span class="hint">遭遇记录 · 回合/血量/状态追踪 · 骰娘投掷即记流水</span></div>`;
    html += `<div class="toolbar">
      <button onclick="WB.encNew()">➕ 新建遭遇</button>
      <span class="grow"></span>
      <span class="hint">共 ${list.length} 场</span></div>`;
    if (!list.length) html += `<div class="empty">还没有遭遇。先登记 NPC / 怪物 / 人物卡，再点「➕ 新建遭遇」，把交战单位拉入即可开启回合追踪；在「骰娘鉴定」投掷会自动并入本场流水。
      <div class="ei-learn" style="text-align:left;margin:14px auto 0;max-width:460px"><div class="ei-learn-h">这里能做什么</div><ul>
        <li>把交战单位拉进来，逐单位管理血量与状态（昏迷 / 血流 / 中毒 / 狂暴…）</li>
        <li>开启回合追踪：当前行动者高亮，可前进 / 后退 / 跳转</li>
        <li>投骰自动并入本场流水，结算时标记我方胜利 / 败北 / 弃置</li>
      </ul></div>
      <div class="toolbar" style="margin-top:10px;justify-content:center;flex-wrap:wrap">
        <button onclick="WB.encNew()">➕ 立即新建遭遇</button>
        ${helpTip('tools', '遭遇战怎么打、回合怎么走')}
        <span class="grow"></span></div></div>`;
    else {
      html += `<div class="enc-list">` + list.map(e => {
        const st = encLiveStats(e);
        const ucnt = st.total;
        const nm = e.name || '未命名遭遇';
        let tag;
        if (e.done === 'win') tag = `<b class="enc-badge done">胜利</b>`;
        else if (e.done === 'fail') tag = `<b class="enc-badge fail">败北</b>`;
        else if (e.done === 'fold') tag = `<span class="enc-badge">弃置</span>`;
        else tag = e._open ? `<b class="enc-badge live">进行中</b>` : `<span class="enc-badge">${ucnt} 单位 · ${st.alive}/${ucnt} 存活</span>`;
        return `<div class="setcard enc-card">
          <div class="wizard-head" style="cursor:pointer;user-select:none">
            <b>⚔ ${esc(nm)}</b> ${tag}
            <span class="grow"></span>
            <button class="ghost small" onclick="event.stopPropagation();WB.encOpen('${e.id}')">${e._open ? '继续' : '进入'}</button>
            <button class="ghost small" onclick="event.stopPropagation();WB.encDel('${e.id}')">✕</button></div>
          ${e.note ? `<div class="row long" style="margin-top:6px"><span class="hint">${esc(e.note)}</span></div>` : ''}
        </div>`;
      }).join('') + `</div>`;
    }
    if (cur) html += renderEncBoard(cur);
    contentInner(html);
  }

  /* 遭遇面板：单位列表 + 回合控制 + 血量/状态 + 流水 */
  function renderEncBoard(e) {
    const units = (e.units || []).slice();
    const flowOn = !!(e.flow && e.flow.active);
    /* 归一化顺序：统一用 encNormOrder（会写回 e.order 并消除悬空 id），保证渲染与回合操作一致 */
    const order = encNormOrder(e);
    const curId = order.indexOf(e.cur) >= 0 ? e.cur : null;
    const curIdx = order.indexOf(curId);
    const unitHtml = units.map(u => {
      const hp = (u.maxHp || 0) > 0 ? Math.max(0, (u.curHp || 0)) + ' / ' + u.maxHp : (u.curHp != null ? String(u.curHp) : '—');
      const statusChips = (u.status || []).map(s => {
        const meta = ENC_STATUS.find(x => x[0] === s);
        return `<span class="enc-status" data-st="${s}">${meta ? meta[1] : esc(s)}</span>`;
      }).join('');
      const isCur = flowOn && curId === u.id;
      const hpPct = (u.maxHp || 0) > 0 ? Math.max(0, Math.min(100, (u.curHp || 0) / u.maxHp * 100)) : 100;
      return `<div class="enc-unit${isCur ? ' cur' : ''}" data-uid="${u.id}">
        <div class="enc-unit-head">
          ${flowOn ? (isCur ? '<b class="enc-mark">▶</b>' : `<button class="ghost small" onclick="WB.encNextTo('${escJs(u.id)}')">▶ 转</button>`) : ''}
          <b class="enc-uname">${esc(u.name || '未命名')}</b>
          <span class="hint">${esc(u.kindLabel || u.kind || '')}</span>
          <span class="grow"></span>
          ${(u.refId && S.data.entities[u.refKind] && S.data.entities[u.refKind].find(x => x.id === u.refId)) ? `<button class="ghost small" onclick="WB.encGoRef('${escJs(u.refKind)}','${escJs(u.refId)}')">查看卡</button>` : ''}
          <button class="ghost small" onclick="WB.encBindToken('${escJs(e.id)}','${escJs(u.id)}')" title="${u.mkId ? '已绑定地图令牌：地图上显示血条/倒下置灰/回合高亮，点击管理' : '绑定到地图令牌（血条 / 倒下置灰 / 当前行动者高亮）'}">${u.mkId ? '📍 已绑' : '📍 令牌'}</button>
          <button class="ghost small" onclick="WB.encDelUnit('${escJs(e.id)}','${escJs(u.id)}')">✕</button></div>
        <div class="enc-hpbar"><div class="enc-hpfill" style="width:${hpPct}%"></div></div>
        <div class="enc-unit-body">
          <span class="enc-hp">HP ${esc(hp)}</span>
          <button class="ghost small" onclick="WB.encHp('${escJs(e.id)}','${escJs(u.id)}',-1)">−1</button>
          <button class="ghost small" onclick="WB.encHp('${escJs(e.id)}','${escJs(u.id)}',-5)">−5</button>
          <button class="ghost small" onclick="WB.encHp('${escJs(e.id)}','${escJs(u.id)}',1)">＋1</button>
          <button class="ghost small" onclick="WB.encHp('${escJs(e.id)}','${escJs(u.id)}',5)">＋5</button>
          ${statusChips}
          <span class="grow"></span>
          <button class="ghost small" onclick="WB.encToggleStatus('${escJs(e.id)}','${escJs(u.id)}','down')">昏</button>
        </div></div>`;
    }).join('') || `<div class="empty">暂无单位，点下方「拉入资料卡」或「添加单位」。</div>`;

    const pickOpts = [];
    for (const k of ['npcs', 'mobs', 'pcs']) {
      for (const it of (S.data.entities[k] || [])) {
        if (it && (it.name || it.title)) pickOpts.push(`<option value="${escJs(k + '|' + it.id)}">${esc(['npcs', 'NPC', 'mobs', '怪物', 'pcs', '人物卡'][['npcs', 'mobs', 'pcs'].indexOf(k) * 2 + 1])} · ${esc(it.name || it.title)}</option>`);
      }
    }

    let html = `<div class="setcard enc-board">
      <div class="wizard-head"><b>当前遭遇：${esc(e.name || '未命名遭遇')}</b>
        <span class="grow"></span>
        ${e.mapId ? `<span class="hint" title="该遭遇已与地图联动：绑定单位的令牌会在地图上显示血条/倒下置灰/回合高亮">🗺 ${esc((mapFind(e.mapId) || {}).name || '地图')}<button class="ghost small" onclick="WB.encGoMap('${escJs(e.id)}')" style="margin-left:4px">去地图 ▸</button></span>` : ''}
        <label class="ai-toggle" title="开启后显示回合顺序与当前行动者"><input type="checkbox" id="encFlowOn" ${flowOn ? 'checked' : ''} onchange="WB.encSetFlow('${escJs(e.id)}', this.checked)"> 回合追踪</label>
        ${e.done ? `<b class="enc-badge ${e.done === 'win' ? 'done' : (e.done === 'fail' ? 'fail' : '')}">${e.done === 'win' ? '胜利' : (e.done === 'fail' ? '败北' : '弃置')}</b>` : ''}
        <button class="ghost small" onclick="WB.closeEnc()">收起</button>
        <button class="ghost small" onclick="WB.encDel('${escJs(e.id)}')">删除</button></div>
      ${!e.done ? `<div class="enc-settle">
        <span class="hint">战斗结束后标记结算，方便回顾复盘：</span>
        <button class="ghost small" onclick="WB.encSettle('${escJs(e.id)}','win')">🏆 我方胜利</button>
        <button class="ghost small" onclick="WB.encSettle('${escJs(e.id)}','fail')">💀 我方败北</button>
        <button class="ghost small" onclick="WB.encSettle('${escJs(e.id)}','fold')">⏸ 中途弃置</button>
      </div>` : `<div class="enc-settle enc-settle-done">
        ${settleLine(e)}
        <span class="grow"></span>
        <button class="ghost small" onclick="WB.encSettle('${escJs(e.id)}','')">↻ 恢复进行中</button>
      </div>`}`;

    if (flowOn) {
      html += `<div class="enc-flow">
        <div class="toolbar"><b>回合顺序：</b>
          <button class="ghost small" onclick="WB.encPrev('${escJs(e.id)}')">◀ 上一位</button>
          <span class="enc-curwho">当前：${curId ? esc((units.find(u => u.id === curId) || {}).name || '—') : '未开始'}</span>
          <button class="ghost small" onclick="WB.encNext('${escJs(e.id)}')">下一位 ▶</button>
          <span class="grow"></span>
          <span class="hint">第 ${Math.max(1, curIdx < 0 ? 1 : Math.floor(curIdx / Math.max(1, order.length)) + 1)} 轮</span></div>
        <div class="enc-order">${order.map((id, i) => {
          const u = units.find(x => x.id === id);
          const tag = id === curId ? '<b class="enc-mark">▶</b>' : (i + 1);
          return `<span class="enc-order-item${id === curId ? ' cur' : ''}" onclick="WB.encNextTo('${escJs(id)}')" tabindex="0" role="button" title="点击设为当前">${esc(u ? u.name : '—')}</span>`;
        }).join('')}</div>
      </div>`;
    }

    html += `<div class="enc-units">${unitHtml}</div>`;

    html += `<div class="enc-add">
      <select id="encPick">${pickOpts.length ? pickOpts.join('') : '<option value="">（暂无 NPC/怪物/人物卡，请先在资料页登记）</option>'}</select>
      <button class="ghost" onclick="WB.encPull('${escJs(e.id)}')">⇥ 拉入资料卡</button>
      <button class="ghost" onclick="WB.encAddManual('${escJs(e.id)}')">＋ 手动单位</button>
      <span class="hint">投骰即记：在「骰娘鉴定」投掷会自动并入本场流水</span></div>`;

    const clog = (e.combatLog || []).slice().reverse().slice(-30).map(c => `<div class="enc-log-line"><span class="hint">${esc(c.t ? new Date(c.t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '')}</span> <b>${esc(c.who || '')}</b> ${esc(c.text || '')}</div>`).join('');
    html += `<div class="enc-log"><h3>投骰 / 行动流水</h3>${clog || '<div class="hint">暂无流水。在骰娘处投掷（本场进行中时）会自动记录到这里。</div>'}</div>`;
    html += `</div>`;
    return html;
  }

  /* ---- 遭遇 CRUD ---- */
  function encNew() {
    const list = encData();
    const e = { id: uid(), name: '遭遇 ' + (list.length + 1), note: '', units: [], order: [], cur: null, flow: { active: false }, combatLog: [], _open: true, created: new Date().toISOString() };
    list.unshift(e);
    persist(); encRefresh();
  }
  function encOpen(id) {
    encData().forEach(x => x._open = (x.id === id));
    persist(); encRefresh();
  }
  function closeEnc() { encData().forEach(x => x._open = false); persist(); encRefresh(); }
  async function encDel(id) {
    const list = encData();
    const i = list.findIndex(x => x.id === id); if (i < 0) return;
    if (!(await appConfirm('删除遭遇', '确定删除该遭遇（含全部单位与投骰流水）？此操作不可恢复。'))) return;
    list.splice(i, 1); persist(); encRefresh();
  }
  /* 结算行：记录胜负时间与幸存/倒下统计 */
  function settleLine(e) {
    const st = encLiveStats(e);
    const label = e.done === 'win' ? '我方胜利' : e.done === 'fail' ? '我方败北' : '弃置';
    const at = e.doneAt ? new Date(e.doneAt).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
    let txt = label + (at ? ' · ' + at : '') + ' · 合计 ' + st.total + ' 单位';
    if (st.alive + st.dead) txt += ' · 存活 ' + st.alive + ' / 倒下 ' + st.dead;
    if (st.nohp) txt += ' · 无血量 ' + st.nohp;
    return `<span class="hint">${esc(txt)}</span>`;
  }
  function encSettle(id, done) {
    const e = encData().find(x => x.id === id); if (!e) return;
    e.done = done || '';
    if (done) { e.doneAt = new Date().toISOString(); e._open = e._open; encLog(e, '系统', (done === 'win' ? '战斗胜利，遭遇结算' : done === 'fail' ? '战斗失败，遭遇结算' : '遭遇中途弃置')); }
    else delete e.doneAt;
    persist(); encRefresh();
  }
  function encSetFlow(id, on) {
    const e = encData().find(x => x.id === id); if (!e) return;
    if (!e.flow) e.flow = {};
    e.flow.active = !!on;
    if (!e.order || !e.order.length) e.order = (e.units || []).map(u => u.id);
    if (on && !e.cur && e.order.length) e.cur = e.order[0];
    persist(); encRefresh();
  }
  function encLog(e, who, text) { if (!e.combatLog) e.combatLog = []; e.combatLog.push({ t: new Date().toISOString(), who, text }); e.combatLog = e.combatLog.slice(-200); }

  /* ---- 单位管理 ---- */
  function encPull(id) {
    const e = encData().find(x => x.id === id); if (!e) return;
    const sel = q('encPick'); if (!sel || !sel.value) { toast('请先选择要拉入的资料卡', 'err'); return; }
    const [refKind, refId] = sel.value.split('|');
    const card = (S.data.entities[refKind] || []).find(x => x.id === refId); if (!card) return;
    const nm = card.name || card.title || '未命名';
    const unit = { id: uid(), kind: refKind, kindLabel: DATA_TYPE[refKind] || refKind, refId, name: nm, curHp: hpFromCard(card), maxHp: hpFromCard(card), status: [] };
    if (!e.units) e.units = [];
    if (!e.units.some(x => x.name === nm)) e.units.push(unit);
    else { toast('同名单位已在场，如需复数请用「手动单位」', 'err'); return; }
    if (e.order && e.order.length) e.order.push(unit.id);
    encLog(e, '系统', `加入单位「${nm}」`);
    persist(); encRefresh();
  }
  function encAddManual(id) {
    const e = encData().find(x => x.id === id); if (!e) return;
    appPrompt({ title: '手动添加单位', label: '输入名称与当前/最大 HP（如：狼群 · 12/12；留空则无血量）', placeholder: '名称 · 当前/最大', okText: '添加' }, (v) => {
      if (v == null) return;
      const raw = String(v).trim(); if (!raw) { toast('名称不能为空', 'err'); return; }
      const m = /^\s*([^\·|]*)\s*[·|]\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(raw);
      let nm = raw, curHp, maxHp;
      if (m) { nm = m[1].trim(); curHp = parseInt(m[2], 10); maxHp = parseInt(m[3], 10); }
      const unit = { id: uid(), kind: 'manual', kindLabel: '手动', refId: null, name: nm || '未命名', curHp: curHp != null ? curHp : null, maxHp: maxHp != null ? maxHp : null, status: [] };
      if (!e.units) e.units = [];
      e.units.push(unit);
      if (e.order && e.order.length) e.order.push(unit.id);
      encLog(e, '系统', `手动添加单位「${nm}」`);
      persist(); encRefresh();
    });
  }
  function encDelUnit(eid, uid) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    e.units = (e.units || []).filter(x => x.id !== uid);
    e.order = (e.order || []).filter(x => x !== uid);
    if (e.cur === uid) { e.cur = (e.order.length ? e.order[0] : null); encLog(e, '系统', '当前行动者已除名，自动转移'); }
    encLog(e, '系统', '移除单位');
    persist(); encRefresh();
  }
  /* 有血量的单位才计入存活/倒下；无血量（手动单位）不计入任一分组 */
  function encLiveStats(e) {
    const units = e.units || [];
    const alive = units.filter(u => u.curHp != null && (u.curHp > 0)).length;
    const dead = units.filter(u => u.curHp != null && !(u.curHp > 0)).length;
    const nohp = units.length - alive - dead;
    return { total: units.length, alive, dead, nohp };
  }
  function hpFromCard(c) {
    // 卡片可能用 hp / HP / 血量 / health 等字段名
    const v = c.hp != null ? c.hp : c.HP != null ? c.HP : c.health != null ? c.health : c['最大生命值'] != null ? c['最大生命值'] : c['生命值'] != null ? c['生命值'] : null;
    const n = Number(v);
    return (v != null && !isNaN(n)) ? Math.max(0, n) : null;
  }
  function encHp(eid, uId, d) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    const u = (e.units || []).find(x => x.id === uId); if (!u) return;
    const isNull = u.curHp == null;
    if (isNull) { u.curHp = Math.max(0, (u.maxHp != null ? u.maxHp : 0) + d); if (u.maxHp == null) u.maxHp = u.curHp; }
    else u.curHp = Math.max(0, (u.curHp || 0) + d);
    if (u.curHp <= 0 && (u.status || []).indexOf('down') < 0) { u.status = u.status || []; u.status.unshift('down'); encLog(e, u.name, (d < 0 ? '生命归零' : '')); }
    encLog(e, u.name, (d < 0 ? '受到 ' + (-d) + ' 点伤害' : '恢复 ' + d + ' 点生命'));
    persist(); encRefresh();
  }
  function encToggleStatus(eid, uId, st) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    const u = (e.units || []).find(x => x.id === uId); if (!u) return;
    if (!Array.isArray(u.status)) u.status = [];
    const i = u.status.indexOf(st);
    if (i >= 0) { u.status.splice(i, 1); encLog(e, u.name, '解除状态'); }
    else { u.status.unshift(st); encLog(e, u.name, '附加状态：' + (ENC_STATUS.find(x => x[0] === st) || [,''])[1]); }
    persist(); encRefresh();
  }
  function encGoRef(kind, refId) {
    closeModal();
    KP.set('view', 'dash');
    goToEntity(kind, refId);
  }

  /* ---- U7-3 地图令牌联动：绑定管理 ---- */
  /* 弹窗：为遭遇单位选择地图与令牌（既有标记或新建） */
  function encBindToken(encId, unitId) {
    const e = encData().find(x => x.id === encId); if (!e) return;
    const u = (e.units || []).find(x => x.id === unitId); if (!u) return;
    const maps = mapsData();
    if (!maps.length) { toast('还没有地图。先在「地图」里新建一张，再回来绑定令牌', 'err'); return; }
    const render = (selMapId) => {
      const m = mapFind(selMapId);
      const mkOpts = m ? (m.markers || []).map((mk, i) =>
        `<option value="${escJs(mk.id)}" ${u.mkId === mk.id ? 'selected' : ''}>${esc(mk.label || '标记' + (i + 1))}（${esc(mapTypeInfo(mk.type)[1])}）</option>`
      ).join('') : '<option value="">（该地图还没有标记）</option>';
      const mask = q('modalMask'); const box = q('modalBox');
      box.innerHTML = `<h3>📍 绑定战斗令牌</h3>
        <div class="note">把「${esc(u.name || '未命名单位')}」绑到地图令牌上：地图上会显示<b>血条</b>、倒下时<b>置灰</b>、开启回合追踪后<b>高亮当前行动者</b>。可绑到已有标记（如怪物标记、NPC 标记），也可新建一个令牌。</div>
        <div class="formgrid">
          <div class="row full"><label>地图</label><select id="encTkMap">${maps.map(mm => `<option value="${escJs(mm.id)}" ${mm.id === selMapId ? 'selected' : ''}>${esc(mm.name)}</option>`).join('')}</select></div>
          <div class="row full"><label>令牌</label><select id="encTkMk"><option value="new">✚ 新建令牌（放在地图中心附近）</option>${mkOpts}</select></div>
        </div>
        <div class="foot">
          ${u.mkId ? `<button class="danger" onclick="WB.encUnbindToken('${escJs(encId)}','${escJs(unitId)}')">解除绑定</button>` : ''}
          <span class="grow"></span>
          <button class="ghost" onclick="WB.closeModal()">取消</button>
          <button onclick="WB.encSaveToken('${escJs(encId)}','${escJs(unitId)}')">保存绑定</button>
        </div>`;
      const sel = q('encTkMap');
      if (sel) sel.onchange = () => render(sel.value);
      mask.hidden = false;
    };
    render(e.mapId || (maps.some(mm => mm.id === S.mapOpenId) ? S.mapOpenId : maps[0].id));
  }
  function encSaveToken(encId, unitId) {
    const e = encData().find(x => x.id === encId); if (!e) return;
    const u = (e.units || []).find(x => x.id === unitId); if (!u) return;
    const mapId = (q('encTkMap') && q('encTkMap').value) || '';
    const mkChoice = (q('encTkMk') && q('encTkMk').value) || 'new';
    if (!mapId) { toast('请先选择地图', 'err'); return; }
    const m = mapFind(mapId); if (!m) { toast('所选地图不存在', 'err'); return; }
    e.mapId = mapId;
    let mk = null;
    if (mkChoice === 'new' || !mkChoice) {
      /* 新建令牌：地图中心附近排布（每行 5 个，间距 40px），类型按单位来源推断 */
      const n = (e.units || []).filter(x => x.mkId).length;
      const type = u.kind === 'mobs' ? 'mob' : (u.kind === 'pcs' || u.kind === 'npcs' ? 'npc' : 'plot');
      mk = { id: 'mk-' + uid(), type, label: u.name || '单位', note: '遭遇「' + (e.name || '') + '」的战斗令牌', x: Math.round(m.imgW / 2 + (n % 5 - 2) * 40), y: Math.round(m.imgH / 2 + (Math.floor(n / 5) % 5 - 2) * 40) };
      m.markers.push(mk);
    } else {
      mk = (m.markers || []).find(x => x.id === mkChoice) || null;
      if (!mk) { toast('所选标记不存在，请重选', 'err'); return; }
      /* 一个令牌只绑一个单位：抢绑时先解除其它单位（含其它遭遇）的同图绑定 */
      for (const oe of encData()) {
        if (oe.mapId !== mapId) continue;
        for (const ou of (oe.units || [])) if (ou !== u && ou.mkId === mk.id) ou.mkId = '';
      }
    }
    u.mkId = mk.id;
    closeModal();
    persist(); encRefresh();
    toast('已绑定令牌「' + (mk.label || '') + '」（地图：' + (m.name || '') + '）', 'ok');
  }
  function encUnbindToken(encId, unitId) {
    const e = encData().find(x => x.id === encId); if (!e) return;
    const u = (e.units || []).find(x => x.id === unitId); if (!u) return;
    u.mkId = '';
    if (!(e.units || []).some(x => x.mkId)) e.mapId = '';
    closeModal();
    persist(); encRefresh();
    toast('已解除令牌绑定', 'ok');
  }
  /* 从遭遇面板跳到联动地图画板 */
  function encGoMap(encId) {
    const e = encData().find(x => x.id === encId);
    const m = e && e.mapId ? mapFind(e.mapId) : null;
    if (!m) { toast('该遭遇尚未绑定地图令牌', 'err'); return; }
    KP.set('mapOpenId', m.id);
    KP.set('view', 'mapsboard');
    document.querySelectorAll('#sidebar .nav').forEach(n => n.classList.toggle('active', n.dataset.view === 'maps'));
    renderMapBoard(m);
  }

  /* ---- 回合控制 ---- */
  /* 归一化回合顺序：只保留仍在场的单位 id；无顺序时按在场各单位初始化。返回归一化后的数组并写回 e.order */
  function encNormOrder(e) {
    const units = e.units || [];
    const clean = (e.order && e.order.length ? e.order : units.map(u => u.id))
      .filter(id => units.some(u => u.id === id));
    e.order = clean;
    return clean;
  }
  function encNext(eid) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    const order = encNormOrder(e);
    if (!order.length) { toast('请先添加单位', 'err'); return; }
    if (e.cur == null || order.indexOf(e.cur) < 0) e.cur = order[0];
    const i = order.indexOf(e.cur);
    const ni = i + 1;
    e.cur = order[ni % order.length];
    if (ni % order.length === 0) encLog(e, '系统', '进入下一轮');
    persist(); encRefresh();
  }
  function encPrev(eid) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    const order = encNormOrder(e);
    if (!order.length) { toast('请先添加单位', 'err'); return; }
    if (e.cur == null || order.indexOf(e.cur) < 0) e.cur = order[0];
    const i = order.indexOf(e.cur);
    const pi = (i <= 0 ? order.length : i) - 1;
    e.cur = order[pi];
    persist(); encRefresh();
  }
  function encNextTo(eid, uId) {
    const e = encData().find(x => x.id === eid); if (!e) return;
    const order = encNormOrder(e);
    if (order.indexOf(uId) < 0) { toast('该单位已不在场', 'err'); return; }
    e.cur = uId;
    persist(); encRefresh();
  }

  /* 投骰即记：骰娘投掷后若某场遭遇正在进行，把结果并入流水 */
  function encRecordRoll(entry) {
    const e = encCur();
    if (!e) return;
    encLog(e, entry.who || '投骰', entry.summary || ('掷出 ' + entry.total));
    persist();
  }

    return {
      encData, encCur, encRefresh, renderEncounter, renderEncBoard,
      encNew, encOpen, closeEnc, encDel, encSettle, encSetFlow,
      encPull, encAddManual, encDelUnit, encHp, encToggleStatus, encGoRef,
      encBindToken, encSaveToken, encUnbindToken, encGoMap,
      encNormOrder, encNext, encPrev, encNextTo, encRecordRoll
    };
  };
})();
