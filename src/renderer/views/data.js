'use strict';
/* 资料视图（自 app.js 抽出）：档案柜 / 卡片网格、P4 的窗口化与增量渲染、
 * 拖拽排序、批量多选、引用徽标与导入导出入口。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - S 是只读视图：本模块对共享状态的写入一律走 KP.set（渲染用的 _sel / _cabSel /
 *    _cabSig / _cabH / _cabEst / batchMode / importFiles 等运行时字段）；
 *    嵌套对象（S.data.entities / S.settings.layout / S.dvCustom[...]）仍按原引用原地改。
 *  - 大列表的滚动回调用 KP.wsRelease / KP.wsHold 读写（和全局搜索共用同一闭包槽位）。
 *  - 窗口化状态 _cabV 与 CABW 阈值改为模块私有；P4 验收口径不变：
 *    >150 条启用窗口化（初始 60 行 / overscan 6 / DOM 行数上限 80 / 行高 40·34 两档），
 *    >300 张卡片改「首屏 120 + 触底再 120」，搜索/排序变化重置分页。
 *  - 依赖（schemaFor / isFav / applyCustomOrder / relatedChipsHTML / xrefHits 等）由
 *    app.js 注入，模块不直接读 app.js 闭包变量。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.data = function (KP) {
    const {
      q, esc, escJs, contentInner, S, DATA_TYPE, KINDS, TPL_KINDS,
      tplList, tplName, schemaFor, entitySearchLower, entityHasTag, applyCustomOrder,
      isFav, favIds, emptyStateHTML, DEMO_SEED, EMPTY_LEARN, helpTip, relatedChipsHTML,
      xrefHits, persist, pushAudit, toast, uid, closeModal, appConfirm, switchView, tagsToArr,
      fmtBytes, fmtNum, readSmallFile, _impRawVal, _importFiles, wsRelease, wsHold
    } = KP;

  /* 运行时字段的「首次出现才写」小工具：S 只读，顶层赋值必须走 KP.set */
  const ensure = (k, v) => { if (S[k] === undefined) KP.set(k, v); return S[k]; };

  /* ========== 资料视图 ========== */
  /* 单条实体的字段行（供卡片网格与档案柜详情共用）：过滤空值、封顶 12 行 */
  function entityRows(kind, it) {
    const cs = schemaFor(kind, it);
    const tagsF = new Set(cs.filter(f => f.t === 'tags').map(f => f.k));
    const selectF = new Set(cs.filter(f => ['select', 'number'].includes(f.t)).map(f => f.k));
    const rows = []; let shown = 0;
    for (const f of cs) {
      if (f.k === 'name') continue;
      const v = it[f.k];
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v) && !v.length) continue;
      shown++; if (shown > 12) break;
      if (tagsF.has(f.k)) rows.push({ l: f.l, t: 'tags', ts: Array.isArray(v) ? v : tagsToArr(v) });
      else rows.push({ l: f.l, t: 'text', v: String(Array.isArray(v) ? v.join('、') : v) });
    }
    const selVals = cs.filter(f => selectF.has(f.k) && it[f.k])
      .map(f => `<span class="tag">${esc(f.l)}·${esc(it[f.k])}</span>`).join('');
    return { rows, selVals };
  }
  /* 档案柜：左侧一条记录行 */
  function cabRowHTML(kind, it, on) {
    const name = it.name || '未命名';
    const { rows } = entityRows(kind, it);
    let sum = '';
    for (const r of rows) { if (r.t === 'text' && r.v) { sum = r.v; break; } }
    const chips = [];
    for (const r of rows) { if (r.t === 'tags') chips.push(...r.ts); }
    const l3 = chips.slice(0, 4).map(t => `<span class="cr-tag">＃${esc(t)}</span>`).join('')
      + (it.source ? `<span class="cr-tag">${esc(it.source)}</span>` : '');
    const fav = isFav(kind, it.id);
    return `<div class="cab-row${on ? ' on' : ''}" data-id="${esc(it.id)}" onclick="WB.cabPick('${kind}','${escJs(it.id)}')" tabindex="0" role="button">
      <div class="cr-l1"><span class="cr-nm cnm">${esc(name)}</span><span class="cr-fav${fav ? '' : ' dim'}">${fav ? '★' : '☆'}</span></div>
      ${sum ? `<div class="cr-l2">${esc(sum)}</div>` : ''}
      ${l3 ? `<div class="cr-l3">${l3}</div>` : ''}
    </div>`;
  }
  /* 档案柜：右侧卷宗详情 */
  function cabDetailHTML(kind, it) {
    const name = it.name || '未命名';
    const { rows, selVals } = entityRows(kind, it);
    let fields = rows.map(r => r.t === 'tags'
      ? `<div class="cab-field"><b>${esc(r.l)}</b><div class="v"><span class="tags">${r.ts.map(x => `<span class="tag">${esc(x)}</span>`).join('')}</span></div></div>`
      : `<div class="cab-field${r.v.length > 120 ? ' wide' : ''}"><b>${esc(r.l)}</b><div class="v">${esc(r.v)}</div></div>`
    ).join('');
    if (!fields) fields = '<div class="cab-field wide"><div class="v" style="color:var(--ink-faint)">暂无正文</div></div>';
    const tplTag = it.tpl ? `<span class="ctag tpl" title="模板：${esc(tplName(it.tpl))}">${esc(tplName(it.tpl))}</span>` : '';
    const fav = isFav(kind, it.id);
    return `<div class="cab-dhead">
        <div class="dh-t"><h2>${esc(name)}</h2>
          <div class="dh-sub" title="条目 ID：${esc(it.id || '')}">${esc(DATA_TYPE[kind] || kind)}</div>
          <div class="dh-tags">${selVals}${tplTag}${it.source ? `<span class="ctag">${esc(it.source)}</span>` : ''}${xrefBadgeHTML(name, kind, it.id)}</div>
        </div>
        <span class="cab-stamp">ARCHIVED</span>
        <div class="dh-acts">
          <button class="ghost" onclick="WB.toggleFav('${kind}','${it.id}')">${fav ? '★ 已收藏' : '☆ 收藏'}</button>
          <button class="ghost" onclick="WB.edit('${kind}','${it.id}')">编辑</button>
          <button class="ghost" onclick="WB.dupCard('${kind}','${it.id}')" title="复制一张含全部字段与模板的副本">⧉ 复制</button>
          <button class="danger" onclick="WB.del('${kind}','${it.id}')">删除</button>
        </div></div>
      <div class="cab-fields">${fields}</div>`;
  }
  /* 点击左列记录：仅换选中态与右侧详情，不整页重绘（保留列表滚动与搜索焦点） */
  function cabPick(kind, id) {
    const it = (S.data.entities[kind] || []).find(x => x.id === id);
    if (!it) return;
    ensure('_cabSel', {}); S._cabSel[kind] = id;
    if (_cabV && _cabV.kind === kind) _cabV.selId = id;
    const listEl = q('cabList');
    if (listEl) listEl.querySelectorAll('.cab-row').forEach(r => r.classList.toggle('on', r.dataset.id === id));
    const d = q('cabDetail');
    if (d) d.innerHTML = cabDetailHTML(kind, it);
  }
  /* ===== P4-2 档案柜列表窗口化（>150 条启用） =====
   * 只渲染「视口 + overscan」的行，上下用占位块撑出真实滚动高度：
   *  · 行高不写死（现网行有三行结构，实测 83px；单行档案 40 / 紧凑 34），首屏按 est 估算，
   *    渲染后实测回写缓存，未知行按已测均值估，越滚越准；
   *  · 每次重绘用锚点（视口首行 + 行内偏移）把滚动位置钉住，行高校准不会让内容跳动；
   *  · 首屏 60 行受 DOM 预算约束（≤400 节点）自动收缩，滚动后只保留视口附近的行。 */
  const CABW = { threshold: 150, initial: 60, overscan: 6, maxRows: 80, budget: 400 };
  let _cabV = null;
  /* P6-4：级联入场只在「进入该视图」时播一次；同一视图内的重绘（编辑/收藏/选中）不再逐行动画。 */
  let _cabSeq = -1, _cabCascadeUntil = 0, _cabCascadeTid = null;
  function markCascade(listEl) {
    if (!listEl) return;
    const now = performance.now();
    /* 进入视图开一段「入场窗口」（首渲常分两三趟）：窗口内重绘都算入场，窗口外一律不动。
       序号由 switchView 在视图真正变化时递增，所以保存/收藏等重绘不会重播。 */
    const seq = S._viewEnterSeq || 0;
    if (seq !== _cabSeq) { _cabSeq = seq; _cabCascadeUntil = now + 520; }
    if (now > _cabCascadeUntil) return;
    listEl.classList.add('fresh');
    clearTimeout(_cabCascadeTid);
    _cabCascadeTid = setTimeout(() => { _cabCascadeUntil = 0; listEl.classList.remove('fresh'); }, 480);
  }
  function cabRowGap(el) {
    const m = getComputedStyle(el).marginBottom;
    return parseFloat(m) || 0;
  }
  function cabPaint() {
    const st = _cabV;
    if (!st) return;
    const LW = window.WBListWindow;
    const listEl = q('cabList'), rowsEl = q('cabRows'), padT = q('cabPadTop'), padB = q('cabPadBot');
    if (!LW || !listEl || !rowsEl || !padT || !padB) return;
    const vh = listEl.clientHeight || 480;
    const heights = st.heights;
    /* 内容坐标（0 = 首行顶部）= 绝对 scrollTop - 容器内边距 */
    const top = Math.max(0, (st.scrollTop || 0) - st.padOffset);
    const offsBefore = LW.offsets(st.count, heights, st.est);
    const anchor = LW.anchorOf(offsBefore, top);
    const w = LW.computeWindow({
      count: st.count, scrollTop: top, viewportH: vh, heights, est: st.est,
      overscan: CABW.overscan, initial: st.initial, maxRows: CABW.maxRows
    });
    let win = st.list.slice(w.start, w.end);
    rowsEl.innerHTML = win.map(it => cabRowHTML(st.kind, it, it.id === st.selId)).join('');
    padT.style.height = w.padTop + 'px';
    padB.style.height = w.padBottom + 'px';
    /* 实测行高回写：相邻行 offsetTop 差包含外边距，末行单独补 margin-bottom */
    const nodes = rowsEl.children;
    const measured = [];
    for (let i = 0; i < nodes.length; i++) {
      const cur = nodes[i], nxt = nodes[i + 1];
      measured.push((nxt ? nxt.offsetTop - cur.offsetTop : cur.offsetHeight + cabRowGap(cur)) || 0);
    }
    const applied = LW.applyMeasured(heights, w.start, measured);
    if (applied.avg > 0) { st.est = applied.avg; st.estStore[st.kind] = applied.avg; }
    /* 行高按实体 id 记住：重绘后（收藏/编辑触发）能直接复用，不必用估计值重排、避免滚动漂移 */
    for (let i = 0; i < win.length && i < measured.length; i++) if (measured[i] > 0) st.hmap[win[i].id] = measured[i];
    if (applied.changed) {
      /* 行高变化 → 按锚点还原滚动位置，重算占位；区间多数情况不变，变了就再补一次 */
      const offsAfter = LW.offsets(st.count, heights, st.est);
      const newTop = LW.scrollForAnchor(offsAfter, anchor, 0);
      const w2 = LW.computeWindow({
        count: st.count, scrollTop: newTop, viewportH: vh, heights, est: st.est,
        overscan: CABW.overscan, initial: st.initial, maxRows: CABW.maxRows
      });
      if (w2.start !== w.start || w2.end !== w.end) {
        win = st.list.slice(w2.start, w2.end);
        rowsEl.innerHTML = win.map(it => cabRowHTML(st.kind, it, it.id === st.selId)).join('');
      }
      padT.style.height = w2.padTop + 'px';
      padB.style.height = w2.padBottom + 'px';
      listEl.scrollTop = newTop + st.padOffset;
    } else {
      listEl.scrollTop = top + st.padOffset;
    }
    st.scrollTop = listEl.scrollTop;
    if (S._cabScroll) S._cabScroll[st.kind] = st.scrollTop;
    /* 首屏行数按 DOM 预算收敛（默认 60 行；真实三行档案约 8 节点/行 → 收到 50 行内） */
    if (!st.budgetFitted && nodes.length) {
      st.budgetFitted = true;
      const per = rowsEl.querySelectorAll('*').length / nodes.length;
      const fit = LW.fitRows(CABW.budget, per, st.initial);
      if (fit < st.initial) { st.initial = fit; cabPaint(); }
    }
  }
  function cabVBindScroll() {
    const listEl = q('cabList');
    if (!listEl || !_cabV) return;
    if (_cabV.onScroll) listEl.removeEventListener('scroll', _cabV.onScroll);
    _cabV.onScroll = () => {
      /* cabPaint 回写 scrollTop 也会触发 scroll 事件：位置没变就不算用户滚动，直接忽略，
         否则入场级联会被自己的一次回写立刻取消。 */
      if (_cabV.scrollTop === listEl.scrollTop) return;
      /* 一旦真的开始滚动，立刻停止级联：新进入窗口的行直接落位，不做入场 */
      if (listEl.classList.contains('fresh')) { clearTimeout(_cabCascadeTid); listEl.classList.remove('fresh'); }
      if (_cabV.raf) return;
      _cabV.raf = requestAnimationFrame(() => {
        _cabV.raf = 0;
        if (!_cabV || !document.body.contains(listEl)) return;
        _cabV.scrollTop = listEl.scrollTop;
        cabPaint();
      });
    };
    listEl.addEventListener('scroll', _cabV.onScroll, { passive: true });
  }
  /* 档案柜视图 / 卡片网格视图切换（默认档案柜） */
  function toggleCabinet() {
    if (!S.settings.layout) S.settings.layout = {};
    S.settings.layout.cabinet = (S.settings.layout.cabinet === false);   // undefined/true → false；false → true
    persist();
    if (S.data.entities[S.view]) renderDataView(S.view); else switchView(S.view);
    toast(S.settings.layout.cabinet ? '已切换到档案柜视图' : '已切换到卡片视图');
  }

  function renderDataView(kind) {
    _cabV = null;   // 每次重绘先释放上一次的窗口化状态（虚拟分支里再重建）
    const schema = S.fields[kind] || [];
    const arr = S.data.entities[kind] || [];
    const kw = ((S.searchBy && S.searchBy[kind]) || '').toLowerCase();
    const dv = (S.dv && S.dv.kind === kind) ? S.dv : null;
    const srcF = dv ? dv.src : 'all';
    const tagF = (S.tagF && S.tagF.kind === kind) ? S.tagF.tag : '';
    let list = arr.filter(it => {
      if (kw && entitySearchLower(it).indexOf(kw) === -1) return false;
      if (srcF !== 'all' && (it.source || '') !== srcF) return false;
      if (tagF && !entityHasTag(schemaFor(kind, it), it, tagF)) return false;
      return true;
    });
    if (dv && dv.sort === 'custom') {
      list = applyCustomOrder(list, (S.dvCustom && S.dvCustom[kind]) || []);
    } else if (dv && dv.sort === 'fav') {
      list = list.slice().sort((a, b) => (isFav(kind, b.id) ? 1 : 0) - (isFav(kind, a.id) ? 1 : 0)
        || String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
    } else if (dv && dv.sort !== 'none') {
      const dir = dv.dir === 'desc' ? -1 : 1;
      try { list = list.slice().sort((a, b) => dir * String(a.name || '').localeCompare(String(b.name || ''), 'zh')); } catch (_) {}
    } else {
      list = list.slice().sort((a, b) => (isFav(kind, b.id) ? 1 : 0) - (isFav(kind, a.id) ? 1 : 0));
    }
    ensure('_sel', {}); const selSet = S._sel[kind] = S._sel[kind] || {};
    const batchMode = !!S.batchMode;
    const cabOn = ((S.settings.layout || {}).cabinet !== false) && !batchMode;   // 档案柜视图：默认开启；多选模式回落卡片网格
    const isRuled = (kind === 'rules' || kind === 'lore');   // 参考格局：规则/背景用可折叠「速查卡」
    const sel = (v, key) => v === key ? ' selected' : '';
    const sortOpts = [['none', '排序：添加顺序'], ['fav', '★ 收藏置顶'], ['name', '名称 A→Z'], ['named', '名称 Z→A'], ['custom', '排序：自定义']]
      .map(([v, l]) => `<option value="${v}"${sel(v, (dv && dv.sort) || 'none')}>${l}</option>`).join('');
    const isCustomSort = (dv && dv.sort === 'custom');
    const srcOpts = [['all', '来源：全部'], ['手动导入', '手动导入'], ['文件导入', '文件导入'], ['剧本解析', '剧本解析'], ['AI 生成', 'AI 生成'], ['清单生成', '清单生成'], ['文件分析整理', '文件分析整理'], ['AI 拆分登记', 'AI 拆分登记']]
      .map(([v, l]) => `<option value="${esc(v)}"${sel(v, srcF)}>${l}</option>`).join('');
    const tplSel = (S.viewTpl && S.viewTpl[kind]) || '';
    const tplOpts = TPL_KINDS.includes(kind) ? tplList().map(t => `<option value="${esc(t.id)}"${t.id === tplSel ? ' selected' : ''}>${esc(t.name)}</option>`).join('') : '';

    let html = `<div class="page-title"><h2>${DATA_TYPE[kind]}</h2><span class="hint">共 ${arr.length} 条 · ${schema.length} 个字段${isCustomSort ? (cabOn ? ' · 自定义排序：切回卡片视图拖动调整' : ' · 拖动卡片左侧手柄（或卡片本体）可自定义排序') : ''}${tagF ? ` · 已按标签 <b>＃${esc(tagF)}</b> 筛选` : ''}</span></div>`;
    html += `<div class="toolbar">
      <button class="ghost" onclick="WB.navBack()" title="返回 (Alt+←)">←</button>
      <button class="ghost" onclick="WB.navForward()" title="前进 (Alt+→)">→</button>
      <input class="search" placeholder="搜索…" value="${esc((S.searchBy && S.searchBy[kind]) || '')}" oninput="WB.search(this.value)">
      <select onchange="WB.setViewSort(this.value)" title="排序方式">${sortOpts}</select>
      <select onchange="WB.setViewSrc(this.value)" title="按来源筛选">${srcOpts}</select>
      ${tagF ? `<button class="ghost tag-filter" onclick="WB.tagFilter(null)" title="清除标签筛选">＃${esc(tagF)} ✕</button>` : ''}
      <button class="ghost" onclick="WB.toggleCabinet()" title="${cabOn ? '当前：档案柜视图（点击切回卡片网格）' : '当前：卡片网格（点击切换档案柜视图）'}">${cabOn ? '▤ 档案柜' : '▦ 卡片'}</button>
      <span class="grow"></span>
      <span class="more-anchor">
        <button class="ghost more-trigger" id="tbMoreBtn" onclick="WB.toggleMoreMenu()" title="更多操作">⋯ 更多</button>
        <div class="more-menu" id="tbMoreMenu" hidden>
          ${tplOpts ? `<select onchange="WB.setViewTpl(this.value)" title="AI 生成所用的卡片模板" style="width:100%;margin-bottom:2px">${tplOpts}</select>` : ''}
          <button onclick="WB.aiGenForView('${kind}')">⚡ AI 生成（结合对话）</button>
          ${(kind === 'rules' || kind === 'lore') ? `<button onclick="WB.aiIntegrate('${kind}')">⚡ AI 整合</button>` : ''}
          ${(kind === 'rules' || kind === 'lore') ? `<button onclick="WB.aiWriteScript('${kind}')">📜 AI 编写剧本全文</button>` : ''}
          ${kind === 'logs' ? `<button onclick="WB.polishLogs('${kind}')">✍ AI 批量润色（日志）</button>` : ''}
          <button onclick="WB.consistencyOpen()">🛡 一致性检查</button>
          <button onclick="WB.importContent('${kind}')">↧ 导入/粘贴</button>
          <button onclick="WB.toggleBatch('${kind}')">☑ 多选模式</button>
        </div>
      </span>
      <button onclick="WB.add('${kind}')">＋ 新增</button>
      <button class="ghost" title="导出当前页全部资料（可选格式）" onclick="WB.exportPick('${kind}')">↧ 导出</button></div>`;
    if (kind === 'rules' || kind === 'lore') html += `<div class="hint" id="impState" style="margin-top:-4px"></div>`;
    if (batchMode) {
      const nSel = Object.keys(selSet).filter(id => selSet[id]).length;
      html += `<div class="batchbar">
        <span id="batchCount">已选 <b>${nSel}</b> 条</span>
        <span class="grow"></span>
        <button class="ghost" onclick="WB.batchSelectAll('${kind}', true)">全选</button>
        <button class="ghost" onclick="WB.batchSelectAll('${kind}', false)">清空</button>
        <button class="ghost" onclick="WB.batchFav('${kind}')" title="将已选项加入收藏">★ 收藏已选</button>
        <button class="ghost" onclick="WB.batchExport('${kind}')" title="导出已选为文档">↧ 导出已选</button>
        <button class="ghost" onclick="WB.dedupKind('${kind}')" title="扫描并删除同名重复卡，只保留最早一条">⊘ 去重</button>
        <button class="danger" onclick="WB.batchDel('${kind}')" title="删除已选（需确认）">删除已选</button>
        <button class="ghost" onclick="WB.toggleBatch('${kind}')">完成</button>
      </div>`;
    }

    /* 档案柜视图：左列记录 + 右侧卷宗详情同屏（宽窗口主打形态） */
    if (cabOn && list.length) {
      const prevSel = S._cabSel && S._cabSel[kind];
      const cur = (prevSel && list.find(x => x.id === prevSel)) || list[0];
      ensure('_cabSel', {}); S._cabSel[kind] = cur.id;
      /* P4-2：>150 条走窗口化（只渲染视口 + overscan），否则维持全量渲染 */
      const virtual = !!(window.WBListWindow && window.WBListWindow.shouldVirtualize(list.length, CABW.threshold));
      if (virtual) {
        contentInner(`<div class="cabwrap">${html}
        <div class="cab">
          <div class="cab-list" id="cabList">
            <div class="cab-pad" id="cabPadTop" style="height:0"></div>
            <div id="cabRows"></div>
            <div class="cab-pad" id="cabPadBot" style="height:0"></div>
          </div>
          <div class="cab-detail" id="cabDetail">${cabDetailHTML(kind, cur)}</div>
        </div></div>`);
        q('content').classList.add('cab-mode');
        /* 筛选/排序变化（列表构成变了）时回到顶部；单纯重绘（收藏、编辑后）保留原滚动位置 */
        const sig = [kw, srcF, tagF, (dv && dv.sort) || 'none', (dv && dv.dir) || 'asc', list.length].join('|');
        ensure('_cabSig', {}); ensure('_cabScroll', {}); ensure('_cabH', {}); ensure('_cabEst', {});
        const keep = S._cabSig[kind] === sig ? (S._cabScroll[kind] || 0) : 0;
        S._cabSig[kind] = sig;
        const listEl = q('cabList');
        markCascade(listEl);
        /* 首屏行数按 DOM 预算预收敛（三行档案约 8.5 节点/行 → 44 行 ≈ 374 节点），
         * 实测超预算时 cabPaint 里还有一次安全收缩。 */
        const initRows = window.WBListWindow.fitRows(CABW.budget, 9, CABW.initial);
        /* 行高/均值按 kind 记忆：重绘与二次进入都复用实测值，估计值只在从未测过的行上兜底 */
        const hmap = S._cabH[kind] = S._cabH[kind] || {};
        const densEst = (document.documentElement.getAttribute('data-density') === 'auto'
          && document.documentElement.getAttribute('data-dens-auto') === 'on') ? 34 : 40;
        _cabV = {
          kind, list, count: list.length,
          heights: list.map(it => (hmap[it.id] > 0 ? hmap[it.id] : null)),
          hmap, estStore: S._cabEst, est: S._cabEst[kind] > 0 ? S._cabEst[kind] : densEst,
          scrollTop: keep, initial: initRows, selId: cur.id, padOffset: 0, budgetFitted: false, raf: 0
        };
        /* 容器内边距（.cab-list padding-top）计入内容坐标偏移 */
        _cabV.padOffset = parseFloat(getComputedStyle(listEl).paddingTop) || 0;
        cabPaint();
        cabVBindScroll();
        return;
      }
      const CAP = 1000;                                   // 超大档案（未启用窗口化时）：先渲染前 1000 条
      const shown = list.slice(0, CAP);
      const rowsHTML = shown.map(it => cabRowHTML(kind, it, it.id === cur.id)).join('')
        + (list.length > CAP ? `<div class="cab-more">另有 ${list.length - CAP} 条未显示，请用搜索 / 来源筛缩小范围</div>` : '');
      contentInner(`<div class="cabwrap">${html}
        <div class="cab">
          <div class="cab-list" id="cabList">${rowsHTML}</div>
          <div class="cab-detail" id="cabDetail">${cabDetailHTML(kind, cur)}</div>
        </div></div>`);
      q('content').classList.add('cab-mode');
      _cabV = null;
      const lst = q('cabList');
      markCascade(lst);
      if (lst && S._cabScroll && S._cabScroll[kind]) lst.scrollTop = S._cabScroll[kind];
      return;
    }

    if (!list.length) {
      /* 真·空档案（不是搜索无结果）才上插画，搜索无结果保持一行文字，避免抢戏 */
      if (arr.length) html += `<div class="empty">无匹配结果</div>`;
      else {
        const isNote = (kind === 'logs' || kind === 'lore' || kind === 'rules');
        const label = DATA_TYPE[kind] || '内容';
        const demoN = (DEMO_SEED[kind] || []).length;
        html += emptyStateHTML({
          art: isNote ? 'note' : 'archive',
          title: isNote ? `还没有写下${label}` : `还没有${label}档案`,
          desc: isNote ? `把${label}记下来，之后可随时检索、引用与导出。`
                       : `建立第一条${label}，让故事线逐步铺开。`,
          learn: EMPTY_LEARN[kind],
          act: `<button onclick="WB.add('${kind}')">＋ 新增${label}</button>`
            + (demoN ? `<button class="ghost" onclick="WB.loadDemo('${kind}')" title="仅在空列表时可载入，写入后可自由修改或删除">↧ 载入 ${demoN} 条示例，先看看效果</button>` : '')
            + helpTip('data', `看看「${label}」能做什么`)
        });
      }
    }
    else {
      /* 单卡渲染（数据视图内联）：逻辑与原循环体完全一致，供普通/分帧两条路径共用。 */
      let lazyXref = list.length > 300;   // 大列表：引用徽标改占位 + 帧内补填（见 fillXrefSlots）
      const cardHTML = (it) => {
        const { rows, selVals } = entityRows(kind, it);
        const name = it.name || '未命名';
        let inner = '';
        for (const r of rows) {
          if (r.t === 'tags') inner += `<div class="row"><b>${esc(r.l)}</b><span class="tags">${r.ts.map(x => `<span class="tag">${esc(x)}</span>`).join('')}</span></div>`;
          else inner += `<div class="row${r.v.length > 46 ? ' long' : ''}"><b>${esc(r.l)}</b>${esc(r.v)}</div>`;
        }
        const tplTag = it.tpl ? `<span class="ctag tpl" title="模板：${esc(tplName(it.tpl))}">${esc(tplName(it.tpl))}</span>` : '';
        if (isRuled) {
          /* 参考格局：规则/背景一条 = 一张可折叠速查卡 */
          return `<details class="rcard"${it._open ? ' open' : ''}>
            <summary><span class="rc-chev">▸</span><span class="cnm">${esc(name)}</span>${tplTag}${it.source ? '<span class="ctag">' + esc(it.source) + '</span>' : ''}
              <span class="fav-star" onclick="event.preventDefault();WB.toggleFav('${kind}','${it.id}')" tabindex="0" role="button" title="收藏/取消收藏">${isFav(kind, it.id) ? '★' : '☆'}</span>
              <span class="grow"></span><span class="rc-actions">
                <button class="ghost" onclick="event.preventDefault();event.stopPropagation();WB.edit('${kind}','${it.id}')">编辑</button>
                <button class="ghost" onclick="event.preventDefault();event.stopPropagation();WB.dupCard('${kind}','${it.id}')" title="复制">⧉</button>
                <button class="danger" onclick="event.preventDefault();event.stopPropagation();WB.del('${kind}','${it.id}')">删除</button>
              </span></summary>
            <div class="rc-body">${selVals ? `<div class="tags">${selVals}</div>` : ''}${relatedChipsHTML(kind, it)}${inner || '<div class="row" style="color:var(--ink-faint)">暂无正文</div>'}</div>
          </details>`;
        }
        const favStar = isFav(kind, it.id) ? '★' : '☆';
        const selChecked = selSet[it.id] ? ' checked' : '';
        return `<div class="card${isFav(kind, it.id) ? ' faved' : ''}${isCustomSort ? ' dragsortable' : ''}" data-kind="${esc(kind)}" data-id="${esc(it.id)}" oncontextmenu="WB.openCtx(event,'${kind}','${it.id}')">
          <div class="cname">
            ${batchMode ? `<label class="batch-check"><input type="checkbox" data-batch="${esc(it.id)}"${selChecked} onchange="WB.toggleSel('${kind}','${it.id}',this.checked)"></label>` : ''}
            ${isCustomSort ? `<span class="sort-handle" title="按住拖动可排序">⠿</span>` : ''}
            <span class="cnm">${esc(name)}</span>${tplTag}${it.source ? '<span class="ctag">' + esc(it.source) + '</span>' : ''}${lazyXref ? xrefSlotHTML(kind, it.id) : xrefBadgeHTML(name, kind, it.id)}
            <span class="fav-btn" onclick="WB.toggleFav('${kind}','${it.id}')" tabindex="0" role="button" title="收藏/取消收藏">${favStar}</span>
          </div>
          ${selVals ? `<div class="tags">${selVals}</div>` : ''}
          ${relatedChipsHTML(kind, it)}
          <div class="kv">${inner || '<div class="row" style="color:var(--ink-faint)">暂无正文</div>'}</div>
          <div class="card-actions">
            <button class="ghost" onclick="WB.edit('${kind}','${it.id}')">编辑</button>
            <button class="ghost" onclick="WB.dupCard('${kind}','${it.id}')" title="复制一张含全部字段与模板的副本">⧉ 复制</button>
            <button class="danger" onclick="WB.del('${kind}','${it.id}')">删除</button>
          </div></div>`;
      };
      html += `<div class="cardgrid${isRuled ? ' rcards' : ''}" id="cardgrid">`;
      const LEN = list.length;
      /* P4-3 增量渲染：>300 张改「首屏 120 + 触底再 120」；≤300 一次性拼接，行为与旧版一致。
       * 每帧只拼 30 张（约 25ms，无长任务），首屏 120 张在 4 帧内铺满；
       * 搜索/排序/筛选变化都会重走本函数 → 分页自然回到首屏 120，不会残留旧窗口。 */
      const GRID_STEP = 120, GRID_THRESHOLD = 300, GRID_BATCH = 30;
      if (LEN <= GRID_THRESHOLD) {
        // 常规小列表：一次性拼接，行为与旧版完全一致
        for (const it of list) html += cardHTML(it);
        html += `</div>`;
      } else {
        html += `</div>`;
        contentInner(html);
        const grid = q('cardgrid');
        let i = 0, pending = 0, pumping = false;
        /* 泵：把「待渲染张数」按每帧 30 张分帧灌进网格，pump 期间新请求只累加 pending */
        const pump = () => {
          if (pumping || !pending) return;
          pumping = true;
          const tick = () => {
            if (!document.body.contains(grid)) { pumping = false; return; }
            const take = Math.min(pending, GRID_BATCH, LEN - i);
            pending -= take;
            const frag = [];
            for (let k = 0; k < take; k++, i++) frag.push(cardHTML(list[i]));
            if (frag.length) grid.insertAdjacentHTML('beforeend', frag.join(''));
            fillXrefSlots(grid);
            if (pending > 0) requestAnimationFrame(tick); else pumping = false;
          };
          requestAnimationFrame(tick);
        };
        const cont = q('content');
        /* 重复进出资料页时先解绑上一次的增量回调，避免 scroll 监听叠加 */
        wsRelease();
        const next = () => {
          if (i >= LEN || !document.body.contains(grid)) return;
          const rc = grid.getBoundingClientRect();
          if (rc.bottom - window.innerHeight > 640) return;   // 距视口下方仍远，暂不加载
          if (pending) return;                                // 上一批仍在分帧灌入
          pending = Math.min(GRID_STEP, LEN - i);             // 触底再 120
          pump();
        };
        wsHold(next);
        cont.addEventListener('scroll', next, { passive: true });
        window.addEventListener('scroll', next, { passive: true });
        pending = Math.min(GRID_STEP, LEN);                   // 首屏 120
        pump();
        if (isCustomSort) bindCardDrag();
        return;
      }
    }
    contentInner(html);
    if (isCustomSort) bindCardDrag();
  }
  function setViewTpl(v) {
    ensure('viewTpl', {});
    S.viewTpl[S.view] = v;
    renderDataView(S.view);
  }
  function setViewSort(v) {
    ensure('dv', {});
    const by = (v === 'name' || v === 'named') ? 'name' : (v === 'custom' ? 'custom' : 'none');
    S.dv.sort = by; S.dv.dir = (v === 'named') ? 'desc' : 'asc';
    S.dv.kind = S.view;
    renderDataView(S.view);
  }
  function setViewSrc(v) {
    ensure('dv', {});
    S.dv.src = v; S.dv.kind = S.view;
    renderDataView(S.view);
  }

  /* ---- 批量操作：多选 → 批量删除/导出/收藏/置顶 ---- */
  function toggleBatch(kind) {
    KP.set('batchMode', !S.batchMode);
    if (!S.batchMode && S._sel) { const s = S._sel[kind]; if (s) for (const k in s) s[k] = false; }
    switchView(kind);
  }
  function toggleSel(kind, id, checked) {
    ensure('_sel', {});
    if (!S._sel[kind]) S._sel[kind] = {};
    S._sel[kind][id] = !!checked;
    const el = q('batchCount'); if (el) el.innerHTML = '已选 <b>' + Object.keys(S._sel[kind]).filter(x => S._sel[kind][x]).length + '</b> 条';
  }
  function batchSelIds(kind) {
    if (!S._sel || !S._sel[kind]) return [];
    return Object.keys(S._sel[kind]).filter(id => S._sel[kind][id]);
  }
  function batchSelectAll(kind, on) {
    const ids = (S.data.entities[kind] || []).map(x => x.id);
    ensure('_sel', {});
    if (!S._sel[kind]) S._sel[kind] = {};
    for (const id of ids) S._sel[kind][id] = on;
    switchView(kind);
  }
  async function batchDel(kind) {
    const ids = batchSelIds(kind);
    if (!ids.length) { toast('请先勾选要删除的条目', 'err'); return; }
    if (!(await appConfirm('批量删除', '确定删除已选的 ' + ids.length + ' 条「' + (DATA_TYPE[kind] || kind) + '」？'))) return;
    const set = new Set(ids);
    S.data.entities[kind] = S.data.entities[kind].filter(x => !set.has(x.id));
    pushAudit('delete', kind, '批量 × ' + ids.length);
    const fav = favIds(kind); S.settings.favs[kind] = fav.filter(id => !set.has(id));
    persist(); switchView(kind);
    toast('已删除 ' + ids.length + ' 条', 'ok');
  }
  function batchFav(kind) {
    const ids = batchSelIds(kind);
    if (!ids.length) { toast('请先勾选条目', 'err'); return; }
    const fav = favIds(kind);
    for (const id of ids) if (!fav.includes(id)) fav.push(id);
    persist(); pushAudit('fav', kind, '批量收藏 × ' + ids.length);
    switchView(kind); toast('已收藏 ' + ids.length + ' 条', 'ok');
  }
  function batchExport(kind) {
    const ids = batchSelIds(kind);
    if (!ids.length) { toast('请先勾选要导出的条目', 'err'); return; }
    exportIds(kind, ids);
  }
  /* 按指定 id 集合导出（供批量导出复用导出核心逻辑之后端生成） */
  async function exportIds(kind, ids) {
    const set = new Set(ids);
    const arr = (S.data.entities[kind] || []).filter(x => set.has(x.id));
    const schema = S.fields[kind] || [];
    const title = DATA_TYPE[kind] || kind;
    if (!arr.length) { toast('所选条目不存在', 'err'); return; }
    const fname = String(S.settings.appName || '档案').replace(/[\\/:*?"<>|]/g, '_');
    const base = fname + '_' + kind + '-' + new Date().toISOString().slice(0, 10) + '-已选' + arr.length;
    const renderValue = (v) => Array.isArray(v) ? v.join('、') : String(v == null ? '' : v);
    const has = (it, f) => !(it[f.k] === undefined || it[f.k] === null || (Array.isArray(it[f.k]) && !it[f.k].length) || it[f.k] === '');
    const dload = (content, ext, mime, l) => {
      const blob = new Blob([content], { type: mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = base + '.' + ext;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 400);
      pushAudit('export', kind, title + ' × ' + arr.length + ' · ' + l);
      toast('已导出「' + title + '」共 ' + arr.length + ' 条（.' + ext + '）', 'ok');
    };
    try {
      /* 经主进程生成 Word（与单条导出走同一 store:exportDoc 通道），失败则降级为 Markdown */
      if (window.api && window.api.exportDoc) {
        const rows = arr.map(it => {
          const cells = [];
          for (const f of schema) { if (f.k === 'name' || !has(it, f)) continue; try { cells.push([String(f.l), renderValue(it[f.k])]); } catch (_) {} }
          if (it.source) cells.push(['来源', renderValue(it.source)]);
          return { name: String(it.name || it.title || '未命名'), cells };
        });
        const res = await window.api.exportDoc({ format: 'docx', title, count: arr.length, rows });
        if (!res || !res.ok) { toast('批量导出失败：' + ((res && res.error) || '未知错误'), 'err'); return; }
        dload(res.buf, res.ext, res.mime, 'Word');
      } else {
        const md = arr.map(it => `### ${it.name || '未命名'}\n` + schema.filter(f => has(it, f) && f.k !== 'name').map(f => `- **${f.l}**：${renderValue(it[f.k])}`).join('\n') + '\n').join('\n---\n');
        dload(md, 'md', 'text/markdown', 'Markdown');
      }
    } catch (e) { toast('批量导出失败：' + ((e && e.message) || e), 'err'); }
  }

  /* 在卡片网格上渲染“被 N 处提及”徽标；点击打开提及列表弹窗 */
  function xrefBadgeHTML(name, selfKind, selfId) {
    const hits = xrefHits(name, selfKind, selfId);
    if (!hits.length) return '';
    return `<span class="xref-badge" onclick="WB.xrefOpen('${escJs(selfKind)}','${escJs(selfId)}')" tabindex="0" role="button" title="被 ${hits.length} 处提及，点击查看">⇄ 引用 ${hits.length}</span>`;
  }
  /* P4-3：大列表的引用徽标延迟填充——徽标要对全库扫一次，先渲染占位再按时间片补，
   * 首屏只付「卡片 DOM」的成本，「被 N 处提及」在随后几帧内补齐。 */
  function xrefSlotHTML(kind, id) {
    return `<span class="xref-slot" data-xk="${esc(kind)}" data-xid="${esc(id)}"></span>`;
  }
  function fillXrefSlots(root, budgetMs) {
    if (!root || !root.querySelectorAll) return;
    const queue = Array.from(root.querySelectorAll('.xref-slot[data-xk]'));
    let i = 0;
    const step = () => {
      const t0 = performance.now();
      const budget = budgetMs || 6;
      while (i < queue.length && performance.now() - t0 < budget) {
        const el = queue[i++];
        if (!el.isConnected) continue;
        const kind = el.dataset.xk, id = el.dataset.xid;
        const it = (S.data.entities[kind] || []).find(x => x.id === id);
        if (!it) { el.outerHTML = ''; continue; }
        el.outerHTML = xrefBadgeHTML(it.name || '未命名', kind, id);
      }
      if (i < queue.length && document.body.contains(root)) requestAnimationFrame(step);
    };
    step();
  }

  /* ---------- 导入入口 ---------- */
  /* 把一组 File/拖拽文件解析并填充到当前打开的导入面板 */
  async function fillImport(files) {
    const meta = q('impMeta'); if (meta) meta.textContent = '正在解析 ' + files.length + ' 个文件…';
    const results = [];
    for (let i = 0; i < files.length; i++) {
      try {
        const res = await readSmallFile(files[i]);
        if (res && res.ok) results.push(res); else if (meta) meta.textContent = files[i].name + ' 解析失败：' + ((res && res.error) || '未知');
      } catch (e) { if (meta) meta.textContent = files[i].name + ' 解析失败：' + ((e && e.message) || e); }
    }
    KP.set('importFiles', results); KP.set('importFile', results[0] || null);
    const ta = q('impRaw'); if (ta) ta.value = results.length ? (results[0].preview || '') : '';
    if (meta) {
      if (!results.length) meta.textContent = '文件解析失败，请重试。';
      else meta.textContent = '已解析 ' + results.length + ' 个文件 · 合计约 ' + fmtNum(results.reduce((s, r) => s + (r.chars || 0), 0)) + ' 字' + (results.length > 1 ? '（下方列出全部，预览显示第一个）' : '');
    }
    const list = q('impFileList'); if (list) list.innerHTML = results.map((r, i) =>
      `<div style="display:flex;gap:8px;align-items:center;font-size:12px;padding:2px 0;color:var(--ink-soft)">
        <span style="flex:1">${esc(r.name)}</span><span class="hint">${esc(r.type || r.ext || '文本')}</span><span class="hint">${fmtBytes(r.size)}</span><span class="hint">${fmtNum(r.chars)}字</span>
      </div>`).join('');
  }
  /* 打开导入面板；preFiles 为拖拽带入的 File 列表（可选），打开后自动解析填充 */
  async function importContent(kind, preFiles) {
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>导入${DATA_TYPE[kind]}（可多选 / 可拖入）</h3>
      <div class="note">可选择多个本地文件（txt / md / json / csv / xlsx / pdf / docx 等，单文件上限 1GB），逐个抽取解析；也可直接把文件拖到本窗口、或在此粘贴文本。可用「仅导入」「AI 分析整理」或「AI 拆分登记」。</div>
      <label class="file-label"><input type="file" id="impFile" accept=".txt,.md,.markdown,.log,.json,.yaml,.yml,.xml,.html,.htm,.csv,.xlsx,.xls,.pdf,.docx" multiple hidden>
        <span class="ghost filebtn">📄 选择文件…（可多选）</span></label>
      <div id="impMeta" class="hint" style="margin:6px 0"></div>
      <div id="impFileList" style="margin:2px 0 4px"></div>
      <div class="row full"><label>导入内容（大文件此处为预览，完整内容已存盘，供后续 AI 分析）</label><textarea id="impRaw" rows="6" placeholder="选择文件，内容会自动显示在这里；也可直接在此粘贴文本…"></textarea></div>
      <label class="toggle-row" style="gap:10px;margin:6px 0">
        <input type="checkbox" id="impSupplement">
        <span><b>允许 AI 补充创作</b><br><span class="hint" style="color:var(--ink-faint);font-size:12px">默认关闭：AI 只依据导入文本实际信息分类填卡、缺失字段留空、绝不编造。勾选并经确认后才允许合理补写。</span></span>
      </label>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button>
      <button onclick="WB.doImport('${kind}')">仅导入</button>
      <button onclick="WB.doImportAndIntegrate('${kind}')">AI 分析整理</button>
      <button onclick="WB.doSplitRegister('${kind}')">AI 拆分登记</button></div>`;
    mask.hidden = false;
    const fi = q('impFile');
    if (fi) fi.addEventListener('change', (ev) => {
      const files = Array.prototype.slice.call(ev.target.files || []);
      if (files.length) fillImport(files);
    });
    if (preFiles && preFiles.length) await fillImport(preFiles);
  }
  function doImport(kind) {
    const files = _importFiles();
    const pasted = _impRawVal();
    const arr = S.data.entities[kind] || (S.data.entities[kind] = []);
    let added = 0;
    if (files.length) {
      for (const imp of files) {
        if (imp.huge || imp.chars > 300 * 1024) {
          const name = imp.name;
          const head = '【文件导入】' + name + ' · ' + (imp.type || imp.ext) + ' · ' + fmtBytes(imp.size) + ' · 抽取 ' + fmtNum(imp.chars) + ' 字';
          const obj = { id: uid(), name, source: '文件导入' };
          if (kind === 'rules') obj.detail = head + '\n' + (imp.preview || ''); else obj.content = head + '\n' + (imp.preview || '');
          if (imp.textPath || imp.origPath) obj.files = [{ path: imp.textPath || imp.origPath, name: imp.name, size: imp.size }];
          arr.unshift(obj); pushAudit('create', kind, obj.name); added++;
        } else {
          const raw = (imp.preview || '').trim(); if (!raw) continue;
          const name = (String(raw).split(/\n/).map(s => s.trim()).filter(Boolean)[0] || imp.name || '导入内容').slice(0, 40);
          const obj = { id: uid(), name, source: '文件导入' };
          if (kind === 'rules') obj.detail = raw; else obj.content = raw;
          arr.unshift(obj); pushAudit('create', kind, obj.name); added++;
        }
      }
      KP.set('importFiles', null); KP.set('importFile', null);
      closeModal(); persist(); toast('已导入 ' + added + ' 个文件到「' + DATA_TYPE[kind] + '」', 'ok'); renderDataView(kind); return;
    }
    if (!pasted) { toast('请先选择文件或粘贴内容', 'err'); return; }
    const name = (String(pasted).split(/\n/).map(s => s.trim()).filter(Boolean)[0] || '导入内容').slice(0, 40);
    const obj = { id: uid(), name, source: '手动导入' };
    if (kind === 'rules') obj.detail = pasted; else obj.content = pasted;
    arr.unshift(obj); pushAudit('create', kind, obj.name);
    KP.set('importRaw', { kind, raw: null }); KP.set('importFile', null);
    closeModal(); persist(); toast('已导入「' + obj.name + '」，可在卡片中继续编辑', 'ok'); renderDataView(kind);
  }
  /* 导入面板的「文件 / 粘贴」取值仍由 app.js 提供（_impRawVal / _importFiles，
   * AI 分析整理与 AI 拆分登记也读同一份，保持单一来源），这里只消费。 */

  /* ---------- 导出入口 ---------- */
  /* 导出格式选择：弹窗让用户挑选 文本/纯文本/JSON/表格/网页 */
  function exportPick(kind) {
    const mask = q('modalMask'); const box = q('modalBox');
    const title = DATA_TYPE[kind] || kind;
    const fmts = [['md', 'Markdown 文档', '.md'], ['docx', 'Word 文档', '.docx'], ['pdf', 'PDF 文档', '.pdf'],
      ['xlsx', 'Excel 表格', '.xlsx'], ['csv', 'CSV 表格', '.csv'], ['txt', '纯文本', '.txt'], ['json', 'JSON 数据', '.json'], ['html', 'HTML 网页', '.html']];
    box.innerHTML = `<h3>导出「${esc(title)}」</h3>
      <div class="note" style="margin-bottom:8px">选择导出格式（Word / Excel / PDF 适合直接交付与打印）；「玩家讲义」会隐藏 GM 专属字段后投放给玩家。</div>
      <div class="export-grid">${fmts.map(([v, l, ext]) => `<button class="export-fmt" onclick="WB.exportView('${kind}','${v}')">${esc(l)}<span class="hint">${esc(ext)}</span></button>`).join('')}</div>
      <div class="toolbar" style="margin-top:10px"><button onclick="WB.handoutOpen('${kind}')">🗞 制作玩家讲义</button><span class="hint">生成隐藏 KP/GM 信息的投放文档</span></div>
      <div class="foot" style="margin-top:14px"><button class="ghost" onclick="WB.closeModal()">取消</button></div>`;
    mask.hidden = false;
  }
  /* 导出当前类型全部资料，支持 md / txt / json / csv / html / docx / xlsx / pdf */
  async function exportView(kind, fmt) {
    fmt = fmt || 'md';
    const arr = S.data.entities[kind] || [];
    const schema = S.fields[kind] || [];
    const title = DATA_TYPE[kind] || kind;
    if (!arr.length) { toast('「' + title + '」暂无内容可导出', 'err'); return; }
    const fname = String(S.settings.appName || '档案').replace(/[\\/:*?"<>|]/g, '_');
    const base = fname + '_' + kind + '-' + new Date().toISOString().slice(0, 10);
    const renderValue = (v) => Array.isArray(v) ? v.join('、') : String(v == null ? '' : v);
    const has = (it, f) => !(it[f.k] === undefined || it[f.k] === null || (Array.isArray(it[f.k]) && !it[f.k].length) || it[f.k] === '');
    const dload = (content, ext, mime, l) => {
      const blob = new Blob([content], { type: mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = base + '.' + ext;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 400);
      pushAudit('export', kind, title + ' × ' + arr.length + ' · ' + l);
      toast('已导出「' + title + '」共 ' + arr.length + ' 条（.' + ext + '）', 'ok');
    };

    // Word / Excel / PDF：经主进程生成 Office / PDF 二进制后按 Blob 下载
    if (fmt === 'docx' || fmt === 'xlsx') {
      const colDefs = [{ l: '名称', k: 'name' }].concat(schema.filter(f => f.k !== 'name' && f.t !== 'tags').map(f => ({ l: f.l, k: f.k })));
      const cols = colDefs.map(c => c.l);
      const rows = arr.map(it => {
        const cells = [];
        for (const f of schema) { if (f.k === 'name' || !has(it, f)) continue; try { cells.push([String(f.l), renderValue(it[f.k])]); } catch (_) {} }
        if (it.source) cells.push(['来源', renderValue(it.source)]);
        return { name: String(it.name || it.title || '未命名'), cells };
      });
      const grid = arr.map(it => colDefs.map(c => (c.k === 'name') ? String(it.name || it.title || '未命名') : renderValue(it[c.k])));
      try {
        const res = await window.api.exportDoc({ format: fmt, title, count: arr.length, rows, cols, grid });
        if (!res || !res.ok) { toast('导出失败：' + ((res && res.error) || '未知错误'), 'err'); return; }
        dload(res.buf, res.ext, res.mime, (fmt === 'docx' ? 'Word' : 'Excel'));
      } catch (e) {
        toast('导出失败：' + ((e && e.message) || e), 'err');
      }
      return;
    }
    if (fmt === 'pdf') {
      const cards = arr.map(it => {
        const nm = String(it.name || it.title || '未命名');
        const cells = schema.filter(f => f.k !== 'name' && has(it, f))
          .map(f => `<tr><th>${esc(f.l)}</th><td>${esc(renderValue(it[f.k]))}</td></tr>`).join('');
        return `<details class="doc" open><summary class="doc-s">${esc(nm)}</summary><table class="doc-t"><tbody>${cells}</tbody></table></details>`;
      }).join('\n');
      const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${esc(title)}</title>
        <style>body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:760px;margin:8px auto;padding:0 8px;color:#1f2328;background:#fff}
        h1{border-bottom:2px solid #333;padding-bottom:8px;font-size:24px}h2{font-size:18px}.meta{color:#57606a;font-size:13px;margin-bottom:14px}
        .doc{margin:10px 0;border:1px solid #dfe1e5;border-radius:8px;overflow:hidden}.doc-s{padding:9px 12px;background:#f6f8fa;font-weight:600}
        .doc-t{width:100%;border-collapse:collapse}.doc-t th,.doc-t td{border:1px solid #eef0f2;padding:5px 9px;text-align:left;vertical-align:top;font-size:13px}
        .doc-t th{width:130px;background:#fafbfc;color:#57606a;font-weight:600}.page{page-break-before:always}</style></head><body>
        <h1>${esc(title)}</h1><div class="meta">共 ${arr.length} 条 · ${new Date().toLocaleString('zh-CN')}</div>${cards}</body></html>`;
      try {
        const res = await window.api.exportDoc({ format: 'pdf', title, count: arr.length, html });
        if (!res || !res.ok) { toast('导出失败：' + ((res && res.error) || '未知错误'), 'err'); return; }
        dload(res.buf, 'pdf', 'application/pdf', 'PDF');
      } catch (e) {
        toast('导出失败：' + ((e && e.message) || e), 'err');
      }
      return;
    }

    if (fmt === 'json') { dload(JSON.stringify(arr, null, 2), 'json', 'application/json;charset=utf-8', 'JSON'); return; }

    if (fmt === 'csv') {
      const cols = schema.filter(f => f.t !== 'textarea' && f.t !== 'tags').map(f => f.k);
      if (!cols.some(c => c === 'name')) cols.unshift('name');
      const escC = (s) => { const v = renderValue(s).replace(/"/g, '""'); return /[",\n\r]/.test(v) ? '"' + v + '"' : v; };
      const hdr = cols.map(c => { const f = schema.find(x => x.k === c); return escC(f ? f.l : c); }).join(',');
      const body = arr.map(it => cols.map(c => escC(it[c])).join(',')).join('\r\n');
      dload('\ufeff' + hdr + '\r\n' + body, 'csv', 'text/csv;charset=utf-8', 'CSV'); return;
    }

    if (fmt === 'html') {
      const cards = arr.map(it => {
        const nm = it.name || it.title || '未命名';
        const cells = schema.filter(f => f.k !== 'name' && has(it, f))
          .map(f => `<tr><th>${esc(f.l)}</th><td>${esc(renderValue(it[f.k]))}</td></tr>`).join('');
        return `<details class="doc"><summary class="doc-s">${esc(nm)}</summary><table class="doc-t">${cells}</table></details>`;
      }).join('\n');
      const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${esc(title)}</title>
        <style>body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:860px;margin:26px auto;padding:0 16px;color:#23272f;background:#fff}
        h1{border-bottom:2px solid #333;padding-bottom:8px}.doc{margin:10px 0;border:1px solid #dfe1e5;border-radius:8px;overflow:hidden}
        .doc-s{cursor:pointer;padding:10px 14px;background:#f6f8fa;font-weight:600}.doc-t{width:100%;border-collapse:collapse}
        .doc-t th,.doc-t td{border:1px solid #eef0f2;padding:6px 10px;text-align:left;vertical-align:top;font-size:14px}
        .doc-t th{width:130px;background:#fafbfc;color:#57606a;font-weight:600}</style></head><body>
        <h1>${esc(title)}（全量导出 · ${arr.length} 条）</h1>${cards}</body></html>`;
      dload(html, 'html', 'text/html;charset=utf-8', 'HTML'); return;
    }

    // 纯文本
    if (fmt === 'txt') {
      const lines = [title + '（全量导出）', '共 ' + arr.length + ' 条 · ' + new Date().toLocaleString('zh-CN'), '', '====================', ''];
      for (const it of arr) {
        const name = it.name || it.title || '未命名';
        lines.push('【' + name + '】');
        for (const f of schema) { if (f.k === 'name') continue; if (!has(it, f)) continue; lines.push('  ' + f.l + '：' + renderValue(it[f.k])); }
        if (it.source) lines.push('  来源：' + renderValue(it.source));
        lines.push('');
      }
      dload(lines.join('\n'), 'txt', 'text/plain;charset=utf-8', 'TXT'); return;
    }

    // Markdown（默认）
    const lines = ['# ' + title + '（全量导出）', '', '共 ' + arr.length + ' 条 · ' + new Date().toLocaleString('zh-CN'), '', '---', ''];
    for (const it of arr) {
      const name = it.name || it.title || '未命名';
      lines.push('## ' + name);
      for (const f of schema) { if (f.k === 'name') continue; if (!has(it, f)) continue; lines.push('- **' + f.l + '**：' + renderValue(it[f.k])); }
      if (it.source) lines.push('- **来源**：' + renderValue(it.source));
      lines.push('');
    }
    dload(lines.join('\n'), 'md', 'text/markdown;charset=utf-8', 'Markdown');
  }

  /* 卡片拖拽（bindCardDrag）与顺序落盘（setCustomOrder）自 app.js 迁入：与网格渲染同模块，
   * 写入仍走 KP.set（dvCustom 为共享状态顶层字段）。tools/regress.test.js 的 T15 断言目标
   * 已随之改为本文件，断言内容不变。 */
  function setCustomOrder(kind, ids) {
    if (!S.dvCustom) KP.set('dvCustom', {});
    S.dvCustom[kind] = ids;
    persist();
  }
  /* B2：卡片拖拽排序（custom 档）。核心同 bindDashDrag 的 Pointer Events 做法。 */
  function bindCardDrag() {
    /* 修复：q() 是 getElementById 的封装，原先这里传入的是类名选择器，等于按 id 去查一个类名，
     * 恒为 null 而直接 return，导致「自定义排序」下拖拽手柄完全没反应。改为按网格的真实 id 查询。 */
    const box = q('cardgrid'); if (!box) return;
    /* P4-3：分页/分帧渲染下首帧时网格还可能是空的，不能再用「有子节点」作为绑定前提，
     * 否则拖拽在 >300 张的网格里完全绑不上；命中判定改到 pointerdown 事件发生时再做。 */
    let activeEl = null, startX = 0, startY = 0, dragging = false;
    const THRESH = 4;
    const insertionIndex = (e) => {
      let idx = 0;
      for (const c of box.children) {
        if (c === activeEl) continue;
        const r = c.getBoundingClientRect();
        const midX = r.left + r.width / 2, midY = r.top + r.height / 2;
        const past = Math.abs(e.clientY - midY) < r.height * 0.6 ? e.clientX > midX : e.clientY > midY;
        if (!past) break;
        idx++;
      }
      return idx;
    };
    const onMove = (e) => {
      if (!activeEl) return;
      const dx = Math.abs(e.clientX - startX), dy = Math.abs(e.clientY - startY);
      if (!dragging) {
        if (dx < THRESH && dy < THRESH) return;
        dragging = true;
        activeEl.classList.add('drag-placing');
      }
      const idx = insertionIndex(e);
      const cur = [].indexOf.call(box.children, activeEl);
      if (idx !== cur) { box.insertBefore(activeEl, box.children[idx] || null); }
    };
    const endDrag = (e) => {
      if (!activeEl) return;
      activeEl.classList.remove('drag-placing');
      if (dragging) {
        const kind = activeEl.dataset.kind;
        const order = [].map.call(box.children, c => c.dataset.id);
        if (kind && order.length) setCustomOrder(kind, order);
      }
      activeEl = null; dragging = false;
    };
    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const t = e.target && e.target.closest ? e.target.closest('.card.dragsortable') : null;
      if (!t || !box.contains(t)) return;
      /* 卡片内的交互控件（收藏星标 .fav-btn、交叉引用徽标 .xref-badge、多选框、编辑/删除等
       * 按钮、输入类控件）不参与拖拽。否则按下即 preventDefault，会干扰这些控件的点击与聚焦。
       * P4-3：.sort-handle 是拖拽手柄本身，必须能起拖（此前被误列入排除项，按手柄完全拖不动）。 */
      if (e.target.closest && e.target.closest('button,input,select,textarea,a,label,.fav-btn,.xref-badge')) return;
      activeEl = t; startX = e.clientX; startY = e.clientY; dragging = false;
      /* 关键修复：捕获指针。否则指针一旦移出网格范围，pointermove/pointerup 不再派发，
       * 拖拽会中途失灵、松手也不落盘（看板拖拽与关系网拖拽均已有这一步）。 */
      try { box.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
    });
    box.addEventListener('pointermove', onMove);
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
  }

    return {
      renderDataView, entityRows, cabRowHTML, cabDetailHTML, cabPick, cabPaint, toggleCabinet,
      setViewTpl, setViewSort, setViewSrc,
      toggleBatch, toggleSel, batchSelIds, batchSelectAll, batchDel, batchFav, batchExport, exportIds,
      xrefBadgeHTML, xrefSlotHTML, fillXrefSlots,
      fillImport, importContent, doImport, exportPick, exportView,
      bindCardDrag, setCustomOrder
    };
  };
})();
