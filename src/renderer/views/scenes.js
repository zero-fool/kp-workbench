'use strict';
/* 分幕独立页（自 app.js 抽出）：P3-N2 的「备团与复盘 · 第 6 页签」。
 * 左列 258px 分幕列表 + 右侧当前幕详情，专给「备团时通读一遍」用。
 *
 * 严格只读：数据只来自 S.rawScript.scenes 与 scriptProgRead（只算不写），
 * 选幕只改本模块内存里的 _scenePick，不落盘、不新增存储字段；
 * 需要改状态 / 勾线索时给明确出口（剧本原文 · 设为当前 / 回开团台）。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合；
 * S 是只读视图，本模块对 S 没有任何写入。P4-4 的增量追加（>150 幕首屏 60 幕、
 * 滚到底再 60 幕）与选中幕自动铺到可见位置的行为保持不变。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.scenes = function (KP) {
    const {
      q, esc, contentInner, S, gmPeople, renderInline,
      scriptProgRead, scriptStats, scriptSceneProg, scriptClueStates, scriptStLabel
    } = KP;

  let _scenePick = -1;
  let scAsideScroll = null;   // 分幕列表增量追加的滚动回调（重进视图先解绑）
  function scenePick(idx) {
    _scenePick = Math.max(0, Number(idx) || 0);
    if (S.view === 'scenes') renderScenes();
  }
  function sceneStatusCounts(script, prog) {
    const st = scriptStats(script, prog);
    return st;
  }
  function sceneDetailHtml(sc, i, total, prog) {
    const e = scriptSceneProg(prog, i);
    const loc = (Array.isArray(sc.location) ? sc.location : []).map(String).filter(Boolean);
    const ppl = gmPeople(sc);
    const props = (Array.isArray(sc.props) ? sc.props : []).map(String).filter(Boolean);
    const clues = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim());
    const clueSt = scriptClueStates(prog, i, clues);
    const plot = String(sc.plot || '').trim();
    return `<div class="sc-dhead">
      <div class="sc-dno">第 ${i + 1} / ${total} 幕</div>
      <h2 class="sc-dtitle">${esc(sc.title || '未命名')}</h2>
      <span class="gm-st">${esc(scriptStLabel(e.st))}</span>
    </div>
    <div class="sc-meta">
      ${sc.time ? `<div class="sc-mrow"><span class="sc-mk">时间</span><span>${esc(sc.time)}</span></div>` : ''}
      <div class="sc-mrow"><span class="sc-mk">地点</span><span>${loc.length ? loc.map(esc).join('、') : '<span class="hint">未明示</span>'}</span></div>
      <div class="sc-mrow"><span class="sc-mk">出场</span><span>${ppl.length ? ppl.map(esc).join('、') : '<span class="hint">未明示</span>'}</span></div>
      <div class="sc-mrow"><span class="sc-mk">道具/机关</span><span>${props.length ? props.map(esc).join('、') : '<span class="hint">无</span>'}</span></div>
    </div>
    ${plot ? `<div class="sc-sec"><div class="sc-sec-h">剧情经过</div><div class="sc-plot">${renderInline(plot)}</div></div>` : ''}
    <div class="sc-sec"><div class="sc-sec-h">关键线索 / 伏笔<span class="hint">（兑现 ${clueSt.filter(c => c.done).length}/${clueSt.length}，只读）</span></div>
      ${clueSt.length ? `<ul class="sc-clues">${clueSt.map(c => `<li class="sc-clue${c.done ? ' on' : ''}"><span class="sc-ck">${c.done ? '☑' : '☐'}</span><span>${esc(c.text)}</span></li>`).join('')}</ul>` : '<div class="hint">本幕未标注线索 / 伏笔</div>'}
    </div>
    ${e.note ? `<div class="sc-sec"><div class="sc-sec-h">现场备注</div><div class="sc-note">${esc(e.note)}</div></div>` : ''}
    <div class="sc-readonly">本页只读：不会写入任何数据。需要改状态 / 勾线索请到「剧本原文」或开团台。</div>
    <div class="toolbar sc-acts">
      <button class="ghost small" onclick="WB.scriptJump(${i})">在剧本原文中定位</button>
      <button class="ghost small" onclick="WB.gmEnter()">回开团台</button>
    </div>`;
  }
  function renderScenes() {
    const script = S.rawScript;
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    if (!scenes.length) {
      contentInner(`<div class="sc-wrap"><div class="sc-empty">
        <div class="empty">还没有剧本分幕。到「剧本原文」导入团本并点「🎬 剧本分幕」，分幕结果会按幕列在这里（本页只读）。
          <div class="toolbar" style="margin-top:12px;justify-content:center"><button onclick="WB.go('rawtext')">去导入 / 分幕</button></div></div>
      </div></div>`);
      q('content').classList.add('sc-mode');
      return;
    }
    const prog = scriptProgRead(script);
    const st = sceneStatusCounts(script, prog);
    if (_scenePick < 0 || _scenePick >= scenes.length) _scenePick = st.nowIdx >= 0 ? st.nowIdx : 0;
    const itemHTML = (sc, i) => {
      const e = scriptSceneProg(prog, i);
      const clueN = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim()).length;
      const doneN = scriptClueStates(prog, i, (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim())).filter(c => c.done).length;
      return `<button class="sc-item st-${e.st}${i === _scenePick ? ' on' : ''}" onclick="WB.scenePick(${i})" title="${esc(sc.title || '')}">
        <span class="sc-no">第 ${i + 1} 幕</span>
        <span class="sc-nm">${esc(sc.title || '未命名')}</span>
        <span class="sc-badges"><span class="sc-st st-${e.st}">${esc(scriptStLabel(e.st))}</span>${clueN ? `<span class="sc-clueb">伏笔 ${doneN}/${clueN}</span>` : ''}</span>
      </button>`;
    };
    /* P4-4：分幕多时（>150）只先渲染首屏 60 幕，滚到底再追加 60 幕；
     * 选中幕若在未渲染段（如从开团台跳进第 200 幕），首屏先铺到包含它为止。 */
    const SC_THRESHOLD = 150, SC_STEP = 60;
    let scShown = scenes.length > SC_THRESHOLD ? Math.min(scenes.length, Math.max(SC_STEP, _scenePick + 1)) : scenes.length;
    const list = scenes.slice(0, scShown).map((sc, i) => itemHTML(sc, i)).join('');
    const cur = scenes[_scenePick] || {};
    contentInner(`<div class="sc-wrap">
      <aside class="sc-list" id="scList">
        <div class="sc-list-h">分幕列表<span class="hint">共 ${scenes.length} 幕 · 已完成 ${st.done}</span></div>
        ${list}
      </aside>
      <main class="sc-main">${sceneDetailHtml(cur, _scenePick, scenes.length, prog)}</main>
    </div>`);
    q('content').classList.add('sc-mode');
    if (scShown < scenes.length) {
      const aside = q('scList');
      if (scAsideScroll) aside.removeEventListener('scroll', scAsideScroll);
      scAsideScroll = () => {
        if (!document.body.contains(aside) || scShown >= scenes.length) return;
        if (aside.scrollTop + aside.clientHeight < aside.scrollHeight - 240) return;
        const from = scShown;
        scShown = Math.min(scenes.length, scShown + SC_STEP);
        const box = document.createElement('div');
        box.innerHTML = scenes.slice(from, scShown).map((sc, k) => itemHTML(sc, from + k)).join('');
        while (box.firstChild) aside.appendChild(box.firstChild);
      };
      aside.addEventListener('scroll', scAsideScroll, { passive: true });
      /* 选中幕位于首屏之外时，进入即滚到它 */
      const selEl = aside.querySelector('.sc-item.on');
      if (selEl) selEl.scrollIntoView({ block: 'center' });
    }
  }

    return { renderScenes, scenePick, sceneDetailHtml, statusCounts: sceneStatusCounts };
  };
})();
