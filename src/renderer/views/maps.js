'use strict';
/* 地图（自 app.js 抽出 · P5-8）
 * 地图列表 / 画板引擎（Canvas 渲染、平移缩放、标记 / 区域 / 迷雾 / 量距）/
 * 指针命中与拖拽 / 底图上传 / 导出 PNG / AI 设计地图。
 * 数据结构与持久化口径不变：S.data.maps（地图底图运行时 Image 不入持久化载荷）。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - S 是只读视图：顶层字段（view / mapOpenId / mapAiTextCache / mapAiDraft）一律走 KP.set，
 *    地图数组与标记等嵌套对象原地改。
 *  - 地图存取（mapsData / mapFind / mapPersist / mkMap / mapTypeInfo / mClamp1）与遭遇
 *    联动（encData）由 app.js 注入，模块不读 app.js 闭包变量。
 *  - 帧循环只在 mapWire 内启动一次（rAF），无全局常驻定时器。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.maps = function (KP) {
    const {
      q, esc, escJs, contentInner, S, CH, MAP_TYPES, persist, pushAudit, toast, uid, appConfirm, appPrompt,
      closeModal, aiLandBefore, aiLandCommit, autosize, dragExceeded, encData, helpTip, setModalCancel,
      mClamp1, mapFind, mapPersist, mapTypeInfo, mapsData, mkMap
    } = KP;

  /* ========== 地图 · 列表 ========== */
  function mapsListHtml() {
    const list = mapsData();
    if (!list.length) return `<div class="empty">还没有地图，点击“＋ 新建地图”导入底图开始布置，或用 AI 快速生成一版。
      <div class="ei-learn" style="text-align:left;margin:14px auto 0;max-width:480px"><div class="ei-learn-h">这里能做什么</div><ul>
        <li>上传底图 + 网格 + 标记 + 区域 + 迷雾，支持缩放平移，全程无需 AI</li>
        <li>或粘贴一段文字描述，让 AI 生成一版草案，预览确认后再应用</li>
        <li>可导出 PNG，开团时投给玩家看（KP 专属信息不会被导出）</li>
      </ul></div>
      <div class="toolbar" style="margin-top:10px;justify-content:center">${helpTip('tools', '地图怎么建、怎么投给玩家')}</div>
    </div>`;
    return `<div class="map-grid">${list.map(m => `
      <div class="map-card">
        <div class="map-thumb">${m.img ? `<img src="${esc(m.img)}" alt="">` : '<span class="map-ph">占位底图</span>'}</div>
        <div class="map-body">
          <b>${esc(m.name)}</b>
          <div class="hint">${(m.markers || []).length} 标记 · ${(m.fog || []).length} 迷雾${m.imgKind === 'placeholder' ? ' · 占位底图' : ''}</div>
        </div>
        <div class="map-ops">
          <button class="ghost" onclick="WB.mapOpen('${escJs(m.id)}')">打开</button>
          <button class="ghost" onclick="WB.mapDel('${escJs(m.id)}','${escJs(m.name)}')">删除</button>
        </div>
      </div>`).join('')}</div>`;
  }
  function renderMaps() {
    let html = `<div class="page-title"><h2>地图</h2><span class="hint">为 DnD/COC 场景布置底图、标记与迷雾，可 AI 一键生成</span></div>`;
    html += `<div class="toolbar"><button onclick="WB.mapNew()">＋ 新建地图</button>
      <span class="grow"></span>
      <button class="ghost" onclick="WB.mapTemplate()">AI 设计地图</button></div>`;
    html += `<div id="mapsList">${mapsListHtml()}</div>`;
    contentInner(html);
  }
  function mapNew() {
    appPrompt({ title: '新建地图', label: '给新地图起个名字（可留空，直接确定则用「未命名地图」）', placeholder: '未命名地图', okText: '创建地图' }, (name) => {
      if (name == null) return; /* 取消则不新建 */
      const m = mkMap(String(name).trim() || '未命名地图');
      mapsData().unshift(m);
      mapPersist();
      mapOpen(m.id);
    });
  }
  async function mapDel(id, name) {
    if (!(await appConfirm('删除地图', '删除地图「' + (name || '') + '」？其中的标记与迷雾将一并移除。'))) return;
    mapsData().splice(mapsData().findIndex(x => x.id === id), 1);
    mapPersist();
    if (S.mapOpenId === id) KP.set('mapOpenId', null);
    renderMaps();
    toast('已删除地图', 'ok');
  }
  function mapOpen(id) {
    const m = mapFind(id); if (!m) return;
    KP.set('mapOpenId', id);
    KP.set('view', 'mapsboard');
    document.querySelectorAll('#sidebar .nav').forEach(n => n.classList.toggle('active', n.dataset.view === 'maps'));
    renderMapBoard(m);
  }

  /* ========== 地图 · 画板引擎 ========== */
  const _map = { tx: 0, ty: 0, k: 1, drag: null, pan: null, paint: null, sel: null, mode: 'move', paintFog: true, _wire: false, cur: null, curType: 'plot', regionPts: null, editMk: null, ellipse: null, measurePts: null, lastHover: '' };
  function mapCanvas() { return q('mapCanvas'); }
  function mapCtx() { const c = mapCanvas(); return c ? c.getContext('2d') : null; }
  function mapToWorldX(cx) { return (cx - _map.tx) / _map.k; }
  function mapToWorldY(cy) { return (cy - _map.ty) / _map.k; }

  function drawGridOnly(ctx, m, sc_) {
    const sc = sc_ == null ? _map.k : sc_;
    if (m.grid && m.grid.on && m.grid.size > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1 / sc;
      const size = m.grid.size;
      for (let x = 0; x <= m.imgW; x += size) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, m.imgH); ctx.stroke(); }
      for (let y = 0; y <= m.imgH; y += size) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(m.imgW, y); ctx.stroke(); }
    }
  }
  function drawPoly(ctx, pts, fill, stroke, sc) {
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2 / (sc || _map.k); ctx.stroke(); }
  }
  /* 椭圆形状绘制（区域/迷雾共用） */
  function drawEllipseShape(ctx, cx, cy, rx, ry, fill, stroke, sc) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2 / sc; ctx.stroke(); }
  }
  function pointInPoly(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi) inside = !inside;
    }
    return inside;
  }
  /* 命中检测：标记 → 区域 → 迷雾（返回 {k:'reg'|'fog', i}） */
  function mapHitTest(wx, wy, m) {
    const regs = m.regions || [];
    for (let i = regs.length - 1; i >= 0; i--) {
      const r = regs[i];
      if (r.ellipse) {
        /* 椭圆以归一化比例存储，命中判定必须换算回像素半径，否则量纲不一致、永不命中 */
        const e = r.ellipse, dx = wx - e.cx * m.imgW, dy = wy - e.cy * m.imgH;
        const rx = Math.max(1e-6, e.rx * m.imgW), ry = Math.max(1e-6, e.ry * m.imgH);
        if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1.35) return { k: 'reg', i };
      } else {
        const pts = (r.points || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
        if (pts.length >= 3 && pointInPoly(wx, wy, pts)) return { k: 'reg', i };
      }
    }
    const fogs = m.fog || [];
    for (let i = fogs.length - 1; i >= 0; i--) {
      const f = fogs[i];
      if (f.ellipse) {
        const e = f.ellipse, dx = wx - e.cx * m.imgW, dy = wy - e.cy * m.imgH;
        const rx = Math.max(1e-6, e.rx * m.imgW), ry = Math.max(1e-6, e.ry * m.imgH);
        if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1.35) return { k: 'fog', i };
      } else {
        const pts = (f.path || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
        if (pts.length >= 3 && pointInPoly(wx, wy, pts)) return { k: 'fog', i };
      }
    }
    return null;
  }
  /* U7-3 战斗令牌联动：mkId → {u, e}。遭遇 e.mapId 指向地图，单位 u.mkId 指向该图上的标记；
   * 从遭遇侧单向遍历（遭遇数量少），标记删除时反向清绑（见 mapDelMarker）。 */
  function mapEncLink(m) {
    const byMk = new Map();
    if (!m) return byMk;
    for (const e of encData()) {
      if (!e || e.mapId !== m.id) continue;
      for (const u of (e.units || [])) {
        if (u && u.mkId) byMk.set(u.mkId, { u, e });
      }
    }
    return byMk;
  }
  function drawMapLayers(ctx, m, sc_) {
    const sc = sc_ == null ? _map.k : sc_;
    /* 底图绘制在“世界坐标系”（0,0..imgW,imgH）下，与网格/标记/迷雾同源，
       由 mapDraw 的 translate+scale 统一完成平移缩放，避免标记从底图上漂离。 */
    if (m._imgNative) {
      try { ctx.drawImage(m._imgNative, 0, 0, m.imgW, m.imgH); } catch (_) {}
    } else if (!m.img && m.imgKind !== 'uploaded') {
      /* 无底图时的“占位底图”：羊皮纸渐变 + 细线纹理 + 中心提示，
         让用户不开 AI 也能先把网格、标记、区域、迷雾手动摆起来。 */
      const g = ctx.createLinearGradient(0, 0, m.imgW, m.imgH);
      g.addColorStop(0, '#3a3120'); g.addColorStop(0.45, '#2c2517'); g.addColorStop(1, '#241e12');
      ctx.fillStyle = g; ctx.fillRect(0, 0, m.imgW, m.imgH);
      ctx.strokeStyle = 'rgba(224,192,122,0.26)'; ctx.lineWidth = 2 / sc;
      ctx.strokeRect(3 / sc, 3 / sc, m.imgW - 6 / sc, m.imgH - 6 / sc);
      ctx.fillStyle = 'rgba(224,192,122,0.34)'; ctx.font = Math.round(26 / sc) + 'px serif';
      ctx.textAlign = 'center'; ctx.fillText('占位底图', m.imgW / 2, m.imgH / 2 - 8 / sc);
      ctx.font = Math.round(13 / sc) + 'px sans-serif';
      ctx.fillStyle = 'rgba(224,192,122,0.26)';
      ctx.fillText('可点右上「底图」上传图片，或直接用下方工具手动布置', m.imgW / 2, m.imgH / 2 + 18 / sc);
      ctx.textAlign = 'left';
    }
    drawGridOnly(ctx, m, sc);
    /* 区域：多边形或椭圆，选中时高亮 */
    const regs = m.regions || [];
    for (let i = 0; i < regs.length; i++) {
      const reg = regs[i];
      const sel = _map.sel && _map.sel.k === 'reg' && _map.sel.i === i;
      const fill = sel ? 'rgba(224,192,122,0.34)' : 'rgba(194,162,93,0.16)';
      const stroke = sel ? '#ffd97a' : 'rgba(194,162,93,0.85)';
      if (reg.ellipse) {
        const e = reg.ellipse;
        drawEllipseShape(ctx, e.cx * m.imgW, e.cy * m.imgH, e.rx * m.imgW, e.ry * m.imgH, fill, stroke, sc);
        if (reg.label) { ctx.fillStyle = sel ? '#ffd97a' : 'rgba(194,162,93,0.95)'; ctx.font = (13 / sc) + 'px sans-serif'; ctx.fillText(reg.label, e.cx * m.imgW + 4, Math.max(0, e.cy * m.imgH - e.ry * m.imgH - 4)); }
      } else {
        const pts = (reg.points || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
        drawPoly(ctx, pts, fill, stroke, sc);
        if (reg.label && pts.length) { ctx.fillStyle = sel ? '#ffd97a' : 'rgba(194,162,93,0.95)'; ctx.font = (13 / sc) + 'px sans-serif'; ctx.fillText(reg.label, pts[0][0] + 4, pts[0][1] - 4); }
      }
    }
    /* 手动框选区域中的“进行中”草稿：半透明填充 + 顶点 + 连线 */
    if (_map.mode === 'region' && _map.regionPts && _map.regionPts.length) {
      const pts = _map.regionPts.map(p => [p[0] * m.imgW, p[1] * m.imgH]);
      if (pts.length >= 3) drawPoly(ctx, pts, 'rgba(160,120,60,0.18)', 'rgba(224,192,122,0.9)', sc);
      else { ctx.strokeStyle = 'rgba(224,192,122,0.9)'; ctx.lineWidth = 2 / sc; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); }
      ctx.fillStyle = '#e0c07a';
      for (const p of pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 4 / sc, 0, Math.PI * 2); ctx.fill(); }
    }
    /* 椭圆区域/椭圆迷雾拖拽预览 */
    if ((_map.mode === 'regell' || _map.mode === 'fogell') && _map.ellipse) {
      const e = _map.ellipse;
      const cx = (e.sx + e.curX) / 2, cy = (e.sy + e.curY) / 2;
      const rx = Math.abs(e.curX - e.sx) / 2, ry = Math.abs(e.curY - e.sy) / 2;
      drawEllipseShape(ctx, cx, cy, rx, ry, _map.mode === 'fogell' ? 'rgba(10,10,20,0.68)' : 'rgba(160,120,60,0.18)', _map.mode === 'fogell' ? null : 'rgba(224,192,122,0.9)', sc);
      ctx.strokeStyle = 'rgba(224,192,122,0.8)'; ctx.lineWidth = 1.5 / sc;
      ctx.setLineDash([6 / sc, 5 / sc]);
      ctx.strokeRect(cx - rx, cy - ry, rx * 2, ry * 2);
      ctx.setLineDash([]);
    }
    /* U7-3 战斗令牌联动：收集绑定到本地图的遭遇单位（遭遇 e.mapId → 本图，单位 u.mkId → 标记） */
    const encByMk = mapEncLink(m);
    for (const mk of (m.markers || [])) {
      const t = mapTypeInfo(mk.type);
      const link = encByMk.get(mk.id);
      const lu = link ? link.u : null;
      const le = link ? link.e : null;
      const down = lu && (((lu.maxHp || 0) > 0 && (lu.curHp || 0) <= 0) || (lu.status || []).indexOf('down') >= 0);
      const isCur = !!(lu && le && le.flow && le.flow.active && le.cur === lu.id);
      ctx.save();
      if (down) ctx.globalAlpha = 0.45; // 倒下置灰
      ctx.translate(mk.x, mk.y);
      /* 当前行动者：金色双环高亮（回合追踪开启时） */
      if (isCur) {
        ctx.beginPath(); ctx.arc(0, 0, 19 / sc, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffd97a'; ctx.lineWidth = 2.5 / sc; ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, 23 / sc, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,217,122,0.45)'; ctx.lineWidth = 1.5 / sc; ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, 12 / sc, 0, Math.PI * 2);
      ctx.fillStyle = down ? '#6a6a6a' : t[2]; ctx.fill();
      ctx.strokeStyle = isCur ? '#ffd97a' : 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2 / sc; ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold ' + (13 / sc) + 'px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(down ? '✝' : t[1].charAt(0), 0, 1 / sc);
      ctx.restore();
      /* 血条 + 当前行动者 ▶（倒下也显示血条，直观归零） */
      if (lu) {
        const maxHp = lu.maxHp || 0;
        if (maxHp > 0) {
          const pct = Math.max(0, Math.min(1, (lu.curHp || 0) / maxHp));
          const w = 30 / sc, h = 5 / sc, bx = mk.x - w / 2, by = mk.y + 15 / sc;
          ctx.save();
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.fillRect(bx - 1 / sc, by - 1 / sc, w + 2 / sc, h + 2 / sc);
          ctx.fillStyle = pct > 0.5 ? '#4caf6e' : (pct > 0.25 ? '#e0a23d' : '#e05d5d');
          ctx.fillRect(bx, by, w * pct, h);
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.font = (9 / sc) + 'px sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
          ctx.fillText(Math.max(0, lu.curHp || 0) + '/' + maxHp, mk.x, by + h + 10 / sc);
          ctx.restore();
        }
        if (isCur) {
          ctx.save();
          ctx.fillStyle = '#ffd97a';
          ctx.font = 'bold ' + (13 / sc) + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('▶', mk.x, mk.y - 20 / sc);
          ctx.restore();
        }
      }
      if (mk.label) { ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.font = (11 / sc) + 'px sans-serif'; ctx.textAlign = 'left'; ctx.fillText(mk.label, mk.x + 16 / sc, mk.y - 10 / sc); }
    }
    /* 迷雾：多边形或椭圆，选中时描边 */
    for (let i = 0; i < (m.fog || []).length; i++) {
      const f = m.fog[i];
      const sel = _map.sel && _map.sel.k === 'fog' && _map.sel.i === i;
      const st = sel ? '#ffd97a' : null;
      if (f.ellipse) {
        const e = f.ellipse;
        drawEllipseShape(ctx, e.cx * m.imgW, e.cy * m.imgH, e.rx * m.imgW, e.ry * m.imgH, 'rgba(10,10,20,0.68)', st, sc);
      } else {
        const pts = (f.path || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
        drawPoly(ctx, pts, 'rgba(10,10,20,0.68)', st, sc);
      }
    }
    /* 网格测量覆盖层：起点/终点圆点 + 虚线连线 */
    if (_map.mode === 'measure' && _map.measurePts && _map.measurePts.length) {
      const pts = _map.measurePts;
      ctx.fillStyle = '#ffd97a';
      for (const p of pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 5 / sc, 0, Math.PI * 2); ctx.fill(); }
      if (pts.length === 2) {
        ctx.strokeStyle = 'rgba(255,217,122,0.9)'; ctx.lineWidth = 1.5 / sc;
        ctx.setLineDash([6 / sc, 5 / sc]);
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
  function mapDraw() {
    const cv = mapCanvas(), ctx = mapCtx(), m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!cv || !ctx || !m) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (W === 0 || H === 0) return;
    /* P0-4：位图尺寸按「当前 canvas 实例」判定。原实现把 W/H 记在 _map 上，
     * 而 mapBack()/renderMapBoard() 每次重开都会重建 <canvas>（属性尺寸回到默认 300×150），
     * 记的值却没复位 → 第二次进入永远不再扩容，画面糊成 300×150。
     * 直接比 canvas 自身属性，天然按实例缓存，重开必重建。 */
    const pxW = Math.round(W * dpr), pxH = Math.round(H * dpr);
    if (cv.width !== pxW || cv.height !== pxH) { cv.width = pxW; cv.height = pxH; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.fillStyle = '#14161a';
    ctx.fillRect(0, 0, W, H);
    ctx.translate(_map.tx, _map.ty);
    ctx.scale(_map.k, _map.k);
    if (m.img && !m._imgLoaded && !m._imgLoading) {
      m._imgLoading = true;
      const img = new Image();
      img.onload = () => { m._imgNative = img; m._imgLoaded = true; m._imgLoading = false; m.imgW = img.naturalWidth || m.imgW; m.imgH = img.naturalHeight || m.imgH; mapDraw(); };
      img.onerror = () => { m._imgLoading = false; };
      img.src = m.img;
    }
    drawMapLayers(ctx, m);
    ctx.restore();
  }
  function paintStatus(txt) {
    const s = q('mapStatus'); if (s) s.textContent = txt || '';
  }
  function renderMapBoard(m) {
    const gridOn = m.grid && m.grid.on;
    let html = `<div class="mapboard">
      <div class="mapbar">
        <button class="ghost" onclick="WB.mapBack()">‹ 返回</button>
        <b class="map-name">${esc(m.name)}</b>
        <span class="grow"></span>
        <label class="file-label"><input type="file" id="mapImg" accept="image/*" hidden onchange="WB.mapUpload(event)">
          <span class="ghost">📁 底图</span></label>
        <button class="ghost ${gridOn ? 'on' : ''}" id="mapGridBtn" onclick="WB.mapToggleGrid()">网格${gridOn ? ' ✓' : ''}</button>
        <button class="ghost" id="mapGridSizeBtn" onclick="WB.mapGridSize()" title="设置网格格距（像素），手动布置时用它对齐">格距 ${(m.grid && m.grid.size) || 64}px</button>
        <button class="ghost" onclick="WB.mapExportImg()" title="导出当前地图为 PNG 图片（含网格/区域/标记/迷雾）">⬇ 导出</button>
        <button class="ghost" onclick="WB.mapAi()">⚡ AI 设计</button>
      </div>
      <div class="map-stage" id="mapStage">
        <canvas id="mapCanvas" class="map-canvas"></canvas>
        <div class="map-tools">
          <button class="mt ${_map.mode === 'move' ? 'on' : ''}" data-mode="move" onclick="WB.mapMode('move')" title="选择/拖拽">✥</button>
          <button class="mt ${_map.mode === 'marker' ? 'on' : ''}" data-mode="marker" onclick="WB.mapMode('marker')" title="放置标记">⚑</button>
          <button class="mt ${_map.mode === 'region' ? 'on' : ''}" data-mode="region" onclick="WB.mapMode('region')" title="手动框选区域（每点一下加一个顶点，双击完成）">▤</button>
          <button class="mt ${_map.mode === 'regell' ? 'on' : ''}" data-mode="regell" onclick="WB.mapMode('regell')" title="椭圆区域（按住拖拽成形，松手完成）">◯</button>
          <button class="mt ${_map.mode === 'fog' ? 'on' : ''}" data-mode="fog" onclick="WB.mapMode('fog')" title="涂抹迷雾">╋</button>
          <button class="mt ${_map.mode === 'fogell' ? 'on' : ''}" data-mode="fogell" onclick="WB.mapMode('fogell')" title="椭圆迷雾（按住拖拽成形，松手完成）">◐</button>
          <button class="mt ${_map.mode === 'measure' ? 'on' : ''}" data-mode="measure" onclick="WB.mapMode('measure')" title="网格测量：点两点看距离与格数">📏</button>
        </div>
      </div>
      <div id="mapStatus" class="map-status"></div>
      <div id="mapRegionTip" class="map-status" style="color:var(--accent-ink-strong);bottom:34px"></div>
    </div>`;
    contentInner(html);
    const stage = q('mapStage'); if (stage) { _map._wire = false; mapWire(stage); }
    setTimeout(mapFit, 30);
  }
  function mapBack() {
    KP.set('mapOpenId', null);
    /* 复位画板状态：sel 是“按下标记录”的选中项，不复位会在打开另一张地图时错误高亮同位下标 */
    _map.paint = null; _map.drag = null; _map.pan = null; _map.sel = null;
    _map.editMk = null; _map.ellipse = null; _map.regionPts = null; _map.measurePts = null;
    _map.mode = 'move'; setModalCancel(null);
    KP.set('view', 'maps'); renderMaps();
  }
  function mapWire(stage) {
    if (_map._wire) return; _map._wire = true;
    const cv = mapCanvas(); if (!cv) return;
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nk = Math.min(6, Math.max(0.2, _map.k * f));
      const k = nk / _map.k;
      _map.tx = mx - (mx - _map.tx) * k;
      _map.ty = my - (my - _map.ty) * k;
      _map.k = nk;
      mapDraw();
      paintStatus('缩放 ' + Math.round(_map.k * 100) + '%');
    }, { passive: false });
    cv.addEventListener('mousedown', (e) => {
      const rect = cv.getBoundingClientRect();
      const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
      const wx = mapToWorldX(cx), wy = mapToWorldY(cy);
      const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
      if (_map.mode === 'move') {
        const hitMk = m && (m.markers || []).find(mk => (mk.x - wx) ** 2 + (mk.y - wy) ** 2 < (18 / _map.k) ** 2);
        if (hitMk) { _map.drag = { id: hitMk.id, ox: wx - hitMk.x, oy: wy - hitMk.y, sx: e.clientX, sy: e.clientY, moved: false }; }
        else {
          const hit = m ? mapHitTest(wx, wy, m) : null;
          if (hit) {
            _map.sel = hit;
            mapDraw();
            if (hit.k === 'reg') {
              const r = (m.regions || [])[hit.i];
              paintStatus('已选中区域「' + ((r && r.label) || '区域') + '」 · 双击改名 · Del/右键删除 · Esc 取消');
            } else {
              paintStatus('已选中迷雾块 · Del/右键删除 · Esc 取消');
            }
          } else { _map.sel = null; _map.pan = { sx: e.clientX, sy: e.clientY, tx: _map.tx, ty: _map.ty }; }
        }
      } else if (_map.mode === 'marker') {
        addMarkerAt(wx, wy);
      } else if (_map.mode === 'region') {
        if (!_map.regionPts) _map.regionPts = [];
        _map.regionPts.push([mClamp1(wx / m.imgW), mClamp1(wy / m.imgH)]);
        const rp = q('mapRegionTip');
        if (rp) rp.textContent = '已点 ' + _map.regionPts.length + ' 个顶点 · 双击画布完成，右键/Esc 取消';
        mapDraw();
      } else if (_map.mode === 'regell' || _map.mode === 'fogell') {
        _map.ellipse = { sx: wx, sy: wy, curX: wx, curY: wy };
      } else if (_map.mode === 'fog') {
        _map.paint = { pts: [[wx, wy]], idx: -1, dirty: false };
      } else if (_map.mode === 'measure') {
        if (!_map.measurePts) _map.measurePts = [];
        _map.measurePts.push([Math.round(wx), Math.round(wy)]);
        if (_map.measurePts.length > 2) _map.measurePts = [_map.measurePts[2]];
        updateMeasureStatus(m);
        mapDraw();
      }
    });
    cv.addEventListener('dblclick', (e) => {
      if (_map.mode === 'region') { e.preventDefault(); mapFinishRegion(); return; }
      if (_map.mode === 'move') {
        const rect = cv.getBoundingClientRect();
        const wx = mapToWorldX(e.clientX - rect.left), wy = mapToWorldY(e.clientY - rect.top);
        const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
        if (!m) return;
        const hitMk = (m.markers || []).find(mk => (mk.x - wx) ** 2 + (mk.y - wy) ** 2 < (18 / _map.k) ** 2);
        if (hitMk) { e.preventDefault(); mapEditMarker(hitMk, false); return; }
        if (_map.sel && _map.sel.k === 'reg') { e.preventDefault(); mapRenameRegion(); return; }
        const hit = mapHitTest(wx, wy, m);
        if (hit && hit.k === 'reg') { e.preventDefault(); _map.sel = hit; mapRenameRegion(); }
      }
    });
    cv.addEventListener('contextmenu', (e) => {
      if (_map.mode === 'region') {
        e.preventDefault();
        _map.regionPts = null;
        const rp = q('mapRegionTip'); if (rp) rp.textContent = '已取消框选';
        mapDraw();
        return;
      }
      if (_map.mode === 'move') {
        e.preventDefault();
        const rect = cv.getBoundingClientRect();
        const wx = mapToWorldX(e.clientX - rect.left), wy = mapToWorldY(e.clientY - rect.top);
        const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
        const hit = _map.sel || (m ? mapHitTest(wx, wy, m) : null);
        if (hit) { _map.sel = hit; mapDeleteSel(); }
      }
    });
    /* 窗口级监听只安装一次：画板重绘会重建 canvas，若随 mapWire 重复安装会叠加多份，
       导致一次 mouseup 触发多次 mapPersist，且旧闭包里的 canvas 已卸载 → 回调内实时取用。 */
    if (!_map._wireWin) { _map._wireWin = true; mapWireWindow(); }
  }
  function mapWireWindow() {
    window.addEventListener('mousemove', (e) => {
      const cv = mapCanvas(); if (!cv) return;
      const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
      if (_map.drag) {
        if (!m) return;
        /* 位移未越过阈值即视为单击（含双击改名时的像素抖动）：不改数据、不落盘 */
        if (!_map.drag.moved && !dragExceeded(_map.drag.sx, _map.drag.sy, e.clientX, e.clientY)) return;
        _map.drag.moved = true;
        const mk = (m.markers || []).find(x => x.id === _map.drag.id);
        if (mk) {
          const rect = cv.getBoundingClientRect();
          mk.x = mClamp1(mapToWorldX(e.clientX - rect.left) / m.imgW - _map.drag.ox / m.imgW) * m.imgW;
          mk.y = mClamp1(mapToWorldY(e.clientY - rect.top) / m.imgH - _map.drag.oy / m.imgH) * m.imgH;
          mapDraw(); paintStatus('已移动 ' + (mk.label || ''));
        }
      } else if (_map.pan) {
        _map.tx = _map.pan.tx + (e.clientX - _map.pan.sx);
        _map.ty = _map.pan.ty + (e.clientY - _map.pan.sy);
        mapDraw();
      } else if (_map.ellipse) {
        const rect = cv.getBoundingClientRect();
        _map.ellipse.curX = mapToWorldX(e.clientX - rect.left);
        _map.ellipse.curY = mapToWorldY(e.clientY - rect.top);
        mapDraw();
      } else if (_map.paint && m) {
        const rect = cv.getBoundingClientRect();
        const nx = mapToWorldX(e.clientX - rect.left), ny = mapToWorldY(e.clientY - rect.top);
        const last = _map.paint.pts[_map.paint.pts.length - 1];
        /* 采样去抖：位移过小不记点，避免一笔写进成百上千个点 */
        if (dragExceeded(last[0], last[1], nx, ny, 1.5)) {
          _map.paint.pts.push([nx, ny]);
          m.fog = m.fog || [];
          /* 每笔起手新建一块迷雾：原实现直接改写 m.fog[长度-1]，会覆盖掉最后一块已有迷雾 */
          if (_map.paint.idx < 0) { m.fog.push({ path: [] }); _map.paint.idx = m.fog.length - 1; }
          m.fog[_map.paint.idx] = { path: _map.paint.pts.map(p => [mClamp1(p[0] / m.imgW), mClamp1(p[1] / m.imgH)]) };
          _map.paint.dirty = true;
          mapDraw();
        }
      } else if (_map.mode === 'move' && !_map.sel) {
        const rect = cv.getBoundingClientRect();
        const wx = Math.round(mapToWorldX(e.clientX - rect.left)), wy = Math.round(mapToWorldY(e.clientY - rect.top));
        const key = wx + ',' + wy;
        if (key !== _map.lastHover) {
          _map.lastHover = key;
          const gs = (m && m.grid && m.grid.on && m.grid.size) || 0;
          paintStatus('坐标 ' + wx + ', ' + wy + (gs ? ' ｜ 格 ' + Math.floor(wx / gs) + ',' + Math.floor(wy / gs) : ''));
        }
      }
    });
    window.addEventListener('mouseup', () => {
      if (_map.ellipse) { mapFinishEllipse(); }
      /* 只有真正改动过数据才落盘：单纯点击标记/拖拽视图不再产生无意义的保存与审计记录 */
      else if ((_map.drag && _map.drag.moved) || (_map.paint && _map.paint.dirty)) mapPersist();
      _map.paint = null; _map.drag = null; _map.pan = null;
      if (_map.mode === 'region' && _map.regionPts) { const rp = q('mapRegionTip'); if (rp) rp.textContent = (_map.regionPts.length ? '已点 ' + _map.regionPts.length + ' 个顶点 · 双击完成，右键/Esc 取消' : ''); }
    });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        if (_map.mode === 'region' && _map.regionPts) {
          _map.regionPts = null;
          const rp = q('mapRegionTip'); if (rp) rp.textContent = '已取消框选';
        }
        if (_map.mode === 'measure' && _map.measurePts) {
          _map.measurePts = null;
          const rp = q('mapRegionTip'); if (rp) rp.textContent = '';
          paintStatus('已清除测量');
        }
        if (_map.sel) { _map.sel = null; paintStatus('已取消选中'); }
        mapDraw();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && _map.sel && _map.mode === 'move') {
        e.preventDefault();
        mapDeleteSel();
      }
    });
  }
  function addMarkerAt(wx, wy) {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    const type = MAP_TYPES.some(t => t[0] === _map.curType) ? _map.curType : 'plot';
    const mk = { id: 'mk-' + uid(), type: type, label: mapTypeInfo(type)[1], note: '', x: Math.round(mClamp1(wx / m.imgW) * m.imgW), y: Math.round(mClamp1(wy / m.imgH) * m.imgH) };
    m.markers.push(mk);
    mapEditMarker(mk, true);
  }
  /* 标记弹窗编辑：双击标记或放置新标记时打开，可改名称/类型/备注或删除 */
  function mapEditMarker(mk, isNew) {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    if (!m.markers.some(x => x.id === mk.id)) return;
    _map.editMk = mk.id;
    /* 新增标记是“先入列再确认”：点取消/直接关窗必须回滚，否则会留下幽灵标记并被后续持久化 */
    setModalCancel(isNew ? () => {
      _map.editMk = null;
      const mm = S.mapOpenId ? mapFind(S.mapOpenId) : null;
      if (mm) { mm.markers = mm.markers.filter(x => x.id !== mk.id); mapDraw(); }
    } : null);
    const typeOpts = MAP_TYPES.map(([v, l]) => `<option value="${v}" ${mk.type === v ? 'selected' : ''}>${l}</option>`).join('');
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>${isNew ? '放置标记' : '编辑标记'}</h3><div class="formgrid">
      <div class="row full"><label>名称</label><input id="mapMkName" value="${esc(mk.label || '')}" placeholder="如 石棺 / 酒馆门 / 巢穴入口…"></div>
      <div class="row full"><label>类型</label><select id="mapMkType">${typeOpts}</select></div>
      <div class="row full"><label>备注</label><textarea id="mapMkNote" class="autoarea" rows="3" placeholder="该处发生了什么 / 埋伏了什么 / 通往哪里…">${esc(mk.note || '')}</textarea></div>
      <div class="row full"><label>位置</label><div class="hint" style="padding:2px 0">x ${mk.x} · y ${mk.y}（拖动标记可微调位置）</div></div>
    </div><div class="foot">
      ${isNew ? '' : '<button class="danger" onclick="WB.mapDelMarker()">删除</button>'}
      <span class="grow"></span>
      <button class="ghost" onclick="WB.closeModal()">取消</button>
      <button onclick="WB.mapSaveMarker()">保存</button>
    </div>`;
    mask.hidden = false;
    setTimeout(() => { const el = q('mapMkName'); if (el) el.focus(); }, 30);
  }
  function mapSaveMarker() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    const mk = m.markers.find(x => x.id === _map.editMk); if (!mk) return;
    const name = String((q('mapMkName') && q('mapMkName').value) || '').trim();
    if (name) mk.label = name;
    const ty = (q('mapMkType') && q('mapMkType').value) || 'plot';
    mk.type = MAP_TYPES.some(t => t[0] === ty) ? ty : 'plot';
    mk.note = String((q('mapMkNote') && q('mapMkNote').value) || '').trim();
    _map.editMk = null; setModalCancel(null);
    closeModal();
    mapPersist(); mapDraw();
    toast('已保存标记「' + (mk.label || '') + '」', 'ok');
  }
  async function mapDelMarker() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    const mk = m.markers.find(x => x.id === _map.editMk); if (!mk) return;
    if (!(await appConfirm('删除标记', '删除标记「' + (mk.label || '') + '」？'))) return;
    m.markers = m.markers.filter(x => x.id !== mk.id);
    /* U7-3：删除标记时清掉遭遇侧的令牌绑定，避免悬空 mkId */
    for (const oe of encData()) {
      for (const ou of (oe.units || [])) if (ou.mkId === mk.id) ou.mkId = '';
      if (!(oe.units || []).some(x => x.mkId)) oe.mapId = '';
    }
    _map.editMk = null; setModalCancel(null);
    closeModal();
    mapPersist(); mapDraw();
    toast('已删除标记', 'ok');
  }
  function mapToggleGrid() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    m.grid.on = !m.grid.on;
    const b = q('mapGridBtn'); if (b) b.textContent = '网格' + (m.grid.on ? ' ✓' : '');
    mapPersist(); mapDraw();
  }
  function mapMode(mode) {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    _map.mode = mode;
    _map.ellipse = null; _map.sel = null;
    document.querySelectorAll('.map-tools .mt').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    if (mode === 'marker') {
      const mapKeys = { '怪': 'mob', '怪物': 'mob', 'mob': 'mob', 'npc': 'npc', 'NPC': 'npc', '剧': 'plot', '剧情点': 'plot', 'plot': 'plot', '门': 'exit', '入口': 'exit', 'exit': 'exit', '区': 'area', '区域': 'area', 'area': 'area' };
      appPrompt({ title: '选择标记类型', label: '输入下列任一：\n怪/怪物/mob → 怪物\nnpc → NPC\n剧/剧情点/plot → 剧情点\n门/入口/exit → 入口/出口\n区/区域/area → 区域块', placeholder: '怪 / npc / 剧 / 门 / 区', cancelText: '取消（默认剧情点）', okText: '确定' }, (raw) => {
        _map.curType = mapKeys[String(raw || '').trim()] || 'plot';
      });
    }
    if (mode !== 'region') { _map.regionPts = null; }
    const rp = q('mapRegionTip');
    if (mode === 'region') { _map.regionPts = _map.regionPts || []; if (rp) rp.textContent = '逐点点击添加顶点，双击画布完成（右键 / Esc 取消）'; }
    else if (mode === 'regell') { if (rp) rp.textContent = '在画布上按住拖拽画出椭圆区域，松手完成'; }
    else if (mode === 'fogell') { if (rp) rp.textContent = '在画布上按住拖拽画出椭圆迷雾，松手完成'; }
    else if (mode === 'measure') { _map.measurePts = _map.measurePts || []; updateMeasureStatus(m); }
    else if (rp) rp.textContent = '';
    mapDraw();
  }
  /* 手动设置网格格距（像素），不开 AI 也能自行对齐布置 */
  function mapGridSize() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    appPrompt({ title: '网格格距', label: '输入网格格距（像素，如 32 / 48 / 64），须为不小于 8 的整数', value: String((m.grid && m.grid.size) || 64), inputType: 'number', okText: '应用' }, (v) => {
      if (v == null) return;
      const n = Math.round(Number(String(v).trim()));
      if (!isFinite(n) || n < 8) { toast('格距需为不小于 8 的整数', 'err'); return; }
      m.grid.size = n; m.grid.on = true;
      mapPersist(); mapDraw();
      paintStatus('网格格距 ' + n + 'px');
      const b = q('mapGridBtn'); if (b) b.textContent = '网格 ✓';
      const sb = q('mapGridSizeBtn'); if (sb) sb.textContent = '格距 ' + n + 'px';
    });
  }
  /* 完成手动框选：把当前草稿存为区域块 */
  function mapFinishRegion() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    /* 双击完成前浏览器会先派发两轮 mousedown，会在同一处追加重复顶点并生成退化区域，
       这里去掉相邻重合点（容差约 3px @1600 宽底图） */
    const raw = _map.regionPts || [];
    const pts = raw.filter((p, i) => {
      if (!i) return true;
      const pr = raw[i - 1];
      return Math.abs(p[0] - pr[0]) > 0.002 || Math.abs(p[1] - pr[1]) > 0.002;
    });
    if (pts.length < 3) { toast('区域至少需要 3 个顶点', 'err'); return; }
    appPrompt({ title: '区域名称', label: '给该区域命名（可留空，自动编号）', placeholder: '区域' + ((m.regions || []).length + 1), okText: '保存区域' }, (v) => {
      const nm = String(v == null ? '' : v).trim() || ('区域' + ((m.regions || []).length + 1));
      m.regions = m.regions || [];
      m.regions.push({ points: pts.slice(), label: nm });
      _map.regionPts = null;
      const rp = q('mapRegionTip'); if (rp) rp.textContent = '已保存区域「' + nm + '」';
      mapPersist(); mapDraw();
      toast('已保存区域「' + nm + '」', 'ok');
    });
  }
  /* 完成椭圆拖拽：松手时按当前模式落成椭圆区域或椭圆迷雾 */
  function mapFinishEllipse() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!m || !_map.ellipse) return;
    const e = _map.ellipse;
    const cx = (e.sx + e.curX) / 2, cy = (e.sy + e.curY) / 2;
    const rx = Math.abs(e.curX - e.sx) / 2, ry = Math.abs(e.curY - e.sy) / 2;
    _map.ellipse = null;
    if (rx < 4 || ry < 4) { paintStatus('椭圆太小，已取消'); mapDraw(); return; }
    if (_map.mode === 'fogell') {
      m.fog = m.fog || [];
      m.fog.push({ ellipse: { cx: mClamp1(cx / m.imgW), cy: mClamp1(cy / m.imgH), rx: mClamp1(rx / m.imgW), ry: mClamp1(ry / m.imgH) } });
      mapPersist(); mapDraw();
      paintStatus('已添加椭圆迷雾');
      toast('已添加椭圆迷雾', 'ok');
    } else if (_map.mode === 'regell') {
      appPrompt({ title: '区域名称', label: '给该区域命名（可留空，自动编号）', placeholder: '区域' + ((m.regions || []).length + 1), okText: '保存区域' }, (v) => {
        const nm = String(v == null ? '' : v).trim() || ('区域' + ((m.regions || []).length + 1));
        m.regions = m.regions || [];
        m.regions.push({ ellipse: { cx: mClamp1(cx / m.imgW), cy: mClamp1(cy / m.imgH), rx: mClamp1(rx / m.imgW), ry: mClamp1(ry / m.imgH) }, label: nm });
        mapPersist(); mapDraw();
        paintStatus('已保存区域「' + nm + '」');
        toast('已保存区域「' + nm + '」', 'ok');
      });
    }
  }
  /* 网格测量辅助：两点距离 + 格数换算，写入提示条 */
  function updateMeasureStatus(m) {
    const pts = _map.measurePts || [];
    const rp = q('mapRegionTip');
    if (!pts.length) { if (rp) rp.textContent = '测量：点击画布取起点（再点取终点）· 第三点重新测量 · Esc 清除'; return; }
    if (pts.length === 1) { if (rp) rp.textContent = '起点 (' + pts[0][0] + ', ' + pts[0][1] + ') · 再点取终点'; return; }
    const a = pts[0], b = pts[1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.round(Math.hypot(dx, dy));
    const gs = (m && m.grid && m.grid.size) || 0;
    let txt = 'Δx ' + dx + ' · Δy ' + dy + ' · 直线 ' + L + 'px';
    if (gs > 0) {
      const gdx = Math.round(dx / gs), gdy = Math.round(dy / gs);
      txt += ' ｜ 格 ' + gdx + '×' + gdy + '（斜线 ≈ ' + (L / gs).toFixed(1) + ' 格）';
    }
    if (rp) rp.textContent = txt;
    paintStatus('测量完成 · 第三点重新测量 · Esc 清除');
  }
  /* 删除选中的区域/迷雾（支持右键或 Del 触发） */
  async function mapDeleteSel() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!m || !_map.sel) { closeModal(); return; }
    const sel = _map.sel;
    if (sel.k === 'reg') {
      const r = m.regions && m.regions[sel.i];
      if (!r) { _map.sel = null; closeModal(); return; }
      if (!(await appConfirm('删除区域', '删除区域「' + (r.label || '区域') + '」？'))) return;
      m.regions.splice(sel.i, 1);
    } else {
      if (!(await appConfirm('删除迷雾', '删除这块迷雾？'))) return;
      m.fog.splice(sel.i, 1);
    }
    _map.sel = null;
    closeModal();
    mapPersist(); mapDraw();
    paintStatus('');
    toast('已删除', 'ok');
  }
  /* 选中区域改名（双击区域触发） */
  function mapRenameRegion() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!m || !_map.sel || _map.sel.k !== 'reg') return;
    const r = m.regions[_map.sel.i];
    if (!r) return;
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>编辑区域</h3><div class="formgrid">
      <div class="row full"><label>名称</label><input id="mapRegName" value="${esc(r.label || '')}" placeholder="区域名称"></div>
      <div class="row full"><label>形状</label><div class="hint">${r.ellipse ? '椭圆' : '多边形'}</div></div>
    </div><div class="foot">
      <button class="danger" onclick="WB.mapDeleteSel()">删除</button>
      <span class="grow"></span>
      <button class="ghost" onclick="WB.closeModal()">取消</button>
      <button onclick="WB.mapSaveRegionName()">保存</button>
    </div>`;
    mask.hidden = false;
    setTimeout(() => { const el = q('mapRegName'); if (el) el.focus(); }, 30);
  }
  function mapSaveRegionName() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!m || !_map.sel || _map.sel.k !== 'reg') { closeModal(); return; }
    const r = m.regions[_map.sel.i];
    if (r) {
      const name = String((q('mapRegName') && q('mapRegName').value) || '').trim();
      if (name) r.label = name;
    }
    closeModal();
    mapPersist(); mapDraw();
    toast('已保存区域名称', 'ok');
  }
  /* 确保底图已解码：底图是运行时缓存字段，若用户打开画板后立刻导出，_imgNative 可能还没就绪，
     直接画会导出一张没有底图的空图，故导出前先等待解码完成 */
  function ensureBaseImage(m) {
    if (m._imgNative || !m.img) return Promise.resolve();
    return new Promise(res => {
      const img = new Image();
      img.onload = () => { m._imgNative = img; m._imgLoaded = true; res(); };
      img.onerror = () => res();
      img.src = m.img;
    });
  }
  /* 导出当前地图为 PNG：离屏按原图分辨率重绘全部图层后走保存对话框落盘 */
  async function mapExportImg() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null;
    if (!m) return;
    try {
      await ensureBaseImage(m);
      const W = m.imgW || 1600, H = m.imgH || 1200;
      const MAX = 8192;
      let sc = 1;
      if (W > MAX || H > MAX) sc = Math.min(MAX / W, MAX / H);
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(W * sc));
      cv.height = Math.max(1, Math.round(H * sc));
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#14161a'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.save();
      ctx.scale(sc, sc);
      drawMapLayers(ctx, m, sc);
      ctx.restore();
      const url = cv.toDataURL('image/png');
      const base = String(m.name || '地图').replace(/[\\/:*?"<>|]/g, '_');
      toast('正在导出…');
      window.api.saveImage(base + '.png', url).then(r => {
        if (r && r.ok) toast('已导出地图图片：' + (r.path || ''), 'ok');
        else if (r && r.canceled) toast('已取消导出');
        else toast('导出失败：' + ((r && r.error) || '未知错误'), 'err');
      });
    } catch (err) {
      toast('导出失败：' + String((err && err.message) || err), 'err');
    }
  }
  /* 适应视口的纯数学部分（便于回归测试：要求底图投影中心 === 画布中心） */
  function mapFitTransform(W, H, imgW, imgH) {
    const k = 0.9;
    return { k, tx: (W - imgW * k) / 2, ty: (H - imgH * k) / 2 };
  }
  function mapFit() {
    const cv = mapCanvas(); if (!cv) return;
    const W = cv.clientWidth, H = cv.clientHeight;
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    const t = mapFitTransform(W, H, m.imgW, m.imgH);
    _map.k = t.k; _map.tx = t.tx; _map.ty = t.ty;
    mapDraw();
    paintStatus(m.name);
  }
  function mapUpload(ev) {
    const f = ev.target.files && ev.target.files[0]; if (!f) return;
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m) return;
    const rd = new FileReader();
    rd.onload = () => {
      const img = new Image();
      img.onload = () => {
        m.img = rd.result; m.imgW = img.naturalWidth; m.imgH = img.naturalHeight; m.imgKind = 'uploaded';
        m.regions = m.regions || []; m.fog = m.fog || [];
        m._imgNative = img; m._imgLoaded = true;
        mapPersist(); mapFit();
        toast('已导入底图（' + img.naturalWidth + '×' + img.naturalHeight + '）', 'ok');
      };
      img.src = rd.result;
    };
    rd.readAsDataURL(f);
    ev.target.value = '';
  }

  /* ========== 地图 · AI 设计 ========== */
  function mapTemplate() {
    const m = mkMap('AI 设计地图');
    mapsData().unshift(m); mapPersist();
    KP.set('mapOpenId', m.id); KP.set('view', 'mapsboard');
    document.querySelectorAll('#sidebar .nav').forEach(n => n.classList.toggle('active', n.dataset.view === 'maps'));
    renderMapBoard(m);
    mapAi();
  }
  function mapAiText() { const ta = q('mapAiText'); return ta ? ta.value : ''; }
  function mapAi() {
    /* 打开时若既没草稿也没缓存，自动从“已导入团本/原始文本”取一段填充，
       让「⚡ 生成」按钮一打开就能用，不用手动再点「取用导入团本」。 */
    if (!S.mapAiTextCache) {
      const src = mapBestAiSource();
      if (src) KP.set('mapAiTextCache', src);
    }
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>AI 设计地图</h3>
      <div class="note" style="margin-bottom:6px">填写场景描述，或用下方按钮取用「侧栏聊天」或「已导入团本」作素材。AI 会解出网格、标记、区域与迷雾草案；确认后才应用到画板，可反复重新生成。</div>
      <textarea id="mapAiText" class="autoarea" rows="4" placeholder="例：地下墓穴三层，入口在东侧，正中有石棺，西侧有食尸鬼巢穴，北边密道通到Boss房间……">${esc((S.mapAiTextCache || ''))}</textarea>
      <div class="toolbar" style="margin-top:8px">
        <button id="mapAiGo" onclick="WB.mapAiRun()">⚡ 生成</button>
        <button class="ghost" onclick="WB.mapAiFillChat()" title="把侧栏最近对话整理为场景描述填入">取用侧栏聊天</button>
        <button class="ghost" onclick="WB.mapAiFillText()" title="取用已导入的团本/原始文本填入">取用导入团本</button>
        <span class="grow"></span>
        <button class="ghost" onclick="WB.closeModal()">取消</button>
      </div>
      <div id="mapAiOut" style="margin-top:10px"></div>`;
    mask.hidden = false;
    setTimeout(() => { const ta = q('mapAiText'); if (ta) autosize(ta); }, 40);
  }
  /* 地图 AI 的最佳文字素材：优先已导入的团本/原始文本，没有则回退侧栏聊天 */
  function mapBestAiSource() {
    const raw = S.importRaw ? (typeof S.importRaw === 'string' ? S.importRaw : (S.importRaw.raw || '')) : '';
    const src = String(raw || S.rawText || '').trim();
    if (src) return src.slice(-6000);
    return mapChatTranscript();
  }
  function mapAiFillText() {
    const cache = S.importRaw ? (typeof S.importRaw === 'string' ? S.importRaw : (S.importRaw.raw || '')) : '';
    const cache2 = cache || S.rawText || '';
    if (!cache2) { toast('暂无可取用的导入文本，请直接粘贴文字', 'err'); return; }
    const ta = q('mapAiText'); if (ta) { ta.value = String(cache2).slice(-6000); KP.set('mapAiTextCache', ta.value); }
    toast('已填入已导入的团本/原始文本', 'ok');
  }
  /* 把侧栏对话整理为场景文本（供地图 AI 取用）：优先当前 CH，否则回退到已持久化的 S.settings.chat */
  function mapChatTranscript(limit) {
    const src = CH.length ? CH : (Array.isArray(S.settings && S.settings.chat) ? S.settings.chat : []);
    if (!src.length) return '';
    const recent = src.slice(-(limit || 12));
    const lines = [];
    for (const m of recent) {
      const who = m && m.role === 'assistant' ? 'AI' : '主持人';
      const c = String((m && m.content) || '').replace(/\s+/g, ' ').trim();
      if (c) lines.push(who + '：' + c);
    }
    return lines.join('\n').slice(-12000);
  }
  function mapAiFillChat() {
    const t = mapChatTranscript();
    if (!t) { toast('侧栏暂无会话内容，请先在侧栏对话几句再取用', 'err'); return; }
    const ta = q('mapAiText'); if (ta) { ta.value = t; KP.set('mapAiTextCache', t); }
    toast('已填入侧栏最近对话（可在框内继续编辑）', 'ok');
  }
  async function mapAiRun() {
    const text = mapAiText();
    if (!text || !text.trim()) { toast('请先填写文字描述', 'err'); return; }
    KP.set('mapAiTextCache', text);
    const btn = q('mapAiGo'); if (btn) btn.disabled = true;
    const out = q('mapAiOut');
    try {
      const curM = S.mapOpenId ? mapFind(S.mapOpenId) : { imgW: 1280, imgH: 800 };
      const r = await window.api.aiGenBoard({ text, baseW: curM.imgW, baseH: curM.imgH });
      if (!r || !r.ok) { toast((r && r.error) || 'AI 生成失败', 'err'); return; }
      const b = r.board || {};
      KP.set('mapAiDraft', b);
      const m = curM;
      const summary = ['网格 ' + (b.grid && b.grid.size) + 'px', '标记 ' + (b.markers || []).length + ' 个', '区域 ' + (b.regions || []).length + ' 片', '迷雾 ' + (b.fog || []).length + ' 块'].join(' · ');
      out.innerHTML = `<div class="note">AI 建议：${esc(summary)}${b.note ? '<div class="hint" style="margin-top:2px">💡 ' + esc(b.note) + '</div>' : ''}</div>
        <div class="toolbar" style="margin-top:8px">
          <button onclick="WB.mapAiApply()">✓ 采纳此版</button>
          <button class="ghost" onclick="WB.mapAiRun()">↻ 重新生成</button>
        </div>
        <div class="map-ai-preview" id="mapAiPvWrap"></div>`;
      const cfg = { size: (b.grid && b.grid.size) || 48 };
      setTimeout(() => { paintMapPreview(cfg, b); }, 40);
    } catch (e) {
      toast('AI 设计失败：' + ((e && e.message) || e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  function paintMapPreview(cfg, b) {
    const wrap = q('mapAiPvWrap'); if (!wrap) return;
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : { imgW: 640, imgH: 400 };
    const W = 640, H = Math.max(200, Math.round(400 * (m.imgH / m.imgW)));
    wrap.innerHTML = `<canvas id="mapPv" width="${W}" height="${H}" style="width:100%;height:auto;display:block;"></canvas>`;
    const cv = q('mapPv'); if (!cv) return;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H);
    const s = Math.min(W / m.imgW, H / m.imgH);
    const ox = (W - m.imgW * s) / 2, oy = (H - m.imgH * s) / 2;
    drawMapPreviewCtx(ctx, b, m, s, ox, oy);
  }
  function drawMapPreviewCtx(ctx, b, m, s, ox, oy) {
    ctx.save(); ctx.translate(ox, oy); ctx.scale(s, s);
    // 底图
    if (m.img && m._imgNative) { try { ctx.drawImage(m._imgNative, 0, 0, m.imgW, m.imgH); } catch (_) {} ctx.fillStyle = 'rgba(17,17,17,0.35)'; ctx.fillRect(0, 0, m.imgW, m.imgH); }
    // 网格
    ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.lineWidth = 1;
    const size = (b.grid && b.grid.size) || 48;
    for (let x = 0; x <= m.imgW; x += size) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, m.imgH); ctx.stroke(); }
    for (let y = 0; y <= m.imgH; y += size) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(m.imgW, y); ctx.stroke(); }
    // 区域
    for (const reg of (b.regions || [])) {
      const pts = (reg.points || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
      ctx.beginPath();
      pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.closePath(); ctx.fillStyle = 'rgba(194,162,93,0.22)'; ctx.fill(); ctx.strokeStyle = 'rgba(194,162,93,0.85)'; ctx.stroke();
      if (reg.label) { ctx.fillStyle = 'rgba(194,162,93,0.95)'; ctx.font = '12px sans-serif'; ctx.fillText(reg.label, pts[0][0] + 4, pts[0][1] - 4); }
    }
    // 标记
    for (const mk of (b.markers || [])) {
      const t = mapTypeInfo(mk.type);
      ctx.beginPath(); ctx.arc(mk.x * m.imgW, mk.y * m.imgH, 10, 0, Math.PI * 2);
      ctx.fillStyle = t[2]; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(t[1].charAt(0), mk.x * m.imgW, mk.y * m.imgH + 4);
      ctx.textAlign = 'left';
    }
    // 迷雾
    ctx.fillStyle = 'rgba(10,10,20,0.6)';
    for (const f of (b.fog || [])) {
      const pts = (f.path || []).map(p => [p[0] * m.imgW, p[1] * m.imgH]);
      ctx.beginPath();
      pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
  function mapAiApply() {
    const m = S.mapOpenId ? mapFind(S.mapOpenId) : null; if (!m || !S.mapAiDraft) return;
    aiLandBefore('AI 采纳地图要素'); // C2：提交前快照
    const b = S.mapAiDraft;
    m.grid = { on: true, size: (b.grid && b.grid.size) || m.grid.size };
    m.markers = (b.markers || []).map(k => ({
      id: 'mk-' + uid(), type: k.type, label: k.label, x: Math.round(k.x * m.imgW), y: Math.round(k.y * m.imgH)
    }));
    m.regions = (b.regions || []).map(r => ({ label: r.label, points: (r.points || []).map(p => [mClamp1(p[0]), mClamp1(p[1])]) }));
    m.fog = (b.fog || []).map(f => ({ path: (f.path || []).map(p => [mClamp1(p[0]), mClamp1(p[1])]) }));
    if (b.note) m.note = b.note;
    closeModal();
    mapPersist(); mapDraw();
    aiLandCommit(); // C2：地图采纳完成，登记落地记录
    toast('已采纳 AI 地图要素', 'ok');
  }
    return {
      renderMaps, mapsListHtml, renderMapBoard, mapCanvas, mapDraw, mapCtx,
      mapOpen, mapNew, mapDel, mapBack, mapMode, mapToggleGrid, mapGridSize,
      mapFinishRegion, mapUpload, mapTemplate, mapEditMarker, mapSaveMarker, mapDelMarker,
      mapFit, mapExportImg, mapDeleteSel, mapRenameRegion, mapSaveRegionName,
      mapAi, mapAiFillText, mapAiFillChat, mapAiRun, mapAiApply
    };
  };
})();
