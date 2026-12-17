'use strict';
/* 渲染层共享上下文（KP）与视图模块注册器 —— P5-0
 *
 * 背景：app.js 是唯一的闭包宿主，视图模块（views/*.js）在加载期只注册工厂函数，
 * 由这里在 DOMContentLoaded 时用同一份运行期状态与方法水合成实例。此前这段水合逻辑
 * 内联在 app.js 的 hydrateViews() 里，P5 起收口到本文件，做到「只增不改」：
 *   · 水合面的键（q/esc/escJs/contentInner/toast/persist/S…）与原来完全一致；
 *   · 模块拿到的 S 改为只读视图：读自由、写必须走 KP.set / KP.del，
 *     跨模块不再能直接改 app.js 闭包里的共享状态；
 *   · 新增 WB 注册位：模块可通过导出的 wb 表把同名处理器注册到 window.WB，
 *     只覆盖已有键、不新增键名，wiring-audit 的 WB 键数保持 321。
 *
 * 本文件必须在 app.js 之前加载（index.html 的 core/ctx.js），但真正水合仍由 app.js
 * 在 DOMContentLoaded 时调用 KPCtx.hydrate(deps) 触发。 */
(function () {
  const KP_KEYS = ['q', 'esc', 'escJs', 'contentInner', 'toast', 'persist', 'S', 'uid', 'CH', 'APP_VERSION', 'CHANGELOG', 'updaterApi', 'updHumanSize', 'DATA_TYPE', 'STATS_K'];
  /* 待挂载的 WB 处理器：{ owner, key, fn }。app.js 的 window.WB 字面量是接线审计的
   * 唯一「键定义」来源，因此这里只允许覆盖已存在的键，绝不新增（避免审计键数漂移）。 */
  let _wbPending = [];
  let _wbOwner = Object.create(null);
  let _KP = null;

  /* 只读视图：顶层读透传；顶层写/删直接报错并指明替代写法，嵌套对象仍是同一份引用（读为主）。 */
  function readonlyState(S, label) {
    if (!S || typeof S !== 'object') return S;
    return new Proxy(S, {
      get(t, p) { return Reflect.get(t, p); },
      set(t, p) {
        throw new Error('KP.S 是只读视图：模块请改用 KP.set(' + JSON.stringify(String(p)) + ', value) 写共享状态（' + label + '）');
      },
      deleteProperty(t, p) {
        throw new Error('KP.S 是只读视图：模块请改用 KP.del(' + JSON.stringify(String(p)) + ')（' + label + '）');
      }
    });
  }

  function wbReg(owner, table) {
    if (!table || typeof table !== 'object') return [];
    const keys = [];
    for (const k of Object.keys(table)) {
      if (typeof table[k] !== 'function') continue;
      _wbPending.push({ owner: owner || 'unknown', key: k, fn: table[k] });
      keys.push(k);
    }
    if (window.WB) flushWB();
    return keys;
  }

  /* 把待挂载处理器写进 window.WB：仅覆盖已有键（键名不变），未知键只告警不落地。 */
  function flushWB() {
    const WB = window.WB;
    if (!WB) return [];
    const done = [];
    for (const it of _wbPending) {
      if (!Object.prototype.hasOwnProperty.call(WB, it.key)) {
        console.warn('[KPCtx] WB 无此键，已跳过注册（键名须先由 app.js 声明）：' + it.key + ' ← ' + it.owner);
        continue;
      }
      if (_wbOwner[it.key] && _wbOwner[it.key] !== it.owner) console.warn('[KPCtx] WB.' + it.key + ' 被 ' + it.owner + ' 覆盖（原 ' + _wbOwner[it.key] + '）');
      WB[it.key] = it.fn;
      _wbOwner[it.key] = it.owner;
      done.push(it.key);
    }
    _wbPending = _wbPending.filter(it => done.indexOf(it.key) < 0);
    return done;
  }

  /* 水合：接收 app.js 传入的运行期依赖，返回注入给视图模块的 KP。
   * 返回值同时挂到 window.KP，保持既有模块（stats/help/runlog/changelog）的取用方式。 */
  function hydrate(deps) {
    const raw = deps || {};
    const miss = KP_KEYS.filter(k => raw[k] === undefined);
    if (miss.length) throw new Error('[KPCtx] 水合缺少必要依赖：' + miss.join(', '));
    const S = raw.S;
    const KP = Object.assign({}, raw);
    KP.S = readonlyState(S, 'core/ctx');
    KP.set = function (k, v) { S[k] = v; return v; };
    KP.del = function (k) { delete S[k]; };
    KP.wbReg = wbReg;
    KP._raw = S;   // 仅供 app.js 侧联调自检（模块请勿使用）
    _KP = KP;
    window.KP = KP;

    const reg = window.KPViews || {};
    for (const k of Object.keys(reg)) {
      if (typeof reg[k] !== 'function') continue;
      const inst = reg[k](KP);
      reg[k] = inst;
      if (inst && typeof inst === 'object' && inst.wb) wbReg(k, inst.wb);
    }
    flushWB();
    return KP;
  }

  window.KPCtx = {
    version: 1,
    hydrate,
    wbReg,
    flushWB,
    /* 自检用：当前 KP 与 WB 注册归属（P5 自检脚本读取） */
    current() { return _KP; },
    wbOwners() { return Object.assign({}, _wbOwner); }
  };
})();
