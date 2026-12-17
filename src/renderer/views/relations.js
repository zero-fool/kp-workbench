'use strict';
/* 关系网（自 app.js 抽出 · P5-8）
 * 可拖动节点 + 带标签连线 + 邻接高亮 + 框选/多选 + 一键整理（连通分量分包 + 交叉最少化）
 * + 从资料导入 / AI 补全。数据结构与持久化口径不变：
 *   S.data.relations = { nodes:[{id,label,kind,x,y}], edges:[{id,from,to,label}] }
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - S 是只读视图：关系网只改 S.data.relations 里的嵌套对象，顶层字段不写。
 *  - AI 落地快照（aiLandBefore/aiLandCommit）、弹窗与 toast 由 app.js 注入。
 *  - 全部 SVG/Canvas 帧与指针事件都在本模块内，app.js 只留薄代理桩。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.relations = function (KP) {
    const {
      q, esc, escJs, contentInner, S, KINDS, persist, pushAudit, toast, uid, appConfirm, appPrompt,
      closeModal, aiLandBefore, aiLandCommit, clipHeadTail
    } = KP;

  /* ============================================================
   * 关系网（Relations）—— 可拖动节点 + 带标签连线 + AI 协同
   * 数据结构：S.data.relations = { nodes:[{id,label,kind,x,y}], edges:[{id,from,to,label}] }
   * 交互：拖动节点 / 滚轮缩放 / 空白拖拽平移 / 双击改名 / 点击选中（右侧面板）/
   *       「⇄ 添加连线」连两节点、「↧ 从资料导入」由实体派生、「⚡ AI 补全」让 AI 推断关系。
   * ============================================================ */
  const REL_COLORS = { pcs: '#e05d5d', npcs: '#e0803d', regions: '#3fa37f', logs: '#5d7fd6', mobs: '#a05dc2', rules: '#7fa35d', lore: '#c2a25d', base: '#8a93a6' };
  const REL_KINDS = [['', '普通节点'], ['pcs', '人物卡'], ['npcs', 'NPC'], ['regions', '地区'], ['mobs', '怪物'], ['lore', '背景'], ['rules', '规则'], ['logs', '日志']];
  const REL_ETYPES = [['', '默认'], ['ally', '友好'], ['enemy', '敌对'], ['sub', '隶属'], ['un', '未知']];
  const REL_ECOLOR = { ally: '#3fa37f', enemy: '#e05d5d', sub: '#5d7fd6', un: '#9aa3b5', def: '#8a93a6' };
  function relEdgeColor(t) { return REL_ECOLOR[t] || REL_ECOLOR.def; }
  const _rel = { tx: 80, ty: 60, k: 1, W: 900, H: 600, sel: null, multi: null, box: null, drag: null, pan: null, edgeMode: false, pendingFrom: null, svg: null, _escInstalled: false, _resizeInstalled: false, undo: [], filter: '', _raf: 0, _rafKind: null, _domEls: null, _edgeIdx: null, _vpRect: null, focusIds: null, hoverId: null, _settleRaf: 0 };
  /* P1-10 网格分桶：节点按世界坐标归入 REL_CELL 大小的格子，框选/命中只查相交格子，避免数百节点时线性扫全表 */
  const REL_CELL = 160;
  let _relBuckets = null;
  function relBuildBuckets(r) {
    const m = new Map();
    for (const n of r.nodes) {
      if (typeof n.x !== 'number' || typeof n.y !== 'number') continue;
      const k = Math.floor(n.x / REL_CELL) + ',' + Math.floor(n.y / REL_CELL);
      const arr = m.get(k); if (arr) arr.push(n); else m.set(k, [n]);
    }
    return m;
  }
  function relQueryBuckets(x0, y0, x1, y1) {
    if (!_relBuckets) _relBuckets = relBuildBuckets(relData());
    const out = [];
    for (let cx = Math.floor(x0 / REL_CELL); cx <= Math.floor(x1 / REL_CELL); cx++) {
      for (let cy = Math.floor(y0 / REL_CELL); cy <= Math.floor(y1 / REL_CELL); cy++) {
        const arr = _relBuckets.get(cx + ',' + cy);
        if (arr) { for (const n of arr) out.push(n); }
      }
    }
    return out;
  }
  function relBuildEdgeIdx(r) {
    const m = new Map();
    for (const e of r.edges) {
      if (!relGetNode(r, e.from) || !relGetNode(r, e.to)) continue;
      const a = m.get(e.from), b = m.get(e.to);
      if (a) a.push(e); else m.set(e.from, [e]);
      if (b) b.push(e); else m.set(e.to, [e]);
    }
    return m;
  }
  /* 关系网邻居聚焦：鼠标悬停或拖动某个节点时，把「该节点 + 与它直接相连的节点和连线」提亮、
   * 其余淡出，一眼看清谁和谁有关系。聚焦集合在这里统一计算，供整帧绘制（relPaint 直接写 class）
   * 与免重绘的即时切换（relApplyFocus 改已有 DOM）共用。 */
  function relFocusSets() {
    const ids = _rel.focusIds;
    if (!ids || !ids.length) return { N: null, E: null };
    const r = relData();
    if (!_rel._edgeIdx) _rel._edgeIdx = relBuildEdgeIdx(r);
    const N = new Set(), E = new Set();
    for (const raw of ids) {
      const id = String(raw);
      N.add(id);
      const es = _rel._edgeIdx.get(id);
      if (!es) continue;
      for (const e of es) { E.add(String(e.id)); N.add(String(e.from)); N.add(String(e.to)); }
    }
    return { N, E };
  }
  /* 已有的节点/连线 DOM 引用缓存：悬停高亮与拖拽都直接改属性/class，不重建 SVG。
   * relPaint 整帧重建后缓存作废，这里按需惰性重建。 */
  function relDomEls() {
    const svg = _rel.svg; if (!svg) return null;
    if (_rel._domEls) return _rel._domEls;
    const els = { g: new Map(), line: new Map(), elabel: new Map() };
    const gs = svg.querySelectorAll('g.rel-node');
    for (let i = 0; i < gs.length; i++) els.g.set(gs[i].getAttribute('data-nid'), gs[i]);
    const ls = svg.querySelectorAll('line.rel-edge');
    for (let i = 0; i < ls.length; i++) els.line.set(ls[i].getAttribute('data-eid'), ls[i]);
    const lbs = svg.querySelectorAll('text.rel-elabel');
    for (let i = 0; i < lbs.length; i++) els.elabel.set(lbs[i].getAttribute('data-eid'), lbs[i]);
    _rel._domEls = els;
    return els;
  }
  /* 免重绘地把聚焦高亮刷到现有 DOM 上（悬停切换用；整帧绘制走 relPaint 内联 class，不经过这里） */
  function relApplyFocus() {
    const els = relDomEls(); if (!els) return;
    const { N, E } = relFocusSets();
    els.g.forEach((el, id) => {
      const on = !N || N.has(id);
      el.classList.toggle('hl', !!N && on);
      el.classList.toggle('dim', !!N && !on);
    });
    els.line.forEach((el, id) => {
      const on = !E || E.has(id);
      el.classList.toggle('hl', !!E && on);
      el.classList.toggle('dim', !!E && !on);
    });
    els.elabel.forEach((el, id) => { el.classList.toggle('dim', !!E && !E.has(id)); });
  }
  /* 设置 / 清除聚焦节点。ids 为空即清除高亮，恢复整图常态显示。 */
  function relSetFocus(ids) {
    const list = (ids && ids.length) ? ids.map(String) : null;
    const cur = _rel.focusIds;
    const same = (!list && !cur) || (list && cur && list.length === cur.length && list.every((v, i) => cur[i] === v));
    if (same) return;
    _rel.focusIds = list;
    relApplyFocus();
  }
  /* 悬停命中：鼠标压在节点上则聚焦该节点及其邻居；压在连线上则聚焦该连线两端；空白处清除 */
  function relHover(ev) {
    const t = ev.target, attr = (t && t.getAttribute) ? t.getAttribute.bind(t) : null;
    const nid = attr ? attr('data-nid') : null;
    if (nid) { _rel.hoverId = nid; relSetFocus([nid]); return; }
    const eid = attr ? attr('data-eid') : null;
    if (eid) {
      const e = relData().edges.find(x => String(x.id) === String(eid));
      if (e) { _rel.hoverId = null; relSetFocus([e.from, e.to]); return; }
    }
    _rel.hoverId = null; relSetFocus(null);
  }
  /* P2-13 视口虚拟化：仅渲染落在当前视口（含缓冲 margin）内的节点与两端都在视口内的连线。
   * 屏幕 = 世界 * k + t ⇒ 世界 = (屏幕 - t) / k。vpRect 记录上次整帧渲染覆盖的世界范围，
   * 平移/缩放（relPaintView）后若新视口越出该范围，说明有新节点进入，需要整帧重绘一次。 */
  const REL_VP_MARGIN = 400;   // 视口外缓冲：提前渲染，避免平移时边缘空白闪烁
  function relViewportRect() {
    const x0 = (0 - _rel.tx) / _rel.k - REL_VP_MARGIN;
    const y0 = (0 - _rel.ty) / _rel.k - REL_VP_MARGIN;
    const x1 = (_rel.W - _rel.tx) / _rel.k + REL_VP_MARGIN;
    const y1 = (_rel.H - _rel.ty) / _rel.k + REL_VP_MARGIN;
    return { x0, y0, x1, y1 };
  }
  /* 返回世界坐标矩形内的节点 id 集合：先经分桶粗筛，再按坐标精过滤（不含 vpRect 记录，纯几何过滤） */
  function relVpNodeIds(x0, y0, x1, y1) {
    const cand = relQueryBuckets(x0, y0, x1, y1);
    const ids = new Set();
    for (const n of cand) {
      if (typeof n.x === 'number' && typeof n.y === 'number' &&
          n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1) ids.add(n.id);
    }
    return ids;
  }

  /* P1-10 画布绘制节流：drag/pan/zoom 等连续手势同一帧只重绘一次，且按需选用最轻的重绘路径
     view = 仅更新视口 transform（平移/缩放） · drag = 仅更新被拖节点与关联连线 · full = 整帧重建 */
  function relSchedulePaint(kind) {
    const rank = { view: 0, drag: 1, full: 2 };
    if (_rel._raf) {
      if ((rank[_rel._rafKind] || 0) < rank[kind]) _rel._rafKind = kind;
      return;
    }
    _rel._rafKind = kind;
    _rel._raf = requestAnimationFrame(() => {
      _rel._raf = 0;
      const k = _rel._rafKind; _rel._rafKind = null;
      if (k === 'view') relPaintView();
      else if (k === 'drag') relPaintDraggedOnly();
      else relPaint();
    });
  }
  /* 平移 / 缩放：整棵 SVG 只有 <g.rel-vp> 的 transform 变化，原地改属性即可，不重建 DOM。
   * P2-13：若新视口越出上次渲染覆盖范围（relViewportRect 相对 vpRect），需整帧重绘补上进入视口的新节点。 */
  function relPaintView() {
    const svg = _rel.svg; if (!svg) return;
    const vp = svg.querySelector('g.rel-vp');
    if (vp) vp.setAttribute('transform', 'translate(' + _rel.tx.toFixed(1) + ',' + _rel.ty.toFixed(1) + ') scale(' + _rel.k.toFixed(4) + ')');
    else relPaint();
    const v = relViewportRect();
    const p = _rel._vpRect;
    if (!p || v.x0 < p.x0 || v.y0 < p.y0 || v.x1 > p.x1 || v.y1 > p.y1) relPaint();
  }
  /* ---------- 力导向「拉扯」：拖动节点时带动关联节点 ----------
   * 手感目标：像抓住橡皮筋——拖动某人，与它相连的人被弹簧力带着一起走、连线绷紧；
   *          松开后弹簧把连线拉回自然长度，邻居轻微回弹并收敛。
   * 做法（位置式松弛，全程无随机数，稳定可复现）：
   *  1) 拖动开始时取受影响子图 = 被拖节点(fixed) + 一跳邻居(n1) + 二跳邻居(n2)，
   *     并把子图内每条连线「当前长度」记为自然长度——不动的时候弹簧力为 0，布局不会被无端改动；
   *  2) 拖动每一帧：被拖节点直接跟随指针；n1 按弹簧力向自然长度靠拢（朝向被拖节点的牵引权重更高，
   *     所以跟得紧、像橡皮筋），n2 再被 n1 带动形成余波；单帧位移设上限，避免抖飞；
   *  3) 松开后：同样的松弛跑十来帧、力度逐帧衰减，让连线收回自然长度，然后落盘并整帧重绘。 */
  const REL_REST_DEF = 150, REL_RUBBER_N1 = 0.34, REL_RUBBER_N2 = 0.12, REL_RUBBER_CAP = 70;
  /* U9-4：关系线期望长度（60~400，用户滑杆可调），持久化在关系网数据里；
   * 「一键整理」的松弛目标、弹簧兜底长度都读它，调整后全图连线朝该长度收敛。 */
  function relLineLen() {
    const v = Number((S.data.relations || {}).lineLen);
    return (Number.isFinite(v) && v >= 60 && v <= 400) ? Math.round(v) : REL_REST_DEF;
  }
  /* 构建受影响子图与每条连线的自然长度（=拖动前的当前长度，保证初始零位移） */
  function relBuildRubber(fixedIds) {
    const r = relData();
    if (!_rel._edgeIdx) _rel._edgeIdx = relBuildEdgeIdx(r);
    const fixed = new Set(fixedIds.map(String));
    const n1 = new Set(), n2 = new Set();
    for (const id of fixed) {
      const es = _rel._edgeIdx.get(id); if (!es) continue;
      for (const e of es) {
        const a = String(e.from), b = String(e.to), other = a === id ? b : a;
        if (!fixed.has(other)) n1.add(other);
      }
    }
    for (const id of n1) {
      const es = _rel._edgeIdx.get(id); if (!es) continue;
      for (const e of es) {
        const a = String(e.from), b = String(e.to), other = a === id ? b : a;
        if (!fixed.has(other) && !n1.has(other)) n2.add(other);
      }
    }
    const byId = {}; for (const n of r.nodes) byId[String(n.id)] = n;
    const moveAll = new Set([...fixed, ...n1, ...n2]);
    const rests = new Map();
    for (const e of r.edges) {
      const a = String(e.from), b = String(e.to);
      if (!moveAll.has(a) && !moveAll.has(b)) continue;
      const na = byId[a], nb = byId[b];
      if (!na || !nb || typeof na.x !== 'number' || typeof nb.x !== 'number') continue;
      rests.set(String(e.id), Math.max(1, Math.hypot(nb.x - na.x, nb.y - na.y)));
    }
    return { fixed, n1: Array.from(n1), n2: Array.from(n2), rests, syncIds: Array.from(moveAll) };
  }
  /* 一次弹簧松弛：按连线自然长度把 moveIds 里的节点向平衡位置挪动（strength 为本次力度） */
  function relRubberStep(rubber, moveIds, strength) {
    if (!moveIds.length || strength <= 0) return;
    const r = relData();
    if (!_rel._edgeIdx) _rel._edgeIdx = relBuildEdgeIdx(r);
    const byId = {}; for (const n of r.nodes) byId[String(n.id)] = n;
    const disp = new Map();
    for (const raw of moveIds) {
      const id = String(raw);
      const n = byId[id]; if (!n || typeof n.x !== 'number' || typeof n.y !== 'number') continue;
      const es = _rel._edgeIdx.get(id); if (!es) continue;
      let fx = 0, fy = 0, w = 0;
      for (const e of es) {
        const a = String(e.from), b = String(e.to), oid = a === id ? b : a;
        const o = byId[oid]; if (!o || typeof o.x !== 'number' || typeof o.y !== 'number') continue;
        const eid = String(e.id);
        const rest = rubber.rests.has(eid) ? rubber.rests.get(eid) : relLineLen();   // U9-4：兜底长度用滑杆值
        const dx = o.x - n.x, dy = o.y - n.y, d = Math.hypot(dx, dy) || 1;
        const f = d - rest;                        // >0 被拉长了要拉近；<0 太挤了要推开
        const wt = rubber.fixed.has(oid) ? 2 : 1;  // 朝向被拖节点的牵引更强 → 邻居跟得紧，像橡皮筋
        fx += dx / d * f * wt; fy += dy / d * f * wt; w += wt;
      }
      if (!w) continue;
      fx /= w; fy /= w;
      const m = Math.hypot(fx, fy);
      if (m > REL_RUBBER_CAP) { fx = fx / m * REL_RUBBER_CAP; fy = fy / m * REL_RUBBER_CAP; }
      disp.set(id, { dx: fx * strength, dy: fy * strength });
    }
    for (const [id, d] of disp) { byId[id].x += d.dx; byId[id].y += d.dy; }
  }
  /* 把指定节点的坐标（及其关联连线/标签）同步进现有 DOM——拖动与回弹都走这里，避免整帧重建 SVG */
  function relSyncGeometry(idList) {
    const svg = _rel.svg; if (!svg) return;
    const els = relDomEls(); if (!els) return;
    const r = relData();
    if (!_rel._edgeIdx) _rel._edgeIdx = relBuildEdgeIdx(r);
    const byId = {}; for (const n of r.nodes) byId[String(n.id)] = n;
    const R = 20;
    const movedEdges = new Set();
    for (const raw of idList) {
      const id = String(raw);
      const n = byId[id]; if (!n || typeof n.x !== 'number' || typeof n.y !== 'number') continue;
      const g = els.g.get(id);
      if (g) {
        const cx = n.x.toFixed(1), cy = n.y.toFixed(1);
        const body = g.querySelector('circle.rel-n-body'); if (body) { body.setAttribute('cx', cx); body.setAttribute('cy', cy); }
        const hitc = g.querySelector('circle.rel-n-hit'); if (hitc) { hitc.setAttribute('cx', cx); hitc.setAttribute('cy', cy); }
        const lab = g.querySelector('text.rel-nlabel'); if (lab) { lab.setAttribute('x', cx); lab.setAttribute('y', (n.y + R + 16).toFixed(1)); }
        const kind = g.querySelector('text.rel-nkind'); if (kind) { kind.setAttribute('x', cx); kind.setAttribute('y', (n.y - R - 6).toFixed(1)); }
      }
      const es = _rel._edgeIdx.get(id); if (es) for (const e of es) movedEdges.add(e);
    }
    for (const e of movedEdges) {
      const a = byId[String(e.from)], b = byId[String(e.to)]; if (!a || !b) continue;
      const line = els.line.get(String(e.id)); if (!line) continue;
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      let x2 = b.x, y2 = b.y, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 12;
      if (len > 1) {
        const ux = dx / len, uy = dy / len;
        x2 = b.x - ux * (R + 3); y2 = b.y - uy * (R + 3);
        mx = (a.x + x2) / 2; my = (a.y + y2) / 2 - 12;
      }
      line.setAttribute('x1', a.x.toFixed(1)); line.setAttribute('y1', a.y.toFixed(1));
      line.setAttribute('x2', x2.toFixed(1)); line.setAttribute('y2', y2.toFixed(1));
      const lb = els.elabel.get(String(e.id));
      if (lb) { lb.setAttribute('x', mx.toFixed(1)); lb.setAttribute('y', my.toFixed(1)); }
    }
  }
  /* 拖拽帧：先跑一次弹簧松弛带动邻居，再把所有受影响节点/连线同步进 DOM（不整帧重建 SVG） */
  function relPaintDraggedOnly() {
    const d = _rel.drag; if (!_rel.svg || !d) return;
    if (d.rubber) {
      relRubberStep(d.rubber, d.rubber.n1, REL_RUBBER_N1);
      relRubberStep(d.rubber, d.rubber.n2, REL_RUBBER_N2);
    }
    relSyncGeometry(d.syncIds || (d.multi || [d.primary]));
  }
  /* U9-3：把受影响子图内每条连线的自然长度重锚为「当前实际长度」。
   * 拖动松手时调用——用户拉长/缩短后的布局立即成为新的自然长度，
   * 回弹收敛时弹簧力为 0，布局定格在松手瞬间，不再弹回拖动前的长度。 */
  function relReanchorRests(rubber) {
    const r = relData();
    const byId = {}; for (const n of r.nodes) byId[String(n.id)] = n;
    for (const e of r.edges) {
      const eid = String(e.id);
      if (!rubber.rests.has(eid)) continue;
      const a = byId[String(e.from)], b = byId[String(e.to)];
      if (!a || !b || typeof a.x !== 'number' || typeof b.x !== 'number') continue;
      rubber.rests.set(eid, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)));
    }
  }
  /* U9-4：全图弹簧子图——所有节点可动、所有连线自然长度统一为 len，供滑杆即时收敛用 */
  function relRubberAll(len) {
    const r = relData();
    const rests = new Map();
    for (const e of r.edges) rests.set(String(e.id), Math.max(1, len));
    const ids = r.nodes.map(n => String(n.id));
    return { fixed: new Set(), n1: ids, n2: [], rests, syncIds: ids };
  }
  /* 松开后的回弹收敛：连线收回自然长度，力度逐帧衰减，跑完后落盘并整帧重绘一次。
   * U9-4：frames 可调——滑杆调线长用更多帧（大范围调整收敛更充分），拖动回弹维持默认。 */
  function relSettleRubber(rubber, frames) {
    if (_rel._settleRaf) { cancelAnimationFrame(_rel._settleRaf); _rel._settleRaf = 0; }
    const svg = _rel.svg;
    let f = 1;
    const decay = 1 / Math.max(4, Math.min(48, Math.round(frames) || 9));
    const step = () => {
      _rel._settleRaf = 0;
      if (_rel.svg !== svg || f <= 0) { relPersist(); relPaint(); return; }
      relRubberStep(rubber, rubber.n1, REL_RUBBER_N1 * f);
      relRubberStep(rubber, rubber.n2, REL_RUBBER_N2 * f);
      relSyncGeometry(rubber.syncIds);
      f -= decay;
      _rel._settleRaf = requestAnimationFrame(step);
    };
    step();
  }
  let _relFocus = null;   // U2-3：由卡片「⇄ 关系网」带入的待定位节点（进入关系网视图后消费一次）

  function relData() {
    if (!S.data.relations) S.data.relations = { nodes: [], edges: [] };
    const r = S.data.relations;
    if (!Array.isArray(r.nodes)) r.nodes = [];
    if (!Array.isArray(r.edges)) r.edges = [];
    return r;
  }
  function relPersist(msg) { pushAudit('关系网', 'edit', '关系网'); persist(); if (msg) toast(msg, 'ok'); }
  function relGetNode(r, id) { return r.nodes.find(n => n.id === id); }
  /* U2-3：把关系网定位到指定名称的节点（优先同名同类型，其次同名），居中并选中 */
  function relFocusNode(name, kind) {
    const r = relData();
    if (!name) return false;
    const n = r.nodes.find(x => (x.label || '') === name && (!kind || !x.kind || x.kind === kind))
      || r.nodes.find(x => (x.label || '') === name);
    if (!n) {
      toast('关系网里还没有「' + name + '」节点：可点「＋ 新增节点」或「从资料导入」后再来定位', 'warn');
      return false;
    }
    _rel.sel = n.id; _rel.multi = null;
    if (typeof n.x === 'number' && typeof n.y === 'number') {
      _rel.tx = _rel.W / 2 - n.x * _rel.k;
      _rel.ty = _rel.H / 2 - n.y * _rel.k;
    }
    relPaint();
    toast('已定位到关系网节点「' + name + '」', 'ok');
    return true;
  }
  function relKindLabel(v) { const f = REL_KINDS.find(k => k[0] === v); return f ? f[1] : ''; }
  /* 关系网撤销：在“一键整理/删除节点/删除连线/清空”等破坏性操作前，把当前布点存档，可一键还原 */
  function relPushUndo() {
    const r = relData();
    _rel.undo.push({ nodes: JSON.parse(JSON.stringify(r.nodes)), edges: JSON.parse(JSON.stringify(r.edges)) });
    if (_rel.undo.length > 25) _rel.undo.shift();
  }
  function relUndo() {
    const snap = _rel.undo.pop();
    if (!snap) { toast('没有可撤销的操作', ''); return; }
    const r = relData();
    r.nodes = snap.nodes; r.edges = snap.edges;
    _rel.sel = null; _rel.multi = null; _rel.box = null; relPersist('已撤销上一步'); relPaint();
  }

  function relAutoSize() {
    const wrap = q('relWrap'); if (!wrap) return;
    _rel.W = Math.max(320, wrap.clientWidth);
    _rel.H = Math.max(360, wrap.clientHeight);
  }
  function relSeedLayout(repaint) {
    const r = relData(); relAutoSize();
    const cx = _rel.W / 2, cy = _rel.H / 2, R = Math.min(_rel.W, _rel.H) / 2 - 70;
    const fresh = r.nodes.filter(n => typeof n.x !== 'number' || typeof n.y !== 'number');
    const placed = r.nodes.filter(n => typeof n.x === 'number' && typeof n.y === 'number');
    fresh.forEach((n, i) => {
      /* 确定式补种（不用随机数）：同一份数据每次得到相同的初始摆位，配合一键整理才不会「越点越乱」 */
      const a = (i / Math.max(fresh.length, 1)) * 2 * Math.PI + (placed.length * 0.53);
      const rr = Math.max(60, R) * (0.72 + (i % 3) * 0.13);
      n.x = cx + Math.cos(a) * rr; n.y = cy + Math.sin(a) * rr;
    });
    if (repaint) relPaint();
  }

  function renderRelations() {
    const r = relData();
    contentInner(`<div class="page-title"><h2>关系网</h2><span class="hint" id="relStats">共 ${r.nodes.length} 节点 · ${r.edges.length} 连线</span></div>
      <div class="toolbar">
        <button onclick="WB.relAddNode()">＋ 新增节点</button>
        <button class="ghost" onclick="WB.relAddEdge()">⇄ 添加连线</button>
        <button class="ghost" onclick="WB.relImportEnts()">↧ 从资料导入</button>
        <button class="ghost" onclick="WB.relAiSuggest()">⚡ AI 补全关系</button>
        <button class="ghost" onclick="WB.consistencyOpen()" title="检查重名 / 悬空连线等结构问题">🛡 一致性</button>
        <button onclick="WB.relLayout()">⟳ 一键整理</button>
        <span class="rel-linelen" title="关系线期望长度：拖动后全图连线即时收敛到该长度，「一键整理」也按此长度排布">
          <span class="hint">线长</span><input type="range" id="relLineLen" min="60" max="400" step="10" value="${relLineLen()}" oninput="WB.relSetLineLen(this.value)"><span class="hint" id="relLineLenNum">${relLineLen()}</span>
        </span>
        <button class="ghost" onclick="WB.relUndo()" id="relUndoBtn" title="撤销最近一次整理/删除/清空">↩ 撤销</button>
        <button class="ghost" onclick="WB.relToggleList()" id="relListBtn" title="以文本列表形式浏览全部关系内容，避免画布连成一片看不清">☰ 关系清单</button>
        <span class="rel-search"><span class="gf">⌕</span><input id="relFilter" placeholder="筛选节点…" value="${esc(_rel.filter || '')}" oninput="WB.relFilter(this.value)"></span>
        <button class="ghost" onclick="WB.relZoomIn()" title="放大">＋</button>
        <button class="ghost" onclick="WB.relZoomOut()" title="缩小">−</button>
        <button class="ghost" onclick="WB.relFit()" title="适应画布，一屏看全">⌂</button>
        <button class="ghost" onclick="WB.relCenter()" title="居中视图">◎</button>
        <span class="grow"></span>
        <span class="hint">拖动节点 · 空白拖拽框选 · Shift/中键 拖拽平移 · 滚轮缩放</span>
      </div>
      <div class="rel-wrap" id="relWrap">
        <svg id="relSvg" class="rel-svg"></svg>
        <div class="rel-side" id="relSide" hidden></div>
      </div>
      <div class="rel-legend" id="relLegend"></div>`);
    _rel.sel = null; _rel.multi = null; _rel.box = null; _rel.drag = null; _rel.pan = null; _rel.edgeMode = false; _rel.pendingFrom = null; _rel.listMode = false;
    _rel.focusIds = null; _rel.hoverId = null;
    if (_rel._settleRaf) { cancelAnimationFrame(_rel._settleRaf); _rel._settleRaf = 0; }
    const lb = q('relListBtn'); if (lb) lb.textContent = '☰ 关系清单';
    const sv2 = q('relSide'); if (sv2) { sv2.hidden = true; sv2.innerHTML = ''; }
    /* 缺坐标（含只有 x 没有 y 的脏数据）即补种，避免 relPaint 里 toFixed 抛错 */
    if (r.nodes.length && r.nodes.some(n => typeof n.x !== 'number' || typeof n.y !== 'number')) relSeedLayout(false);
    relAutoSize();
    /* 必须先绑定新 svg 再绘制：contentInner 已卸载旧 svg，_rel.svg 仍指向旧节点会让画布空白 */
    const svg = q('relSvg'); _rel.svg = svg;
    relPaint();
    /* U2-3：若由卡片「⇄ 关系网」带入待定位节点，进入后消费一次（居中并选中） */
    if (_relFocus) { const f = _relFocus; _relFocus = null; relFocusNode(f.name, f.kind); }
    svg.addEventListener('pointerdown', relPointerDown);
    svg.addEventListener('pointermove', relPointerMove);
    svg.addEventListener('pointerup', relPointerUp);
    svg.addEventListener('pointercancel', relPointerUp);
    /* 悬停邻居高亮：鼠标压在节点/连线上时提亮其关联对象，移出画布即恢复 */
    svg.addEventListener('pointerleave', () => { _rel.hoverId = null; relSetFocus(null); });
    svg.addEventListener('wheel', relWheel, { passive: false });
    svg.addEventListener('dblclick', relDblClick);
    relPaintLegend();
    if (!_rel._escInstalled) {
      _rel._escInstalled = true;
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (_rel.edgeMode) { _rel.edgeMode = false; _rel.pendingFrom = null; relPaint(); }
        else if (_rel.multi || _rel.box) { _rel.multi = null; _rel.box = null; _rel.sel = null; relPaint(); }
      });
    }
    if (!_rel._resizeInstalled) {
      _rel._resizeInstalled = true;
      window.addEventListener('resize', () => { if (S.view === 'relations' && _rel.svg) { relAutoSize(); relPaint(); } });
    }
  }

  function relPaint() {
    const svg = _rel.svg || q('relSvg'); if (!svg) return;
    const r = relData();
    const W = Math.max(320, svg.clientWidth || _rel.W), H = Math.max(360, svg.clientHeight || _rel.H);
    _rel.W = W; _rel.H = H;
    const byId = {}; for (const n of r.nodes) byId[n.id] = n;
    const kw = (_rel.filter || '').toLowerCase().trim();
    const hit = (n) => !kw || String(n.label || '').toLowerCase().includes(kw) || String(n.kind || '').toLowerCase().includes(kw) || String(n.desc || '').toLowerCase().includes(kw);
    const R = 20;
    /* 筛选命中统计（全量数据，与渲染子集无关） */
    let visE = 0, visN = 0;
    if (kw) {
      for (const e of r.edges) { const a = byId[e.from], b = byId[e.to]; if (a && b && hit(a) && hit(b)) visE++; }
      for (const n of r.nodes) if (hit(n)) visN++;
    }
    /* P2-13 视口虚拟化：默认只把「当前视口（含 REL_VP_MARGIN 缓冲）」内的节点与
     * 两端都在视口内的连线渲染进 SVG，上千节点时 DOM 只驻留可见子集。
     * 筛选中（kw）保持全量渲染：用户按关键词定位时希望看到所有命中节点（含淡出未命中），
     * 此时不虚拟化以免过滤目标落在视口外而「看不见」。 */
    const v = relViewportRect();
    const visIds = kw ? null : relVpNodeIds(v.x0, v.y0, v.x1, v.y1);
    /* 聚焦高亮（悬停/拖动节点时提亮其关联节点与连线）：整帧绘制时直接把 class 写进 HTML，
       省掉一次全图 DOM 扫描；悬停过程中不重绘，改由 relApplyFocus 就地切换 class。 */
    const fx = relFocusSets();
    let eHtml = '', nHtml = '';
    /* 方向箭头 marker：每种连线颜色一个箭头定义，markerUnits=strokeWidth 使箭头随描边/缩放同步缩放 */
    const defs = `<defs>${Object.entries(REL_ECOLOR).map(([key, col]) => `<marker id="relArw${key}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 10 5 L 0 10 z" fill="${col}"/></marker>`).join('')}</defs>`;
    for (const e of r.edges) {
      const a = byId[e.from], b = byId[e.to]; if (!a || !b) continue;
      if (visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;   /* P2-13 视口外连线不渲染 */
      const show = !kw || (hit(a) && hit(b));
      const sel = _rel.sel === e.id;
      const ecol = relEdgeColor(e.type);
      /* 箭头：连线缩短到目标节点边缘，末端加 marker 指示「from ➔ to」方向 */
      const ekey = Object.prototype.hasOwnProperty.call(REL_ECOLOR, e.type) ? e.type : 'def';
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      let x2 = b.x, y2 = b.y, mkEnd = ` marker-end="url(#relArw${ekey})"`, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 12;
      if (len > 1) {
        const ux = dx / len, uy = dy / len;
        x2 = b.x - ux * (R + 3); y2 = b.y - uy * (R + 3);
        mx = (a.x + x2) / 2; my = (a.y + y2) / 2 - 12;
        if (len < 30) mkEnd = '';   /* 两点过近：箭头会被节点完全盖住，省略 */
      }
      const fxc = fx.E ? (fx.E.has(String(e.id)) ? ' hl' : ' dim') : '';
      eHtml += `<line class="rel-edge${sel ? ' sel' : ''}${show ? '' : ' off'}${fxc}" data-eid="${esc(e.id)}" style="stroke:${ecol}"${mkEnd} x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
      if (show) eHtml += `<text class="rel-elabel${fxc === ' dim' ? ' dim' : ''}" data-eid="${esc(e.id)}" style="fill:${ecol}" x="${mx.toFixed(1)}" y="${my.toFixed(1)}" text-anchor="middle">${esc(e.label || '关系')}</text>`;
    }
    for (const n of r.nodes) {
      if (visIds && !visIds.has(n.id)) continue;   /* P2-13 视口外节点不渲染 */
      const col = REL_COLORS[n.kind] || REL_COLORS.base;
      const sel = _rel.sel === n.id || (_rel.multi && _rel.multi.includes(n.id));
      const show = hit(n);
      const fxn = fx.N ? (fx.N.has(String(n.id)) ? ' hl' : ' dim') : '';
      nHtml += `<g class="rel-node${fxn}" data-nid="${esc(n.id)}">
        <circle class="rel-n-body${sel ? ' sel' : ''}${show ? '' : ' off'}" data-nid="${esc(n.id)}" r="${R}" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" fill="${col}" fill-opacity="${sel ? 1 : 0.9}" stroke="${sel ? '#fff' : (show && kw ? '#ffd24d' : 'rgba(0,0,0,.35)')}" stroke-width="${sel ? 3 : (show && kw ? 2.5 : 1)}"/>
        <circle class="rel-n-hit${show ? '' : ' off'}" data-nid="${esc(n.id)}" r="${R + 12}" fill="transparent"/>
        ${_rel.edgeMode && _rel.pendingFrom === n.id ? `<circle class="rel-n-pulse" data-nid="${esc(n.id)}" r="${R + 7}" fill="none" stroke="${col}" stroke-width="2"/>` : ''}
        ${show ? `<text class="rel-nlabel" text-anchor="middle" x="${n.x.toFixed(1)}" y="${(n.y + R + 16).toFixed(1)}" data-nid="${esc(n.id)}">${esc(n.label || '未命名')}</text>` : ''}
        ${show && n.kind ? `<text class="rel-nkind" text-anchor="middle" x="${n.x.toFixed(1)}" y="${(n.y - R - 6).toFixed(1)}" data-nid="${esc(n.id)}">${esc(relKindLabel(n.kind))}</text>` : ''}
      </g>`;
    }
    /* 框选矩形（屏幕坐标系，画在 viewBox 顶层，不随视口缩放变形） */
    let mqHtml = '';
    if (_rel.box) {
      const bx = Math.min(_rel.box.sx0, _rel.box.sx1), by = Math.min(_rel.box.sy0, _rel.box.sy1);
      const bw = Math.abs(_rel.box.sx1 - _rel.box.sx0), bh = Math.abs(_rel.box.sy1 - _rel.box.sy0);
      if (bw > 3 || bh > 3) mqHtml = `<rect class="rel-marquee" rx="4" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}"/>`;
    }
    svg.setAttribute('viewBox', `0 0 ${_rel.W} ${_rel.H}`);
    svg.innerHTML = `${defs}<g class="rel-vp" transform="translate(${_rel.tx},${_rel.ty}) scale(${_rel.k})">
        <g class="rel-edges">${eHtml}</g>
        <g class="rel-nodes">${nHtml}</g>
      </g>${mqHtml}`;
    const st = q('relStats'); if (st) st.textContent = kw ? `筛选到 ${visN}/${r.nodes.length} 节点 · ${visE}/${r.edges.length} 连线` : `共 ${r.nodes.length} 节点 · ${r.edges.length} 连线`;
    /* 拖动/框选过程中不重建侧栏：每次 pointermove 都 relPaint，重建会清空正在输入的表单内容与焦点 */
    if (!_rel.drag && !_rel.box) relUpdateSide();
    /* P1-10：整帧重建后 DOM 元素引用与空间分桶全部作废，按需惰性重建 */
    _relBuckets = null; _rel._domEls = null; _rel._edgeIdx = null;
    /* P2-13：记录本次整帧渲染覆盖的世界范围（视口 + 缓冲），供 relPaintView 判定是否需要补绘 */
    _rel._vpRect = { x0: v.x0, y0: v.y0, x1: v.x1, y1: v.y1 };
  }
  /* 筛选与视图工具 */
  function relFilter(v) { _rel.filter = String(v || ''); relPaint(); }
  function relZoomAt(factor) {
    const svg = _rel.svg; if (!svg) return;
    const cxp = svg.clientWidth / 2, cyp = svg.clientHeight / 2;
    const ux = (cxp - _rel.tx) / _rel.k, uy = (cyp - _rel.ty) / _rel.k;
    const nk = Math.min(40, Math.max(0.2, _rel.k * factor));
    _rel.tx = cxp - ux * nk; _rel.ty = cyp - uy * nk; _rel.k = nk;
    relPaintView();
  }
  function relZoomIn() { relZoomAt(1.25); }
  function relZoomOut() { relZoomAt(0.8); }
  function relCenter() {
    _rel.k = Math.max(0.2, Math.min(4, _rel.k));
    relAutoSize();
    /* 居中的正解：screen = t + world*k，故 t = 视口中心 - 内容中心*k
       （原先直接把 t 设为视口中心，会把内容推到画布右下之外） */
    const ns = relData().nodes.filter(n => typeof n.x === 'number' && typeof n.y === 'number');
    if (ns.length) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of ns) { if (n.x < minX) minX = n.x; if (n.y < minY) minY = n.y; if (n.x > maxX) maxX = n.x; if (n.y > maxY) maxY = n.y; }
      _rel.tx = _rel.W / 2 - ((minX + maxX) / 2) * _rel.k;
      _rel.ty = _rel.H / 2 - ((minY + maxY) / 2) * _rel.k;
    } else { _rel.tx = _rel.W / 2; _rel.ty = _rel.H / 2; }
    relPaintView();
  }
  function relFit() {
    const r = relData(); if (!r.nodes.length) { relCenter(); return; }
    relAutoSize();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of r.nodes) {
      if (typeof n.x !== 'number' || typeof n.y !== 'number') continue;
      if (n.x < minX) minX = n.x; if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y; if (n.y > maxY) maxY = n.y;
    }
    if (!isFinite(minX)) { relCenter(); return; }
    const pad = 60, bw = (maxX - minX) + 2 * pad, bh = (maxY - minY) + 2 * pad;
    const k = Math.min((_rel.W - 20) / Math.max(bw, 1), (_rel.H - 20) / Math.max(bh, 1), 4);
    _rel.k = Math.max(0.1, k);
    _rel.tx = (_rel.W - (minX + maxX) * _rel.k) / 2;
    _rel.ty = (_rel.H - (minY + maxY) * _rel.k) / 2;
    relPaintView();
  }
  function relPaintLegend() {
    const lg = q('relLegend'); if (!lg) return;
    lg.innerHTML = REL_KINDS.filter(([v]) => v).map(([v, l]) => `<span class="rel-lg"><i class="rel-dot" style="background:${REL_COLORS[v] || REL_COLORS.base}"></i>${esc(l)}</span>`).join('');
  }

  /* 画布事件 */
  function relToUser(ev) {
    const svg = _rel.svg; if (!svg) return { x: 0, y: 0, sx: 0, sy: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ev.clientX - rect.left, sy = ev.clientY - rect.top;
    return { x: (sx - _rel.tx) / _rel.k, y: (sy - _rel.ty) / _rel.k, sx, sy };
  }
  function relPointerDown(ev) {
    const svg = _rel.svg; if (!svg) return;
    const t = ev.target;
    const attr = (t && t.getAttribute) ? t.getAttribute.bind(t) : null;
    const nid = attr ? attr('data-nid') : null;
    const eid = attr ? attr('data-eid') : null;
    if (nid && !eid) {
      // 连线模式：点击目标节点创建连线
      if (_rel.edgeMode && _rel.pendingFrom && _rel.pendingFrom !== nid) { relCreateEdgeQuick(_rel.pendingFrom, nid); return; }
      // Shift+点击：把该节点加入 / 移出多选（配合框选做增删）
      if (ev.shiftKey) {
        const r = relData();
        const list = _rel.multi ? _rel.multi.slice() : [];
        /* 已有单选节点时，Shift 点击以它为起点累加 */
        if (!list.length && _rel.sel && relGetNode(r, _rel.sel)) list.push(_rel.sel);
        const i = list.indexOf(nid);
        if (i >= 0) list.splice(i, 1); else list.push(nid);
        _rel.multi = list.length ? list : null;
        _rel.sel = _rel.multi ? nid : null;
        if (_rel.sel && !relGetNode(r, _rel.sel)) _rel.sel = null;
        relPaint();
        return;
      }
      const n = relGetNode(relData(), nid);
      const u = relToUser(ev);
      if (_rel.multi && _rel.multi.includes(nid)) {
        /* 点击已多选中的节点：整组拖动（记录每个节点的偏移，保持相对位置） */
        const offs = {};
        for (const id of _rel.multi) { const m = relGetNode(relData(), id); if (m) offs[id] = { offX: m.x - u.x, offY: m.y - u.y }; }
        _rel.drag = { multi: _rel.multi.slice(), offs, primary: nid };
        _rel.sel = nid;
      } else {
        /* 点击未选中的节点：收敛为单节点拖动 */
        _rel.multi = null;
        _rel.drag = { multi: null, offs: null, primary: nid, offX: n ? (n.x - u.x) : 0, offY: n ? (n.y - u.y) : 0 };
        _rel.sel = nid;
      }
      /* 开始拖拽：先掐掉上一次可能还在跑的回弹动画，再算出「谁会跟着一起被拉动」 */
      if (_rel._settleRaf) { cancelAnimationFrame(_rel._settleRaf); _rel._settleRaf = 0; }
      _rel.drag.rubber = relBuildRubber(_rel.drag.multi || [_rel.drag.primary]);
      _rel.drag.syncIds = _rel.drag.rubber.syncIds;
      /* 拖动期间持续高亮被拖节点及其关联对象：连线随节点一起动时，仍能看清和谁有关 */
      relSetFocus(_rel.drag.multi || [_rel.drag.primary]);
      try { svg.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
      return;
    }
    if (eid) { _rel.sel = eid; _rel.multi = null; _rel.edgeMode = false; _rel.pendingFrom = null; relPaint(); return; }
    // 空白处：Shift 或中键 → 平移；否则 → 框选
    if (ev.button === 1 || ev.shiftKey) {
      _rel.pan = { px: ev.clientX, py: ev.clientY, tx: _rel.tx, ty: _rel.ty };
    } else {
      const u = relToUser(ev);
      _rel.box = { sx0: u.sx, sy0: u.sy, sx1: u.sx, sy1: u.sy };
    }
    try { svg.setPointerCapture(ev.pointerId); } catch (_) {}
    ev.preventDefault();
  }
  function relPointerMove(ev) {
    if (_rel.drag) {
      _relBuckets = null;   // 节点坐标已变，空间分桶作废（下次框选前重建）
      const u = relToUser(ev);
      if (_rel.drag.multi) {
        for (const id of _rel.drag.multi) {
          const m = relGetNode(relData(), id), o = _rel.drag.offs[id];
          if (m && o) { m.x = u.x + o.offX; m.y = u.y + o.offY; }
        }
      } else {
        const n = relGetNode(relData(), _rel.drag.primary);
        if (n) { n.x = u.x + _rel.drag.offX; n.y = u.y + _rel.drag.offY; }
      }
      relSchedulePaint('drag');
    } else if (_rel.box) {
      const u = relToUser(ev);
      _rel.box.sx1 = u.sx; _rel.box.sy1 = u.sy;
      relSchedulePaint('full');
    } else if (_rel.pan) {
      _rel.tx = _rel.pan.tx + (ev.clientX - _rel.pan.px);
      _rel.ty = _rel.pan.ty + (ev.clientY - _rel.pan.py);
      relSchedulePaint('view');
    } else {
      /* 空闲移动：按鼠标下的节点/连线切换邻居高亮（拖动中由被拖节点驱动，见 relPointerDown） */
      relHover(ev);
    }
  }
  function relPointerUp(ev) {
    if (_rel.drag) {
      const d = _rel.drag; _rel.drag = null; _rel.pan = null;
      _rel.sel = d.primary;
      _rel.multi = d.multi ? d.multi : _rel.multi;
      _rel.edgeMode = false; _rel.pendingFrom = null;
      /* 松手：U9-3 先把自然长度重锚为松手瞬间的实际长度（拖长/缩短都定格，不再弹回），
         再跑一段收敛做微平衡后落盘重绘 */
      if (d.rubber && (d.rubber.n1.length || d.rubber.n2.length)) { relReanchorRests(d.rubber); relSettleRubber(d.rubber); }
      else { relPersist(); relPaint(); }
    } else if (_rel.box) {
      const b = _rel.box; _rel.box = null;
      /* 空白单击（几乎无位移）：取消选择 */
      if (Math.abs(b.sx1 - b.sx0) < 4 && Math.abs(b.sy1 - b.sy0) < 4) {
        _rel.multi = null; _rel.sel = null; relPaint();
        return;
      }
      const x0 = (Math.min(b.sx0, b.sx1) - _rel.tx) / _rel.k, x1 = (Math.max(b.sx0, b.sx1) - _rel.tx) / _rel.k;
      const y0 = (Math.min(b.sy0, b.sy1) - _rel.ty) / _rel.k, y1 = (Math.max(b.sy0, b.sy1) - _rel.ty) / _rel.k;
      /* P1-10：网格分桶只查与选框相交的格子，再精确过滤落在框内的节点 */
      const ids = relQueryBuckets(x0, y0, x1, y1).filter(n => n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1).map(n => n.id);
      _rel.multi = ids.length ? ids : null;
      _rel.sel = null;
      relPaint();
    } else if (_rel.pan) {
      _rel.pan = null;
    }
  }
  /* 清除多选（侧栏「清除选择」按钮） */
  function relClearMulti() { _rel.multi = null; _rel.sel = null; relPaint(); }
  /* U9-4：线长滑杆——记录期望长度并启动全图收敛动画（全部连线朝目标长度松弛），
   * 动画结束自动落盘（含 lineLen 值）；连续拖动时旧动画被取消，只有最终值会落盘。 */
  function relSetLineLen(v) {
    const len = (Number.isFinite(Number(v)) && Number(v) >= 60 && Number(v) <= 400) ? Math.round(Number(v)) : REL_REST_DEF;
    const r = relData();
    r.lineLen = len;
    const num = q('relLineLenNum'); if (num) num.textContent = String(len);
    if (!r.nodes.length || !r.edges.length) return;   // 空图无需收敛，值已记录
    relSettleRubber(relRubberAll(len), 24);           // 内部会取消仍在跑的旧动画，最终只落盘一次
  }
  function relWheel(ev) {
    const svg = _rel.svg; if (!svg) return;
    ev.preventDefault();
    const u = relToUser(ev);
    const f = ev.deltaY < 0 ? 1.12 : 0.89;
    const nk = Math.min(40, Math.max(0.2, _rel.k * f));
    _rel.tx = u.sx - u.x * nk; _rel.ty = u.sy - u.y * nk; _rel.k = nk;
    relSchedulePaint('view');
  }
  function relDblClick(ev) {
    const t = ev.target; const nid = (t && t.getAttribute) ? t.getAttribute('data-nid') : null;
    if (!nid) return;
    const n = relGetNode(relData(), nid); if (!n) return;
    appPrompt({ title: '重命名节点', label: '节点名称', value: n.label || '', okText: '保存' }, (v) => {
      if (v == null) return;
      const s = String(v).trim(); if (!s) { toast('名称不能为空', 'err'); return; }
      n.label = s; _rel.sel = n.id; _rel.multi = null; relPersist(); relPaint();
    });
  }

  /* 侧栏（选中节点/连线） */
  function relEdgeNames(e) {
    const byId = {}; for (const n of relData().nodes) byId[n.id] = n.label;
    return (byId[e.from] || e.from) + ' —— ' + (byId[e.to] || e.to);
  }
  function relUpdateSide() {
    const side = q('relSide'); if (!side) return;
    const r = relData();
    /* 关系清单模式：以易读文本列出全部连线（画布连成一片看不清时用这招直接读懂关系内容） */
    if (_rel.listMode) {
      let h = '<h4>关系清单</h4>';
      h += '<div class="hint">共 ' + r.edges.length + ' 条。点击某条可在上方修改其关系说明。</div>';
      const selE = r.edges.find(x => x.id === _rel.sel);
      if (selE) {
        const a = relGetNode(r, selE.from), b = relGetNode(r, selE.to);
        const eOpts = REL_ETYPES.map(([v, l]) => `<option value="${esc(v)}" ${selE.type === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
        h += `<div class="rel-edit"><b>${esc(a ? (a.label || a.id) : selE.from)}</b> ➔ <b>${esc(b ? (b.label || b.id) : selE.to)}</b>
          <label>关系类型</label><select id="relEdgeTypeIn">${eOpts}</select>
          <label>关系说明</label><input id="relEdgeLabelIn" value="${esc(selE.label || '')}" placeholder="如 师徒 / 敌对 / 隶属…">
          <div class="foot" style="justify-content:flex-start;padding:0;margin-top:6px"><button onclick="WB.relSaveEdge()">保存</button><button class="danger" onclick="WB.relDelEdge()">删除</button></div></div>`;
      }
      if (!r.edges.length) h += '<div class="empty" style="padding:8px 0">暂无连线，先「＋ 添加连线」或「↧ 从资料导入」。</div>';
      for (const e of r.edges.slice(0, 500)) {
        const a = relGetNode(r, e.from), b = relGetNode(r, e.to);
        const an = a ? (a.label || a.id) : e.from, bn = b ? (b.label || b.id) : e.to;
        const sel = _rel.sel === e.id;
        h += `<div class="rel-li${sel ? ' sel' : ''}" data-eid="${esc(e.id)}" onclick="WB.relListPick('${escJs(e.id)}')" tabindex="0" role="button"><b>${esc(an)}</b> <em>➔ ${esc(e.label || '关系')}</em> <b>${esc(bn)}</b></div>`;
      }
      side.innerHTML = h; side.hidden = false;
      return;
    }
    let sel = null;
    /* 多选状态：优先展示「多选 N 个节点」面板 */
    if (_rel.multi && _rel.multi.length > 1) {
      const ms = _rel.multi.map(id => relGetNode(r, id)).filter(Boolean);
      if (ms.length > 1) {
        side.innerHTML = `<h4>多选 ${ms.length} 个节点</h4>
          <div class="hint">拖动画布上任一选中节点即可整体移动，相对位置保持不变；按住 Shift 点击节点可继续增减选择。</div>
          <div class="hint" style="margin-top:4px">已选：${esc(ms.slice(0, 8).map(n => n.label || n.id).join('、'))}${ms.length > 8 ? '…' : ''}</div>
          <div class="foot" style="justify-content:flex-start;padding:0;margin-top:10px"><button class="ghost" onclick="WB.relClearMulti()">清除选择</button></div>`;
        side.hidden = false;
        return;
      }
      _rel.multi = null;
    }
    if (_rel.sel) { const n = relGetNode(r, _rel.sel); if (n) sel = { type: 'node', node: n }; else { const e = r.edges.find(x => x.id === _rel.sel); if (e) sel = { type: 'edge', edge: e }; } }
    if (!sel) { side.hidden = true; side.innerHTML = ''; return; }
    side.hidden = false;
    if (sel.type === 'node') {
      const n = sel.node;
      const kindOpts = REL_KINDS.map(([v, l]) => `<option value="${esc(v)}" ${n.kind === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
      const cand = r.nodes.filter(x => x.id !== n.id).map(x => `<option value="${esc(x.id)}">${esc(x.label || x.id)}</option>`).join('');
      side.innerHTML = `<h4>节点</h4>
        <label>名称</label><input id="relNameIn" value="${esc(n.label || '')}">
        <label>类型</label><select id="relKindIn">${kindOpts}</select>
        <div class="foot" style="justify-content:flex-start;flex-wrap:wrap;padding:0;margin-top:8px">
          <button onclick="WB.relSaveNode()">保存</button>
          <button class="ghost" onclick="WB.relEdgePick('${escJs(n.id)}')">⇄ 在画布连线…</button>
          <button class="danger" onclick="WB.relDelNode()">删除</button>
        </div>
        <div class="hint" style="margin-top:10px">或从下拉选择目标后“确定连线”：</div>
        <select id="relEdgeTo" style="width:100%">${cand}<option value="__pick" selected>在画布上点选…</option></select>
        <button class="ghost" style="width:100%;margin-top:6px" onclick="WB.relConfirmEdge('${escJs(n.id)}')">⇄ 确定连线</button>
        ${_rel.edgeMode ? `<div class="hint" style="color:var(--accent-ink-strong);margin-top:8px">正等待在画布上点击目标节点（Esc 取消）</div>` : ''}`;
    } else {
      const e = sel.edge;
      const eOpts = REL_ETYPES.map(([v, l]) => `<option value="${esc(v)}" ${e.type === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
      side.innerHTML = `<h4>连线</h4><div class="hint">${esc(relEdgeNames(e))}</div>
        <label>关系类型</label><select id="relEdgeTypeIn">${eOpts}</select>
        <label>关系说明</label><input id="relEdgeLabelIn" value="${esc(e.label || '')}" placeholder="如 师徒 / 敌对 / 隶属…">
        <div class="foot" style="justify-content:flex-start;padding:0;margin-top:8px"><button onclick="WB.relSaveEdge()">保存</button><button class="danger" onclick="WB.relDelEdge()">删除</button></div>`;
    }
  }
  function relEdgePick(id) { _rel.edgeMode = true; _rel.pendingFrom = id; _rel.sel = id; _rel.multi = null; relPaint(); toast('点击画布上的目标节点以连线', 'ok'); }
  function relConfirmEdge(fromId) {
    const sel = q('relEdgeTo'); const v = sel ? sel.value : '__pick';
    if (!v || v === '__pick') { toast('请选择目标节点或以画布点选', 'err'); return; }
    if (v === fromId) { toast('不能连接到自身', 'err'); return; }
    relCreateEdgeQuick(fromId, v);
  }
  function relCreateEdgeQuick(a, b) {
    const r = relData();
    if (r.edges.some(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))) { toast('这两点已有连线', 'err'); _rel.edgeMode = false; _rel.pendingFrom = null; relPaint(); return; }
    const e = { id: uid(), from: a, to: b, label: '关系' };
    r.edges.push(e); _rel.sel = e.id; _rel.multi = null; _rel.edgeMode = false; _rel.pendingFrom = null;
    relPersist(); relPaint();
  }
  /* 关系清单：在侧栏以易读文本列出全部连线内容 */
  function relToggleList() {
    _rel.listMode = !_rel.listMode;
    if (_rel.listMode) { _rel.sel = null; _rel.multi = null; }
    const lb = q('relListBtn'); if (lb) lb.textContent = _rel.listMode ? '✕ 收起清单' : '☰ 关系清单';
    const r = relData();
    const mayNeedLayout = _rel.listMode && r.nodes.length && r.nodes.some(n => typeof n.x !== 'number');
    if (mayNeedLayout) relSeedLayout(false);
    relPaint();
  }
  function relListPick(id) {
    _rel.sel = id; _rel.multi = null;
    const r = relData(); const e = r.edges.find(x => x.id === id);
    if (e) { const a = relGetNode(r, e.from), b = relGetNode(r, e.to); const an = a ? a.label : e.from, bn = b ? b.label : e.to; toast(an + ' ➔ ' + (e.label || '关系') + ' ➔ ' + bn, 'ok'); }
    relPaint();
  }

  /* 节点 / 连线 CRUD */
  function relAddNode() {
    const kinds = REL_KINDS.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>新增节点</h3><div class="formgrid">
      <div class="row full"><label>名称</label><input id="relAddName" placeholder="节点名称 / 实体名"></div>
      <div class="row full"><label>类型</label><select id="relAddKind">${kinds}</select></div>
    </div><div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button><button onclick="WB.relSaveNewNode()">保存</button></div>`;
    mask.hidden = false; setTimeout(() => { const el = q('relAddName'); if (el) el.focus(); }, 30);
  }
  function relSaveNewNode() {
    const nm = String((q('relAddName') && q('relAddName').value) || '').trim();
    if (!nm) { toast('请填写名称', 'err'); return; }
    const kind = (q('relAddKind') && q('relAddKind').value) || '';
    const r = relData();
    if (r.nodes.some(n => (n.label || '') === nm)) { toast('已存在同名节点', 'err'); return; }
    relAutoSize();
    r.nodes.push({ id: uid(), label: nm, kind, x: _rel.W / 2 + (Math.random() - 0.5) * 120, y: _rel.H / 2 + (Math.random() - 0.5) * 120 });
    _rel.sel = r.nodes[r.nodes.length - 1].id; _rel.multi = null; closeModal();
    relPersist(); relPaint();
  }
  function relSaveNode() {
    const n = relGetNode(relData(), _rel.sel); if (!n) return;
    const t = String((q('relNameIn') && q('relNameIn').value) || '').trim();
    if (t) n.label = t;
    const k = (q('relKindIn') && q('relKindIn').value) || '';
    n.kind = k;
    relPersist(); relPaint();
  }
  async function relDelNode() {
    const id = _rel.sel; const n = relGetNode(relData(), id); if (!n) return;
    if (!(await appConfirm('删除节点', '删除节点「' + (n.label || '') + '」及其所有连线？'))) return;
    relPushUndo();
    const r = relData();
    r.nodes = r.nodes.filter(x => x.id !== id);
    r.edges = r.edges.filter(e => e.from !== id && e.to !== id);
    _rel.sel = null; _rel.multi = null; relPersist('已删除节点'); relPaint();
  }
  function relAddEdge() {
    const r = relData();
    if (r.nodes.length < 2) { toast('至少需要 2 个节点，请先新增或导入节点', 'err'); return; }
    const opts = r.nodes.map(x => `<option value="${esc(x.id)}">${esc(x.label || x.id)}</option>`).join('');
    const eOpts = REL_ETYPES.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>添加连线</h3><div class="formgrid">
      <div class="row"><label>从</label><select id="relEdgeFrom">${opts}</select></div>
      <div class="row"><label>到</label><select id="relEdgeToM">${opts}</select></div>
      <div class="row"><label>关系类型</label><select id="relEdgeTypeM">${eOpts}</select></div>
      <div class="row full"><label>关系说明</label><input id="relEdgeLabelM" placeholder="如 师徒 / 敌对 / 隶属…"></div>
    </div><div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button><button onclick="WB.relSaveNewEdge()">保存</button></div>`;
    mask.hidden = false;
  }
  function relSaveNewEdge() {
    const a = (q('relEdgeFrom') && q('relEdgeFrom').value), b = (q('relEdgeToM') && q('relEdgeToM').value);
    if (!a || !b || a === b) { toast('请选择两个不同节点', 'err'); return; }
    const r = relData();
    if (r.edges.some(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))) { toast('这两点已有连线', 'err'); return; }
    const lbl = String((q('relEdgeLabelM') && q('relEdgeLabelM').value) || '').trim() || '关系';
    const tp = (q('relEdgeTypeM') && q('relEdgeTypeM').value) || '';
    r.edges.push({ id: uid(), from: a, to: b, label: lbl, type: tp || undefined }); _rel.sel = r.edges[r.edges.length - 1].id; _rel.multi = null; closeModal();
    relPersist(); relPaint();
  }
  function relSaveEdge() {
    const e = relData().edges.find(x => x.id === _rel.sel); if (!e) return;
    e.label = String((q('relEdgeLabelIn') && q('relEdgeLabelIn').value) || '').trim() || '关系';
    const tp = (q('relEdgeTypeIn') && q('relEdgeTypeIn').value) || '';
    e.type = tp || undefined;
    relPersist(); relPaint();
  }
  async function relDelEdge() {
    const id = _rel.sel; const r = relData();
    if (!id) { toast('请先选中一条连线', 'err'); return; }
    /* 必须确认选中的确实是连线：选中节点时点击“删除连线”原先会提示成功但什么都没删 */
    if (!r.edges.some(e => e.id === id)) { toast('请先选中一条连线（当前选中的是节点）', 'err'); return; }
    if (!(await appConfirm('删除连线', '删除这条连线？'))) return;
    relPushUndo();
    r.edges = r.edges.filter(e => e.id !== id);
    _rel.sel = null; _rel.multi = null; relPersist('已删除连线'); relPaint();
  }

  /* 从现有资料派生节点 */
  async function relImportEnts() {
    const r = relData();
    const names = new Set(r.nodes.map(n => String(n.label || '').trim()));
    let added = 0;
    for (const k of KINDS) {
      for (const it of (S.data.entities[k] || [])) {
        const nm = String(it.name || it.title || '').trim();
        if (!nm || names.has(nm)) continue;
        names.add(nm); r.nodes.push({ id: uid(), label: nm, kind: k }); added++;
      }
    }
    if (added) { relSeedLayout(true); relPersist('已从资料导入 ' + added + ' 个节点'); }
    else { relAutoSize(); relPaint(); toast('没有可新增的实体节点', 'ok'); }
  }

  /* AI 一键补全关系：AI 返回「新增/修正/删除」三类候选，先预览确认再应用（防误改误删）。
   * U9-2：同时跑零 token 本地推导（人物-地点「驻地」/地点-地点「位于、毗邻」），
   *       与 AI 候选合并去重后一起预览；AI 失败时本地候选仍然可用。 */
  async function relAiSuggest() {
    const totalEnts = KINDS.reduce((s, k) => s + (S.data.entities[k] || []).length, 0);
    if (!totalEnts) { toast('请先登记人物/NPC/势力等资料，AI 才能推断关系', 'err'); return; }
    toast('正在分析角色与势力关系…', 'ok');
    /* 本地推导（免费、确定、不调上游）：NPC/人物「所在位置」→驻地，地区上下级→位于，地区介绍互提→毗邻 */
    let localOps = [];
    try {
      const lr = await window.api.relationsLocal({ entities: S.data.entities, relations: relData() });
      if (lr && lr.ok) localOps = Array.isArray(lr.candidates) ? lr.candidates : [];
    } catch (_) { /* 本地推导失败不阻塞 AI 流程 */ }
    try {
      const payload = { entities: S.data.entities, relations: relData(), raw: clipHeadTail(String(S.rawText || ''), 8000) };
      const res = await window.api.relationsSuggest(payload);
      if (!res || !res.ok) {
        if (localOps.length) { toast('AI 调用失败：' + ((res && res.error) || '未知错误') + '，已展示本地推导候选', 'warn'); relBuildPreview(localOps); }
        else toast('AI 调用失败：' + ((res && res.error) || '未知错误'), 'err');
        return;
      }
      const ops = Array.isArray(res.relations) ? res.relations : [];
      const merged = relMergeOps(localOps, ops);
      if (!merged.length) { toast('AI 未推断出可用的关系操作，请稍后重试或补充资料', 'err'); return; }
      relBuildPreview(merged);
    } catch (e) {
      if (localOps.length) { toast('AI 补全失败：' + ((e && e.message) || e) + '，已展示本地推导候选', 'warn'); relBuildPreview(localOps); }
      else toast('AI 补全失败：' + ((e && e.message) || e), 'err');
    }
  }
  /* U9-2：合并本地候选与 AI 候选——同一对实体 + 同一关系标签只保留一条（本地优先：免费且带依据） */
  function relMergeOps(localOps, aiOps) {
    const kk = (s) => String(s || '').toLowerCase().replace(/[\s·・_\-—–（）()【】\[\]「」『』：:，,。.、"'']+/g, '');
    const seen = new Set(); const out = [];
    for (const o of (localOps || []).concat(aiOps || [])) {
      if (!o || !o.from || !o.to) continue;
      const k = (o.op || 'add') + '|' + kk(o.from) + '→' + kk(o.to) + '|' + String(o.label || '').trim();
      if (seen.has(k)) continue;
      seen.add(k); out.push(o);
    }
    return out;
  }

  /* 生成“操作预览”确认弹窗：按类型分组列出，每项可勾选，确认后才真正写入 */
  function relBuildPreview(ops) {
    const mask = q('modalMask'); const box = q('modalBox');
    _rel._pendingOps = ops;
    const r = relData();
    const nameById = {}; for (const n of r.nodes) nameById[n.id] = n.label;
    const edgeLabelOf = (a, b) => { const e = r.edges.find(x => (x.from === a && x.to === b) || (x.from === b && x.to === a)); return e ? (e.label || '关系') : '关系'; };
    let html = `<h3>关系操作预览</h3><div class="note" style="margin-bottom:8px">AI 与本地推导依据现有资料给出以下操作，请逐项勾选确认后再应用。修正/删除只会作用于已存在的连线；带「依据」的为本地从卡片字段直接推导的候选（不消耗 AI）。应用时若图中没有对应节点，会自动按资料新建。</div>`;
    const grp = { add: [], edit: [], del: [] };
    ops.forEach(o => { if (grp[o.op]) grp[o.op].push(o); });
    const rows = [];
    const opLabel = { add: ['＋ 新增', 'var(--ok)'], edit: ['✎ 修正', 'var(--accent)'], del: ['✕ 删除', 'var(--danger)'] };
    const renderRow = (o) => {
      const [tag, col] = opLabel[o.op] || opLabel.add;
      let desc = '';
      const na = String(o.from || '').trim(), nb = String(o.to || '').trim();
      if (o.op === 'add') desc = `<b>${esc(na)}</b> —— <b>${esc(nb)}</b>` + `<div class="hint">关系：${esc(o.label || '关系')}${o.basis ? '　·　依据：' + esc(o.basis) : ''}</div>`;
      else if (o.op === 'edit') desc = `<b>${esc(na)}</b> —— <b>${esc(nb)}</b>` + `<div class="hint">${esc(edgeLabelOf(o.from, o.to))}　→　${esc(o.label || '关系')}</div>`;
      else desc = `<b>${esc(na)}</b> —— <b>${esc(nb)}</b>` + `<div class="hint">当前：${esc(edgeLabelOf(o.from, o.to))}</div>`;
      /* 勾选框编号必须用「原始 ops 下标」：渲染按 add→edit→del 分组，
         若用渲染序号编号，relApplyOps 会按 ops 顺序读到错位的勾选状态。 */
      const i = ops.indexOf(o);
      return `<label class="rel-prev-row"><input type="checkbox" id="relchk_${i}" checked>
        <span style="width:62px;flex:0 0 auto;color:${col};font-size:12px">${tag}</span>
        <span style="flex:1;font-size:13px">${desc}</span></label>`;
    };
    if (grp.add.length) rows.push(`<div class="rel-prev-grp"><h4 style="margin:8px 0 6px;font-size:13px">新增 ${grp.add.length}</h4>${grp.add.map(renderRow).join('')}</div>`);
    if (grp.edit.length) rows.push(`<div class="rel-prev-grp"><h4 style="margin:8px 0 6px;font-size:13px">修正 ${grp.edit.length}</h4>${grp.edit.map(renderRow).join('')}</div>`);
    if (grp.del.length) rows.push(`<div class="rel-prev-grp"><h4 style="margin:8px 0 6px;font-size:13px">删除 ${grp.del.length}</h4>${grp.del.map(renderRow).join('')}</div>`);
    html += `<div class="rel-prev-list" style="max-height:48vh;overflow:auto">${rows.join('')}</div>`;
    html += `<div style="display:flex;align-items:center;gap:10px;margin-top:10px">
        <label style="font-size:13px;display:flex;align-items:center;gap:6px"><input type="checkbox" id="relApplyAll" checked onclick="WB.relToggleAll(this.checked)">全选</label>
        <span class="grow"></span>
        <button class="ghost" onclick="WB.closeModal()">取消</button>
        <button onclick="WB.relApplyOps()">应用选中（${ops.length}）</button></div>`;
    box.innerHTML = html;
    mask.hidden = false;
  }
  function relToggleAll(on) {
    const r = _rel._pendingOps || [];
    for (let i = 0; i < r.length; i++) { const el = q('relchk_' + i); if (el) el.checked = on; }
  }

  /* 应用确认后的操作（新增 / 修正 / 删除连线） */
  function relApplyOps() {
    const ops = _rel._pendingOps || [];
    aiLandBefore('AI 应用关系操作'); // C2：应用前快照
    const r = relData();
    const nameId = {}; for (const n of r.nodes) nameId[String(n.label || '').trim()] = n.id;
    const kindOf = {}; for (const k of KINDS) for (const it of (S.data.entities[k] || [])) { const nm = String(it.name || it.title || '').trim(); if (nm && !kindOf[nm]) kindOf[nm] = k; }
    const ensure = (nm) => { const key = String(nm || '').trim(); if (!key) return null; if (nameId[key]) return nameId[key]; const n = { id: uid(), label: key, kind: kindOf[key] || '' }; r.nodes.push(n); nameId[key] = n.id; return n.id; };
    const findEdge = (a, b) => r.edges.find(e => (e.from === a && e.to === b) || (e.from === b && e.to === a)) || null;
    let adds = 0, edits = 0, dels = 0, newNodes = 0;
    const before = r.nodes.length;
    ops.forEach((o, i) => {
      const el = q('relchk_' + i); if (!el || !el.checked) return;
      const a = ensure(o.from), b = ensure(o.to); if (!a || !b || a === b) return;
      if (o.op === 'add') {
        if (findEdge(a, b)) return;
        r.edges.push({ id: uid(), from: a, to: b, label: String(o.label || '关系').slice(0, 20) || '关系' }); adds++;
      } else if (o.op === 'edit') {
        const e = findEdge(a, b); if (!e) return;
        if (e.label !== (o.label || '关系')) { e.label = String(o.label || '关系').slice(0, 20) || '关系'; edits++; }
      } else if (o.op === 'del') {
        const e = findEdge(a, b); if (!e) return;
        r.edges = r.edges.filter(x => x.id !== e.id); dels++;
      }
    });
    newNodes = r.nodes.length - before;
    _rel._pendingOps = null;
    closeModal();
    relSeedLayout(true); relPaint(); relPersist();
    aiLandCommit(); // C2：关系应用完成，登记落地记录
    toast('已应用关系操作：新增 ' + adds + ' · 修正 ' + edits + ' · 删除 ' + dels + (newNodes ? ' · 新建节点 ' + newNodes : ''), 'ok');
  }

  /* 连通分量：把有连线关系的节点归入同一子图，用于分组整理 */
  function relComponents(r) {
    if (!r.nodes.length) return [];
    const adj = {}; for (const n of r.nodes) adj[n.id] = [];
    for (const e of r.edges) if (adj[e.from] && adj[e.to]) { adj[e.from].push(e.to); adj[e.to].push(e.from); }
    const seen = new Set(), comps = [];
    for (const n of r.nodes) {
      if (seen.has(n.id)) continue;
      const ids = [n.id], stack = [n.id]; seen.add(n.id);
      while (stack.length) {
        const id = stack.pop();
        for (const nb of adj[id]) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); ids.push(nb); }
      }
      comps.push({ ids });
    }
    return comps;
  }

  /* ---------- 一键整理（重写） ----------
   * 旧版为何「拉跨」：所有节点混在同一个力导向里跑，只有「组心锚点」而没有真正的组间避让，
   * 最后又把每组硬平移回目标圆心，等于把刚分开的节点重新叠回去；孤立点还被挤在一条窄环带里互相压；
   * 另外补种坐标用了随机数，同一张图连点几次结果都不一样，越点越乱。
   * 新版分两步，稳定且把「不重叠」做成硬保证：
   *   ① 每个连通分量在各自的局部坐标系里单独排布——位置式松弛（先消重叠、再收连线长度），比速度积分稳；
   *   ② 把每个分量的外接圆当作一个「块」，从大到小依次打包进画布：每块在环上找第一个与已放块
   *      都不重叠的落点，块与块之间固定留出空隙。
   * 全程无随机数：同一张图重复点「一键整理」结果基本一致。 */

  /* 节点占位半径：本体圆 R=20，下方名称(13px)与上方类型(11px)标签都算进去，避免标签互相压字 */
  function relNodeRadius(n) {
    const len = String(n.label || '未命名').length;
    return Math.max(38, Math.min(len * 7, 104));
  }

  /* ---------- 连线尽可能不相交 ----------
   * 交叉只可能发生在同一连通分量内部（连线的两端必在同一分量），所以逐个分量做即可覆盖全部。
   * 做法：在「已消重叠」的前提下，做一轮交叉数下降的局部搜索——
   *   每个节点试 8 个方向 × 2 种步长；只有「与它相关的连线交叉数严格变少」且「不与任何节点重叠」的落点才被接受。
   * 因为移动某节点只会改变「与它相连的连线」的交叉情况，所以只统计该节点相关交叉即可，复杂度可控。
   * 全程无随机数：同一张图重复整理结果一致。 */
  function relSegCross(a, b, c, d) {   // 线段 ab 与 cd 是否真交叉（共端点的情形由调用方先行跳过）
    const o1 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const o2 = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    const o3 = (d[0] - c[0]) * (a[1] - c[1]) - (d[1] - c[1]) * (a[0] - c[0]);
    const o4 = (d[0] - c[0]) * (b[1] - c[1]) - (d[1] - c[1]) * (b[0] - c[0]);
    return ((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0));
  }
  function relCountCross(inner, P) {   // 统计全部连线交叉数（同分量内，跳过共端点的连线对）
    let n = 0;
    for (let i = 0; i < inner.length; i++) {
      const e = inner[i], a = P[e.from], b = P[e.to]; if (!a || !b) continue;
      for (let j = i + 1; j < inner.length; j++) {
        const f = inner[j];
        if (e.from === f.from || e.from === f.to || e.to === f.from || e.to === f.to) continue;
        const c = P[f.from], d = P[f.to]; if (!c || !d) continue;
        if (relSegCross(a, b, c, d)) n++;
      }
    }
    return n;
  }
  function relReduceCrossings(ids, inner, P, rad) {
    if (inner.length < 2 || ids.length < 3) return;
    const E = inner;
    const adj = {};
    E.forEach((e, i) => { (adj[e.from] = adj[e.from] || []).push(i); (adj[e.to] = adj[e.to] || []).push(i); });
    const shareEnd = (e, f) => e.from === f.from || e.from === f.to || e.to === f.from || e.to === f.to;
    /* 某节点落在某位置时，与它相连的连线产生的交叉数 */
    const crossAt = (id, pos) => {
      const inc = adj[id]; if (!inc) return 0;
      let c = 0;
      for (const i of inc) {
        const e = E[i];
        const pa = e.from === id ? pos : P[e.from], pb = e.to === id ? pos : P[e.to];
        if (!pa || !pb) continue;
        for (let j = 0; j < E.length; j++) {
          const f = E[j];
          if (shareEnd(e, f)) continue;
          if (relSegCross(pa, pb, P[f.from], P[f.to])) c++;
        }
      }
      return c;
    };
    const overlaps = (id, pos) => {
      for (const oid of ids) {
        if (oid === id) continue;
        const q = P[oid]; if (!q) continue;
        const need = rad[id] + rad[oid] + 10;
        const dx = pos[0] - q[0], dy = pos[1] - q[1];
        if (dx * dx + dy * dy < need * need) return true;
      }
      return false;
    };
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]];
    const size = Math.max(ids.length, inner.length);
    const maxRounds = size > 160 ? 4 : size > 80 ? 10 : 24;
    const now = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const t0 = now();
    for (let round = 0; round < maxRounds; round++) {
      let moved = false;
      for (const id of ids) {
        if (!adj[id] || adj[id].length < 2) continue;   // 只有一条连线的端点挪动通常只会增加交叉
        const cur = P[id]; if (!cur) continue;
        /* 候选落点：先试「向邻居重心靠拢」（既缩短连线，也常一步消除交叉，例如把 K4 的点拉进三角内部），
           再试 8 个方向 × 4 档步长的自由位移——多档步长用于跨过「暂时不改变交叉数」的平台区。 */
        let bx = 0, by = 0, bn = 0;
        for (const i of adj[id]) {
          const e = E[i];
          const oid = e.from === id ? e.to : e.from;
          const q = P[oid]; if (!q) continue;
          bx += q[0]; by += q[1]; bn++;
        }
        const cands = [];
        if (bn) { const gx2 = bx / bn, gy2 = by / bn; cands.push([gx2, gy2], [(cur[0] + gx2) / 2, (cur[1] + gy2) / 2]); }
        const base = Math.max(26, rad[id] * 0.9);
        for (const dis of [base * 0.5, base, base * 2, base * 4]) {
          for (const dr of DIRS) cands.push([cur[0] + dr[0] * dis, cur[1] + dr[1] * dis]);
        }
        const curC = crossAt(id, cur);
        let bestC = curC, bestPos = null, bestD = Infinity;
        for (const cand of cands) {
          if (overlaps(id, cand)) continue;
          const c = crossAt(id, cand);
          const dd = (cand[0] - cur[0]) * (cand[0] - cur[0]) + (cand[1] - cur[1]) * (cand[1] - cur[1]);
          if (c < bestC || (c === bestC && bestPos && dd < bestD)) { bestC = c; bestPos = cand; bestD = dd; }
        }
        if (bestPos && bestC < curC) { P[id] = bestPos; moved = true; }   // 仅接受严格减少交叉的落点，保证单调下降
      }
      if (!moved || (now() - t0) > 220) break;   // 收敛或超时即停，避免大图卡顿
    }
  }

  /* 单个连通分量的局部排布：返回 {ids, P:{id:[x,y]}, rad}，P 以该组重心为原点。
   * U9-4：lineLen 为「线长滑杆」期望值（由调用方 relLayout 传入，保持本函数为纯函数）。 */
  function relLocalLayout(ids, inner, byId, rad, lineLen) {
    const lineTarget = Math.max(1, Number(lineLen) || 0);
    const P = {};
    if (ids.length === 1) { P[ids[0]] = [0, 0]; return { ids, P, rad: rad[ids[0]] }; }
    /* 种子：沿用当前位置（保留用户已摆好的相对关系）；缺坐标则按确定式圆环铺开 */
    const ok = ids.every(id => typeof byId[id].x === 'number' && typeof byId[id].y === 'number');
    if (ok) {
      let sx = 0, sy = 0;
      for (const id of ids) { sx += byId[id].x; sy += byId[id].y; }
      const cx = sx / ids.length, cy = sy / ids.length;
      for (const id of ids) P[id] = [byId[id].x - cx, byId[id].y - cy];
    } else {
      const rr = Math.max(80, Math.sqrt(ids.length) * 48);
      ids.forEach((id, i) => { const a = (i / ids.length) * 2 * Math.PI; P[id] = [Math.cos(a) * rr, Math.sin(a) * rr]; });
    }
    /* 单轮「位置式松弛 → 硬消重叠」：松弛里奇数轮消重叠、偶数轮收连线长度，交替进行，稳定不发散；
       消重叠阶段用「不重叠」替换概率保证。 */
    const relRound = (iters, overlapPasses) => {
      for (let it = 0; it < iters; it++) {
        for (let i = 0; i < ids.length; i++) {
          for (let j = i + 1; j < ids.length; j++) {
            const a = ids[i], b = ids[j], pa = P[a], pb = P[b];
            let dx = pb[0] - pa[0], dy = pb[1] - pa[1];
            let d = Math.sqrt(dx * dx + dy * dy);
            const need = rad[a] + rad[b] + 14;
            if (d >= need) continue;
            if (d < 0.01) { dx = (i % 2 ? 1 : -1) * 1.3; dy = (j % 2 ? 1 : -1) * 1.3; d = Math.sqrt(dx * dx + dy * dy); }
            const push = (need - d) * 0.5 * 0.55;
            dx /= d; dy /= d;
            pa[0] -= dx * push; pa[1] -= dy * push;
            pb[0] += dx * push; pb[1] += dy * push;
          }
        }
        for (const e of inner) {
          const pa = P[e.from], pb = P[e.to]; if (!pa || !pb) continue;
          let dx = pb[0] - pa[0], dy = pb[1] - pa[1];
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          /* U9-4：松弛目标 = max(不重叠下限, 线长滑杆期望值)——滑杆调大整理后线更长，调小则收紧到不重叠为止 */
          const rest = Math.max(rad[e.from] + rad[e.to] + 26, lineTarget);
          const mv = Math.max(-14, Math.min(14, (d - rest) * 0.14)) * 0.5;
          dx /= d; dy /= d;
          pa[0] += dx * mv; pa[1] += dy * mv;
          pb[0] -= dx * mv; pb[1] -= dy * mv;
        }
        /* 轻微回中，避免整组在松弛中慢慢漂走 */
        let gx = 0, gy = 0;
        for (const id of ids) { gx += P[id][0]; gy += P[id][1]; }
        gx /= ids.length; gy /= ids.length;
        for (const id of ids) { P[id][0] -= gx * 0.03; P[id][1] -= gy * 0.03; }
      }
      for (let pass = 0; pass < overlapPasses; pass++) {
        let moved = false;
        for (let i = 0; i < ids.length; i++) {
          for (let j = i + 1; j < ids.length; j++) {
            const a = ids[i], b = ids[j], pa = P[a], pb = P[b];
            let dx = pb[0] - pa[0], dy = pb[1] - pa[1];
            let d = Math.sqrt(dx * dx + dy * dy);
            const need = rad[a] + rad[b] + 12;
            if (d >= need) continue;
            if (d < 0.01) { dx = (i % 2 ? 1 : -1) * 1.3; dy = (j % 2 ? 1 : -1) * 1.3; d = Math.sqrt(dx * dx + dy * dy); }
            dx /= d; dy /= d;
            const push = (need - d) * 0.5 + 0.01;
            pa[0] -= dx * push; pa[1] -= dy * push;
            pb[0] += dx * push; pb[1] += dy * push;
            moved = true;
          }
        }
        if (!moved) break;
      }
    };
    /* 先跑一轮完整「松弛 + 硬消重叠」，得到「不重叠」的基线布局——这一步是硬保证，绝不能被后面的回退破坏。
       同时把「输入布局本身」也作为候选基线（前提是它已经不重叠）：这样以「上一次整理结果」为输入重复整理时，
       交叉数只会持平或更少，最终收敛成不动点，不会因为松弛漂到更差的盆地而反弹。 */
    const noOverlap = () => {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = P[ids[i]], b = P[ids[j]];
        const need = rad[ids[i]] + rad[ids[j]] + 12;
        const dx = a[0] - b[0], dy = a[1] - b[1];
        if (dx * dx + dy * dy < need * need) return false;
      }
      return true;
    };
    let bestC = Infinity;
    const bestP = {};
    if (noOverlap()) { bestC = inner.length > 1 ? relCountCross(inner, P) : 0; for (const id of ids) bestP[id] = [P[id][0], P[id][1]]; }
    relRound(360, 30);
    const c0 = inner.length > 1 ? relCountCross(inner, P) : 0;
    if (c0 < bestC) { bestC = c0; for (const id of ids) bestP[id] = [P[id][0], P[id][1]]; }
    /* 之后把「松弛」与「交叉下降」交替迭代到收敛：单次一键整理即逼近不动点，重复点击不再越摆越乱。
       每轮都记录「交叉最少」的一版，某轮反而变差就回退，保证交叉数只减不增。
       交叉下降只接受「不与任何节点重叠」的落点，故回退到的每一版都满足「不重叠」硬保证。
       全程无随机数：同一张图重复整理结果一致。 */
    const cap = ids.length > 140 ? 2 : ids.length > 70 ? 3 : 6;
    for (let round = 0; round < cap; round++) {
      if (inner.length < 2) break;   // 没有连线就无需再做交叉下降
      relReduceCrossings(ids, inner, P, rad);
      const c = relCountCross(inner, P);
      if (c < bestC) { bestC = c; for (const id of ids) bestP[id] = [P[id][0], P[id][1]]; }
      if (bestC === 0) break;        // 已经完全不相交，收工
      if (round + 1 < cap) relRound(200, 12);
    }
    for (const id of ids) { P[id][0] = bestP[id][0]; P[id][1] = bestP[id][1]; }
    let R = 0;
    for (const id of ids) { const p = P[id]; R = Math.max(R, Math.sqrt(p[0] * p[0] + p[1] * p[1]) + rad[id]); }
    return { ids, P, rad: R };
  }

  function relLayout() {
    const r = relData();
    if (!r.nodes.length) { toast('还没有节点', 'err'); return; }
    relPushUndo();
    relAutoSize();
    const W = _rel.W, H = _rel.H, ccx = W / 2, ccy = H / 2;
    const byId = {}; for (const n of r.nodes) byId[n.id] = n;
    const rad = {}; for (const n of r.nodes) rad[n.id] = relNodeRadius(n);
    const comps = relComponents(r);
    /* ① 每个连通分量先各自排好（局部坐标） */
    const blocks = comps.map((c, i) => {
      const set = new Set(c.ids);
      const inner = r.edges.filter(e => set.has(e.from) && set.has(e.to));
      const L = relLocalLayout(c.ids, inner, byId, rad, relLineLen());
      L.idx = i;
      return L;
    });
    /* ② 按外接圆从大到小打包：最大的居中，其余在环上找第一个不重叠的落点 */
    blocks.sort((a, b) => (b.rad - a.rad) || (b.ids.length - a.ids.length) || (a.idx - b.idx));
    const GAP = 26, placed = [];
    blocks.forEach((g, i) => {
      if (i === 0) { g.gx = 0; g.gy = 0; placed.push(g); return; }
      const rMin = placed[0].rad + g.rad + GAP + 10;
      const step = Math.max(26, g.rad * 0.62);
      let hit = null;
      for (let s = 0; s < 600 && !hit; s++) {
        const rr = rMin + s * step;
        const cnt = Math.max(8, Math.round((2 * Math.PI * rr) / (2 * g.rad + GAP)));
        const a0 = s * 0.77; // 每往外扩一圈就错开角度，落点分布更均匀
        for (let k = 0; k < cnt; k++) {
          const a = a0 + (k / cnt) * 2 * Math.PI;
          const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
          let clear = true;
          for (const p of placed) {
            if (Math.sqrt((x - p.gx) * (x - p.gx) + (y - p.gy) * (y - p.gy)) < p.rad + g.rad + GAP) { clear = false; break; }
          }
          if (clear) { hit = [x, y]; break; }
        }
      }
      if (!hit) hit = [placed.length * (g.rad * 2 + GAP), 0]; // 兜底（正常不会走到）
      g.gx = hit[0]; g.gy = hit[1];
      placed.push(g);
    });
    /* ③ 落回画布坐标 */
    for (const g of placed) for (const id of g.ids) {
      const nd = byId[id];
      nd.x = ccx + g.gx + g.P[id][0];
      nd.y = ccy + g.gy + g.P[id][1];
    }
    /* ④ 视图自适应：内容比画布大就整体缩小，否则保持 1:1 居中（不做放大会失真） */
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of r.nodes) {
      const rr = rad[n.id];
      minX = Math.min(minX, n.x - rr); maxX = Math.max(maxX, n.x + rr);
      minY = Math.min(minY, n.y - rr); maxY = Math.max(maxY, n.y + rr);
    }
    const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY), pad = 24;
    _rel.k = Math.max(0.12, Math.min(1, (W - pad * 2) / bw, (H - pad * 2) / bh));
    _rel.tx = W / 2 - ((minX + maxX) / 2) * _rel.k;
    _rel.ty = H / 2 - ((minY + maxY) / 2) * _rel.k;
    relPersist('已按关系整理：有关系的节点聚成一块、块间不重叠，并尽量减少连线交叉' + (blocks.length > 1 ? '（共 ' + blocks.length + ' 组）' : ''));
    relPaint();
  }
  async function relClear() {
    const r = relData();
    if (!r.nodes.length && !r.edges.length) { toast('关系网已为空', 'ok'); return; }
    if (!(await appConfirm('清空关系网', '清空整张关系网？将删除全部节点与连线（不可恢复，请先确认）。'))) return;
    relPushUndo();
    r.nodes = []; r.edges = []; _rel.sel = null;
    relPersist('已清空'); relPaint();
  }
    return {
      renderRelations, relPaint, relSeedLayout, relPersist, relAddNode,
      relAddEdge, relSaveNewNode, relSaveNode, relDelNode, relSaveNewEdge, relSaveEdge, relDelEdge,
      relEdgePick, relConfirmEdge, relLayout, relUndo, relClear, relImportEnts, relAiSuggest,
      relToggleList, relListPick, relFilter, relZoomIn, relZoomOut, relFit, relCenter, relClearMulti,
      relToggleAll, relApplyOps, relSetLineLen
    };
  };
})();
