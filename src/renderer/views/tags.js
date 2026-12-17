'use strict';
/* 标签视图（自 app.js 抽出）：全库标签面板、重命名弹窗、合并弹窗与「并入它」弹窗。
 *
 * 契约：加载期只注册工厂；app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 * 真正的数据改写（tagRename / tagMerge / allTags 汇总）仍在 app.js，经 KP 注入调用；
 * 本模块只负责渲染与弹窗编排，因此 S 只读即可满足需要。
 * WB 注册位：tagRenameModal / tagMergeModal / tagMergeInto 三个同名处理器在此注册。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.tags = function (KP) {
    const { q, esc, S, DATA_TYPE, contentInner, toast, allTags, tagRename, tagMerge, escKindParam } = KP;

  /* 全局标签面板（视图） */
  function renderTags() {
    const rows = allTags();
    let html = `<div class="page-title"><h2>标签</h2><span class="hint">全库共 ${rows.length} 个标签 · 点击标签可筛选某类资料 · 支持批量重命名与合并</span></div>`;
    html += `<div class="toolbar">
      <button class="ghost" onclick="WB.go('relations')" title="返回上一页">←</button>
      <span class="grow"></span>
      <button class="ghost" onclick="WB.tagRenameModal()" title="改正标签的拼写或统一叫法">✎ 重命名</button>
      <button class="ghost" onclick="WB.tagMergeModal()" title="把多个同义标签合并为一个">⧉ 合并标签</button>
      <button onclick="WB.addTagGlobal()" title="新建标签并把它加到指定资料">＋ 新建标签</button></div>`;
    if (!rows.length) { html += `<div class="empty">还没有标签。可在编辑人物卡/NPC/怪物时，在「标签/关键词」类字段填写逗号分隔的标签。
      <div class="ei-learn" style="text-align:left;margin:14px auto 0;max-width:460px"><div class="ei-learn-h">这里能做什么</div><ul>
        <li>把散落的资料按标签聚合，开团前快速挑出「这一场要用到的东西」</li>
        <li>点任意标签即按标签筛选，配合全局搜索能秒定位</li>
      </ul></div></div>`; contentInner(html); return; }
    html += `<div class="cardgrid">`;
    for (const r of rows) {
      const kindsBadge = Object.keys(r.used).slice(0, 4).map(k => `<span class="ctag">${DATA_TYPE[k] || k}</span>`).join('');
      const countList = Object.keys(r.used).map(k => r.used[k] + ' 条').join(' · ');
      html += `<div class="card tag-card" data-tag="${esc(r.tag)}">
        <div class="cname"><span class="cnm">＃${esc(r.tag)}</span><span class="ctag">× ${r.count}</span></div>
        <div class="row long"><b>分布</b>${kindsBadge || '<span class="hint">—</span>'} <span class="hint">${countList}</span></div>
        <div class="card-actions">
          <button class="ghost" onclick="WB.tagJump('${escKindParam(r.tag)}')" title="用此标签筛选卡片列表">筛选</button>
          <button class="ghost" onclick="WB.tagRenameModal('${escKindParam(r.tag)}')" title="重命名此标签">✎ 重命名</button>
          <button class="ghost" onclick="WB.tagMergeInto('${escKindParam(r.tag)}')" title="把此标签并入另一个">并入它</button>
        </div></div>`;
    }
    html += `</div>`;
    contentInner(html);
  }
  function tagRenameModal(pre) {
    const rows = allTags();
    const op = pre ? `<option value="${esc(pre)}" selected>${esc(pre)}</option>` : '';
    const opts = op + rows.map(r => `<option value="${esc(r.tag)}">${esc(r.tag)}（×${r.count}）</option>`).join('');
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>重命名标签</h3>
      <div class="note">选择要修改的标签，输入新名称。纠正拼写后全库所有引用此标签的资料会自动更新。</div>
      <div class="row full"><label>旧标签</label><select id="tagRenameOld">${opts}</select></div>
      <div class="row full"><label>新标签名</label><input id="tagRenameNew" placeholder="输入新名称"></div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button><button id="tagRenameOk">重命名</button></div>`;
    mask.hidden = false;
    q('tagRenameOk').onclick = () => { const o = q('tagRenameOld').value; const n = q('tagRenameNew').value.trim(); if (!n) { toast('请输入新标签名', 'err'); return; } tagRename(o, n); };
  }
  function tagMergeInto(src) {
    const rows = allTags().filter(r => r.tag !== src);
    const opts = rows.map(r => `<option value="${esc(r.tag)}">${esc(r.tag)}（×${r.count}）</option>`).join('') || '<option value="">（没有其他标签）</option>';
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>把 ＃${esc(src)} 并入…</h3>
      <div class="note">选择目标标签，#${esc(src)} 会被替换为目标标签，合并后不再存在独立标签。</div>
      <div class="row full"><label>目标标签</label><select id="tagMergeTarget">${opts}</select></div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button><button id="tagMergeOk">合并</button></div>`;
    mask.hidden = false;
    q('tagMergeOk').onclick = () => { const t = q('tagMergeTarget').value; if (!t) return; tagMerge(t, [src]); };
  }
  function tagMergeModal() {
    const rows = allTags();
    const opts = rows.map(r => `<option value="${esc(r.tag)}">${esc(r.tag)}（×${r.count}）</option>`).join('') || '<option value="">（暂无标签）</option>';
    const mask = q('modalMask'); const box = q('modalBox');
    box.innerHTML = `<h3>合并标签</h3>
      <div class="note">把多个同义标签合并为一个。被合并的标签从全库移除，统一改为目标标签。</div>
      <div class="row full"><label>保留的标签（目标）</label><select id="tagMergeDst">${opts}</select></div>
      <div class="row full"><label>待合并标签（可多选）</label><select id="tagMergeSrcs" multiple size="6">${opts}</select></div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">取消</button><button id="tagMergeOk">合并</button></div>`;
    mask.hidden = false;
    q('tagMergeOk').onclick = () => {
      const dst = q('tagMergeDst').value; const srcs = Array.from(q('tagMergeSrcs').selectedOptions).map(o => o.value);
      if (!dst || !srcs.length) { toast('请选择目标和至少一个待合并标签', 'err'); return; }
      if (srcs.includes(dst)) { toast('目标标签不能同时在待合并列表里', 'err'); return; }
      tagMerge(dst, srcs);
    };
  }

    return {
      renderTags, tagRenameModal, tagMergeModal, tagMergeInto,
      /* WB 注册位：只覆盖 app.js 已声明的同名键 */
      wb: { tagRenameModal, tagMergeModal, tagMergeInto }
    };
  };
})();
