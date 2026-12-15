'use strict';
/* 文件型数据存储：所有数据以 JSON 文件存于 EXE 同目录的 data/ 文件夹内（便携，随包即走）
 * 采用「写入临时文件后改名」的原子写，避免中途断电损坏。 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NAME = {
  pcs: '人物卡', npcs: 'NPC', regions: '地区', logs: '日志', mobs: '怪物', rules: '规则', lore: '背景', encounters: '遭遇'
};
/* 注意：encounters（遭遇）纳入持久化类型，但 renderer 侧用独立 KINDS 列表渲染，
 * 因此遭遇不会出现在资料卡网格 / 全局搜索 / 关系网等既有卡片体系中，仅作为数据被持久化与计数。 */
const KIND_LIST = ['pcs', 'npcs', 'regions', 'logs', 'mobs', 'rules', 'lore', 'encounters'];
const NAME_FIELD = { pcs: 'name', npcs: 'name', regions: 'name', logs: 'name', mobs: 'name', rules: 'name', lore: 'name', encounters: 'name' };
const SNAPSHOT_MIN_INTERVAL = 60 * 1000;   // P0-14 版本快照最小间隔（默认 1 分钟；可经 settings.snapshotMinutes 调大，单位分钟）
const RESTORE_ATTEMPT_LIMIT = 30;          // 自动恢复最多尝试的历史文件份数（按时间倒序；防病态目录拖慢启动）

function stamp() { return new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19); }
/* 带毫秒的时间戳：备份文件名只到秒时，同一秒内的两次备份会互相覆盖 */
function stampMs() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' +
    p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds()) + '-' + String(d.getMilliseconds()).padStart(3, '0');
}
/* 文件名白名单：只允许纯文件名，杜绝 restore('..\\..\\x') 这类路径穿越 */
function safeFileName(name, re) {
  const s = String(name == null ? '' : name);
  if (s !== path.basename(s)) return false;
  return re.test(s);
}

/* 数据文档形态校验：备份/快照/回退候选必须是「对象」，数组/标量一律视为无效证据 */
function isDocObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (v.entities !== undefined && (v.entities === null || typeof v.entities !== 'object' || Array.isArray(v.entities))) return false;
  return true;
}

/* _meta.json 必需结构：{}（无 version）与半写内容必须判为损坏并阻断覆盖。
 * 旧版档案缺 settings/profiles/relations/audit 时按默认值补齐（只补“缺失”，
 * 字段存在但类型错误仍视为损坏，避免把真正写坏的数据当空档放行）。 */
function normalizeMeta(v) {
  if (!isDocObject(v)) throw new Error('_meta.json 结构非法（应为对象）');
  if (typeof v.version !== 'number' && typeof v.version !== 'string') {
    throw new Error('_meta.json 缺少 version 或类型非法（疑似空档/半写）');
  }
  if (v.settings === undefined) v.settings = {};
  else if (!v.settings || typeof v.settings !== 'object' || Array.isArray(v.settings)) throw new Error('_meta.json settings 类型非法');
  if (v.profiles === undefined) v.profiles = [];
  else if (!Array.isArray(v.profiles)) throw new Error('_meta.json profiles 类型非法');
  if (v.audit === undefined) v.audit = [];
  else if (!Array.isArray(v.audit)) throw new Error('_meta.json audit 类型非法');
  if (v.relations === undefined) v.relations = { nodes: [], edges: [] };
  else if (!v.relations || typeof v.relations !== 'object' || Array.isArray(v.relations)
    || !Array.isArray(v.relations.nodes) || !Array.isArray(v.relations.edges)) throw new Error('_meta.json relations 类型非法');
  return v;
}

/* 落盘完整性校验：重新读回临时文件，比对字节长度与内容指纹。
 * 只要长度或指纹对不上（截断/半写/被并发改写），就判定本次写入不完整，不替换正式文件。 */
function verifyWritten(tmp, content) {
  const back = fs.readFileSync(tmp, 'utf8');
  if (back.length !== content.length || quickHash(back) !== quickHash(content)) {
    throw new Error('写入完整性校验失败：落盘内容与预期不一致（长度 ' + back.length + '/' + content.length + '）');
  }
  return true;
}

/* 原子写（同步）：tmp → fsync → 校验 → rename。返回 { ok, error }，失败会把临时文件留证为 .failed-<ts>.tmp */
function atomicWriteSync(target, content) {
  const tmp = target + '.tmp';
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'w');
      fs.writeFileSync(fd, content, 'utf8');
      try { fs.fsyncSync(fd); } catch (_) {}      // 个别文件系统不支持 fsync，忽略即可
    } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} } }
    verifyWritten(tmp, content);
    fs.renameSync(tmp, target);
    return { ok: true };
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.renameSync(tmp, target + '.failed-' + Date.now() + '.tmp'); } catch (_) {}
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

/* 原子写（异步）：与同步版同一套 tmp → 校验 → rename 语义，供备份/快照等大文件走非阻塞路径 */
async function atomicWriteAsync(target, content) {
  const tmp = target + '.tmp';
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const fh = await fs.promises.open(tmp, 'w');
    try {
      await fh.writeFile(content, 'utf8');
      try { await fh.sync(); } catch (_) {}
    } finally { try { await fh.close(); } catch (_) {} }
    const back = await fs.promises.readFile(tmp, 'utf8');
    if (back.length !== content.length || quickHash(back) !== quickHash(content)) {
      throw new Error('写入完整性校验失败：落盘内容与预期不一致（长度 ' + back.length + '/' + content.length + '）');
    }
    await fs.promises.rename(tmp, target);
    return { ok: true };
  } catch (e) {
    try { await fs.promises.unlink(tmp); } catch (_) {}
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

function emptyData() {
  return {
    version: 3,
    entities: { pcs: [], npcs: [], regions: [], logs: [], mobs: [], rules: [], lore: [], encounters: [] },
    fields: null,           // 自定义字段 schema；null 表示用内置默认
    profiles: [],           // AI 角色卡
    relations: { nodes: [], edges: [] }, // 关系网（可拖动节点 + 带标签连线），独立于实体表持久化
    settings: {},           // 主题/布局/活动角色等 UI 偏好（含档案名/自动备份）
    audit: [],
    created: new Date().toISOString()
  };
}

class DataStore {
  constructor(folder) {
    this.folder = folder;
    this.name = 'main';                       // 'main' => kp-data.json，其余 => kp-<name>.json
    this.file = path.join(folder, 'kp-data.json');
    this.auto = null;
    this.backups = path.join(folder, 'backups');
    this.corrupt = path.join(this.backups, 'corrupt');   // 损坏/被外部改写的分片隔离区（原字节留证，供人工排查与恢复）
    this.snapshots = path.join(folder, 'snapshots');   // 自动「版本快照」目录（随每次内容变更去重沉淀）
    this._lastSnapHash = null;                           // 内容哈希去重：内容没变就不新写快照
    this._lastSnapTs = 0;                                // 节流：两次快照之间至少间隔 SNAPSHOT_MIN_INTERVAL（可配置）
    this._recoveredFrom = null;                          // 读档自愈来源（'backup' | 'snapshot' | null）
    this.maps = path.join(folder, 'maps');               // 外置底图目录（base64 → 文件）
    this._lastWriteHash = null;                          // write() 已算好的哈希，供 maybeSnapshot 复用
    this._shardDir = null;                               // 分片目录路径（load 时确定）
    this._entityHashes = {};                             // 各实体类型的上次写入哈希，用于增量写入
    this._lastMetaHash = null;                           // _meta.json 上次写入哈希，内容未变不写盘
    this._snapBusy = false;                              // 快照异步写入进行中标记，避免并发写重名
    this._snapPending = null;                            // 进行中的快照写入 Promise（供测试/退出前等待收尾）
    this._doc = null;                                    // 内存态文档缓存：供备份轮询/meta 复用，避免周期性整档读盘
    this._readErrors = [];                               // 读失败记录（结构化，随 meta 暴露给主进程与界面）
    this._quarantine = {};                               // kind -> 隔离记录：损坏分片已留证后才允许继续写
    this._diskBasis = {};                                // kind -> {size,mtimeMs}|{absent}：写入前防覆盖校验基线
    fs.mkdirSync(this.folder, { recursive: true });
    fs.mkdirSync(this.backups, { recursive: true });
    fs.mkdirSync(this.corrupt, { recursive: true });
    fs.mkdirSync(this.snapshots, { recursive: true });
    fs.mkdirSync(this.maps, { recursive: true });
  }

  fileFor(name) { return name === 'main' ? path.join(this.folder, 'kp-data.json') : path.join(this.folder, 'kp-' + name + '.json'); }

  switchTo(name) {
    this.name = name; this.file = this.fileFor(name);
    this._shardDir = null; this._entityHashes = {}; this._lastMetaHash = null;
    this._lastSnapHash = null; this._lastSnapTs = 0;
    this._readErrors = []; this._quarantine = {}; this._diskBasis = {}; this._recoveredFrom = null;
  }

  /* 归档目录：所有档案 JSON 存于 data/ 文件夹内，主档案固定为 kp-data.json。
   * 注意：主文件 kp-data.json 必须被目录扫描显式跳过，否则会被 kp-*.json
   * 正则以主文件名衍生出名为 “data” 的幽灵档案，在数据选择中被选中即引发冲突卡死。 */
  listArchives() {
    const out = [];
    const seen = new Set();
    try {
      for (const f of fs.readdirSync(this.folder)) {
        const full = path.join(this.folder, f);
        // 分片档案：kp-<name>/ 目录内含 _meta.json
        if (/^kp-(.+)$/.test(f)) {
          try {
            if (fs.statSync(full).isDirectory()) {
              const m2 = /^kp-(.+)$/.exec(f);
              if (m2 && m2[1] !== 'main' && fs.existsSync(path.join(full, '_meta.json'))) {
                out.push({ name: m2[1], file: f, modified: fs.statSync(path.join(full, '_meta.json')).mtimeMs });
                seen.add(m2[1]);
              }
            }
          } catch (_) {}
        }
        // 旧格式档案：kp-<name>.json 文件
        if (f === 'kp-data.json') continue;
        const m = /^kp-(.+)\.json$/.exec(f);
        if (m && m[1] !== 'main' && !seen.has(m[1])) {
          const p = path.join(this.folder, f);
          try { out.push({ name: m[1], file: f, modified: fs.statSync(p).mtimeMs }); } catch (_) {}
        }
      }
    } catch (_) {}
    if (!out.some(a => a.name === 'main')) {
      const mainShard = path.join(this.folder, 'kp-main');
      if (fs.existsSync(path.join(mainShard, '_meta.json'))) {
        out.unshift({ name: 'main', file: 'kp-main', modified: fs.statSync(path.join(mainShard, '_meta.json')).mtimeMs });
      } else {
        try { out.unshift({ name: 'main', file: 'kp-data.json', modified: fs.existsSync(this.file) ? fs.statSync(this.file).mtimeMs : 0 }); } catch (_) {}
      }
    }
    out.sort((a, b) => (b.modified || 0) - (a.modified || 0));
    return out;
  }

  createArchive(name) {
    if (!name || !String(name).trim()) return { ok: false, error: '档案名不能为空' };
    name = String(name).trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);   // 允许中文/主题名，仅清洗文件名非法字符
    if (!name) return { ok: false, error: '档案名不合法' };
    if (name === 'main' || name === 'data') return { ok: false, error: '该名称与数据目录/主档案保留名冲突，请换一个名字' };
    const shardDir = path.join(this.folder, 'kp-' + name);
    if (fs.existsSync(this.fileFor(name)) || fs.existsSync(path.join(shardDir, '_meta.json')))
      return { ok: false, error: '同名档案已存在' };
    const fresh = emptyData();
    fresh.settings.archiveLabel = name;
    // 直接创建分片格式
    fs.mkdirSync(shardDir, { recursive: true });
    for (const k of KIND_LIST) fs.writeFileSync(path.join(shardDir, k + '.json'), '[]', 'utf8');
    const meta = Object.assign({}, fresh); delete meta.entities;
    fs.writeFileSync(path.join(shardDir, '_meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    return { ok: true, name };
  }

  duplicateArchive(name) {
    const shardDir = path.join(this.folder, 'kp-' + name);
    const f = this.fileFor(name);
    const hasShard = fs.existsSync(path.join(shardDir, '_meta.json'));
    const hasLegacy = fs.existsSync(f);
    if (!hasShard && !hasLegacy) return { ok: false, error: '源档案不存在' };
    const base = (name === 'main' || name === 'default' ? 'copy' : name);
    let cand = base + '-copy'; let i = 1;
    while (fs.existsSync(path.join(this.folder, 'kp-' + cand)) || fs.existsSync(this.fileFor(cand))) { cand = base + '-copy' + (++i); }
    try {
      if (hasShard) {
        const dst = path.join(this.folder, 'kp-' + cand);
        fs.mkdirSync(dst, { recursive: true });
        for (const file of fs.readdirSync(shardDir)) fs.copyFileSync(path.join(shardDir, file), path.join(dst, file));
      }
      if (hasLegacy) fs.copyFileSync(f, this.fileFor(cand));
      return { ok: true, name: cand };
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  deleteArchive(name) {
    const shardDir = path.join(this.folder, 'kp-' + name);
    const f = this.fileFor(name);
    const hasShard = fs.existsSync(path.join(shardDir, '_meta.json'));
    const hasLegacy = fs.existsSync(f);
    if (!hasShard && !hasLegacy) return { ok: false, error: '档案不存在' };
    if (name === 'main') return { ok: false, error: '主档案不可删除，可清空或另建' };
    try {
      if (hasShard) {
        for (const file of fs.readdirSync(shardDir)) { try { fs.unlinkSync(path.join(shardDir, file)); } catch (_) {} }
        try { fs.rmdirSync(shardDir); } catch (_) {}
      }
      if (hasLegacy) fs.unlinkSync(f);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  listBackups() {
    const out = [];
    try {
      for (const f of fs.readdirSync(this.backups)) {
        if (/^kp-backup-.*\.json$/.test(f)) {
          const p = path.join(this.backups, f);
          try { out.push({ file: f, size: fs.statSync(p).size, modified: fs.statSync(p).mtimeMs }); } catch (_) {}
        }
      }
    } catch (_) {}
    out.sort((a, b) => (b.modified || 0) - (a.modified || 0));
    return out;
  }

  restore(fileName) {
    /* 文件名必须是不含路径的纯文件名（path.basename 校验，防 ../ 穿越） */
    if (!safeFileName(fileName, /^kp-backup-[^/\\]+\.json$/)) return { ok: false, error: '非法备份文件名' };
    const p = path.join(this.backups, fileName);
    if (!fs.existsSync(p)) return { ok: false, error: '备份不存在' };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(p, 'utf8'));   // 解析即完整性校验：坏文件绝不写进主数据
    } catch (e) { return { ok: false, error: '备份内容已损坏，未应用：' + ((e && e.message) || String(e)) }; }
    if (!isDocObject(parsed)) return { ok: false, error: '备份内容结构非法（不是数据文档），未应用' };
    const r = this._applyDocForced(this._normalizeRestoredDoc(parsed));
    if (!r.ok) return { ok: false, error: '恢复未完成：' + r.error, kinds: r.kinds };
    this._lastSnapHash = null; this._lastSnapTs = 0;
    return { ok: true };
  }

  /* ===== 自动「版本快照」：在保存时按内容变更去重沉淀最近 N 份，可随时回滚 =====
   * 异步写入（fs.promises）：整档序列化可能很大，避免在保存路径上同步阻塞主进程。
   * 写入走 tmp → 校验 → rename，杜绝半写快照被当成可用回滚点。 */
  async maybeSnapshot(d) {
    if (this._snapBusy) return;                                       // 上一次快照未落地，本轮回退跳过，避免并发写重名
    const now = Date.now();
    // P0-14 降频：默认 1 分钟沉淀一次；可经 settings.snapshotMinutes（分钟）调大，避免高频改动的磁盘压力
    const cfgMin = d && d.settings && Number(d.settings.snapshotMinutes);
    const interval = cfgMin > 0 && Number.isFinite(cfgMin)
      ? Math.max(cfgMin * 60 * 1000, SNAPSHOT_MIN_INTERVAL)
      : SNAPSHOT_MIN_INTERVAL;
    if (this._lastSnapTs && now - this._lastSnapTs < interval) return;
    const h = this._lastWriteHash;                                    // 复用 write() 已算好的哈希，不再重复序列化
    if (!h || h === this._lastSnapHash) { this._lastSnapTs = now; return; }
    const name = 'snap-' + stamp() + '-' + Math.floor(now / 1000) + '.json';
    this._snapBusy = true;
    const p = (async () => {
      try {
        const r = await atomicWriteAsync(path.join(this.snapshots, name), JSON.stringify(d));  // 紧凑序列化
        if (!r.ok) { this._lastSnapError = r.error; return; }          // 校验/落盘失败：不推进去重哈希，下轮重试
        this._lastSnapError = null;
        this._lastSnapHash = h; this._lastSnapTs = now;
        pruneSnapshots(this.snapshots, 40);                            // 只保留最近 40 份，防止无限增长
      } catch (e) {
        this._lastSnapError = (e && e.message) || String(e);
      } finally {
        this._snapBusy = false;
      }
    })();
    this._snapPending = p;
    return p;
  }
  listSnapshots() {
    const out = [];
    try {
      for (const f of fs.readdirSync(this.snapshots)) {
        if (/^snap-.*\.json$/.test(f)) {
          const p = path.join(this.snapshots, f);
          try { out.push({ file: f, size: fs.statSync(p).size, modified: fs.statSync(p).mtimeMs }); } catch (_) {}
        }
      }
    } catch (_) {}
    out.sort((a, b) => (b.modified || 0) - (a.modified || 0));
    return out;
  }
  restoreSnapshot(fileName) {
    if (!safeFileName(fileName, /^snap-[^/\\]+\.json$/)) return { ok: false, error: '非法快照文件名' };
    const p = path.join(this.snapshots, fileName);
    if (!fs.existsSync(p)) return { ok: false, error: '快照不存在' };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) { return { ok: false, error: '快照内容已损坏，未应用：' + ((e && e.message) || String(e)) }; }
    if (!isDocObject(parsed)) return { ok: false, error: '快照内容结构非法（不是数据文档），未应用' };
    const r = this._applyDocForced(this._normalizeRestoredDoc(parsed));
    if (!r.ok) return { ok: false, error: '恢复未完成：' + r.error, kinds: r.kinds };
    this._lastSnapHash = null; this._lastSnapTs = 0;
    return { ok: true };
  }

  /* 损坏自愈的候选数据源：备份 + 快照按修改时间倒序合并，返回全部候选（供按序尝试） */
  _restoreCandidates() {
    const out = [];
    try {
      for (const b of this.listBackups()) out.push({ src: 'backup', file: b.file, modified: b.modified || 0, path: path.join(this.backups, b.file) });
    } catch (_) {}
    try {
      for (const s of this.listSnapshots()) out.push({ src: 'snapshot', file: s.file, modified: s.modified || 0, path: path.join(this.snapshots, s.file) });
    } catch (_) {}
    out.sort((a, b) => (b.modified || 0) - (a.modified || 0));
    return out;
  }

  /* 读取一份候选：解析失败或结构非法都返回 null（跳过，继续试下一份） */
  _readCandidate(c) {
    try {
      const parsed = JSON.parse(fs.readFileSync(c.path, 'utf8'));
      return isDocObject(parsed) ? parsed : null;
    } catch (_) { return null; }
  }

  /* 单个分片损坏时，从历史（备份/快照，时间倒序）找回该实体类型的最近可用内容。
   * 判据是「该 kind 存在且为数组」而非「非空」：合法空数组也是历史事实，
   * 若要求非空会跳过最近一份、回退到更老备份，从而复活用户已删除的条目。
   * 返回 { data, src, file } 或 null；最多尝试 RESTORE_ATTEMPT_LIMIT 份。 */
  _recoverKindFromHistory(kind) {
    let n = 0;
    for (const c of this._restoreCandidates()) {
      if (++n > RESTORE_ATTEMPT_LIMIT) break;
      const doc = this._readCandidate(c);
      if (!doc) continue;
      const arr = doc.entities && doc.entities[kind];
      if (Array.isArray(arr)) return { data: JSON.parse(JSON.stringify(arr)), src: c.src, file: c.file };
    }
    return null;
  }

  /* 整档自愈：按时间倒序（备份/快照混排）逐份尝试，取第一个可解析且结构合法的一份。
   * 旧实现只试「最新一份」，最新一份恰好半写/损坏时自愈链直接失效。 */
  tryNearestRestore() {
    let n = 0;
    for (const c of this._restoreCandidates()) {
      if (++n > RESTORE_ATTEMPT_LIMIT) break;
      const doc = this._readCandidate(c);
      if (!doc) continue;
      doc.__src = c.src;
      doc.__file = c.file;
      return doc;
    }
    return null;
  }

  uid() { return crypto.randomBytes(8).toString('hex'); }

  /* ===== 读失败留证 / 隔离 / 防覆盖基线 =====
   * 设计原则：解析失败绝不静默降级。坏分片先整体隔离留证（原字节不动），
   * 再从历史（备份/快照，时间倒序）找回该类型最近可用内容；同时把结构化错误
   * 挂在 _readErrors 上，经 meta().readError 暴露给主进程与界面。 */
  _statBasis(p) {
    try { const st = fs.statSync(p); return { size: st.size, mtimeMs: st.mtimeMs }; }
    catch (_) { return { absent: true }; }
  }
  _basisEqual(a, b) {
    if (!a || !b) return false;
    if (a.absent || b.absent) return !!(a.absent && b.absent);
    return a.size === b.size && a.mtimeMs === b.mtimeMs;
  }
  _recordReadError(rec) {
    const dup = this._readErrors.some(e => e.kind === rec.kind && e.file === rec.file && e.error === rec.error);
    if (!dup) this._readErrors.push(rec);
  }
  /* 该类型本次读取成功（含人工修复后）→ 撤掉旧告警，避免长期挂着一个已不成立的错误 */
  _clearReadError(kind) {
    this._readErrors = this._readErrors.filter(e => e.kind !== kind);
    delete this._quarantine[kind];
  }
  /* 隔离损坏文件：复制到 backups/corrupt/ 留证（原字节一字不改），原文件留在原位并置 blocked。
   * 不移动原文件：移走会让下次启动把「损坏」看成「文件缺失」而当作正常空数组，
   * 随后一次保存就把空档固化下来（复核 P1-1）。留在原位则每次启动都重新报错并继续阻断覆盖，
   * 直到用户显式恢复（restore/restoreSnapshot 会强制写入并清掉阻断）。 */
  _quarantineFile(target, kind, err) {
    const base = path.basename(target).replace(/\.json$/, '');
    let raw = null;
    try { raw = fs.readFileSync(target, 'utf8'); } catch (_) {}
    /* 按内容指纹命名并去重：同一份坏内容反复启动也只留一份副本，不随启动次数膨胀 */
    const tag = raw != null ? quickHash(raw) : (stampMs() + '-' + crypto.randomBytes(2).toString('hex'));
    const dest = path.join(this.corrupt, base + '.' + tag + '.corrupt.json');
    let preserved = null;
    try {
      fs.mkdirSync(this.corrupt, { recursive: true });
      if (!fs.existsSync(dest)) fs.copyFileSync(target, dest);
      preserved = dest;
    } catch (_) {}
    const rec = {
      kind, file: target, error: (err && err.message) || String(err),
      at: new Date().toISOString(), preserved, isolated: false, blocked: true, recovered: null
    };
    this._recordReadError(rec);
    this._quarantine[kind] = rec;
    return rec;
  }
  readErrors() { return this._readErrors.map(e => Object.assign({}, e)); }
  readErrorSummary() { return this._readErrors.length ? { kinds: this._readErrors.map(e => e.kind), errors: this.readErrors() } : null; }

  /* 分片读取：从 kp-<name>/ 目录加载 _meta.json + 各实体文件 */
  _loadSharded() {
    const dir = this._shardDir;
    const base = emptyData();
    const metaPath = path.join(dir, '_meta.json');
    let meta = {};
    try {
      meta = normalizeMeta(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
      this._clearReadError('_meta');
    } catch (e) {
      meta = {};
      this._quarantineFile(metaPath, '_meta', e);   // 复制留证 + 禁止覆盖，绝不静默当空文档
    }
    this._diskBasis['_meta'] = this._statBasis(metaPath);
    const d = Object.assign(base, meta);
    if (!d.entities || typeof d.entities !== 'object' || Array.isArray(d.entities)) d.entities = {};
    for (const k of KIND_LIST) {
      const f = path.join(dir, k + '.json');
      let parsed, readErr = null;
      const has = fs.existsSync(f);
      if (has) { try { parsed = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { readErr = e; } }
      if (!has) {
        /* 文件缺失（迁移未完成/被外部删除）：按空数组降级，不制造读错误 */
        d.entities[k] = []; this._entityHashes[k] = null;
      } else if (!readErr && !Array.isArray(parsed)) {
        readErr = new Error('分片结构非法（应为数组）');
      }
      if (readErr) {
        const rec = this._quarantineFile(f, k, readErr);
        const alt = this._recoverKindFromHistory(k);
        if (alt) {
          d.entities[k] = alt.data;
          rec.recovered = 'history';
          rec.recoveredFrom = { src: alt.src, file: alt.file };
          if (!this._recoveredFrom) this._recoveredFrom = alt.src;
        } else {
          d.entities[k] = [];
        }
        this._entityHashes[k] = null;              // 不信任旧哈希：恢复后必须整片重写
      } else if (has) {
        d.entities[k] = parsed;
        this._entityHashes[k] = quickHash(JSON.stringify(parsed));
        this._clearReadError(k);
      }
      this._diskBasis[k] = this._statBasis(f);     // 原文件保留在原位（阻断覆盖），基线即这份坏文件
    }
    if (!Array.isArray(d.profiles)) d.profiles = [];
    if (!d.settings || typeof d.settings !== 'object') d.settings = {};
    if (!Array.isArray(d.audit)) d.audit = [];
    // 回填外置底图
    if (d.maps) {
      for (const m of d.maps) {
        if (m && typeof m.img === 'string' && m.img.startsWith('$IMG_FILE:')) {
          const fname = m.img.slice(10);
          const p = path.join(this.maps, fname);
          if (fs.existsSync(p)) { try { m.img = fs.readFileSync(p, 'utf8'); } catch (_) { m.img = ''; } }
          else m.img = '';
        }
      }
    }
    return d;
  }

  /* 旧格式 → 分片迁移：备份 → 拆文件 → 重命名旧文件 */
  _migrateToSharded(d) {
    const shardDir = path.join(this.folder, 'kp-' + this.name);
    fs.mkdirSync(shardDir, { recursive: true });
    // 备份旧文件
    try { fs.copyFileSync(this.file, path.join(this.backups, 'kp-legacy-' + Date.now() + '.json')); } catch (_) {}
    // 写入各实体文件
    for (const k of KIND_LIST) {
      const content = JSON.stringify((d.entities && d.entities[k]) || [], null, 2);
      fs.writeFileSync(path.join(shardDir, k + '.json'), content, 'utf8');
      this._entityHashes[k] = quickHash(content);
      this._diskBasis[k] = this._statBasis(path.join(shardDir, k + '.json'));
    }
    // 写入 _meta.json（不含 entities）
    const meta = Object.assign({}, d);
    delete meta.entities;
    fs.writeFileSync(path.join(shardDir, '_meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    this._diskBasis['_meta'] = this._statBasis(path.join(shardDir, '_meta.json'));
    // 重命名旧文件
    try { fs.renameSync(this.file, this.file + '.legacy'); } catch (_) {}
    this._shardDir = shardDir;
  }

  load() {
    /* 优先检查分片目录 */
    this._shardDir = path.join(this.folder, 'kp-' + this.name);
    this._entityHashes = {};
    this._diskBasis = {};
    this._recoveredFrom = null;
    if (fs.existsSync(path.join(this._shardDir, '_meta.json'))) {
      return this._remember(this._loadSharded());
    }
    this._shardDir = null;
    this._diskBasis['_legacy'] = this._statBasis(this.file);

    if (!fs.existsSync(this.file)) {
      const fresh = emptyData();
      this.write(fresh);
      return this._remember(fresh);
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const base = emptyData();
      const d = Object.assign(base, raw || {});
      if (!d.entities) d.entities = {};
      for (const k of KIND_LIST) if (!Array.isArray(d.entities[k])) d.entities[k] = [];
      if (!Array.isArray(d.profiles)) d.profiles = [];
      if (!d.settings || typeof d.settings !== 'object') d.settings = {};
      if (!Array.isArray(d.audit)) d.audit = [];
      // 回填外置底图：$IMG_FILE: 标记 → 从 maps/ 目录读取实际 base64 数据
      if (d.maps) {
        for (const m of d.maps) {
          if (m && typeof m.img === 'string' && m.img.startsWith('$IMG_FILE:')) {
            const fname = m.img.slice(10);
            const p = path.join(this.maps, fname);
            if (fs.existsSync(p)) { try { m.img = fs.readFileSync(p, 'utf8'); } catch (_) { m.img = ''; } }
            else m.img = '';
          }
        }
      }
      /* 自动迁移到分片格式 */
      try { this._migrateToSharded(d); } catch (_) {}
      return this._remember(d);
    } catch (e) {
      /* 损坏自愈：坏文件留证 → 备份/快照按时间倒序逐份尝试 → 都失败才重置为空（错误同样记录在案） */
      const t = 'kp-data.corrupt-' + Date.now() + '.json';
      let preserved = null;
      try { fs.copyFileSync(this.file, path.join(this.backups, t)); preserved = path.join(this.backups, t); } catch (_) {}
      this._recordReadError({
        kind: '_legacy', file: this.file, error: (e && e.message) || String(e),
        at: new Date().toISOString(), preserved, isolated: false, blocked: false, recovered: null
      });
      const alt = this.tryNearestRestore();
      if (alt) {
        this._recoveredFrom = alt.__src || 'snapshot';
        delete alt.__src; delete alt.__file;
        this.write(alt);
        return this._remember(alt);
      }
      const fresh = emptyData();
      this.write(fresh);
      return this._remember(fresh);
    }
  }

  /* 写盘保护：与备份/快照同一套原子写（tmp → fsync → 回读校验 → rename）。
   * 失败时保留 `.failed-<ts>.tmp` 现场，并把错误挂到 _lastWriteError 供上层感知。 */
  _writeShardFile(kind, target, content) {
    const r = atomicWriteSync(target, content);
    if (r.ok) return true;
    this._lastWriteError = r.error;
    if (!Array.isArray(this._writeFailedKinds)) this._writeFailedKinds = [];
    this._writeFailedKinds.push(kind);
    return false;
  }
  lastWriteError() {
    const w = this._lastWriteError; const k = this._writeFailedKinds;
    const ok = !w || (k && k.length === 0);
    const err = !w ? null : w;
    this._lastWriteError = null; this._writeFailedKinds = [];
    return { ok, error: err, kinds: (k || []).concat() };
  }

  /* 保存前防覆盖校验：比对分片「读取时基线」与当前磁盘状态。
   * 基线不一致说明文件在读取后被外部改动/被其它进程半写，直接覆盖会丢掉本进程看不到的数据，
   * 因此拒绝写入、把当前磁盘文件复制留证，并让上层把 ok:false + error 透出到界面。 */
  _guardOverwrite(kind, target) {
    const q = this._quarantine[kind];
    if (q && q.blocked) {
      return { ok: false, error: '分片 ' + path.basename(target) + ' 读取失败且无法安全隔离，已阻止覆盖以保留原文件' + (q.preserved ? '（损坏内容留证：' + q.preserved + '）' : '') };
    }
    const now = this._statBasis(target);
    const basis = this._diskBasis[kind];
    if (!basis) { this._diskBasis[kind] = now; return { ok: true }; }   // 尚无基线（未 load 过）：以当前磁盘状态为基线放行
    if (this._basisEqual(now, basis)) return { ok: true };
    let preserved = null;
    if (!now.absent) {
      try {
        fs.mkdirSync(this.corrupt, { recursive: true });
        const dest = path.join(this.corrupt, 'conflict-' + path.basename(target, '.json') + '-' + stampMs() + '-' + crypto.randomBytes(2).toString('hex') + '.json');
        fs.copyFileSync(target, dest); preserved = dest;
      } catch (_) {}
    }
    return { ok: false, error: '检测到 ' + path.basename(target) + ' 在读取后被外部改动，已阻止覆盖以避免数据丢失' + (preserved ? '（现场留证：' + preserved + '）' : '') };
  }
  _recordWriteFailure(kind, msg) {
    this._lastWriteError = msg;
    if (!Array.isArray(this._writeFailedKinds)) this._writeFailedKinds = [];
    this._writeFailedKinds.push(kind);
  }
  /* 回读校验：正式文件内容必须与预期逐字一致 */
  _verifyOnDisk(target, content) {
    try { return fs.readFileSync(target, 'utf8') === content; } catch (_) { return false; }
  }
  /* 显式恢复前的写前预检：目标若是目录 / 父目录不可写，先整体失败，避免恢复只落一半 */
  _preflightTargets(targets) {
    const bad = [];
    for (const t of targets) {
      try {
        const st = fs.statSync(t);
        if (st.isDirectory()) bad.push(path.basename(t) + ' 被目录占用，无法写入');
      } catch (e) { if (e && e.code !== 'ENOENT') bad.push(path.basename(t) + '：' + ((e && e.message) || String(e))); }
      try { fs.accessSync(path.dirname(t), fs.constants.W_OK); }
      catch (e) { bad.push(path.dirname(t) + ' 不可写：' + ((e && e.message) || String(e))); }
      if (fs.existsSync(t)) {
        try { fs.accessSync(t, fs.constants.W_OK); } catch (_) { /* 只读文件仍可被 rename 覆盖，交由写临时文件+rename 处理 */ }
      }
    }
    return bad;
  }
  /* 强制覆盖前留证：磁盘内容若已偏离读取基线（外部改动），先复制一份到 corrupt/ */
  _preserveChanged(kind, target) {
    const now = this._statBasis(target);
    if (now.absent) return;
    const basis = this._diskBasis[kind];
    if (basis && this._basisEqual(now, basis)) return;
    try {
      fs.mkdirSync(this.corrupt, { recursive: true });
      fs.copyFileSync(target, path.join(this.corrupt, 'restore-' + path.basename(target, '.json') + '-' + stampMs() + '-' + crypto.randomBytes(2).toString('hex') + '.json'));
    } catch (_) {}
  }

  /* 恢复前规范化：老备份可能缺 profiles/relations/audit 等顶层字段，
   * 直接写回会让 _meta.json 不满足必需结构、下次启动被判损坏。这里按 emptyData 补默认值。 */
  _normalizeRestoredDoc(parsed) {
    const d = Object.assign(emptyData(), parsed);
    if (!d.entities || typeof d.entities !== 'object' || Array.isArray(d.entities)) d.entities = {};
    for (const k of KIND_LIST) if (!Array.isArray(d.entities[k])) d.entities[k] = [];
    if (!Array.isArray(d.profiles)) d.profiles = [];
    if (!d.settings || typeof d.settings !== 'object' || Array.isArray(d.settings)) d.settings = {};
    if (!Array.isArray(d.audit)) d.audit = [];
    const r = d.relations;
    if (!r || typeof r !== 'object' || Array.isArray(r) || !Array.isArray(r.nodes) || !Array.isArray(r.edges)) {
      d.relations = { nodes: [], edges: [] };
    }
    return d;
  }

  /* 底图外置：data: URL → maps/<内容指纹>.img，并把文档字段替换成 $IMG_FILE: 标记。
   * 返回还原列表；序列化结束必须调用 _restoreMaps 把内存中的 base64 放回去。 */
  _externalizeMaps(d) {
    const saved = [];
    if (d.maps) {
      for (let i = 0; i < d.maps.length; i++) {
        const m = d.maps[i];
        if (m && typeof m.img === 'string' && m.img.startsWith('data:')) {
          const fname = quickHash(m.img) + '.img';
          /* 文件名即内容指纹：同内容底图已落盘则跳过重写，避免每轮保存重写数 MB base64 */
          try { if (!fs.existsSync(path.join(this.maps, fname))) fs.writeFileSync(path.join(this.maps, fname), m.img); } catch (_) {}
          saved.push({ i, img: m.img });
          m.img = '$IMG_FILE:' + fname;
        }
      }
    }
    return saved;
  }
  _restoreMaps(d, saved) {
    for (const s of saved || []) if (d && d.maps && d.maps[s.i]) d.maps[s.i].img = s.img;
  }

  /* 显式恢复（restore/restoreSnapshot）专用：忽略哈希跳过与隔离阻断，强制整档写入并回读校验。
   * 旧实现走 write()，当备份内容恰好与 _entityHashes 一致而磁盘被外部改写时会整段跳过写入，
   * 却仍返回 ok:true —— 假成功（复核 P1-2）。
   * 落盘方式：先全部写 <target>.restore-tmp 并回读校验，再统一 rename，尽量把“只落一半”的窗口压到最小。
   * 注意：rename 阶段仍是逐文件执行，跨文件不是严格原子（进程崩溃仍可能留下部分新分片）；
   * 真正的跨文件原子需要目录级事务，本包不做，重建/回滚以备份与 corrupt 留证为兜底。 */
  _applyDocForced(d) {
    const saved = this._externalizeMaps(d);
    try {
      const jobs = [];
      if (this._shardDir) {
        fs.mkdirSync(this._shardDir, { recursive: true });
        for (const k of KIND_LIST) jobs.push({ kind: k, target: path.join(this._shardDir, k + '.json'), content: JSON.stringify(d.entities[k] || []) });
        const meta = Object.assign({}, d);
        delete meta.entities;
        jobs.push({ kind: '_meta', target: path.join(this._shardDir, '_meta.json'), content: JSON.stringify(meta) });
      } else {
        jobs.push({ kind: '_legacy', target: this.file, content: JSON.stringify(d) });
      }
      const pre = this._preflightTargets(jobs.map(j => j.target));
      if (pre.length) {
        this._lastWriteError = pre.join('；');
        this._writeFailedKinds = jobs.map(j => j.kind);
        return { ok: false, error: this._lastWriteError, kinds: this._writeFailedKinds };
      }
      /* 阶段 A：全部写临时文件 + 回读校验；任一份失败就清掉全部临时文件，不动任何正式文件 */
      const tmps = [];
      for (const j of jobs) {
        const tmp = j.target + '.restore-tmp';
        try {
          fs.writeFileSync(tmp, j.content, 'utf8');
          if (fs.readFileSync(tmp, 'utf8') !== j.content) throw new Error('临时文件回读校验不一致');
          tmps.push(tmp);
        } catch (e) {
          try { fs.unlinkSync(tmp); } catch (_) {}          // 连失败那一份的临时文件一并清理
          for (const t of tmps) { try { fs.unlinkSync(t); } catch (_) {} }
          this._lastWriteError = j.kind + ' 写入临时文件失败：' + ((e && e.message) || String(e));
          this._writeFailedKinds = [j.kind];
          return { ok: false, error: this._lastWriteError, kinds: this._writeFailedKinds };
        }
      }
      /* 阶段 B：统一 rename（同目录内快速改名），逐份记录结果 */
      const errs = [];
      for (let i = 0; i < jobs.length; i++) {
        const j = jobs[i];
        this._preserveChanged(j.kind, j.target);
        try { fs.renameSync(tmps[i], j.target); }
        catch (e) { errs.push({ kind: j.kind, error: (e && e.message) || String(e) }); continue; }
        if (!this._verifyOnDisk(j.target, j.content)) { errs.push({ kind: j.kind, error: '回读校验不一致' }); continue; }
        if (j.kind === '_meta') this._lastMetaHash = quickHash(j.content);
        else this._entityHashes[j.kind] = quickHash(j.content);
        this._diskBasis[j.kind] = this._statBasis(j.target);
        this._clearReadError(j.kind);              // 恢复成功 → 解除该类型的阻断与告警
      }
      if (errs.length) {
        this._lastWriteError = errs.map(e => e.kind + '：' + e.error).join('；');
        this._writeFailedKinds = errs.map(e => e.kind);
        return { ok: false, error: this._lastWriteError, kinds: this._writeFailedKinds };
      }
      this._lastWriteError = null; this._writeFailedKinds = [];
      return { ok: true };
    } finally {
      this._restoreMaps(d, saved);
    }
  }

  write(d) {
    this._lastWriteError = null;
    this._writeFailedKinds = [];
    fs.mkdirSync(this.folder, { recursive: true });
    /* 底图外置：data: URL 落到 maps/，序列化时写入 $IMG_FILE: 标记（helper 见 _externalizeMaps） */
    const _saved = this._externalizeMaps(d);

    if (this._shardDir) {
      /* 两阶段：先跑完全部防覆盖校验（各实体分片 + _meta.json），再统一写入。
       * 任一分片（含 _meta）冲突则一个正式文件都不写，避免出现“实体已落盘、_meta 仍是外部内容”。 */
      fs.mkdirSync(this._shardDir, { recursive: true });
      const hashes = [];
      const pending = [];
      let conflict = null;
      for (const k of KIND_LIST) {
        const content = JSON.stringify(d.entities[k] || []);
        const h = quickHash(content);
        hashes.push(h);
        if (h !== this._entityHashes[k]) {
          const q = this._quarantine[k];
          if (q && q.blocked) {
            /* 该类型读取失败已被隔离：只阻断本类型的覆盖（错误在 load 时已记录），其余类型照常保存；
             * 仍写入 _lastWriteError，让 store:save 返回 ok:false 把问题暴露到界面。 */
            this._recordWriteFailure(k, '分片 ' + k + '.json 因读取失败被阻断覆盖，本次未写入' + (q.preserved ? '（损坏内容留证：' + q.preserved + '）' : ''));
            continue;
          }
          const target = path.join(this._shardDir, k + '.json');
          const guard = this._guardOverwrite(k, target);
          if (!guard.ok) { this._recordWriteFailure(k, guard.error); conflict = k; break; }   // 冲突：整体中止
          pending.push({ kind: k, target, content, h });
        }
      }
      const meta = Object.assign({}, d);
      delete meta.entities;
      const metaText = JSON.stringify(meta);
      const mh = quickHash(metaText);
      const mTarget = path.join(this._shardDir, '_meta.json');
      let metaPlan = null;
      if (!conflict && mh !== this._lastMetaHash) {
        const mq = this._quarantine['_meta'];
        if (mq && mq.blocked) {
          this._recordWriteFailure('_meta', '_meta.json 因读取失败被阻断覆盖，本次未写入' + (mq.preserved ? '（损坏内容留证：' + mq.preserved + '）' : ''));
        } else {
          const mg = this._guardOverwrite('_meta', mTarget);        // _meta 也进写前预检：冲突则整体不写
          if (!mg.ok) { this._recordWriteFailure('_meta', mg.error); conflict = '_meta'; }
          else metaPlan = { content: metaText, h: mh };
        }
      }
      if (!conflict) {
        for (const it of pending) {
          if (!this._writeShardFile(it.kind, it.target, it.content)) { conflict = it.kind; break; }
          if (!this._verifyOnDisk(it.target, it.content)) {
            this._recordWriteFailure(it.kind, path.basename(it.target) + ' 写入后回读校验不一致');
            conflict = it.kind; break;
          }
          this._entityHashes[it.kind] = it.h;
          this._diskBasis[it.kind] = this._statBasis(it.target);
        }
      }
      if (!conflict && metaPlan) {
        if (this._writeShardFile('_meta', mTarget, metaPlan.content) && this._verifyOnDisk(mTarget, metaPlan.content)) {
          this._lastMetaHash = metaPlan.h;
          this._diskBasis['_meta'] = this._statBasis(mTarget);
        } else this._recordWriteFailure('_meta', '_meta.json 写入或回读校验失败');
      }
      this._lastWriteHash = quickHash(metaText + hashes.join(','));
    } else {
      /* 旧格式单文件写入（未迁移到分片的兼容路径） */
      const text = JSON.stringify(d);
      const g = this._guardOverwrite('_legacy', this.file);
      if (!g.ok) this._recordWriteFailure('_legacy', g.error);
      else if (this._writeShardFile('_legacy', this.file, text) && this._verifyOnDisk(this.file, text)) {
        this._diskBasis['_legacy'] = this._statBasis(this.file);
      } else this._recordWriteFailure('_legacy', '主数据文件写入或回读校验失败');
      this._lastWriteHash = quickHash(text);
    }

    // restoreAfterWrite：恢复原件，内存中的底图不受影响
    for (const s of _saved) d.maps[s.i].img = s.img;
  }

  save(d) {
    this._doc = d;
    this.write(d);
    try { const p = this.maybeSnapshot(d); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (_) {}
    return d;
  }

  /* 缓存当前权威文档到内存，供 backup/autoBackupMinutes/meta 复用，避免每 60s 整档读盘 */
  _remember(d) { this._doc = d; return d; }

  backup() {
    const d = this._doc || this.load();
    const name = 'kp-backup-' + stampMs() + '-' + crypto.randomBytes(2).toString('hex') + '.json';   // 毫秒+随机：同秒多次备份不再互相覆盖
    const r = atomicWriteSync(path.join(this.backups, name), JSON.stringify(d, null, 2));
    if (!r.ok) return { ok: false, error: '备份写入失败：' + r.error };
    this._lastBackup = Date.now();
    return { ok: true, name };
  }

  /* 异步备份：供周期性自动备份使用，避免整档（可能含大底图）同步写阻塞主进程。
   * 退出前的同步 backup() 保持不变，保证最后一刻一定落盘。永不 reject，失败以 { ok:false } 返回。 */
  async backupAsync() {
    const d = this._doc || this.load();
    const name = 'kp-backup-' + stampMs() + '-' + crypto.randomBytes(2).toString('hex') + '.json';
    const r = await atomicWriteAsync(path.join(this.backups, name), JSON.stringify(d, null, 2));
    if (!r.ok) return { ok: false, error: (r && r.error) || '备份写入失败' };
    this._lastBackup = Date.now();
    return { ok: true, name };
  }

  /* 读取用户设置的自动备份间隔（分钟）。未设置时回退 30 分钟。走内存缓存，不再读盘。 */
  autoBackupMinutes() {
    try {
      const d = this._doc;
      if (!d) return 30;
      const m = d.settings && d.settings.autoBackupMinutes;
      const n = Number(m);
      if (n && n >= 1 && n <= 1440) return n;
    } catch (_) {}
    return 30;
  }
  lastBackupAt() { return this._lastBackup || 0; }

  crud(kind, op, item) {
    const d = this.load();
    const arr = d.entities[kind] || (d.entities[kind] = []);
    const nf = NAME_FIELD[kind];
    let changed = null;
    if (op === 'create') {
      const data = Object.assign({}, item, { id: this.uid() });
      arr.unshift(data);
      changed = data;
    } else if (op === 'update') {
      const idx = arr.findIndex(x => x.id === item.id);
      if (idx < 0) return { ok: false, error: '未找到该条目' };
      const merged = Object.assign({}, arr[idx], item, { id: item.id });
      arr[idx] = merged;
      changed = merged;
    } else if (op === 'delete') {
      const idx = arr.findIndex(x => x.id === item.id);
      if (idx < 0) return { ok: false, error: '未找到该条目' };
      const before = arr[idx];
      arr.splice(idx, 1);
      d.audit.unshift({ t: new Date().toISOString(), op, kind, name: before[nf], at: (item && item.at) || '界面' });
    }
    if (op === 'create' || op === 'update') {
      d.audit.unshift({ t: new Date().toISOString(), op, kind, name: changed[nf], at: (changed && changed.at) || '界面' });
    }
    if (op !== 'read') this.save(d);
    return { ok: true, kind, op, item: changed || null, date: d };
  }

  meta() {
    const d = this._doc || this.load();
    const werr = this.lastWriteError();
    return {
      kinds: KIND_LIST, names: NAME, nameField: NAME_FIELD, counts: countOf(d),
      archive: this.name, file: this.file, folder: this.folder, archives: this.listArchives(),
      backups: this.listBackups(),
      writeError: werr.ok ? null : werr, readError: this.readErrorSummary()
    };
  }
}

function countOf(d) {
  const c = {};
  for (const k of KIND_LIST) c[k] = (d.entities[k] || []).length;
  return c;
}

/* 快速内容指纹：用于版本快照去重（不进位安全要求，仅作“内容变了没”的判据） */
function quickHash(s) {
  if (typeof s !== 'string') s = String(s);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return (h >>> 0).toString(36);
}

/* 快照目录裁剪：只保留最近 keep 个文件 */
function pruneSnapshots(dir, keep) {
  let files = [];
  try { files = fs.readdirSync(dir); } catch (_) { return; }
  const snaps = files.filter(f => /^snap-.*\.json$/.test(f))
    .sort((a, b) => {
      const wa = (a.match(/\.json$/) && a) || a, wb = (b.match(/\.json$/) && b) || b;
      return wb.localeCompare(wa);
    });
  for (const f of snaps.slice(keep)) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
}

module.exports = { DataStore, KIND_LIST, NAME, NAME_FIELD, emptyData, countOf, quickHash };