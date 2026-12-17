'use strict';
/* 开团模式（集中驾驶舱）视图（自 app.js 抽出）：U0-1 的全屏布局与 P3-N1 的紧凑版。
 * 一屏聚合开团当下最常用的四件事：当前幕 + 待兑现伏笔 / 遭遇战 / 快捷骰 / 常用收藏。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - _gmMode 仍属 app.js 闭包（gmEnter / gmExit / toggleGmMode 在那边），本模块只经
 *    KP.gmModeOn() 读取，用于同步 body.gm-on 与顶栏按钮态；
 *  - 当前幕 / 遭遇战 / 快捷骰三块的渲染与数据动作仍在 app.js（与进度落盘、遭遇流水、
 *    投骰记录耦合更紧），经 KP 注入调用，本模块只做布局编排；
 *  - 收藏抽屉（≤1100px 收进 ⋯）与宽屏右下格共用同一段 gmFavBody()，行为不变。
 * P3 验收口径保持不变：>1100 为 2×2 网格；≤1100 左列当前幕占两行、右列遭遇战/快捷骰，
 * 收藏进抽屉；三档 scrollH-clientH=0，首屏四卡全部可见。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.gm = function (KP) {
    const {
      q, esc, contentInner, S, DATA_TYPE, KINDS, favIds, trunc, gmPeople,
      scriptSceneProg, scriptClueStates, scriptStLabel,
      gmScriptBox, gmEncPanel, gmDicePanel, closeAllMenus, gmModeOn
    } = KP;

  function applyGmClass() {
    const on = !!gmModeOn();
    if (document.body) document.body.classList.toggle('gm-on', on);
    const btn = q('btnGmMode');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.title = on ? '退出开团模式（F2）' : '开团模式（F2）：一屏聚合 当前幕 / 待兑现伏笔 / 遭遇战 / 快捷骰 / 常用收藏';
    }
    const lab = q('gmBtnLabel');
    if (lab) lab.textContent = on ? '退出开团' : '开团';
  }
  /* 当前幕 + 待兑现伏笔
   * P3-N1：只留幕名 / 进度 / 人物 / 3 条线索；时间、地点、道具移到「分幕」页与剧本原文；
   * 未兑现伏笔放进卡内滚动区（.gm-pend），幕数再多也不会把整页顶出屏幕。 */
  function gmScenePanel(box) {
    if (!box) {
      return `<section class="gm-card gm-scene">
        <div class="gm-card-h"><b>🎬 当前幕</b></div>
        <div class="empty">还没有剧本分幕。到「原始文本」导入团本后点「🎬 剧本分幕」，这里就会出现当前幕、人物与线索。
          <div class="toolbar" style="margin-top:10px;justify-content:flex-start"><button onclick="WB.go('rawtext')">去导入 / 分幕</button></div></div>
      </section>`;
    }
    const scenes = box.scenes, st = box.st, i = st.nowIdx;
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    let h = `<section class="gm-card gm-scene">
      <div class="gm-card-h"><b>🎬 当前幕</b><span class="gm-pos">${i >= 0 ? (i + 1) : 0}/${st.total}</span><span class="grow"></span>
        <span class="hint">已完成 ${st.done}/${st.total} 幕 · ${pct}%</span></div>
      <div class="gm-bar"><i style="width:${pct}%"></i></div>`;
    if (i >= 0 && scenes[i]) {
      const sc = scenes[i];
      const clueArr = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim());
      const clueSt = scriptClueStates(box.prog, i, clueArr);
      const ppl = gmPeople(sc);
      h += `<div class="gm-now"><b>第 ${i + 1} 幕 · ${esc(sc.title || '未命名')}</b>
        <span class="gm-st">${esc(scriptStLabel(scriptSceneProg(box.prog, i).st))}</span></div>`;
      h += `<div class="gm-line"><span class="gm-k">出场</span><span class="gm-people" title="${esc(ppl.join('、') || '未明示')}">${ppl.length ? ppl.map(esc).join('、') : '<span class="hint">未明示</span>'}</span></div>`;
      if (clueSt.length) {
        h += `<div class="gm-cluelist">${clueSt.slice(0, 3).map((c, ci) => `<label class="gm-clue${c.done ? ' on' : ''}" title="勾选表示该伏笔已向玩家兑现"><input type="checkbox" ${c.done ? 'checked' : ''} onchange="WB.scriptToggleClue(${i},${ci})"><span>${esc(c.text)}</span></label>`).join('')}
          ${clueSt.length > 3 ? `<span class="hint">本幕还有 ${clueSt.length - 3} 条线索，见「分幕」页</span>` : ''}</div>`;
      } else {
        h += `<div class="hint">本幕未标注线索 / 伏笔</div>`;
      }
    } else {
      h += `<div class="empty">全部幕已完成。可重开进度，或导入新团本。</div>
        <div class="toolbar" style="margin-top:8px"><button class="ghost small" onclick="WB.scriptReset()">重开进度</button></div>`;
    }
    h += `<div class="gm-sub">未兑现伏笔 ${st.pending.length} 条</div>
      <div class="gm-scroll gm-pend">`;
    if (st.pending.length) {
      h += `<div class="gm-chips">` + st.pending.map(p =>
        `<span class="gm-chip" title="第 ${p.scene} 幕 · ${esc(p.title)}：${esc(p.text)}" onclick="WB.scriptJump(${p.scene - 1})" tabindex="0" role="button">第${p.scene}幕 · ${esc(trunc(p.text, 16))}</span>`).join('') + `</div>`;
    } else {
      h += `<div class="hint">${st.cluesTotal ? '伏笔已全部兑现，可安心推进。' : '本剧本未标注线索/伏笔。'}</div>`;
    }
    h += `</div>`;
    if (i >= 0 && scenes[i]) {
      h += `<div class="toolbar gm-acts">
        ${i > 0 ? `<button class="ghost small" onclick="WB.gmSceneGo(${i - 1})" title="把上一幕设为进行中">◀ 上一幕</button>` : ''}
        ${i < scenes.length - 1 ? `<button class="small" onclick="WB.gmSceneGo(${i + 1})" title="推进到下一幕：当前幕自动收尾为已完成">下一幕 ▶</button>` : `<span class="hint">已到最后一幕</span>`}
        <span class="grow"></span>
        <button class="ghost small" onclick="WB.gmSceneDetail()" title="打开只读「分幕」页：左列全部幕、右侧本幕详情">🎬 分幕详情</button>
        <button class="ghost small" onclick="WB.scriptChecklist()" title="把本幕要素与待兑现伏笔整理成提示词，填入侧栏对话">📋 本幕清单</button></div>`;
    }
    h += `</section>`;
    return h;
  }
  /* 常用收藏：卡面（宽屏）与顶栏 ⋯ 抽屉（≤1100）共用同一段内容 */
  function gmFavBody() {
    const chips = [];
    for (const k of KINDS) for (const id of favIds(k)) {
      const it = (S.data.entities[k] || []).find(x => x.id === id);
      if (!it) continue;
      const nm = it.name || it.title || '未命名';
      chips.push(`<span class="gm-chip" onclick="WB.go('${k}')" tabindex="0" role="button" title="${esc(DATA_TYPE[k])} · ${esc(nm)}">${esc(nm)}<span class="gm-chip-k">${esc(DATA_TYPE[k])}</span></span>`);
    }
    return chips.length ? `<div class="gm-chips">${chips.join('')}</div>`
      : '<div class="hint">还没有收藏。在资料卡右上角点 ☆ 收藏，常用的卡就会出现在这里，开团时一键直达。</div>';
  }
  function gmFavPanel() {
    const n = KINDS.reduce((s, k) => s + favIds(k).length, 0);
    return `<section class="gm-card gm-fav">
      <div class="gm-card-h"><b>★ 常用收藏</b><span class="grow"></span><span class="hint">${n} 条</span></div>
      <div class="gm-scroll">${gmFavBody()}</div>
    </section>`;
  }
  /* ≤1100：常用收藏收进顶栏 ⋯ 抽屉（宽屏仍留在网格右下格） */
  function gmFavMore() {
    const m = q('gmFavDrawer'); if (!m) return;
    const open = m.hidden !== true;
    closeAllMenus();
    if (!open) {
      m.hidden = false;
      const b = q('gmMoreBtn'); if (b) b.setAttribute('aria-expanded', 'true');
    }
  }
  function closeGmFav() {
    const m = q('gmFavDrawer'); if (m) m.hidden = true;
    const b = q('gmMoreBtn'); if (b) b.setAttribute('aria-expanded', 'false');
  }
  function renderGM() {
    let html = `<div class="gm-shell">
      <div class="gm-top">
        <span class="gm-live">开团模式</span>
        <span class="hint gm-top-hint">一屏完成常用操作 · F2 或右侧「退出开团」返回常规布局</span>
        <span class="grow"></span>
        <div class="toolbar gm-quick">
          <button class="ghost small" onclick="WB.openPalette()">⌘ 命令面板</button>
          <button class="ghost small" onclick="WB.openQuickNote()">📝 便签</button>
          <button class="ghost small" onclick="WB.go('maps')">🗺 地图</button>
          <button class="ghost small" onclick="WB.go('logs')">🕮 日志</button>
          <button class="ghost small" onclick="WB.go('search')">⌕ 搜索</button>
          <div class="more-anchor gm-fav-anchor">
            <button class="ghost small gm-more" id="gmMoreBtn" aria-haspopup="true" aria-expanded="false" onclick="WB.gmFavMore()" title="常用收藏（窄屏收进这里）">⋯</button>
            <div class="more-menu gm-favmenu" id="gmFavDrawer" hidden onclick="WB.closeGmFav()">
              <div class="gm-favmenu-h">★ 常用收藏</div>${gmFavBody()}
            </div>
          </div>
          <button class="ghost small" onclick="WB.gmExit()">✕ 退出开团</button>
        </div>
      </div>
      <div class="gm-body"><div class="gm-grid">
        ${gmScenePanel(gmScriptBox())}
        ${gmEncPanel()}
        ${gmDicePanel()}
        ${gmFavPanel()}
      </div></div>
    </div>`;
    contentInner(html);
    const c = q('content'); if (c) c.classList.add('gm-mode');
  }

    return { renderGM, gmScenePanel, applyGmClass, gmFavBody, gmFavPanel, gmFavMore, closeGmFav };
  };
})();
