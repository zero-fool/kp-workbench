'use strict';
/* 全局搜索与命令面板（自 app.js 抽出）：跨实体搜索结果视图、结果分页、跳转定位，
 * 以及命令面板（Ctrl+K）的前缀解析 / 结果渲染 / 键盘接线。
 *
 * 契约：加载期只注册工厂；app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 * S 是只读视图，本模块对共享状态的三处写入（globalQuery / gType / searchBy）走 KP.set；
 * 大列表滚动回调是多视图共用的闭包状态，经 KP.wsRelease / KP.wsHold 读写。
 * bindPaletteDom() 由 app.js 在水合之后调用，把命令面板的输入/键盘/点击监听挂上。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.search = function (KP) {
    const {
      q, esc, escJs, contentInner, S, KINDS, DATA_TYPE, THEMES, toast,
      switchView, add, doBackup, openFolder, toggleGmMode, openQuickNote, setTheme,
      allTags, entityNameOf, entitySearchLower, _locBuild, _locHit, renderDataView,
      rafThrottle, wsRelease, wsHold
    } = KP;

  /* ---------- 全局搜索结果视图 ---------- */
  let _gsDeb = null;
  const GS_PAGE = 120;   // 全局搜索每页条数（首屏 120，触底再 120）
  function globalSearch(v) {
    if (_gsDeb) clearTimeout(_gsDeb);
    _gsDeb = setTimeout(() => { _gsDeb = null; runGlobalSearch(String(v || '')); }, 150);
  }
  function runGlobalSearch(v) {
    KP.set('globalQuery', v.trim());
    KP.set('gType', 'all');
    switchView(S.globalQuery ? 'search' : 'dash');
  }
  function setGType(t) { KP.set('gType', t); renderGlobalSearch(); }
  function goToEntity(kind, id) {
    const it = (S.data.entities[kind] || []).find(x => x.id === id || (id && x.name === id));
    if (it) {
      switchView(kind); q('glSearch').value = it.name || '';
      if (!S.searchBy) KP.set('searchBy', {});
      S.searchBy[kind] = it.name;
      renderDataView(kind);
    } else switchView(kind);
  }
  function renderGlobalSearch() {
    const kw = (S.globalQuery || '').toLowerCase();
    const typeFilter = (S.gType && S.gType !== 'all') ? S.gType : null;
    const rows = [];
    for (const k of KINDS) {
      if (typeFilter && typeFilter !== k) continue;
      const list = (S.data.entities[k] || []).filter(it => !kw || entitySearchLower(it).indexOf(kw) !== -1);
      for (const it of list) {
        const name = it.name || it.title || '未命名';
        let snippet = '';
        for (const [kk, vv] of Object.entries(it)) {
          if (kk === 'id' || kk === 'source' || kk === 'name' || kk === 'title') continue;
          const s = String(Array.isArray(vv) ? vv.join('、') : vv);
          if (!kw || s.toLowerCase().includes(kw)) { snippet = s; break; }
          if (!snippet) snippet = s;
        }
        if (!snippet) snippet = '—';
        rows.push({ k, it, name, snippet: String(snippet).length > 60 ? String(snippet).slice(0, 60) + '…' : snippet });
      }
    }
    const total = rows.length;
    let html = `<div class="page-title"><h2>全局搜索结果</h2><span class="hint">匹配 “${esc(S.globalQuery)}” · 共 ${total} 条${total > GS_PAGE ? `（先显示 ${GS_PAGE} 条，触底继续加载）` : ''} · 点击结果可直接跳转</span></div>`;
    html += `<div class="toolbar">`;
    html += `<button class="${S.gType === 'all' ? '' : 'ghost'}" onclick="WB.setGType('all')">全部</button>`;
    for (const k of KINDS) html += `<button class="${S.gType === k ? '' : 'ghost'}" onclick="WB.setGType('${k}')">${DATA_TYPE[k]}</button>`;
    html += `</div><div class="cardgrid" id="gsGrid"></div>`;
    if (!total) html += `<div class="empty">未找到匹配条目（可尝试更短的关键词）</div>`;
    contentInner(html);
    const grid = q('gsGrid');
    if (!grid) return;
    const cardOf = (r) => `<div class="card search-item"><div class="cname"><span class="cnm">${esc(r.name)}</span><span class="ctag">${DATA_TYPE[r.k]}</span></div>
          <div class="row long"><b>摘要</b>${esc(r.snippet)}</div>
          <div class="card-actions"><button class="ghost" onclick="WB.goToEntity('${r.k}','${escJs(r.it.id)}')">跳转查看</button></div></div>`;
    /* P4-4：搜索结果分页——首屏 120 条，触底再 120 条（与资料库网格同口径） */
    let shown = 0;
    const more = () => {
      if (shown >= total || !document.body.contains(grid)) return;
      const end = Math.min(shown + GS_PAGE, total);
      const buf = [];
      for (; shown < end; shown++) buf.push(cardOf(rows[shown]));
      grid.insertAdjacentHTML('beforeend', buf.join(''));
    };
    more();
    const cont = q('content');
    wsRelease();
    const onScroll = () => {
      if (shown >= total || !document.body.contains(grid)) return;
      const rc = grid.getBoundingClientRect();
      if (rc.bottom - window.innerHeight > 640) return;
      more();
    };
    wsHold(onScroll);
    cont.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  /* ---------- 命令面板（Ctrl+K） ---------- */
  const PAL_COMMANDS = [
    { v: 'dash', ic: 'i-overview', t: '总览看板' }, { v: 'pcs', ic: 'i-person', t: '人物卡' }, { v: 'npcs', ic: 'i-hood', t: 'NPC 图鉴' },
    { v: 'regions', ic: 'i-peaks', t: '地区场景' }, { v: 'logs', ic: 'i-doc', t: '战役日志' }, { v: 'mobs', ic: 'i-skull', t: '怪物图鉴' },
    { v: 'rules', ic: 'i-book', t: '规则速查' }, { v: 'lore', ic: 'i-castle', t: '背景城设' }, { v: 'relations', ic: 'i-network', t: '关系网' },
    { v: 'tags', ic: 'i-tag', t: '标签' }, { v: 'maps', ic: 'i-map', t: '地图' },
    { v: 'ai', ic: 'i-sparkle', t: 'AI 助手' }, { v: 'persona', ic: 'i-mask', t: 'AI 设定' },
    { v: 'aiconf', ic: 'i-cpu', t: 'AI 配置' }, { v: 'polish', ic: 'i-pen', t: '记录润色' }, { v: 'rawtext', ic: 'i-lines', t: '原始文本' },
    { v: 'dicehost', ic: 'i-bubbles', t: '连 QQ 骰娘' }, { v: 'dice', ic: 'i-die', t: '本地掷骰' }, { v: 'dicework', ic: 'i-compass', t: '骰娘工作台' },
    { v: 'diceai', ic: 'i-toggle', t: '骰娘 AI 功能开关' }, { v: 'diceaihub', ic: 'i-db', t: 'AI 中枢（模型管理）' }, { v: 'diceaichat', ic: 'i-chat', t: '群聊 AI 行为' }, { v: 'dicememe', ic: 'i-picture', t: '表情包库' },
    { v: 'encounter', ic: 'i-bolt', t: '临场战斗' }, { v: 'stats', ic: 'i-chart', t: '统计分析' },
    { v: 'scenes', ic: 'i-lines', t: '分幕（只读）' },
    { v: 'gm', ic: 'i-d20', t: '开团模式（集中驾驶舱）' },
    { v: 'settings', ic: 'i-sliders', t: '偏好设置' }, { v: 'datasteward', ic: 'i-db', t: '数据管家' },
    { v: 'help', ic: 'i-help', t: '帮助中心' }, { v: 'changelog', ic: 'i-megaphone', t: '更新公告' }, { v: 'runlog', ic: 'i-clock', t: '运行记录' }
  ];
  /* 设置类视图（不在主导航）：`?` 前缀只列这一组 */
  const PAL_SYS_VIEWS = ['settings', 'datasteward', 'aiconf', 'help', 'changelog', 'runlog'];
  /* 动作组（`>` 前缀）：全部走既有 WB 方法，不新造逻辑 */
  const PAL_ACTIONS = [
    { id: 'new-pc', ic: 'i-person', t: '新建人物卡', run: () => { if (S.view !== 'pcs') switchView('pcs'); add('pcs'); } },
    { id: 'new-npc', ic: 'i-hood', t: '新建 NPC', run: () => { if (S.view !== 'npcs') switchView('npcs'); add('npcs'); } },
    { id: 'backup', ic: 'i-db', t: '立即备份', run: () => doBackup() },
    { id: 'folder', ic: 'i-folder', t: '打开数据文件夹', run: () => openFolder() },
    { id: 'gm', ic: 'i-bolt', t: '开团模式（F2）', run: () => toggleGmMode() },
    { id: 'note', ic: 'i-pen', t: '随手便签（Ctrl+Shift+N）', run: () => openQuickNote() },
    { id: 'theme', ic: 'i-sliders', t: '切换下一套主题', run: () => { const i = THEMES.findIndex(x => x[0] === (S.settings.theme || 'parchment')); setTheme(THEMES[(i + 1) % THEMES.length][0]); } }
  ];
  const PAL_PREFIXES = ['>', '/', '@', '#', '?'];
  /* 资料直达结果的分类图标（同侧栏雪碧图） */
  const PAL_ENT_IC = { pcs: 'i-person', npcs: 'i-hood', regions: 'i-peaks', logs: 'i-doc', mobs: 'i-skull', rules: 'i-book', lore: 'i-castle' };
  const PAL_KIND_LABEL = { search: '跳转', ent: '资料', action: '动作', tag: '标签', sys: '设置' };
  let _palIdx = 0;
  /* 前缀解析：`>` 动作 / `/` 页面（含设置）/ `@` 人物与 NPC / `#` 标签 / `?` 设置与帮助 */
  function _palParse(v) {
    const s = String(v == null ? '' : v);
    const p = (s && PAL_PREFIXES.indexOf(s.charAt(0)) >= 0) ? s.charAt(0) : '';
    return { p, kw: (p ? s.slice(1) : s).trim().toLowerCase() };
  }
  function _palItems(q_) {
    const { p, kw } = _palParse(q_);
    const hit = (t) => !kw || String(t).toLowerCase().includes(kw);
    const out = [];
    if (p === '' || p === '/' || p === '?') {
      PAL_COMMANDS
        .filter(c => (p === '?' ? PAL_SYS_VIEWS.indexOf(c.v) >= 0 : true))
        .filter(c => hit(c.t))
        .forEach(c => out.push(Object.assign({ kind: 'page', badge: p === '?' ? 'sys' : '' }, c)));
    }
    if (p === '>') {
      PAL_ACTIONS.filter(a => hit(a.t)).forEach(a => out.push(Object.assign({ kind: 'action' }, a)));
    }
    if (p === '' || p === '@') {
      /* 资料命中（跨 7 类；`@` 只看人物/NPC）：预建索引，按代数失效，避免每按键重扫全库 */
      const kinds = p === '@' ? ['pcs', 'npcs'] : KINDS;
      const ents = [];
      const byKind = _locBuild();
      if (kw) {
        for (const k of kinds) {
          const box = byKind[k];
          if (!box) continue;
          for (const e of box) {
            if (!_locHit(e, kw)) continue;
            const nm = (S.data.entities[k] || []).find(x => x.id === e.id);
            if (!nm) continue;
            ents.push({ kind: 'ent', k, id: e.id, ic: PAL_ENT_IC[k] || '', t: DATA_TYPE[k] + ' · ' + entityNameOf(nm) });
          }
        }
      }
      out.push(...ents.slice(0, 12));
    }
    if (p === '#') {
      allTags().filter(r => hit(r.tag)).slice(0, 30).forEach(r => out.push({ kind: 'tag', ic: 'i-tag', t: '＃' + r.tag + '（' + r.count + ' 条）', tag: r.tag }));
    }
    if (p === '' && kw) out.push({ kind: 'search', ic: 'i-search', t: '全局搜索 “' + kw + '”' });
    return out;
  }
  function openPalette() {
    const m = q('paletteMask'); const input = q('palIn');
    m.hidden = false; _palIdx = 0;
    input.value = S._palQuery || ''; input.focus();
    _paintPal();
  }
  function _paintPal() {
    const list = q('palList'); const q_ = q('palIn').value;
    const items = _palItems(q_);
    if (_palIdx >= items.length) _palIdx = 0; if (_palIdx < 0) _palIdx = items.length - 1;
    /* 图标渲染：雪碧图 id → <svg><use>（与侧栏同一套线性图标）；右侧类型章标出资料/动作/标签/设置组 */
    list.innerHTML = items.map((it, i) => {
      const ic = String(it.ic || '');
      const icHtml = ic ? (ic.startsWith('i-')
        ? '<span class="pal-ic"><svg class="ic" aria-hidden="true"><use href="#' + ic + '"></use></svg></span>'
        : '<span class="pal-ic">' + esc(ic) + '</span>') : '';
      const badge = it.badge || (it.kind === 'page' ? '' : it.kind);
      const kindHtml = badge ? '<span class="pal-kind">' + (PAL_KIND_LABEL[badge] || '资料') + '</span>' : '';
      return `<div class="pal-item${i === _palIdx ? ' sel' : ''}" data-i="${i}">${icHtml}<span>${esc(it.t)}</span>${kindHtml}</div>`;
    }).join('');
    const sel = list.querySelector('.pal-item.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }
  function _palPick() {
    const { p, kw } = _palParse(q('palIn').value);
    const items = _palItems(q('palIn').value);
    const it = items[_palIdx]; if (!it) return;
    closePalette();
    if (it.kind === 'page') switchView(it.v);
    else if (it.kind === 'action') { try { it.run(); } catch (_) { toast('该动作当前不可用', 'err'); } }
    else if (it.kind === 'tag') switchView('tags');
    else if (it.kind === 'search') { KP.set('globalQuery', kw); KP.set('gType', 'all'); switchView('search'); }
    else if (it.kind === 'ent') goToEntity(it.k, it.id);
  }
  /* P6-3：关闭统一走动效运行时（逻辑立即生效，视觉 140ms 出场后再 hidden） */
  function closePalette() { const K = window.KPMotion; const m = q('paletteMask'); if (K) K.close(m); else if (m) m.hidden = true; }
  /* 命令面板的 DOM 接线（输入 / 键盘 / 点击 / 遮罩关闭）：水合后由 app.js 调用一次 */
  function bindPaletteDom() {
    const palIn = q('palIn'), palList = q('palList'), palMask = q('paletteMask');
    const _palInput = rafThrottle(() => { _palIdx = 0; KP.set('_palQuery', palIn.value); _paintPal(); });
    if (palIn) {
      palIn.addEventListener('input', (e) => {
        if (e.isComposing) return;                       // 输入法组合中不重绘，等 compositionend 收尾
        _palInput();
      });
      palIn.addEventListener('compositionend', () => { _palIdx = 0; KP.set('_palQuery', palIn.value); _paintPal(); });
      palIn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); _palIdx++; _paintPal(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); _palIdx--; _paintPal(); }
        else if (e.key === 'Enter') { e.preventDefault(); _palPick(); }
        else if (e.key === 'Tab') {
          /* P2：Tab 循环前缀 > → / → @ → # → ?（保留已输入关键词，只换前缀） */
          e.preventDefault(); e.stopPropagation();
          const cur = palIn.value.charAt(0);
          const i = PAL_PREFIXES.indexOf(cur);
          palIn.value = PAL_PREFIXES[(i + 1) % PAL_PREFIXES.length] + (i >= 0 ? palIn.value.slice(1) : palIn.value);
          _palIdx = 0; KP.set('_palQuery', palIn.value); _paintPal();
        }
      });
      palList.addEventListener('click', (ev) => {
        const item = ev.target.closest('.pal-item'); if (!item) return;
        _palIdx = parseInt(item.dataset.i, 10); _palPick();
      });
    }
    if (palMask) palMask.addEventListener('click', (ev) => { if (ev.target === palMask) closePalette(); });
  }

    return {
      renderGlobalSearch, globalSearch, runGlobalSearch, setGType, goToEntity,
      openPalette, closePalette, bindPaletteDom,
      /* WB 注册位：只覆盖 app.js 已声明的同名键，键名与原来一致 */
      wb: { globalSearch, setGType, goToEntity, openPalette }
    };
  };
})();
