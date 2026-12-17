'use strict';
/* 原始文本 / 剧本分幕视图（自 app.js 抽出）：纯净文本导入与清洗、AI 带团建议、
 * 剧本分幕渲染与开团进度（状态/线索兑现/现场备注）、分块续写与补跑/复核、
 * 单幕重写与版本对比、原文与剧本导出。
 *
 * 契约：加载期只注册工厂，app.js 在 DOMContentLoaded 时以共享上下文 KP 水合。
 *  - S 是只读视图：本模块对「原文/分幕/展示标签」的写入一律走 KP.set
 *    （rawText / rawSuggested / rawScript / rawShow）；嵌套对象（S.settings.scriptProg、
 *    S.data.rawScript.scenes）仍按原引用原地改，持久化口径与数据结构和抽出前一致。
 *  - 脚本语义与 data 结构未改：进度仍写在平行映射 S.settings.scriptProg，绝不改分幕原稿。
 *  - 依赖（persist / toast / renderGM / clipHeadTail / aiCostOf 等）由 app.js 注入，
 *    模块不直接读 app.js 闭包变量。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.rawtext = function (KP) {
    const {
      q, esc, contentInner, toast, persist, S, pushAudit, appConfirm, trunc, renderInline,
      readSmallFile, clipHeadTail, fmtNum, fmtClock, fmtClockAt, aiCostOf, aiBudgetCfg, aiMoney,
      aiErrText, closeModal, switchView, renderGM, openChat
    } = KP;

  /* ========== 原始文本界面（去除无效乱码 → 纯净文本 → AI 带团建议） ========== */
  /* 去除无效乱码：只保留常见可见字符与排版字符，尽量保留原文结构（换行/段落/常见标点） */
  function cleanText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\uFEFF/g, '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
      .replace(/[^\x20-\x7E\u00A1-\u00FF\u2010-\u2027\u2030-\u205E\u2100-\u214F\u2E80-\uFFF9\u4E00-\u9FFF\u3400-\u4DBF\u3000-\u303F\uFE30-\uFE4F\uFF01-\uFF5E\n\r\t]/g, '');
  }
  function renderRawText() {
    const has = !!S.rawText;
    const hasScript = Array.isArray(S.rawScript && S.rawScript.scenes);
    const v = S.rawShow || 'text';
    const scConc = (S.settings && S.settings.rawSceneConc) || ''; // U3-10：分幕并发偏好（空=自动）
    let html = `<div class="page-title"><h2>原始文本</h2><span class="hint">去除无效乱码后的纯净文本，尽量保留原文结构；可把文件拖入窗口或点「导入文件」导入</span></div>`;
    html += `<div class="setcard">
      <div class="toolbar">
        <label class="file-label"><input type="file" id="rawFile" accept=".txt,.md,.markdown,.log,.json,.yaml,.yml,.xml,.csv,.xlsx,.xls,.pdf,.docx" hidden>
          <span class="ghost filebtn">📄 导入文件</span></label>
        <button class="ghost" onclick="WB.rawClear()">清空</button>
        <span class="grow"></span>
        <button id="rawSuggestBtn" ${has ? '' : 'disabled'} onclick="WB.rawSuggest()">⚡ AI 建议</button>
        <select id="rawSceneConc" class="ghost small" title="分幕并发路数：自动=短文本 1 路串行、长文本自动扩到最多 4 路并行；手动固定可避免长文本排队更久" onchange="WB.rawSetConc(this.value)">
          <option value="" ${scConc === '' ? 'selected' : ''}>自动</option>
          <option value="1" ${scConc === '1' ? 'selected' : ''}>1 路</option>
          <option value="2" ${scConc === '2' ? 'selected' : ''}>2 路</option>
          <option value="3" ${scConc === '3' ? 'selected' : ''}>3 路</option>
          <option value="4" ${scConc === '4' ? 'selected' : ''}>4 路</option>
        </select>
        <button id="rawScriptBtn" ${has ? '' : 'disabled'} onclick="WB.rawScriptBreak()" title="在不改原剧情的前提下，把整篇团本拆分成一幕幕剧本（展示每幕的人物/地点/剧情/线索）">🎬 剧本分幕</button>
        <button class="ghost" onclick="WB.rawExport()">导出文本</button>
      </div>
      ${hasScript ? `<div class="raw-switch" id="rawSwitch">
        <button class="raw-tab ${v === 'text' ? 'on' : ''}" data-v="text" onclick="WB.rawShowTxt()">纯净文本</button>
        ${S.rawSuggested ? `<button class="raw-tab ${v === 'suggest' ? 'on' : ''}" data-v="suggest" onclick="WB.rawShowSug()">AI 建议</button>` : ''}
        <button class="raw-tab ${v === 'script' ? 'on' : ''}" data-v="script" onclick="WB.rawShowScript()">🎬 剧本分幕</button>
        ${v === 'script' ? '<button class="ghost small" onclick="WB.rawExportScript()">导出剧本</button>' : ''}
      </div>` : ''}
      <div class="row full"><label>输入 / 粘贴原始内容（或从上方导入文件，自动去除乱码）</label>
        <textarea id="rawInput" rows="6" oninput="WB.rawInput()" placeholder="在此粘贴或导入文本…">${esc(S.rawText || '')}</textarea></div>
      <div class="hint" style="margin:4px 0 8px">下方为 ${
        v === 'script' ? '「剧本分幕」展示，其余信息请切回对应标签；' :
        v === 'suggest' ? '带团建议展示，其余信息请切回「纯净文本」标签；' :
        '纯净文本展示'
      }${!hasScript && !S.rawSuggested ? '点「AI 建议」会在不改动原文的前提下插入彩色括号建议；点「🎬 剧本分幕」会把团本拆成可上演的一幕幕剧本。' : ''}</div>
      <div class="raw-text-container" id="rawOut">${has ? rawBodyHtml() : '<span class="hint">（暂无内容，请先导入或粘贴文本）</span>'}</div>
    </div>`;
    contentInner(html);
    const fi = q('rawFile');
    if (fi) fi.addEventListener('change', (ev) => { const f = ev.target.files && ev.target.files[0]; if (f) rawImportFile(f); ev.target.value = ''; });
  }
  /* 组装原始输出区域：按当前展示标签（纯净 / AI 建议 / 剧本分幕）渲染 */
  function rawBodyHtml() {
    const v = S.rawShow || 'text';
    if (v === 'suggest' && S.rawSuggested) return suggestionHtml(S.rawSuggested);
    if (v === 'script' && Array.isArray(S.rawScript && S.rawScript.scenes) && S.rawScript.scenes.length) return scriptViewHtml(S.rawScript);
    return esc(S.rawText);
  }
  /* ============================================================
   * 剧本进度（C1）—— 把「一次性分幕稿」变成「开团推进器」
   * 开团时最缺的不是剧本内容，而是「演到哪一幕、哪些伏笔还没兑现、这一幕要给谁布置什么」。
   * 设计要点：
   *   ① 完全不改动 S.rawScript 原稿，进度写在平行映射 S.settings.scriptProg 里，随时可清空重开；
   *   ② 用「剧本指纹」(scriptSig) 绑定进度：原文变化或 AI 重新分幕后指纹失配，旧进度自动作废，绝不错位；
   *   ③ 线索兑现按「线索文本」匹配而非下标，幕内线索顺序被调整也不会错勾；
   *   ④ 状态与统计是纯函数，可在无 DOM 环境下回归测试。
   * ============================================================ */
  const SCENE_ST = [['todo', '未开始'], ['now', '进行中'], ['done', '已完成'], ['skip', '略过']];
  function scriptStLabel(v) { const f = SCENE_ST.find(x => x[0] === v); return f ? f[1] : '未开始'; }
  function scriptStValid(v) { return SCENE_ST.some(x => x[0] === v) ? v : 'todo'; }

  /* 剧本指纹：幕数 + 各幕标题。同一份分幕结果稳定得到同一指纹（无随机数） */
  function scriptSig(script) {
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    return scenes.length + '|' + scenes.map(s => String((s && s.title) || '').trim()).join('\u0001');
  }
  /* 只读读取当前进度（渲染路径不产生副作用：指纹不符即视为空进度） */
  function scriptProgRead(script) {
    const box = S.settings && S.settings.scriptProg;
    if (!box || typeof box !== 'object') return {};
    if (box.sig !== scriptSig(script)) return {};
    return (box.scenes && typeof box.scenes === 'object') ? box.scenes : {};
  }
  /* 写入用：指纹不符则整块重置（旧剧本的进度不再复用） */
  function scriptProgBox(script) {
    if (!S.settings.scriptProg || typeof S.settings.scriptProg !== 'object') S.settings.scriptProg = {};
    const box = S.settings.scriptProg;
    const sig = scriptSig(script);
    if (box.sig !== sig || !box.scenes || typeof box.scenes !== 'object') { box.sig = sig; box.scenes = {}; }
    return box;
  }
  /* 单幕进度条目（缺省补全），返回值始终可安全读写 */
  function scriptSceneProg(prog, idx) {
    const e = (prog || {})[idx];
    const o = (e && typeof e === 'object') ? e : {};
    return { st: scriptStValid(o.st), note: String(o.note || ''), clues: Array.isArray(o.clues) ? o.clues : [] };
  }
  /* 线索兑现状态：按文本匹配已存记录，返回与入参一一对应的 [{text,done}] */
  function scriptClueStates(prog, sIdx, clues) {
    const saved = scriptSceneProg(prog, sIdx).clues;
    return (Array.isArray(clues) ? clues : []).map(t => {
      const hit = saved.find(x => x && String(x.text) === String(t));
      return { text: String(t), done: !!(hit && hit.done) };
    });
  }
  /* 进度统计（纯函数）：各状态计数、当前幕、待兑现伏笔清单 */
  function scriptStats(script, prog) {
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    const out = { total: scenes.length, todo: 0, now: 0, done: 0, skip: 0, nowIdx: -1, pending: [], cluesTotal: 0, cluesDone: 0 };
    scenes.forEach((sc, i) => {
      const e = scriptSceneProg(prog, i);
      out[e.st]++;
      if (e.st === 'now' && out.nowIdx === -1) out.nowIdx = i;
      const clues = (Array.isArray(sc.clues) ? sc.clues : []).map(x => String(x == null ? '' : x)).filter(x => x.trim());
      for (const c of scriptClueStates(prog, i, clues)) {
        out.cluesTotal++;
        if (c.done) out.cluesDone++;
        else if (e.st !== 'skip') out.pending.push({ scene: i + 1, title: sc.title || '', text: c.text });
      }
    });
    /* 没有显式「进行中」时，把第一幕「未开始」当作当前幕，开团时一眼看到该从哪起 */
    if (out.nowIdx === -1) {
      for (let i = 0; i < scenes.length; i++) { if (scriptSceneProg(prog, i).st === 'todo') { out.nowIdx = i; break; } }
    }
    return out;
  }
  /* 开团清单：把某一幕的要素与待兑现伏笔整理成可直接交给 AI 的提示词 */
  function scriptChecklistText(script, prog, idx) {
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    if (!scenes.length) return '';
    const st = scriptStats(script, prog);
    const i = (typeof idx === 'number' && idx >= 0 && idx < scenes.length) ? idx : (st.nowIdx >= 0 ? st.nowIdx : 0);
    const sc = scenes[i] || {};
    const loc = (Array.isArray(sc.location) ? sc.location : []).map(String).filter(Boolean).join('、') || '未明示';
    const people = (Array.isArray(sc.characters) ? sc.characters : [])
      .map(c => String((c && typeof c === 'object') ? (c.name || '') : (c == null ? '' : c))).filter(Boolean).join('、') || '未明示';
    const props = (Array.isArray(sc.props) ? sc.props : []).map(String).filter(Boolean).join('、') || '无';
    const clues = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim());
    const clueSt = scriptClueStates(prog, i, clues);
    const memo = scriptSceneProg(prog, i).note;
    const pend = st.pending.filter(p => p.scene === i + 1).map(p => p.text);
    const lines = [];
    lines.push('【第 ' + (i + 1) + ' 幕开团清单】' + (sc.title ? ' · ' + sc.title : ''));
    lines.push('- 地点：' + loc);
    lines.push('- 出场：' + people);
    lines.push('- 道具 / 机关 / 魔物：' + props);
    if (sc.time) lines.push('- 时间：' + sc.time);
    if (clueSt.length) lines.push('- 线索兑现：' + clueSt.map(c => (c.done ? '☑ ' : '☐ ') + c.text).join('　'));
    if (pend.length) lines.push('- 待兑现伏笔：' + pend.map((t, k) => (k + 1) + ') ' + t).join('　'));
    lines.push('- 全篇进度：已完成 ' + st.done + ' / ' + st.total + ' 幕'
      + (st.pending.length ? '，尚有 ' + st.pending.length + ' 条伏笔未兑现' : '，伏笔已全部兑现'));
    if (memo) lines.push('- 上次现场备注：' + memo);
    lines.push('');
    lines.push('请按以上要素给出本幕的开场白、关键场景引导与检查点提示（含需要掷骰的时机与难度建议）。');
    return lines.join('\n');
  }

  /* 顶部常驻「本场待办」条：当前幕 + 进度条 + 未兑现伏笔一览 + 一键开团清单 */
  function scriptTodoBarHtml(script, prog, st) {
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    const i = st.nowIdx;
    const cur = (i >= 0 && scenes[i]) ? scenes[i] : null;
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    const pendInCur = st.pending.filter(p => p.scene === i + 1).length;
    const started = st.done + st.now + st.skip;
    let h = `<div class="script-todo">
      <div class="std-row">
        <span class="std-live">当前</span>
        <b class="std-cur">${cur ? ('第 ' + (i + 1) + ' 幕 · ' + esc(cur.title || '未命名')) : '全部完成'}</b>
        <span class="std-bar" title="已完成 ${st.done} / ${st.total} 幕"><i style="width:${pct}%"></i></span>
        <span class="hint">${st.done}/${st.total} 幕 · ${pct}%</span>
        <span class="grow"></span>
        <button class="small" onclick="WB.scriptChecklist()" title="把当前幕的要素与待兑现伏笔整理成提示词，填入侧栏对话">📋 生成本幕开团清单</button>
        ${started ? '<button class="ghost small" onclick="WB.scriptReset()" title="清空全部进度、线索兑现与现场备注（不影响剧本原文）">重开进度</button>' : ''}
      </div>
      <div class="std-row std-2">
        ${st.pending.length
          ? `<span class="std-pend">未兑现伏笔 ${st.pending.length} 条</span>`
            + st.pending.slice(0, 8).map(p => `<span class="std-chip" title="第 ${p.scene} 幕 · ${esc(p.title)}：${esc(p.text)}" onclick="WB.scriptJump(${p.scene - 1})" tabindex="0" role="button">第${p.scene}幕 · ${esc(trunc(p.text, 14))}</span>`).join('')
            + (st.pending.length > 8 ? `<span class="hint">…等共 ${st.pending.length} 条</span>` : '')
          : `<span class="hint">${st.cluesTotal ? '伏笔已全部兑现，可安心推进' : '本剧本未标注线索/伏笔'}</span>`}
        ${pendInCur ? `<span class="hint">· 本幕待兑现 ${pendInCur} 条</span>` : ''}
      </div>
    </div>`;
    return h;
  }

  /* 剧本分幕渲染：一幕一张卡片，清晰展示人物 / 地点 / 剧情 / 线索，并叠加开团进度 */
  function scriptViewHtml(script) {
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    if (!scenes.length) return '<span class="hint">（尚未生成剧本分幕）</span>';
    const overview = script.overview || {};
    const chars = overview.characters || [];
    const prog = scriptProgRead(script);
    const st = scriptStats(script, prog);
    let head = `<div class="script-head">
      <div class="script-title">剧本分幕 · 全篇共 ${scenes.length} 幕</div>
      ${chars.length ? `<div class="script-meta"><span class="script-meta-l">全篇主要登场</span>${chars.map(c => `<span class="script-person">${esc(c)}</span>`).join('')}</div>` : ''}
    </div>`;
    head += script.extractedPath ? `<div class="hint" style="margin:6px 0 0;font-size:12px">📄 剧本正文（清洗整理版）已保存：<code>${esc(script.extractedPath)}</code></div>` : '';
    if (script.sceneDir && Array.isArray(script.sceneFiles) && script.sceneFiles.length) {
      head += `<div class="hint" style="margin:6px 0 0;font-size:12px">📁 每幕要点已分别保存为 txt（${script.sceneFiles.length} 个文件）：<code>${esc(script.sceneDir)}</code> <button class="ghost small" onclick="WB.openScriptFolder()" title="在系统文件管理器中打开该文件夹">打开文件夹</button></div>`;
    }
    if (Array.isArray(script.failedIdx) && script.failedIdx.length) {
      head += `<div class="hint" style="margin:6px 0 0;font-size:12px">⚠️ 有 ${script.failedIdx.length} 段未成功解析，结果可能不完整。 <button class="ghost small" onclick="WB.scriptRerun()" title="只让 AI 重跑未解析的段，其余幕直接沿用、不重复消耗">补跑缺失段</button></div>`;
    }
    if (Array.isArray(script.emptyIdx) && script.emptyIdx.length) {
      head += `<div class="hint" style="margin:6px 0 0;font-size:12px">ℹ️ 有 ${script.emptyIdx.length} 段未分出幕（多为目录/附录/纯设定内容，已自动纠偏复核过一次）。 <button class="ghost small" onclick="WB.scriptRecheck()" title="若你确认这些段落应有剧情，可让 AI 对这些段强制再分一次（其余幕直接沿用）">复核空段</button></div>`;
    }
    if (Array.isArray(script.versions) && script.versions.length) {
      head += `<div class="hint" style="margin:6px 0 0;font-size:12px">📚 已归档 ${script.versions.length} 个历史版本 <button class="ghost small" onclick="WB.scriptVersions()" title="与当前分幕并排对比，随时回看旧稿">对比版本</button></div>`;
    }
    head += scriptTodoBarHtml(script, prog, st);
    let body = '';
    scenes.forEach((sc, i) => {
      const e = scriptSceneProg(prog, i);
      const curSt = e.st;
      const loc = (Array.isArray(sc.location) && sc.location.length) ? sc.location.map(x => `<span class="script-tag loc">📍 ${esc(x)}</span>`).join('') : '<span class="script-tag loc dim">地点未明示</span>';
      const time = sc.time ? `<span class="script-tag time">🕐 ${esc(sc.time)}</span>` : '';
      const charsHtml = (Array.isArray(sc.characters) && sc.characters.length)
        ? sc.characters.map(c => {
            const nm = (c && typeof c === 'object') ? (c.name || '') : (c == null ? '' : c);
            const role = (c && typeof c === 'object') ? c.role : '';
            return `<span class="script-person">${esc(nm)}${role ? `<i>${esc(role)}</i>` : ''}</span>`;
          }).join('')
        : '<span class="script-tag dim">—</span>';
      /* 线索：带兑现勾选（进度独立存储，不改动分幕原稿） */
      const clueArr = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim());
      const clueSt = scriptClueStates(prog, i, clueArr);
      const clueDone = clueSt.filter(c => c.done).length;
      const clues = clueSt.length
        ? clueSt.map((c, ci) => `<li class="clue${c.done ? ' on' : ''}"><label title="勾选表示该伏笔已向玩家兑现"><input type="checkbox" ${c.done ? 'checked' : ''} onchange="WB.scriptToggleClue(${i},${ci})"><span>${esc(c.text)}</span></label></li>`).join('')
        : '<li class="dim">（本幕未明示）</li>';
      const props = (Array.isArray(sc.props) && sc.props.length) ? sc.props.map(x => `<li>${esc(x)}</li>`).join('') : '<li class="dim">（无）</li>';
      const isCur = curSt === 'now';
      body += `<div class="script-scene st-${curSt}" id="sceneCard${i}" style="animation-delay:${Math.min(i * 60, 900)}ms">
        <div class="scene-head">
          <span class="scene-no">第 ${sc.index || i + 1} 幕</span>
          <span class="scene-title">${esc(sc.title || '')}</span>
          ${isCur ? '<span class="scene-live">● 进行中</span>' : ''}
          <span class="grow"></span>
          ${clueSt.length ? `<span class="scene-clue-sum${clueDone === clueSt.length ? ' all' : ''}">伏笔 ${clueDone}/${clueSt.length}</span>` : ''}
          <button class="scene-st st-${curSt}" onclick="WB.scriptStatusCycle(${i})" title="点击循环切换：未开始 → 进行中 → 已完成 → 略过">${scriptStLabel(curSt)}</button>
          ${isCur ? '' : `<button class="ghost small" onclick="WB.scriptGoto(${i})" title="把这一幕设为「进行中」（原进行中的幕自动收尾为已完成）">设为当前</button>`}
          <button class="ghost small" onclick="WB.sceneRegen(${i})" title="让 AI 只重写这一幕（其余幕不动），弹出新旧对比，确认后再采纳">⟳ 重写</button>
        </div>
        <div class="scene-cols">
          <div class="scene-col"><div class="scene-col-l">📍 地点</div><div>${loc}${time}</div></div>
          <div class="scene-col"><div class="scene-col-l">👥 出场人物</div><div class="script-people">${charsHtml}</div></div>
        </div>
        <div class="scene-plot"><div class="scene-col-l">✒ 剧情经过</div><div class="plot-text">${renderInline(sc.plot || '')}</div></div>
        <div class="scene-cols">
          <div class="scene-col"><div class="scene-col-l">🔑 关键线索 / 伏笔<span class="scene-col-hint">勾选＝已兑现</span></div><ul class="script-list clue-list">${clues}</ul></div>
          <div class="scene-col"><div class="scene-col-l">🎒 道具 / 机关 / 魔物</div><ul class="script-list">${props}</ul></div>
        </div>
        ${sc.note ? `<div class="scene-note">⟲ 衔接提示：${esc(sc.note)}</div>` : ''}
        <div class="scene-memo">
          <div class="scene-col-l">✎ 现场备注<span class="scene-col-hint">临场记录：玩家的选择、裁决结果、被迫偏离原剧情…</span></div>
          <input class="scene-note-in" value="${esc(e.note || '')}" placeholder="（本次开团到这一幕时发生的事，留空即为无）" onchange="WB.scriptNoteSet(${i}, this.value)">
        </div>
      </div>`;
    });
    return head + body;
  }
  /* ---- 剧本进度的写入动作（全部只改 S.settings.scriptProg，绝不触碰分幕原稿） ---- */
  function scriptProgPersist(msg) {
    pushAudit('剧本进度', 'edit', '剧本分幕');
    persist();
    if (S.view === 'rawtext') { if ((S.rawShow || '') !== 'script') KP.set('rawShow', 'script'); rawRedrawOut(); }
    if (S.view === 'gm') renderGM();
    if (msg) toast(msg, 'ok');
  }
  /* 取当前剧本的第 idx 幕进度条目并补全缺省（写路径统一入口） */
  function scriptProgAt(idx) {
    const script = S.rawScript;
    if (!script || !Array.isArray(script.scenes) || !script.scenes[idx]) return null;
    const box = scriptProgBox(script);
    const prev = box.scenes[idx];
    const e = (prev && typeof prev === 'object') ? prev : {};
    if (!Array.isArray(e.clues)) e.clues = [];
    if (typeof e.note !== 'string') e.note = '';
    e.st = scriptStValid(e.st);
    box.scenes[idx] = e;
    return { script, box, e };
  }
  /* 点击循环切换状态；切到「进行中」时把原先进行中的幕自动收尾为「已完成」（顺位推进） */
  function scriptStatusCycle(idx) {
    const at = scriptProgAt(idx); if (!at) return;
    const order = SCENE_ST.map(x => x[0]);
    const next = order[(order.indexOf(at.e.st) + 1) % order.length];
    if (next === 'now') {
      for (const k of Object.keys(at.box.scenes)) {
        const o = at.box.scenes[k];
        if (Number(k) !== idx && o && o.st === 'now') o.st = 'done';
      }
    }
    at.e.st = next;
    scriptProgPersist('第 ' + (idx + 1) + ' 幕已标记为「' + scriptStLabel(next) + '」');
  }
  /* 直接把某幕设为「进行中」 */
  function scriptGoto(idx) {
    const at = scriptProgAt(idx); if (!at) return;
    for (const k of Object.keys(at.box.scenes)) {
      const o = at.box.scenes[k];
      if (Number(k) !== idx && o && o.st === 'now') o.st = 'done';
    }
    at.e.st = 'now';
    scriptProgPersist('已切到第 ' + (idx + 1) + ' 幕');
  }
  /* 勾选/取消某条线索的兑现状态（按文本定位，顺序变化也不会错勾） */
  function scriptToggleClue(idx, ci) {
    const at = scriptProgAt(idx); if (!at) return;
    const sc = at.script.scenes[idx];
    const clues = (Array.isArray(sc.clues) ? sc.clues : []).map(String).filter(x => x.trim());
    const text = clues[ci];
    if (!text) return;
    const hit = at.e.clues.find(x => x && String(x.text) === text);
    let nowDone;
    if (hit) { hit.done = !hit.done; nowDone = hit.done; }
    else { at.e.clues.push({ text, done: true }); nowDone = true; }
    scriptProgPersist('伏笔「' + trunc(text, 12) + '」' + (nowDone ? '已兑现' : '已撤销兑现'));
  }
  /* 现场备注：只落盘、不重绘，避免正在输入时输入框被重建而丢光标 */
  function scriptNoteSet(idx, val) {
    const at = scriptProgAt(idx); if (!at) return;
    at.e.note = String(val == null ? '' : val).slice(0, 2000);
    pushAudit('剧本进度', 'edit', '现场备注');
    persist();
  }
  /* 点击待办条上的伏笔 → 滚动定位到那一幕 */
  function scriptJump(idx) {
    if (S.view !== 'rawtext') { switchView('rawtext'); }
    if ((S.rawShow || '') !== 'script') { KP.set('rawShow', 'script'); rawRedrawOut(); }
    const el = q('sceneCard' + idx);
    if (el) { try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) { el.scrollIntoView(); } el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); toast('已定位到第 ' + (idx + 1) + ' 幕', ''); }
  }

  /* 重开进度：清空全部状态/兑现/备注，剧本原文不动 */
  async function scriptReset() {
    const script = S.rawScript;
    if (!script || !Array.isArray(script.scenes) || !script.scenes.length) return;
    const ok = await appConfirm('重开进度', '将清空全部幕的进度状态、伏笔兑现与现场备注。剧本分幕原文不受影响，随时可以重新开始记录。确定吗？');
    if (!ok) return;
    S.settings.scriptProg = { sig: scriptSig(script), scenes: {} };
    pushAudit('剧本进度', 'reset', '剧本分幕');
    persist();
    if (S.view === 'rawtext') rawRedrawOut();
    if (S.view === 'gm') renderGM();
    toast('进度已清空，可以重新开团了', 'ok');
  }
  /* 一键生成本幕开团清单 → 填入侧栏对话，作为交给 AI 的提示词起点 */
  function scriptChecklist() {
    const script = S.rawScript;
    if (!script || !Array.isArray(script.scenes) || !script.scenes.length) { toast('请先做「剧本分幕」', 'err'); return; }
    const prog = scriptProgRead(script);
    const st = scriptStats(script, prog);
    const text = scriptChecklistText(script, prog, st.nowIdx);
    if (!text) { toast('无法生成本幕清单', 'err'); return; }
    try { if (navigator.clipboard) navigator.clipboard.writeText(text); } catch (_) {}
    openChat(true);
    const inp = q('drawerIn');
    if (inp) { inp.value = text; try { inp.focus(); inp.setSelectionRange(0, 0); } catch (_) {} }
    toast('已生成第 ' + (st.nowIdx + 1) + ' 幕开团清单（已复制，可直接发送给 AI）', 'ok');
  }

  function rawSetConc(v) {
    S.settings.rawSceneConc = String(v || '');
    persist();
  }
  /* AI 剧本分幕：把原始文本拆成剧本（主进程对超长文本自动分块续幕） */
  async function rawScriptBreak() {
    const text = S.rawText;
    if (!text || !text.trim()) { toast('请先导入或粘贴原始文本', 'err'); return; }
    const btn = q('rawScriptBtn'); if (btn) btn.disabled = true;
    const conc = (S.settings && S.settings.rawSceneConc) || '';
    toast('AI 正在剧本分幕，整篇会拆分重组为可上演的剧本' + (conc ? '（' + conc + ' 路并发）' : '（自动并行）') + '，可能需要一点时间…');
    try {
      const r = await window.api.breakdownScenario({ text, concurrency: conc || undefined });
      if (!r || !r.ok) { toast((r && r.error) || '剧本分幕失败', 'err'); return; }
      const scenes = (r.scenes || []).filter(s => s && s.title);
      if (!scenes.length) { toast('AI 未返回分幕结果，请重试', 'err'); return; }
      // 全篇主要登场人物：合并所有幕的人物，按出现频率归并（去重）
      const seen = new Set(); const chars = [];
      for (const sc of scenes) for (const c of (sc.characters || [])) {
        const nm = (c.name || '').trim(); if (!nm || seen.has(nm)) continue; seen.add(nm); chars.push(nm);
      }
      // A-5 版本化：旧分幕保留进 versions，供「对比版本」回看/回滚；单幕重写采纳时同样归档
      const versions = [];
      const old = S.rawScript;
      if (old && Array.isArray(old.scenes) && old.scenes.length) {
        versions.push({ at: old.vAt || Date.now(), scenes: old.scenes, overview: old.overview || {}, note: '重新分幕前' });
      }
      if (versions.length > 20) versions.splice(0, versions.length - 20);
      KP.set('rawScript', {
        scenes, overview: { characters: chars.slice(0, 40) },
        extractedPath: r.extractedPath || null, sceneDir: r.sceneDir || null, sceneFiles: r.sceneFiles || [],
        failedIdx: r.failedIdx || [], emptyIdx: r.emptyIdx || [], chunkScenes: r.chunkScenes || [],
        versions, vAt: Date.now()
      });
      KP.set('rawShow', 'script');
      persist(); renderRawText();
      const saved = r.extractedPath ? '，剧本正文文件已保存：' + r.extractedPath : '';
      const scn = (r.sceneFiles && r.sceneFiles.length) ? '，每幕要点已分别保存为 txt（' + r.sceneFiles.length + ' 个文件）' : '';
      // B-1 单次任务成本提示：用量 + 耗时 + 估算费用；另附分幕性能（段数/并发路数）
      const costTxt = scriptCostTxt(r.usage);
      const perfTxt = r.chunks > 1
        ? ('（正文共 ' + r.chunks + ' 段' + (r.conc > 1 ? '、' + r.conc + ' 路并发' : '串行') + '处理）')
        : '';
      const longHint = r.chunks >= 20 ? '；正文很长，如需更快可手动分段后分别分幕。' : '';
      if (r.failed) toast('剧本分幕完成：共 ' + scenes.length + ' 幕，但有 ' + r.failed + ' 段未能解析，结果可能不完整，可点「补跑缺失段」再分一次' + saved + scn + perfTxt + longHint + costTxt, 'ok');
      else toast('剧本分幕完成：共 ' + scenes.length + ' 幕（未改动原剧情）' + saved + scn + perfTxt + longHint + costTxt, 'ok');
    } catch (e) {
      toast('剧本分幕失败：' + ((e && e.message) || e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  function rawShowTxt() { KP.set('rawShow', 'text'); rawRedrawOut(); syncRawSwitch(); }
  function rawShowSug() { KP.set('rawShow', 'suggest'); rawRedrawOut(); syncRawSwitch(); }
  function rawShowScript() { KP.set('rawShow', 'script'); rawRedrawOut(); syncRawSwitch(); }
  function syncRawSwitch() {
    const el = q('rawSwitch'); if (!el) return;
    const v = S.rawShow || 'text';
    for (const b of el.querySelectorAll('.raw-tab')) b.classList.toggle('on', b.getAttribute('data-v') === v);
  }
  function suggestionHtml(text) {
    let s = esc(text || '');
    const re = /(〔建议〕|【建议】|\[建议\]|〔\/建议〕|【\/建议】|\[\/建议\])/g;
    const parts = s.split(re);
    let out = '', inSug = false;
    for (const p of parts) {
      if (p === '〔建议〕' || p === '【建议】' || p === '[建议]') { out += '<span class="ai-sug">（'; inSug = true; }
      else if (p === '〔/建议〕' || p === '【/建议】' || p === '[/建议]') { out += '）</span>'; inSug = false; }
      else out += p;
    }
    return out;
  }
  /* 抽取单个文件为纯净文本：复用主进程多格式抽取 + 尽量取全文 + 去除乱码 */
  async function rawFileBody(f) {
    const res = await readSmallFile(f);
    if (!res || !res.ok) throw new Error((res && res.error) || '解析失败');
    let body = res.preview || res.content || '';
    if (res.textPath && window.api.getFullText) {
      try { const full = await window.api.getFullText(res.textPath); if (full && full.ok && typeof full.text === 'string' && full.text.trim()) body = full.text; } catch (_) {}
    }
    return { name: res.name || (f && f.name) || '文件', body: cleanText(body.length > 300000 ? clipHeadTail(body, 300000) : body) };
  }
  /* 从文件导入原始文本，并清理乱码（单文件，可由「导入文件」按钮触发） */
  async function rawImportFile(f) {
    try {
      toast('正在解析文件…');
      const r = await rawFileBody(f);
      KP.set('rawText', r.body);
      KP.set('rawSuggested', '');
      KP.set('rawScript', null); KP.set('rawShow', 'text');
      renderRawText();
      const ti = q('rawInput'); if (ti) ti.value = S.rawText;
      const out = q('rawOut'); if (out) out.innerHTML = esc(S.rawText);
      toast('已导入「' + r.name + '」并去除乱码，共 ' + fmtNum(S.rawText.length) + ' 字', 'ok');
    } catch (e) { toast('导入失败：' + ((e && e.message) || e), 'err'); }
  }
  /* 从文件导入原始文本（多文件合并追加，拖拽导入触发） */
  async function rawImportFiles(list) {
    if (!list || !list.length) return;
    try {
      toast('正在解析 ' + list.length + ' 个文件…');
      const parts = [];
      for (const f of list) { parts.push(await rawFileBody(f)); }
      let joined = S.rawText || '';
      for (const p of parts) joined = joined + (joined && p.body ? '\n\n' : '') + p.body;
      if (joined.length > 300000) joined = clipHeadTail(joined, 300000);   // 多文件合并同样保头保尾：后导入文件的结尾不再被整体丢掉
      KP.set('rawText', joined);
      KP.set('rawSuggested', '');
      KP.set('rawScript', null); KP.set('rawShow', 'text');
      renderRawText();
      const ti = q('rawInput'); if (ti) ti.value = S.rawText;
      const out = q('rawOut'); if (out) out.innerHTML = esc(S.rawText);
      toast('已导入 ' + list.length + ' 个文件并入原始文本，共 ' + fmtNum(S.rawText.length) + ' 字', 'ok');
    } catch (e) { toast('导入失败：' + ((e && e.message) || e), 'err'); }
  }
  let _rawRedrawT = null;
  function rawInput() {
    const ti = q('rawInput'); if (!ti) return;
    KP.set('rawText', cleanText(ti.value));
    KP.set('rawSuggested', '');
    KP.set('rawScript', null);                    // 原文变化后旧分幕/建议已失配，清空切回纯净
    KP.set('rawShow', 'text');
    /* 输入卡顿修复：200ms 防抖后重绘输出区。旧实现逐键对全文 cleanText + rawBodyHtml 整段
     * esc + #rawOut 全量 innerHTML——几万字时每按一键都重建整篇 DOM，页面直接发死。
     * S.rawText 已即时更新（供保存/建议按钮读取），只推迟视觉重绘。
     * 实测归因：esc+innerHTML 仅 ~2ms，瓶颈是 20 万字整篇 layout（~200ms/次）。
     * 超长文本按长度分级延后（8 万字 500ms / 15 万字 900ms）：连打期间不与整篇排版抢主线程，
     * 停顿后自动补绘；几万字内维持 200ms，手感不变。 */
    if (_rawRedrawT) clearTimeout(_rawRedrawT);
    const _rn = S.rawText.length;
    const _rw = _rn >= 150000 ? 900 : (_rn >= 80000 ? 500 : 200);
    _rawRedrawT = setTimeout(() => { _rawRedrawT = null; rawRedrawOut(); }, _rw);
    const btn = q('rawSuggestBtn'); if (btn) btn.disabled = !S.rawText;
  }
  function rawRedrawOut() {
    const out = q('rawOut'); if (!out) return;
    out.innerHTML = S.rawText ? rawBodyHtml() : '<span class="hint">（暂无内容，请先导入或粘贴文本）</span>';
    syncRawSwitch();
  }
  function rawClear() { KP.set('rawText', ''); KP.set('rawSuggested', ''); KP.set('rawScript', null); KP.set('rawShow', 'text'); renderRawText(); }
  /* AI 带团建议：在原始文本中用彩色括号内联插入建议/方案，不改动原文 */
  async function rawSuggest() {
    const text = S.rawText;
    if (!text || !text.trim()) { toast('请先导入或粘贴原始文本', 'err'); return; }
    const btn = q('rawSuggestBtn'); if (btn) btn.disabled = true;
    toast('AI 正在生成带团建议，可能需要一点时间…');
    try {
      const r = await window.api.aiSuggestText({ text });
      if (!r || !r.ok) { toast((r && r.error) || 'AI 建议生成失败', 'err'); return; }
      if (typeof r.text === 'string' && r.text.trim()) KP.set('rawSuggested', r.text);
      else { toast('AI 未返回建议内容，请重试', 'err'); return; }
      KP.set('rawShow', 'suggest');
      rawRedrawOut();
      toast('已生成带团建议（彩色括号内为建议，原文未改动）', 'ok');
    } catch (e) {
      toast('AI 建议失败：' + aiErrText(e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  /* 导出原始文本（若已有 AI 建议则连建议一并导出） */
  async function rawExport() {
    const out = S.rawSuggested || S.rawText;
    if (!out || !out.trim()) { toast('没有可导出的内容', 'err'); return; }
    try {
      const r = await window.api.saveText('原始文本_' + new Date().toISOString().slice(0, 10) + '.txt', out);
      if (!r || r.canceled) return;
      if (!r.ok) { toast(r.error || '导出失败', 'err'); return; }
      toast('已导出文本：' + r.path, 'ok');
    } catch (e) { toast('导出失败：' + ((e && e.message) || e), 'err'); }
  }
  /* 导出剧本分幕（Markdown，含每幕人物/地点/剧情/线索） */
  async function rawExportScript() {
    const sc = Array.isArray(S.rawScript && S.rawScript.scenes) ? S.rawScript.scenes : [];
    if (!sc.length) { toast('还没有剧本分幕结果，先点「🎬 剧本分幕」生成', 'err'); return; }
    const lines = ['# 剧本分幕：' + (S.settings && S.settings.appName || '团本') + '\n', '全篇共 ' + sc.length + ' 幕', ''];
    sc.forEach((s, i) => {
      lines.push('## 第 ' + (s.index || i + 1) + ' 幕 · ' + (s.title || ''));
      if (Array.isArray(s.location) && s.location.length) lines.push('- 地点：' + s.location.join(' / '));
      if (s.time) lines.push('- 时间：' + s.time);
      if (Array.isArray(s.characters) && s.characters.length) lines.push('- 出场人物：' + s.characters.map(c => (typeof c === 'string' ? c : ((c && c.name) || (c && c.character) || '')) + ((c && c.role) ? '(' + c.role + ')' : '')).filter(Boolean).join('、'));
      if (s.plot) lines.push('- 剧情：' + s.plot.replace(/\n/g, ' '));
      if (Array.isArray(s.clues) && s.clues.length) lines.push('- 线索/伏笔：' + s.clues.join('、'));
      if (Array.isArray(s.props) && s.props.length) lines.push('- 道具/机关：' + s.props.join('、'));
      if (s.note) lines.push('- 衔接提示：' + s.note);
      lines.push('');
    });
    try {
      const r = await window.api.saveText('剧本分幕_' + new Date().toISOString().slice(0, 10) + '.md', lines.join('\n'));
      if (!r || r.canceled) return;
      if (!r.ok) { toast(r.error || '导出失败', 'err'); return; }
      toast('已导出剧本分幕：' + r.path, 'ok');
    } catch (e) { toast('导出失败：' + ((e && e.message) || e), 'err'); }
  }

  /* 打开分幕要点 txt 所在文件夹（便于逐幕调用与整体导出） */
  function openScriptFolder() {
    const d = S.rawScript && S.rawScript.sceneDir;
    if (!d) { toast('还没有分幕要点文件，先点「🎬 剧本分幕」生成', 'err'); return; }
    window.api.openFolder(d).then(r => { if (r && r.ok === false) toast('打开文件夹失败：' + (r.error || ''), 'err'); }).catch(() => {});
  }

  /* B-1 单次任务成本提示文本：按本次 usage（调用数/耗时/token）估算费用，无调用返回空串 */
  function scriptCostTxt(usage) {
    if (!usage || !(Number(usage.calls) > 0)) return '';
    const cost = aiCostOf(usage, aiBudgetCfg());
    return '，耗时 ' + fmtClock(Number(usage.msSum) || 0) + '，估算费用 ' + aiMoney(cost);
  }
  /* 采纳/落盘统一收尾：替换分幕结果 → 重新落盘每幕要点 txt → 持久化 → 就地重绘 */
  async function scriptApplyScenes(scenes, extra) {
    KP.set('rawScript', Object.assign({}, S.rawScript || {}, { scenes }, extra || {}));
    if (window.api && window.api.saveSceneFiles) {
      try {
        const sv = await window.api.saveSceneFiles(scenes);
        /* 整体再赋值（勿原地挂属性）：makeSavePayload 对 rawScript 按引用判等，
         * 若 await 期间已有保存轮次记下旧引用，之后的原地修改会永远漏发。
         * scenes 同一性校验：await 期间原文被清空或被新一轮分幕替换时，
         * 不把过期的目录信息挂到新对象上（旧实现会误挂或对 null 抛错被静默吞掉）。 */
        if (sv && sv.ok && S.rawScript && S.rawScript.scenes === scenes) {
          KP.set('rawScript', Object.assign({}, S.rawScript, { sceneDir: sv.dir, sceneFiles: sv.files }));
        }
      } catch (_) {}
    }
    persist();
    if (S.view === 'rawtext') { KP.set('rawShow', 'script'); rawRedrawOut(); }
    if (S.view === 'gm') renderGM();
  }
  /* A-4 补跑缺失段：只让 AI 重跑未解析的段（其余幕直接复用既有结果，不重复消耗 token）。
   * 补跑源必须是首次分幕用的同一份「清洗后剧本正文」，否则分段边界错位、既有幕无法复用。 */
  async function scriptRerun() {
    const script = S.rawScript;
    const failedIdx = (script && Array.isArray(script.failedIdx)) ? script.failedIdx : [];
    if (!failedIdx.length) { toast('没有需要补跑的缺失段', 'ok'); return; }
    let src = S.rawText || '';
    if (script.extractedPath && window.api.getFullText) {
      try {
        const full = await window.api.getFullText(script.extractedPath);
        if (full && full.ok && typeof full.text === 'string' && full.text.trim()) src = full.text;
      } catch (_) {}
    }
    if (!src || !src.trim()) { toast('缺少剧本正文，请重新分幕', 'err'); return; }
    const btn = q('rawScriptBtn'); if (btn) btn.disabled = true;
    const conc = (S.settings && S.settings.rawSceneConc) || '';
    toast('正在补跑 ' + failedIdx.length + ' 段缺失内容（其余幕直接沿用，不重复消耗）…');
    try {
      const r = await window.api.breakdownScenario({ text: src, onlyChunks: failedIdx, prevChunkScenes: script.chunkScenes || [], concurrency: conc || undefined });
      if (!r || !r.ok) { toast((r && r.error) || '补跑失败', 'err'); return; }
      const scenes = (r.scenes || []).filter(s => s && s.title);
      if (!scenes.length) { toast('补跑未返回结果，请重试', 'err'); return; }
      await scriptApplyScenes(scenes, { failedIdx: r.failedIdx || [], emptyIdx: r.emptyIdx || [], chunkScenes: r.chunkScenes || [] });
      const cost = scriptCostTxt(r.usage);
      if (r.failed) toast('补跑完成：现有 ' + scenes.length + ' 幕，仍有 ' + r.failed + ' 段未能解析，可再次补跑' + cost, 'ok');
      else toast('补跑完成：缺失段已补上，共 ' + scenes.length + ' 幕（未改动原剧情）' + cost, 'ok');
    } catch (e) {
      toast('补跑失败：' + ((e && e.message) || e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  /* U3-11 空段复核入口：对「合法空」的段落（多为目录/附录/纯设定，已自动纠偏复核过一次）
   * 强制再分一次幕——其余幕直接复用既有结果不耗 token；仍为空的段保持空段记录。 */
  async function scriptRecheck() {
    const script = S.rawScript;
    const emptyIdx = (script && Array.isArray(script.emptyIdx)) ? script.emptyIdx : [];
    if (!emptyIdx.length) { toast('没有需要复核的空段', 'ok'); return; }
    let src = S.rawText || '';
    if (script.extractedPath && window.api.getFullText) {
      try {
        const full = await window.api.getFullText(script.extractedPath);
        if (full && full.ok && typeof full.text === 'string' && full.text.trim()) src = full.text;
      } catch (_) {}
    }
    if (!src || !src.trim()) { toast('缺少剧本正文，请重新分幕', 'err'); return; }
    const btn = q('rawScriptBtn'); if (btn) btn.disabled = true;
    const conc = (S.settings && S.settings.rawSceneConc) || '';
    toast('正在复核 ' + emptyIdx.length + ' 段空段（其余幕直接沿用，不重复消耗）…');
    try {
      const r = await window.api.breakdownScenario({ text: src, onlyChunks: emptyIdx, prevChunkScenes: script.chunkScenes || [], concurrency: conc || undefined });
      if (!r || !r.ok) { toast((r && r.error) || '复核失败', 'err'); return; }
      const scenes = (r.scenes || []).filter(s => s && s.title);
      const stillEmpty = (r.emptyIdx && r.emptyIdx.length) ? r.emptyIdx.length : 0;
      const cost = scriptCostTxt(r.usage);
      if (!scenes.length) {
        await scriptApplyScenes(script.scenes || [], { failedIdx: r.failedIdx || [], emptyIdx: r.emptyIdx || [], chunkScenes: r.chunkScenes || [] });
        toast('复核完成：这些段落确认为无剧情内容（空段保留记录）' + cost, 'ok');
        return;
      }
      await scriptApplyScenes(scenes, { failedIdx: r.failedIdx || [], emptyIdx: r.emptyIdx || [], chunkScenes: r.chunkScenes || [] });
      const gained = scenes.length - ((script.scenes && script.scenes.length) || 0);
      toast('复核完成：新增 ' + gained + ' 幕' + (stillEmpty ? ('，仍有 ' + stillEmpty + ' 段为空段') : '，空段已全部消除') + cost, 'ok');
    } catch (e) {
      toast('复核失败：' + ((e && e.message) || e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  /* A-6 单幕重生成：让 AI 只重写指定一幕（其余幕不动），成功后弹新旧对比，由用户决定采纳/放弃 */
  async function sceneRegen(idx) {
    const script = S.rawScript;
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    if (!scenes[idx]) { toast('这一幕不存在', 'err'); return; }
    let src = S.rawText || '';
    if (script.extractedPath && window.api.getFullText) {
      try {
        const full = await window.api.getFullText(script.extractedPath);
        if (full && full.ok && typeof full.text === 'string' && full.text.trim()) src = full.text;
      } catch (_) {}
    }
    toast('AI 正在重写第 ' + (idx + 1) + ' 幕（其余幕不动）…');
    try {
      const r = await window.api.regenerateScene({ text: src, scenes, index: idx });
      if (!r || !r.ok) { toast((r && r.error) || '重写失败', 'err'); return; }
      if (!r.scene) { toast('AI 未返回新幕内容', 'err'); return; }
      sceneCompareModal(idx, scenes[idx], r.scene, r.usage);
    } catch (e) {
      toast('重写失败：' + ((e && e.message) || e), 'err');
    }
  }
  /* 新旧对比弹窗：并排展示旧幕/新幕；「采纳新稿」走 sceneAccept，「放弃」直接关闭 */
  let _sceneDraft = null;
  function sceneCompareModal(idx, oldSc, newSc, usage) {
    const mask = q('modalMask'); const box = q('modalBox'); if (!mask || !box) return;
    _sceneDraft = { idx, newSc };
    const render = (sc, tag) => `
      <div class="sc-cmp">
        <div class="sc-cmp-h">${esc(tag)}</div>
        <div class="sc-cmp-t">${esc(sc.title || '')}</div>
        ${(Array.isArray(sc.location) && sc.location.length) ? `<div>📍 ${esc(sc.location.join('、'))}</div>` : ''}
        ${sc.time ? `<div>🕐 ${esc(sc.time)}</div>` : ''}
        <div>👥 ${esc((Array.isArray(sc.characters) ? sc.characters : []).map(c => (c && typeof c === 'object') ? (c.name || '') : c).join('、') || '—')}</div>
        <div class="sc-cmp-plot">${renderInline(sc.plot || '')}</div>
        ${(Array.isArray(sc.clues) && sc.clues.length) ? `<div>🔑 ${esc(sc.clues.join('、'))}</div>` : ''}
        ${sc.note ? `<div class="hint">⟲ ${esc(sc.note)}</div>` : ''}
      </div>`;
    box.innerHTML = `<h3>第 ${idx + 1} 幕 · 重写对比</h3>
      <div class="note" style="margin-bottom:8px">左为当前稿，右为 AI 重写稿。采纳后旧稿会自动存入历史版本，可随时回看。${scriptCostTxt(usage)}</div>
      <div class="sc-cmp-grid">${render(oldSc, '当前稿')}${render(newSc, 'AI 重写稿')}</div>
      <div class="foot">
        <button class="ghost" onclick="WB.closeModal()">放弃</button>
        <span class="grow"></span>
        <button onclick="WB.sceneAccept()">采纳新稿</button>
      </div>`;
    mask.hidden = false;
  }
  /* 采纳重写稿：替换该幕 → 归档旧幕到历史版本 → 落盘/持久化/重绘 */
  async function sceneAccept() {
    const d = _sceneDraft; _sceneDraft = null;
    if (!d || !d.newSc) return;
    const script = S.rawScript;
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    if (!scenes[d.idx]) return;
    const oldSc = scenes[d.idx];
    scenes[d.idx] = Object.assign({}, d.newSc, { index: d.idx + 1 });
    const versions = Array.isArray(script.versions) ? script.versions.slice() : [];
    versions.push({ at: Date.now(), scenes: scenes.map(s => Object.assign({}, s)), note: '第 ' + (d.idx + 1) + ' 幕重写前' });
    if (versions.length > 20) versions.splice(0, versions.length - 20);
    await scriptApplyScenes(scenes, { versions });
    closeModal();
    toast('已采纳第 ' + (d.idx + 1) + ' 幕新稿（旧稿已存入历史版本，每幕要点 txt 已刷新）', 'ok');
  }
  /* A-5 版本历史：列出归档版本，点「对比当前稿」逐幕并排比较 */
  function scriptVersions() {
    const script = S.rawScript;
    const versions = (script && Array.isArray(script.versions)) ? script.versions : [];
    if (!versions.length) { toast('还没有历史版本', 'ok'); return; }
    const mask = q('modalMask'); const box = q('modalBox'); if (!mask || !box) return;
    const rows = versions.concat().reverse().map((v, i) => {
      const no = versions.length - i;
      const sc = (v.scenes || []).filter(s => s && s.title);
      return `<div class="sc-ver">
        <div class="sc-ver-h">版本 ${no}<span class="hint"> · ${fmtClockAt(v.at || 0)}</span>${v.note ? ' · ' + esc(v.note) : ''}</div>
        <div class="hint">共 ${sc.length} 幕 · 含「${esc((sc[0] && sc[0].title) || '—')}」${sc.length > 1 ? ' 等' : ''}</div>
        <button class="ghost small" onclick="WB.sceneCompareVersion(${versions.length - no})">对比当前稿</button>
      </div>`;
    }).join('');
    box.innerHTML = `<h3>📚 剧本版本历史</h3>
      <div class="note" style="margin-bottom:8px">重新分幕、补跑或采纳单幕重写时，旧稿都会归档到这里，可与当前稿对比查看。</div>
      ${rows || '<div class="empty">暂无历史版本</div>'}
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">关闭</button></div>`;
    mask.hidden = false;
  }
  function sceneCompareVersion(vi) {
    const script = S.rawScript;
    const scenes = (script && Array.isArray(script.scenes)) ? script.scenes : [];
    const versions = (script && Array.isArray(script.versions)) ? script.versions : [];
    const v = versions[vi];
    if (!v) return;
    const vs = (v.scenes || []).filter(s => s && s.title);
    const n = Math.max(vs.length, scenes.length);
    let rows = '';
    for (let i = 0; i < n; i++) {
      const a = vs[i] || {}, b = scenes[i] || {};
      rows += `<tr>
        <td style="padding:6px 8px;white-space:nowrap">第 ${i + 1} 幕</td>
        <td style="padding:6px 8px;vertical-align:top">${esc(a.title || '—')}${a.plot ? `<div class="hint">${esc(String(a.plot).replace(/\s+/g, ' ').slice(0, 90))}</div>` : ''}</td>
        <td style="padding:6px 8px;vertical-align:top">${esc(b.title || '—')}${b.plot ? `<div class="hint">${esc(String(b.plot).replace(/\s+/g, ' ').slice(0, 90))}</div>` : ''}</td>
      </tr>`;
    }
    const box = q('modalBox');
    box.innerHTML = `<h3>📚 版本 ${vi + 1} vs 当前稿</h3>
      <div class="note" style="margin-bottom:8px">逐幕并排：左侧为该历史版本，右侧为当前稿。</div>
      <div style="max-height:60vh;overflow:auto"><table class="tbl" style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:5px 8px">幕</th><th style="text-align:left;padding:5px 8px">历史版本</th><th style="text-align:left;padding:5px 8px">当前稿</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="foot"><button class="ghost" onclick="WB.closeModal()">关闭</button></div>`;
  }

    return { cleanText, renderRawText, rawBodyHtml, scriptStLabel, scriptStValid, scriptSig, scriptProgRead, scriptProgBox, scriptSceneProg, scriptClueStates, scriptStats, scriptChecklistText, scriptTodoBarHtml, scriptViewHtml, scriptProgPersist, scriptProgAt, scriptStatusCycle, scriptGoto, scriptToggleClue, scriptNoteSet, scriptJump, scriptReset, scriptChecklist, rawSetConc, rawScriptBreak, rawShowTxt, rawShowSug, rawShowScript, syncRawSwitch, suggestionHtml, rawFileBody, rawImportFile, rawImportFiles, rawInput, rawRedrawOut, rawClear, rawSuggest, rawExport, rawExportScript, openScriptFolder, scriptCostTxt, scriptApplyScenes, scriptRerun, scriptRecheck, sceneRegen, sceneCompareModal, sceneAccept, scriptVersions, sceneCompareVersion };
  };
})();
