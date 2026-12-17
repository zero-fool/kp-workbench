'use strict';
/* 动效运行时（P6）—— 只负责「何时算关完」，节奏参数全部在 styles.css 的令牌里。
 *
 * 为什么需要它：CSS 能表达入场，但 `hidden` 是瞬时的，元素一旦隐藏就播不了出场。
 * 这里把「逻辑关闭」与「视觉卸除」拆开：
 *   · 逻辑关闭（Promise 结算 / Esc 出栈 / 焦点回归 / 取消回滚）仍在同一帧同步完成；
 *   · 视觉上先挂 .is-closing 播 140ms 出场，再真正 hidden（animationend 优先，定时器兜底）。
 * 关闭中再次打开会撤销卸除、从当前状态续接入场（可中断），不会「关了又闪回来」。
 *
 * 约束：不持有业务状态、不碰 IPC、不新增 WB 键；reduced-motion 下直接隐藏（0ms）。 */
(function () {
  const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  /* 与 styles.css 的 --dur-* 同源：这里只用于兜底定时器，不作为视觉真值 */
  const D = { press: 80, fast: 140, snap: 180, base: 240, slow: 340, emph: 420 };
  const pending = new WeakMap();   // el → { tid, onEnd }

  function reduce() { return !!(mq && mq.matches); }

  function cancelPending(el) {
    const p = pending.get(el);
    if (!p) return;
    clearTimeout(p.tid);
    el.removeEventListener('animationend', p.onEnd);
    pending.delete(el);
  }

  /* 打开：撤销「关闭中」，清掉待执行的卸除，恢复可见 */
  function open(el) {
    if (!el) return el;
    cancelPending(el);
    el.classList.remove('is-closing');
    el.hidden = false;
    return el;
  }

  /* 关闭：逻辑立即生效；视觉卸除延后一档（默认 fast=140ms），可被 open() 撤销 */
  function close(el, ms) {
    if (!el || el.hidden) return false;
    if (el.classList.contains('is-closing')) return false;   // 幂等：关闭中重复调用不重排
    if (reduce()) { el.hidden = true; return true; }
    el.classList.add('is-closing');
    const dur = ms || D.fast;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      cancelPending(el);
      /* 期间被 open() 撤销过：只清类，不再隐藏 */
      if (!el.classList.contains('is-closing')) return;
      el.classList.remove('is-closing');
      el.hidden = true;
    };
    const onEnd = (ev) => { if (ev.target === el) finish(); };
    el.addEventListener('animationend', onEnd);
    pending.set(el, { tid: setTimeout(finish, dur + 60), onEnd });
    return true;
  }

  /* 通用出场：用于不靠 hidden 的元素（toast 等），播完回调由调用方决定去留 */
  function exit(el, done, ms) {
    if (!el) { if (done) done(); return; }
    if (reduce() || !el.isConnected) { if (done) done(); return; }
    el.classList.add('is-closing');
    let fin = false;
    const finish = () => {
      if (fin) return;
      fin = true;
      clearTimeout(tid);
      el.removeEventListener('animationend', onEnd);
      el.classList.remove('is-closing');
      if (done) done();
    };
    const onEnd = (ev) => { if (ev.target === el) finish(); };
    el.addEventListener('animationend', onEnd);
    const tid = setTimeout(finish, (ms || D.fast) + 60);
  }

  function closing(el) { return !!(el && el.classList.contains('is-closing')); }
  /* 真正「开着」＝可见且不在出场中；Esc 层级、焦点圈闭、回焦判定都用它 */
  function isOpen(el) { return !!(el && !el.hidden && !closing(el)); }

  /* 关闭中又被打开（`hidden=false` 由各调用方直接写）：撤销待卸除，避免「关了又消失」。
   * 用一处属性观察覆盖全部打开点，调用方不必逐个改成 open()。 */
  if (typeof MutationObserver === 'function') {
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        const el = m.target;
        if (el && el.hidden === false && el.classList && el.classList.contains('is-closing')) {
          cancelPending(el);
          el.classList.remove('is-closing');
        }
      }
    });
    const boot = () => obs.observe(document.documentElement, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    if (document.documentElement) boot(); else document.addEventListener('DOMContentLoaded', boot, { once: true });
  }

  window.KPMotion = { D, reduce, open, close, exit, closing, isOpen, version: 1 };
})();
