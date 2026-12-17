'use strict';
/* 帮助中心视图（自 app.js 抽出）：分门别类的功能使用手册 + 开团流程 + 关于与反馈。
 *
 * 契约：本文件在加载期只注册工厂；app.js 在 DOMContentLoaded 时以共享上下文 KP 水合，
 * 因此这里拿到的 esc / contentInner / APP_VERSION 等都是运行期同一份闭包状态与方法。
 * 渲染体与原 app.js 实现保持一致，仅把共享依赖改为从 KP 解构注入。 */
(function () {
  window.KPViews = window.KPViews || {};

  window.KPViews.help = function (KP) {
    const { q, esc, contentInner, APP_VERSION, switchView } = KP;

/* ========== 帮助中心 ========== */
const HELP_CATS = [
  { id: 'start', ic: '🚀', title: '开团流程', html: () => `
    <p>从零搭建一团（一套跑团世界）的完整顺序如下：</p>
    <ol class="help-steps">
      <li><b>配置 AI（可选但推荐）</b> —— 进入「工作台 AI 功能 → AI 配置」，填写 baseUrl / 模型 / API Key 并保存，点「测试连通」验证。这样才能用 AI 拆登记、生成内容。详见下文「AI 设置」。</li>
      <li><b>新建团档案</b> —— 在「总览看板 → 开始使用」输入一个团名，点「＋ 新建档案并进入」。每套团/世界独立开档，互不干扰。</li>
      <li><b>导入原材料</b> —— 在「工作台功能」的「规则速查」「背景城设」等页面粘贴或导入你的剧本、设定、笔记（支持 txt/md/docx/pdf/xlsx）。或在「工作台 AI 功能 → 原始文本」导入纯文本整理。</li>
      <li><b>AI 拆分登记</b> —— 资料页点「AI 拆分登记」，把长文本一键拆成 人物卡 / NPC / 地区 / 日志 / 怪物 / 规则 / 背景 7 类资料卡。</li>
      <li><b>按需创作</b> —— 用「AI 助手」对话写剧情、「地图」布置场景、「本地掷骰」投掷检定、「记录润色」把跑团记录润成文章。</li>
      <li><b>定期备份</b> —— 「设置 → 偏好设置 → 数据」可手动备份（每 30 分钟与退出前自动备份），还可导出 JSON 换机交接。</li>
    </ol>` },
  { id: 'ai', ic: '🤖', title: 'AI 设置与 API 配置', html: () => `
    <div class="helph3">1. 配置接口（全局，一次搞定）</div>
    <p>进入侧栏「工作台 AI 功能 → AI 配置」：</p>
    <ol class="help-steps">
      <li><b>接口地址 baseUrl</b> —— 服务商提供的 API 根地址，如 <code>https://api.deepseek.com/v1</code>（兼容 OpenAI 格式的大模型服务均可）。</li>
      <li><b>模型 model</b> —— 你在服务商开通的模型名，如 <code>deepseek-chat</code>。</li>
      <li><b>API Key</b> —— 你的密钥，使用系统级加密保存在本机，不会明文写入数据文件。</li>
      <li>可调「温度」「超时」，然后点「保存配置」→「测试连通」确认成功。</li>
    </ol>
    <p>该连接被「AI 助手 / 剧本解析 / 记录润色 / 资料生成」统一使用。</p>
    <div class="helph3">2. 设定 AI 人设（AI 设定页）</div>
    <p>新建角色卡 = <b>人设</b>（身份/性格/生平/外貌）+ <b>话风</b>（说话方式/语气/口头禅）+ <b>设定</b>（世界观/规则/约束）。点「开启」即可套用，同一时间仅一个生效。对话时 AI 会遵循这一人设。</p>
    <div class="helph3">3. 行为开关与长期记忆（AI 配置页）</div>
    <p>可开关：启用当前人设、自动引入背景/规则作为参考、允许文件上传、启用长期记忆。长期记忆需手动逐条添加（会自动注入每次对话，保持长对话连贯），也可用「剧情要点」一键从近期对话提炼写入。</p>` },
  { id: 'data', ic: '🗂', title: '资料管理（7 类资料卡）', html: () => `
    <p>工作台把团内内容分为 7 类，侧栏「工作台功能」区逐项管理：</p>
    <ul class="help-list">
      <li><b>人物卡 (PC)</b> —— 玩家扮演的角色；AI 拆分登记时自动排除，不把玩家角色混入 NPC。</li>
      <li><b>NPC</b> —— 非玩家角色。</li>
      <li><b>地区</b> —— 场景、地点、区域。</li>
      <li><b>日志</b> —— 事件、线索、剧情点。</li>
      <li><b>怪物</b> —— 敌人与遭遇。</li>
      <li><b>规则</b> —— 规则书条目与设定。</li>
      <li><b>背景</b> —— 世界观、背景设定。</li>
    </ul>
    <p>字段可自定义（设置 → 字段），可切换卡片模板（人物卡/NPC/怪物）。每页支持「新增 / 导入 / 生成（AI） / 搜索筛选 / 编辑/删除」。</p>` },
  { id: 'tools', ic: '🛠', title: '工具使用', html: () => `
    <div class="helph3">地图</div>
    <ul class="help-list">
      <li>「＋ 新建地图」手动建图：上传底图、网格、标记、区域、迷雾，支持缩放/平移/导出 PNG，无需 AI 也能搭。</li>
      <li>「AI 设计地图」：粘贴文字描述，一键生成体型草图，预览确认后应用。</li>
    </ul>
    <div class="helph3">本地掷骰 / 骰娘鉴定</div>
    <ul class="help-list">
      <li>支持 DnD5e 与 CoC 规则，可自定义投掷表达式（如 <code>2d6+3</code>）、快捷检定与 AI 判定。</li>
    </ul>
    <div class="helph3">记录润色</div>
    <ul class="help-list">
      <li>粘贴跑团记录 → AI 补全背景润色成文章，可导出 txt；也可基于日志一键生成战报。</li>
    </ul>` },
  { id: 'diceai', ic: '🎛', title: '骰娘 AI 设置', html: () => `
    <p>侧栏「骰娘 AI 设置」专管骰娘运行时用到的 AI 能力，与工作台 AI（AI 助手 / 剧本解析 / 记录润色）相互独立。</p>
    <div class="helph3">AI 功能开关</div>
    <ul class="help-list">
      <li><b>总开关</b>：关闭后骰娘不发起任何 AI 请求，最省 token；仅此页可重新开启。</li>
      <li>可按功能细分开关：骰娘专属 AI 对话（<code>.ai</code>）、骰点文本优化、随机插话、表情包（偷表情）、KP 建议。</li>
    </ul>
    <div class="helph3">群聊 AI 行为</div>
    <ul class="help-list">
      <li><b>随机插话概率</b>：每条回复后骰娘主动接话的命中概率。</li>
      <li><b>插话附带表情概率</b>：每次插话时顺带一个收藏表情的概率。</li>
      <li>需先在「AI 功能开关」中开启对应功能，概率才会生效。</li>
    </ul>
    <div class="helph3">表情包库</div>
    <ul class="help-list">
      <li>从群里“偷”到的表情（emoji / 图片 / 文本图）会自动收集到这里，可手动录入、打标签、随机调用。</li>
      <li>关闭「表情包(meme)」开关后，插话不再附带表情，但收集仍会进行。</li>
    </ul>` },
  { id: 'chat', ic: '💬', title: 'AI 助手与侧栏对话', html: () => `
    <p>「AI 助手」页与右侧常驻抽屉（💬 AI 对话）共用同一段会话。</p>
    <ul class="help-list">
      <li>按实体类型生成 NPC / 人物卡 / 地区 / 日志 / 怪物。</li>
      <li>「润色上一段」「续写剧情」「剧情要点」「剧情建议」等快捷操作。</li>
      <li>「⇥ 把回复建为资料卡」：把最近一条 AI 回复一键拆为资料卡。</li>
      <li>「剧本解析」：粘贴剧本一键拆成多类资料，勾选后写入。</li>
    </ul>` },
  { id: 'relation', ic: '☸', title: '关系网', html: () => `
    <p>在全 canvas 上搭建角色/势力/地点之间的关系网络。</p>
    <ul class="help-list">
      <li>添加节点，用连线连接并标注类型（盟友/敌对/从属/未知），可着色。</li>
      <li>「一键整理」按连通分组自动聚簇排布；支持过滤、缩放、居中、位置持久化。</li>
      <li>「AI 建议关系」让 AI 分析现有节点给出新增关系建议；支持一键撤销误操作。</li>
    </ul>` },
  { id: 'raw', ic: '📄', title: '原始文本与剧本进度', html: () => `
    <p>导入任意文本类文件，自动去乱码、保留结构，得到纯净文本；也可用「AI 建议」在关键句子后内联插入带团建议（节奏、NPC 扮演、数值调整、线索埋设等），不改动原文本身。</p>
    <div class="helph3">剧本分幕与开团进度</div>
    <p>点「🎬 剧本分幕」可把整篇团本拆成一幕幕剧本（每幕含地点、出场人物、剧情经过、关键线索与道具）。切到「🎬 剧本分幕」标签后即可进入开团推进模式：</p>
    <ul class="help-list">
      <li><b>进度胶囊</b>：点每幕右上角的胶囊循环切换「未开始 → 进行中 → 已完成 → 略过」。把某幕设为「进行中」时，原先进行中的幕会自动收尾为「已完成」，顺位推进不会错位；也可点「设为当前」直接跳过去。</li>
      <li><b>伏笔兑现</b>：每幕「关键线索 / 伏笔」前都有勾选框，向玩家兑现后勾上即点亮划线。尚未兑现的伏笔会全部汇总在顶部的「本场待办」条里（点击可直接定位到那一幕），不再担心「埋了坑忘了填」。</li>
      <li><b>现场备注</b>：每幕底部可随手记录临场情况（玩家的选择、裁决结果、被迫偏离原剧情等），下次开团会自动带进开团清单。</li>
      <li><b>一键生成开团清单</b>：把当前幕的地点/出场/道具/线索与全部待兑现伏笔整理成一段提示词，自动填入侧栏对话并复制到剪贴板，直接发给 AI 索取本幕开场白与检查点提示。</li>
      <li><b>重开进度</b>：进度与剧本原文彻底分离，剧本内容一个字都不会被改动。随时可「重开进度」清空重来；剧本被 AI 重新分幕或幕数变化后，旧进度自动作废，不会错位勾到别的幕。</li>
    </ul>` },
  { id: 'memory', ic: '🧠', title: '长期记忆与快捷键', html: () => `
    <div class="helph3">长期记忆</div>
    <p>在「AI 配置」逐条记录关键设定/进度/待办，AI 每次对话自动注入，保持长对话连贯。「剧情要点」可一键提炼近期对话中的要点写入。</p>
    <div class="helph3">全局快捷键</div>
    <ul class="help-list">
      <li><code>Ctrl+K</code> 命令面板 · <code>Ctrl+Shift+F</code> 全局搜索</li>
      <li><code>Ctrl+N</code> 新建卡片 · <code>Ctrl+D</code> 骰娘 · <code>Ctrl+E</code> 临场战斗 · <code>Ctrl+T</code> 统计分析 · <code>Esc</code> 关闭浮层</li>
    </ul>` },
  { id: 'dataflow', ic: '🗄', title: '数据、备份与换机', html: () => `
    <ul class="help-list">
      <li><b>多档案</b>：设置 → 数据，可新建/切换/复制/删除多套团档案。</li>
      <li><b>自动备份</b>：每 30 分钟 + 退出应用前各备份一次；点「还原」可回滚。</li>
      <li><b>版本快照</b>：每次变更自动沉淀一份，一键回滚（保留最近 40 份）。</li>
      <li><b>自动自愈</b>：读档失败自动回退到最近完好备份/快照。</li>
      <li><b>导出/导入 JSON</b>：打包全部资料 + AI 内容（不含密钥等“设定”），换机交接更安全。</li>
    </ul>` },
  { id: 'about', ic: 'ℹ', title: '关于与反馈', html: () => `
    <p><b>KP 跑团工作台</b> v${APP_VERSION}（Electron 桌面版）—— 一款专为 TRPG 主持人（KP / 守密人 / GM）打造的 Windows 桌面辅助工具：资料管理、AI 辅助创作、地图与关系网、骰娘检定、记录润色、统计分析，全部收在一个免安装即用的应用里。制作人：<b>零弈秋</b>。</p>
    <ul class="help-list">
      <li><b>桌面外壳</b>：Electron（含 Chromium / Node.js），随包附第三方许可文本。</li>
      <li><b>骰娘内核</b>：自研 dice-core（表达式求值 / 规则判定 / 指令大脑 / 连接通道），可完全脱离 AI 独立运转。</li>
      <li><b>AI 能力</b>：调用你自己配置的 OpenAI 兼容接口，密钥本机加密保存，不经过本项目的任何服务器。</li>
      <li><b>数据自持</b>：资料全部保存在本地 <code>data</code> 目录，不上传、不经第三方服务器，请定期备份。</li>
      <li><b>免费</b>：个人独立开发的免费辅助工具，请勿用于商业用途。</li>
    </ul>
    <div class="helph3">借鉴与第三方说明</div>
    <p>本项目整体为自研实现，除下列明确列明的参考内容外，<b>不复制、不捆绑任何第三方软件的代码、素材、插件包、台词、人设与品牌</b>；发布前会经零第三方残留扫描强制校验。凡有参考，均在此列明：</p>
    <ul class="help-list">
      <li><b>DiceZone / Dice-Next</b>（AGPL-3.0 开源骰娘）—— 为让用户沿用既有操作习惯，<b>参照其公开指令表对齐了骰娘指令的名称与写法</b>（如 <code>.ra</code> / <code>.rd</code> / <code>.en</code> / <code>.log</code> 等；指令语法属通行习惯，不涉及代码复制）。CoC 房规分档（0–7 号）与疯狂症状表（<code>.ti</code> / <code>.li</code>）均<b>依据 CoC 7th 公开规则自行实现</b>，未复制其源码或数据。程序整体运行于自研 dice-core 内核，不捆绑其可执行文件与素材。</li>
      <li><b>第三方跑团工具「枭雄」</b> —— 地图模块的界面格局与操作呈现风格（v2.4.0 起），仅参考交互与布局思路，未使用其代码、素材与数据格式。</li>
      <li><b>OneBot 11</b>（社区公开协议标准）—— 骰娘接入 QQ 个人号的连接协议；按公开标准自行实现，<b>不随包捆绑任何第三方协议端</b>，需用户自备合规协议端，不逆向 QQ 私有协议。</li>
      <li><b>QQ 官方机器人开放平台 API</b>（腾讯公开接口）—— 骰娘接入官方机器人的通道，仅调用公开开放接口并自行适配。</li>
      <li><b>CoC 7th / DnD 5e</b> 规则体系 —— 检定分档与规则插件的规则依据，使用公开的规则体系本身，条目内容自行撰写与整理。</li>
      <li><b>Electron / Chromium / Node.js</b> —— 桌面运行时与打包基础，开源组件，随包附第三方许可文本。</li>
    </ul>
    <div class="helph3">侵权联系删除</div>
    <p>本项目尊重一切在先权利。若你是某项内容的权利人，认为本软件（含代码、文档、界面文案、示例数据或发布产物）中的任何部分侵犯了你的合法权益，请附权利证明与具体位置联系 <b>QQ 247910428</b>（或在本仓库提交 Issue）；核实后我们会立即删除或修改相关内容、必要时下架对应版本，并公开说明处理结果。上述说明如有表述不当之处，同样欢迎指出，我们将立即更正。</p>
    <div class="helph3">免责声明</div>
    <p>本工具为免费个人辅助软件，数据由用户自行录入与保管，请定期备份；使用中造成的任何损失（含数据丢失）作者概不负责，请勿用于商业用途或违反所在平台规则。内容仅供 TRPG 跑团与创作参考。</p>
    <p>Bug / 建议反馈 QQ：<b>247910428</b>。</p>` }
];

  function renderHelp() {
    let html = `<div class="page-title"><h2>帮助中心</h2><span class="hint">功能使用手册 · 开团流程 · AI 配置 · 分门别类随时查阅</span></div>`;
    html += `<div class="helpgrid"><aside class="helpnav">`;
    for (const c of HELP_CATS) {
      html += `<button class="ghost helpnav-item" onclick="WB.helpGo('${c.id}')">${c.ic} ${c.title}</button>`;
    }
    html += `</aside><div class="helpbody">`;
    for (const c of HELP_CATS) {
      html += `<div class="setcard helpcard" id="help-${c.id}"><h4>${c.ic} ${c.title}</h4>${c.html()}</div>`;
    }
    html += `</div></div>`;
    contentInner(html);
  }

    /* 跳到帮助中心指定小节：切视图后滚动 + 短暂高亮，让用户一眼看到那一块。
     * P5-13：随 HELP_CATS 一起放进本模块（原 app.js 闭包已无 HELP_CATS，严格模式下必抛 ReferenceError）。 */
    function helpGo(catId) {
      const id = HELP_CATS.some(c => c.id === catId) ? catId : 'start';
      switchView('help');
      requestAnimationFrame(() => {
        const el = q('help-' + id);
        if (!el) return;
        try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
        el.classList.add('help-flash');
        setTimeout(() => el.classList.remove('help-flash'), 1600);
      });
    }

    return { renderHelp, helpGo, HELP_CATS };
  };
})();
