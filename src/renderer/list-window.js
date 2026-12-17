// src/renderer/list-window.js —— P4-1 列表窗口化纯函数（窗口计算 / 边界钳制 / 滚动锚定）
// 双环境：node:test 走 module.exports；renderer 走 <script> 挂 window.WBListWindow。
// 只做纯计算，不碰 DOM：行高由调用方实测后回写，未知行按 est 估算。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.WBListWindow = Object.assign(root.WBListWindow || {}, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* 默认预算：>150 条启用；首屏 60 行；overscan 6；DOM 行数上限 80；基准行高 40（紧凑档 34） */
  const DEFAULTS = { threshold: 150, initial: 60, overscan: 6, maxRows: 80, rowHeight: 40 };

  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

  /* 是否启用窗口化：count 超过阈值才启用（<= 阈值走全量渲染，行为不变） */
  function shouldVirtualize(count, threshold) {
    return num(count, 0) > num(threshold, DEFAULTS.threshold);
  }

  /* 前缀偏移：offs[i] 为前 i 行的累计高度（offs[0]=0，offs[count]=总高）。
   * heights[i] 缺失/非正数时按 est 估算；返回 Float64Array 便于大列表快速索引。 */
  function offsets(count, heights, est) {
    const n = Math.max(0, Math.floor(num(count, 0)));
    const e = num(est, DEFAULTS.rowHeight) > 0 ? num(est, DEFAULTS.rowHeight) : DEFAULTS.rowHeight;
    const offs = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const h = heights && heights[i] > 0 ? heights[i] : e;
      offs[i + 1] = offs[i] + h;
    }
    return offs;
  }

  /* 二分：返回最后一个 offs[i] <= y 的下标（钳到 0..count-1）。
   * y 为内容坐标（0 = 首行顶部）；超出总高时返回最后一行。 */
  function indexAt(offs, y) {
    const count = offs.length - 1;
    if (count <= 0) return 0;
    const target = num(y, 0);
    if (target <= 0) return 0;
    if (target >= offs[count]) return count - 1;
    let lo = 0, hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offs[mid] <= target) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /* 核心：按滚动位置算出要渲染的行区间与上下占位高度。
   * 入参：count / scrollTop（内容坐标，已扣除容器内边距）/ viewportH / heights / est /
   *       overscan / initial（首屏最少行数，仅 scrollTop<=0 时生效）/ maxRows（DOM 行数硬上限）
   * 返回：{start, end, padTop, padBottom, total, first, visible, rows}
   *   first   = 视口第一行下标（滚动锚点用）
   *   visible = 视口内行数
   *   rows    = 实际渲染行数（end-start，≤ maxRows） */
  function computeWindow(o) {
    const opt = o || {};
    const count = Math.max(0, Math.floor(num(opt.count, 0)));
    const offs = offsets(count, opt.heights, opt.est);
    const total = offs[count];
    if (!count) return { start: 0, end: 0, padTop: 0, padBottom: 0, total: 0, first: 0, visible: 0, rows: 0 };

    const vh = Math.max(0, num(opt.viewportH, 0));
    const top = Math.max(0, Math.min(num(opt.scrollTop, 0), Math.max(0, total - vh)));
    const overscan = Math.max(0, Math.floor(num(opt.overscan, DEFAULTS.overscan)));
    const maxRows = Math.max(1, Math.floor(num(opt.maxRows, DEFAULTS.maxRows)));
    const initial = Math.max(0, Math.floor(num(opt.initial, DEFAULTS.initial)));

    const first = indexAt(offs, top);
    const lastVisible = vh > 0 ? indexAt(offs, top + vh - 1) : first;
    const visible = Math.max(1, lastVisible - first + 1);

    let start = Math.max(0, first - overscan);
    let end = Math.min(count, lastVisible + 1 + overscan);
    /* 首屏（未滚动）至少铺 initial 行，避免一屏之外空白 */
    if (top <= 0 && initial > 0) end = Math.max(end, Math.min(count, initial));
    /* DOM 行数硬上限：保留视口附近，优先向两侧对称裁剪；首屏至少要保留 initial 行 */
    if (end - start > maxRows) {
      const want = Math.max(visible + overscan * 2, top <= 0 ? initial : 0);
      const keep = Math.max(1, Math.min(maxRows, count, want));
      let s = Math.max(0, first - Math.floor((keep - visible) / 2));
      s = Math.min(s, Math.max(0, count - keep));
      start = s; end = Math.min(count, s + keep);
    }
    return {
      start, end, padTop: offs[start], padBottom: total - offs[end],
      total, first, visible, rows: end - start
    };
  }

  /* 锚点：把「视口顶部内容坐标 y」换算成 {index, delta}（delta 为该行内部偏移） */
  function anchorOf(offs, y) {
    const target = Math.max(0, num(y, 0));
    const index = indexAt(offs, target);
    return { index, delta: target - offs[index] };
  }

  /* 高度校准后还原滚动位置：让锚点行仍停在视口同一位置。base 为容器内边距补偿。 */
  function scrollForAnchor(offs, anchor, base) {
    if (!anchor) return num(base, 0);
    const i = Math.max(0, Math.min(offs.length - 2 < 0 ? 0 : offs.length - 2, Math.floor(num(anchor.index, 0))));
    return num(base, 0) + offs[i] + num(anchor.delta, 0);
  }

  /* 把实测行高写回缓存：返回 {heights, changed, avg}。
   * measured 与 start 对齐（measured[0] 是 start 行的真实高度）。 */
  function applyMeasured(heights, start, measured) {
    const out = heights || [];
    let changed = false, sum = 0, n = 0;
    for (let i = 0; i < (measured || []).length; i++) {
      const h = measured[i];
      if (!(h > 0)) continue;
      const idx = start + i;
      if (out[idx] !== h) { out[idx] = h; changed = true; }
      sum += h; n++;
    }
    return { heights: out, changed, avg: n ? sum / n : 0 };
  }

  /* DOM 预算自适应：按「每行节点数 × 行数 ≤ budget」反推可渲染行数，不超过 desired */
  function fitRows(budget, nodesPerRow, desired) {
    const b = Math.max(1, num(budget, 400));
    const per = Math.max(1, num(nodesPerRow, 8));
    const want = Math.max(1, Math.floor(num(desired, DEFAULTS.initial)));
    return Math.max(1, Math.min(want, Math.floor(b / per)));
  }

  return {
    DEFAULTS, shouldVirtualize, offsets, indexAt, computeWindow,
    anchorOf, scrollForAnchor, applyMeasured, fitRows
  };
});
