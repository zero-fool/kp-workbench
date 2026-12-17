'use strict';
/* 记录润色视图（自 app.js 抽出）：跑团记录 AI 润色、批量润色写回日志「润色稿」字段、
 * 基于日志生成 Markdown 战报、导出 txt / md。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - AI 调用仍走既有 preload 通道（aiPolish / aiPolishBatch），本模块不改提示词与调用链；
 *  - S 是只读视图：只读 S.settings / S.data.entities.logs，写入仅限日志条目的 polished 字段
 *    （嵌套对象原地改）与 persist() 落盘，存储口径与抽出前一致。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.polish = function (KP) {
    const { q, contentInner, S, toast, val, persist, renderDataView, appConfirm } = KP;

  /* ========== 记录润色 → 导出 txt ========== */
  function renderPolish() {
    let html = `<div class="page-title"><h2>记录润色</h2><span class="hint">粘贴跑团记录，AI 补全背景润色成一篇小文章，可导出为 .txt</span></div>
      <div class="setgrid"><div class="setcard">
        <div class="row"><label>记录标题（可选）</label><input id="polTitle" placeholder="如：第 3 次团 · 雾蚀带之夜"></div>
        <div class="row"><label>跑团记录正文</label><textarea id="polText" rows="10" placeholder="粘贴你的跑团记录…"></textarea></div>
        <div class="toolbar">
          <button onclick="WB.polishRun()">✍ 润色成文（AI）</button>
          <button class="ghost" onclick="WB.buildBattleReport()">⚒ 生成战报（基于日志）</button>
          <span class="grow"></span><span class="hint" id="polState"></span></div>
        <div class="row"><label>润色结果 / 生成的战报</label><textarea id="polOut" rows="12" placeholder="润色后或生成的战报将显示在这里…"></textarea></div>
        <div class="toolbar" style="justify-content:flex-end">
          <button class="ghost" onclick="WB.polishExport()">⬇ 导出 .txt</button>
          <button class="ghost" onclick="WB.polishExportMd()">⬇ 导出 .md</button>
        </div>
      </div></div>`;
    contentInner(html);
  }
  async function polishRun() {
    const t = q('polText').value.trim();
    if (!t) { toast('请先粘贴记录正文', 'err'); return; }
    q('polState').textContent = '润色中，请稍候…';
    try {
      const r = await window.api.aiPolish([t, val('polTitle') || '']);
      q('polOut').value = (r && r.content) || r || '';
      q('polState').textContent = '完成，可导出。';
    } catch (e) {
      q('polState').textContent = '';
      toast('润色失败：' + ((e && e.message) || e), 'err');
    }
  }
  function polishText() {
    const body = (q('polOut') && q('polOut').value.trim()) || (q('polText') ? q('polText').value.trim() : '');
    const title = (val('polTitle') || '跑团记录').trim();
    if (!body) return '';
    const head = title + '\n\n（本文章由「KP 跑团工作台 · 记录润色」整理，背景世界：' + ((S.settings && S.settings.appName) || '残火纪') + '）\n\n';
    return head + body + '\n';
  }
  /* B1 批量润色：把全部日志（或查看更多里的日志）逐条交给 AI 润色，结果写回对应日志的 polished 字段 */
  async function polishLogs(kind) {
    if (kind !== 'logs') return;
    const arr = S.data.entities.logs || [];
    const selSet = (S.batchMode && S._sel && S._sel.logs) ? S._sel.logs : null;
    const items = arr
      .filter(x => !selSet || selSet[x.id])
      .map(x => ({ key: x.id, title: x.name || x.title || '跑团记录', text: logPlain(x) }))
      .filter(x => x.text);
    if (!items.length) { toast('没有可选日志（或已选日志都无正文），请先登记日志', 'err'); return; }
    const style = ((S.settings && S.settings.narrStyle) || '').trim();
    if (!(await appConfirm('AI 批量润色', '将对 ' + items.length + ' 条日志逐条调用 AI 润色（约需部分时间）。润色结果会写入各日志的「润色稿」字段，保留原文。继续？'))) return;
    toast('批量润色开始（0/' + items.length + '）…');
    try {
      const r = await window.api.aiPolishBatch({ items, style });
      if (!r || !r.ok) { toast((r && r.error) || '批量润色失败', 'err'); return; }
      let n = 0;
      for (const out of (r.items || [])) {
        const log = (S.data.entities.logs || []).find(x => x.id === out.key);
        if (out.ok && out.text && log) { log.polished = out.text; n++; }
      }
      persist();
      toast('批量润色完成：' + n + '/' + items.length + ' 条已写入「润色稿」', n ? 'ok' : 'err');
      renderDataView('logs');
    } catch (e) { toast('批量润色失败：' + ((e && e.message) || e), 'err'); }
  }
  /* 把一条日志拼成可润色的纯文本（正文=摘要+钩子+备注） */
  function logPlain(x) {
    return [x.summary, x.hook, x.note].filter(v => typeof v === 'string' && v.trim()).join('\n');
  }
  /* 基于已登记日志生成 Markdown 战报 */
  function buildBattleReport() {
    const logs = (S.data.entities.logs || []).filter(x => x.name || x.title);
    if (!logs.length) { toast('暂无可生成的日志，请先在「日志」里登记开团记录', 'err'); return; }
    let md = `# ${worldLabel()} · 跑团战报\n\n`;
    md += `> 由「KP 跑团工作台」根据日志自动整理 · 生成于 ${new Date().toLocaleDateString('zh-CN')}\n\n`;
    md += `## 团一览\n\n`;
    md += `共收录 ${logs.length} 场（次）记录。\n\n`;
    logs.forEach((l, i) => {
      md += `## ${i + 1}. ${l.name || l.title || '未命名'}\n\n`;
      if (l.when) md += `- **开团日期**：${l.when}\n`;
      if (l.status) md += `- **状态**：${l.status}\n`;
      if (Array.isArray(l.actors) && l.actors.length) md += `- **出场角色**：${l.actors.join('、')}\n`;
      if (l.summary) md += `\n${l.summary}\n`;
      if (l.hook) md += `\n**当前钩子/任务**：${l.hook}\n`;
      if (l.note) md += `\n备注：${l.note}\n`;
      md += `\n---\n\n`;
    });
    md += `_战报由工作台生成，可根据回团补全后再次润色导出。_\n`;
    if (q('polOut')) q('polOut').value = md;
    q('polState').textContent = '战报告成，可导出 .md 或 .txt。';
  }
  function worldLabel() { return (S.settings && S.settings.appName) || '残火纪'; }
  async function polishExportMd() {
    const c = (q('polOut') && q('polOut').value.trim()) || '';
    if (!c) { toast('没有可导出的内容，请先润色或生成战报', 'err'); return; }
    const safe = ((val('polTitle') || '跑团战报').trim() || '跑团战报').replace(/[\\/:*?"<>|]/g, '_');
    const r = await window.api.saveMarkdown(safe + '.md', c);
    if (r && r.ok) toast('已导出：' + r.path, 'ok');
    else if (r && r.canceled) {}
    else toast('导出失败', 'err');
  }
  async function polishExport() {
    const c = polishText();
    if (!c) { toast('没有可导出的内容，请先输入记录或润色', 'err'); return; }
    const safe = ((val('polTitle') || '跑团记录').trim() || '跑团记录').replace(/[\\/:*?"<>|]/g, '_');
    const r = await window.api.saveText(safe + '.txt', c);
    if (r && r.ok) toast('已导出：' + r.path, 'ok');
    else if (r && r.canceled) {}
    else toast('导出失败', 'err');
  }

    return { renderPolish, polishRun, polishText, polishLogs, logPlain, buildBattleReport, worldLabel, polishExportMd, polishExport };
  };
})();
