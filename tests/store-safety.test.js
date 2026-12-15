'use strict';
/* tests/store-safety.test.js —— WP-02 DataStore 数据安全回归
 * 覆盖四类真实故障 + 复审核查项：
 *   1) 损坏分片：隔离留证（原地保留 + corrupt 副本）+ 结构化报错 + 从历史找回；重启后错误不丢、空档不被固化；
 *   2) 防覆盖校验：分片被外部改写/半写时拒绝覆盖；两阶段保存，任一分片失败不提交 _meta；
 *   3) 中断写入：残留 .tmp 不参与读取；分片/备份/快照统一 tmp → 校验 → rename，落地后无残留；
 *   4) 多份回退恢复：备份/快照混排按时间倒序逐份尝试；合法空数组不被“非空”判据跳过；
 *      显式恢复强制写入并回读校验（不假成功），预检失败整体不落盘。
 * 运行：node --test tests/store-safety.test.js */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { DataStore } = require('../src/main/store');

function mk() { return fs.mkdtempSync(path.join(os.tmpdir(), 'kp-store-safety-')); }
function rm(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
/* 触发迁移：第一次 load 生成单文件，第二次 load 才迁移到分片目录 */
function bootstrap(s) { s.load(); return s.load(); }
function shard(dir, name) { return path.join(dir, 'kp-main', name); }
function readText(p) { return fs.readFileSync(p, 'utf8'); }
function readJson(p) { return JSON.parse(readText(p)); }
function writeJson(p, v) { fs.writeFileSync(p, JSON.stringify(v), 'utf8'); return v; }
function listFiles(dir) { try { return fs.readdirSync(dir); } catch (_) { return []; } }
function corruptFiles(dir) { return listFiles(path.join(dir, 'backups', 'corrupt')); }

/* ---------------- 1. 损坏分片：留证 + 报错，不静默覆盖 ---------------- */

test('损坏分片：原地保留 + corrupt 副本留证 + 结构化报错，meta 暴露 readError', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始调查员' });
    s.write(d);                                   // 只用 write，避免异步快照干扰“无历史可恢复”的前提

    const p = shard(dir, 'pcs.json');
    const bad = '{ "pcs": [ 半写内容';
    fs.writeFileSync(p, bad, 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.deepEqual(doc.entities.pcs, [], '无历史可恢复时该分片降级为空（有明确错误，不是静默）');

    const errs = s2.readErrors();
    assert.equal(errs.length, 1, '应记录一条读失败');
    assert.equal(errs[0].kind, 'pcs');
    assert.equal(errs[0].blocked, true, '应阻断该类型覆盖');
    assert.equal(errs[0].recovered, null);
    assert.ok(errs[0].preserved, '应留证损坏分片');
    assert.equal(readText(errs[0].preserved), bad, '留证字节须与原文件完全一致');
    assert.equal(readText(p), bad, '原文件必须留在原位（不移走，避免下次启动当成“缺失”）');
    assert.ok(fs.existsSync(shard(dir, '_meta.json')), '档案标识文件必须保留，档案不能“消失”');

    const meta = s2.meta();
    assert.ok(meta.readError, 'meta 应暴露读失败');
    assert.deepEqual(meta.readError.kinds, ['pcs']);
    assert.ok(meta.readError.errors[0].preserved);

    // 损坏类型：保存被阻断并报错，原文件不被空数组覆盖
    s2.crud('pcs', 'create', { name: '新调查员' });
    const werr = s2.lastWriteError();
    assert.equal(werr.ok, false, '损坏类型应阻断写入');
    assert.deepEqual(werr.kinds, ['pcs']);
    assert.equal(readText(p), bad, '禁止把空/新数据固化到损坏分片路径');

    // 其他类型仍可落盘（阻断只针对损坏类型，但错误会持续报出）
    s2.crud('npcs', 'create', { name: '店主' });
    const werr2 = s2.lastWriteError();
    assert.equal(werr2.ok, false, '损坏类型应持续报错');
    assert.ok(werr2.kinds.includes('pcs'));
    assert.equal(readJson(shard(dir, 'npcs.json'))[0].name, '店主', '其他类型不受阻断影响');
  } finally { rm(dir); }
});

test('隔离后重启：readError 仍在、空档不会在启动保存时被固化（P1-1）', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始调查员' });
    s.write(d);

    const p = shard(dir, 'pcs.json');
    const bad = '{ 半写';
    fs.writeFileSync(p, bad, 'utf8');

    const first = new DataStore(dir);
    assert.equal(first.load().entities.pcs.length, 0);
    assert.equal(first.readErrors().length, 1, '首次启动应报错');

    // 第二次启动（旧实现：文件已被移走 → 视为正常缺失 → readErrors=0 → 空档被固化）
    const second = new DataStore(dir);
    const doc2 = second.load();
    assert.equal(second.readErrors().length, 1, '重启后读错误必须仍在');
    assert.equal(second.readErrors()[0].kind, 'pcs');
    assert.equal(doc2.entities.pcs.length, 0);

    second.save(doc2);                            // 模拟 main.js 启动后的首写
    assert.equal(second.lastWriteError().ok, false, '启动保存应报错而不是静默落盘');
    assert.equal(readText(p), bad, '损坏分片不得被空数组固化');
    assert.equal(corruptFiles(dir).filter(f => f.startsWith('pcs.')).length, 1, '同一份坏内容只留一份副本（按内容去重）');
  } finally { rm(dir); }
});

test('损坏分片：从最近可用的历史找回该实体类型，同时仍暴露错误', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    writeJson(path.join(dir, 'snapshots', 'snap-2026-01-01-00-00-00-100.json'), {
      version: 3, entities: { pcs: [{ id: 'old', name: '快照里的调查员' }] }, settings: {}
    });
    fs.writeFileSync(shard(dir, 'pcs.json'), 'not json at all', 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(doc.entities.pcs.length, 1, '应从历史找回分片数据');
    assert.equal(doc.entities.pcs[0].name, '快照里的调查员');
    const err = s2.readErrors()[0];
    assert.equal(err.recovered, 'history');
    assert.deepEqual(err.recoveredFrom, { src: 'snapshot', file: 'snap-2026-01-01-00-00-00-100.json' });
    assert.equal(err.blocked, true, '找回后仍阻断覆盖，等待用户确认/显式恢复');
    assert.equal(s2._recoveredFrom, 'snapshot', '应标记自愈来源，供界面提示');
  } finally { rm(dir); }
});

test('_meta.json 损坏：原文件留在原位并阻止覆盖，实体分片照常可读可写', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '还在' });
    d.settings.archiveLabel = '原档';
    s.write(d);

    const metaPath = shard(dir, '_meta.json');
    const bad = '{ meta 半写';
    fs.writeFileSync(metaPath, bad, 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(doc.entities.pcs[0].name, '还在', '实体分片不受 _meta 损坏影响');
    const err = s2.readErrors()[0];
    assert.equal(err.kind, '_meta');
    assert.equal(err.blocked, true, '应标记为阻止覆盖');
    assert.equal(readText(err.preserved), bad, '应留证');
    assert.equal(readText(metaPath), bad, '原文件必须留在原位');

    s2.crud('pcs', 'create', { name: '新增' });
    const werr = s2.lastWriteError();
    assert.equal(werr.ok, false, '保存应报出 _meta 写入失败');
    assert.ok(werr.kinds.includes('_meta'));
    assert.equal(readText(metaPath), bad, '_meta 原文件不得被覆盖');
    const pcs = readJson(shard(dir, 'pcs.json'));
    assert.equal(pcs.length, 2, '实体分片仍应正常落盘');
  } finally { rm(dir); }
});

test('_meta.json 空对象（{}）：判为损坏、留证并阻断覆盖', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '还在' });
    d.settings.archiveLabel = '原档';
    s.write(d);

    const metaPath = shard(dir, '_meta.json');
    const empty = '{}';
    fs.writeFileSync(metaPath, empty, 'utf8');

    const s2 = new DataStore(dir);
    s2.load();
    const err = s2.readErrors()[0];
    assert.ok(err, '空对象 _meta 必须报错');
    assert.equal(err.kind, '_meta');
    assert.match(err.error, /缺少 version/);
    assert.equal(err.blocked, true);

    s2.crud('npcs', 'create', { name: '店主' });
    assert.equal(readText(metaPath), empty, '空对象 _meta 不得被覆盖');
    assert.ok(s2.lastWriteError().kinds.includes('_meta'));
  } finally { rm(dir); }
});

/* version 必须是数字或字符串：null/对象/数组都会被 JSON 原样保留，
 * 若只判 undefined 就会被当成“合法旧档”，随后一次保存把原内容覆盖掉。 */
for (const [label, raw] of [['null', '{"version":null}'], ['对象', '{"version":{}}'], ['数组', '{"version":[]}']]) {
  test('_meta.json version 非法（' + label + '）：判为损坏、留证并阻断覆盖', () => {
    const dir = mk();
    try {
      const s = new DataStore(dir);
      bootstrap(s);
      const d = s.load();
      d.entities.pcs.push({ id: 'p1', name: '还在' });
      d.settings.archiveLabel = '原档';
      s.write(d);

      const metaPath = shard(dir, '_meta.json');
      fs.writeFileSync(metaPath, raw, 'utf8');

      const s2 = new DataStore(dir);
      s2.load();
      const err = s2.readErrors()[0];
      assert.ok(err, 'version 类型非法必须报错');
      assert.equal(err.kind, '_meta');
      assert.match(err.error, /version/);
      assert.equal(err.blocked, true);
      assert.equal(readText(err.preserved), raw, '应留证');

      s2.crud('npcs', 'create', { name: '店主' });
      assert.equal(readText(metaPath), raw, 'version 非法的 _meta 不得被保存覆盖');
      assert.ok(s2.lastWriteError().kinds.includes('_meta'));
    } finally { rm(dir); }
  });
}

test('_meta.json 缺可选字段（旧版本档案）：补齐默认值而不判损坏，保存后落成完整结构', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '老档调查员' });
    s.write(d);

    /* 模拟旧版本 _meta：只有 version / fields / settings，缺 profiles/relations/audit */
    const metaPath = shard(dir, '_meta.json');
    fs.writeFileSync(metaPath, JSON.stringify({ version: 3, fields: null, settings: { archiveLabel: '老档' } }), 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(s2.readErrors().length, 0, '缺可选字段属兼容场景，不应报损坏');
    assert.deepEqual(doc.profiles, []);
    assert.deepEqual(doc.audit, []);
    assert.deepEqual(doc.relations, { nodes: [], edges: [] });
    assert.equal(doc.settings.archiveLabel, '老档');

    // 保存后 _meta 补齐为完整结构，下次启动不再需要补
    s2.crud('npcs', 'create', { name: '店主' });
    assert.equal(s2.lastWriteError().ok, true);
    const full = readJson(metaPath);
    for (const k of ['version', 'settings', 'profiles', 'relations', 'audit']) assert.ok(k in full, '缺字段 ' + k + ' 应被补齐');
    const s3 = new DataStore(dir);
    s3.load();
    assert.equal(s3.readErrors().length, 0);
  } finally { rm(dir); }
});

test('分片缺失：按空数组降级且不产生读错误（与“损坏”明确区分）', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    fs.unlinkSync(shard(dir, 'lore.json'));

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.deepEqual(doc.entities.lore, []);
    assert.equal(s2.readErrors().length, 0, '文件缺失是正常降级，不应报成损坏');
  } finally { rm(dir); }
});

/* ---------------- 2. 保存前防覆盖校验（两阶段） ---------------- */

test('防覆盖校验：分片在读取后被外部改写时拒绝覆盖并留证', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.npcs.push({ id: 'n1', name: '本地店主' });
    s.write(d);
    assert.equal(s.lastWriteError().ok, true, '正常写入不应报错');

    const npcs = shard(dir, 'npcs.json');
    const external = JSON.stringify([{ id: 'ext', name: '别的进程写的内容', pad: 'x'.repeat(64) }]);
    fs.writeFileSync(npcs, external, 'utf8');     // 模拟外部改写（大小与 mtime 都变化）

    d.entities.npcs.push({ id: 'n2', name: '本轮新增' });
    s.write(d);
    const werr = s.lastWriteError();
    assert.equal(werr.ok, false, '应返回写盘失败而不是覆盖');
    assert.deepEqual(werr.kinds, ['npcs']);
    assert.match(werr.error, /外部改动/);
    assert.equal(readText(npcs), external, '外部内容不得被覆盖');

    const conflict = corruptFiles(dir).filter(f => f.startsWith('conflict-npcs-'));
    assert.equal(conflict.length, 1, '应留存冲突现场');
    assert.equal(readText(path.join(dir, 'backups', 'corrupt', conflict[0])), external);

    // 重新加载后基线重建：外部内容被当作权威数据读入，后续写入恢复正常
    const s3 = new DataStore(dir);
    const d3 = s3.load();
    assert.equal(d3.entities.npcs[0].name, '别的进程写的内容');
    s3.crud('npcs', 'create', { name: '重新加载后新增' });
    assert.equal(s3.lastWriteError().ok, true);
    assert.equal(readJson(npcs).length, 2);
  } finally { rm(dir); }
});

test('两阶段保存：任一分片校验失败时，其它分片与 _meta 均不提交', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    d.settings.archiveLabel = 'A';
    s.write(d);

    const pcsPath = shard(dir, 'pcs.json');
    const metaPath = shard(dir, '_meta.json');
    const pcsBefore = readText(pcsPath);
    const metaBefore = readJson(metaPath).settings.archiveLabel;

    // 外部改写 npcs.json（排在 pcs 之后），同时本轮又改动 pcs/npcs 与 settings
    fs.writeFileSync(shard(dir, 'npcs.json'), JSON.stringify([{ id: 'ext', name: '外部' }]), 'utf8');
    d.entities.pcs.push({ id: 'p2', name: '本轮新增' });
    d.entities.npcs.push({ id: 'n2', name: '本轮新增 NPC' });
    d.settings.archiveLabel = 'B';
    s.write(d);

    assert.deepEqual(s.lastWriteError().kinds, ['npcs']);
    assert.equal(readText(pcsPath), pcsBefore, '预检未全部通过时不得先写 pcs');
    assert.equal(readJson(metaPath).settings.archiveLabel, metaBefore, '_meta 不得提交');
    assert.equal(readJson(shard(dir, 'npcs.json'))[0].name, '外部', '冲突分片不得覆盖');
  } finally { rm(dir); }
});

test('两阶段保存：_meta.json 被外部改写时不写任何正式文件', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    d.settings.archiveLabel = 'A';
    s.write(d);

    const pcsPath = shard(dir, 'pcs.json');
    const metaPath = shard(dir, '_meta.json');
    const pcsBefore = readText(pcsPath);
    const external = JSON.stringify({ version: 3, settings: { archiveLabel: '外部' }, profiles: [], audit: [], relations: { nodes: [], edges: [] } });
    fs.writeFileSync(metaPath, external, 'utf8');            // 外部改写 _meta

    d.entities.pcs.push({ id: 'p2', name: '本轮新增' });
    d.settings.archiveLabel = 'B';
    s.write(d);

    assert.deepEqual(s.lastWriteError().kinds, ['_meta'], '_meta 冲突应被报出');
    assert.equal(readText(pcsPath), pcsBefore, '_meta 冲突时实体分片也不得先落盘');
    assert.equal(readText(metaPath), external, '_meta 外部内容不得被覆盖');
  } finally { rm(dir); }
});

/* ---------------- 3. 中断写入：残留 tmp / 半写文件 ---------------- */

test('中断写入：残留 .tmp 不参与读取，原子写落地后无临时文件残留', async () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.logs.push({ id: 'l1', name: '第一条日志' });
    s.write(d);

    const logs = shard(dir, 'logs.json');
    const good = readText(logs);
    fs.writeFileSync(logs + '.tmp', '{ 半写', 'utf8');   // 上次写入中途断电留下的临时文件

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(doc.entities.logs.length, 1, '应读正式文件，忽略残留 tmp');
    assert.equal(doc.entities.logs[0].name, '第一条日志');
    assert.equal(s2.readErrors().length, 0, '残留 tmp 不应被当成损坏分片');
    assert.equal(readText(logs), good);

    // 备份原子写：落地即可解析，且不残留 .tmp；同秒多次备份不互相覆盖
    const b1 = s2.backup();
    const b2 = s2.backup();
    assert.equal(b1.ok, true);
    assert.equal(b2.ok, true);
    assert.notEqual(b1.name, b2.name, '备份文件名应带毫秒+随机后缀');
    assert.equal(s2.listBackups().length, 2);
    assert.deepEqual(listFiles(path.join(dir, 'backups')).filter(f => f.endsWith('.tmp')), []);
    assert.doesNotThrow(() => readJson(path.join(dir, 'backups', b1.name)));

    // 异步备份同样原子
    const r2 = await s2.backupAsync();
    assert.equal(r2.ok, true);
    assert.deepEqual(listFiles(path.join(dir, 'backups')).filter(f => f.endsWith('.tmp')), []);
  } finally { rm(dir); }
});

test('快照原子写：校验通过才落地，落地后无 .tmp/.failed 残留且内容可解析', async () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.mobs.push({ id: 'm1', name: '深潜者' });
    s.write(d);
    s._lastSnapTs = 0; s._lastWriteHash = 'changed'; s._lastSnapHash = 'old';
    await s.maybeSnapshot(d);

    const snaps = s.listSnapshots();
    assert.equal(snaps.length, 1);
    assert.deepEqual(listFiles(path.join(dir, 'snapshots')).filter(f => /\.(tmp|failed)/.test(f)), []);
    const parsed = readJson(path.join(dir, 'snapshots', snaps[0].file));
    assert.equal(parsed.entities.mobs[0].name, '深潜者');
  } finally { rm(dir); }
});

/* ---------------- 4. 多份回退恢复 ---------------- */

test('多份回退恢复：按时间倒序跳过坏档，取最近可用一份', () => {
  const dir = mk();
  try {
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    const bOld = path.join(dir, 'backups', 'kp-backup-2020-01-01-00-00-00.json');
    writeJson(bOld, { version: 3, entities: { pcs: [{ id: 'old', name: '2020 备份' }] }, settings: {} });
    const bNew = path.join(dir, 'backups', 'kp-backup-2023-01-01-00-00-00.json');
    fs.writeFileSync(bNew, '{"version":3,"entities":{"pcs":[{"id":"x"', 'utf8');   // 半写中断
    const snapNew = path.join(dir, 'snapshots', 'snap-2024-01-01-00-00-00-1.json');
    fs.writeFileSync(snapNew, '[]', 'utf8');                                        // 合法 JSON 但不是数据文档
    fs.utimesSync(bOld, new Date('2020-01-01'), new Date('2020-01-01'));
    fs.utimesSync(bNew, new Date('2023-01-01'), new Date('2023-01-01'));
    fs.utimesSync(snapNew, new Date('2024-01-01'), new Date('2024-01-01'));
    fs.writeFileSync(path.join(dir, 'kp-data.json'), '{ 坏掉的主文件', 'utf8');

    const s = new DataStore(dir);
    const alt = s.tryNearestRestore();
    assert.ok(alt, '最新两份都坏时应继续回退');
    assert.equal(alt.__src, 'backup');
    assert.equal(alt.entities.pcs[0].name, '2020 备份');

    const doc = s.load();
    assert.equal(s._recoveredFrom, 'backup');
    assert.equal(doc.entities.pcs[0].name, '2020 备份');
    assert.equal(listFiles(path.join(dir, 'backups')).filter(f => f.startsWith('kp-data.corrupt-')).length, 1,
      '坏主文件应留证');
  } finally { rm(dir); }
});

test('多份回退恢复：只有快照可用时也能回退（跨来源混排）', () => {
  const dir = mk();
  try {
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'backups', 'kp-backup-2023-01-01-00-00-00.json'), '{ 半写', 'utf8');
    writeJson(path.join(dir, 'snapshots', 'snap-2022-01-01-00-00-00-1.json'),
      { version: 3, entities: { npcs: [{ id: 'n', name: '快照幸存者' }] }, settings: {} });
    fs.writeFileSync(path.join(dir, 'kp-data.json'), '{ 坏掉的主文件', 'utf8');

    const s = new DataStore(dir);
    const doc = s.load();
    assert.equal(s._recoveredFrom, 'snapshot');
    assert.equal(doc.entities.npcs[0].name, '快照幸存者');
  } finally { rm(dir); }
});

test('分片回退：最近历史里该类型是合法空数组时，不得回退到更老的“有数据”备份', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const older = path.join(dir, 'backups', 'kp-backup-2020-01-01-00-00-00.json');
    const newer = path.join(dir, 'backups', 'kp-backup-2025-01-01-00-00-00.json');
    writeJson(older, { version: 3, entities: { pcs: [{ id: 'zombie', name: '已删除条目' }] }, settings: {} });
    writeJson(newer, { version: 3, entities: { pcs: [] }, settings: {} });
    fs.utimesSync(older, new Date('2020-01-01'), new Date('2020-01-01'));
    fs.utimesSync(newer, new Date('2025-01-01'), new Date('2025-01-01'));
    fs.writeFileSync(shard(dir, 'pcs.json'), '{ 坏', 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.deepEqual(doc.entities.pcs, [], '应采信最近一份的“空数组”，不得复活已删除条目');
    const err = s2.readErrors()[0];
    assert.equal(err.recovered, 'history');
    assert.equal(err.recoveredFrom.file, 'kp-backup-2025-01-01-00-00-00.json');
  } finally { rm(dir); }
});

/* ---------------- 5. 显式恢复：强制写入 + 回读校验 ---------------- */

test('显式恢复：备份与内存哈希一致但磁盘被外部改写时，强制写入并回读校验（P1-2）', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    s.write(d);
    const b = s.backup();                        // 备份内容 == 当前内存（_entityHashes 也一致）

    const pcsPath = shard(dir, 'pcs.json');
    const external = JSON.stringify([{ id: 'ext', name: '外部内容' }]);
    fs.writeFileSync(pcsPath, external, 'utf8');  // 磁盘被外部改写，但内存哈希仍等于备份

    const r = s.restore(b.name);
    assert.equal(r.ok, true);
    assert.equal(readJson(pcsPath)[0].name, '原始', '备份内容必须真的落盘');
    assert.equal(s.lastWriteError().ok, true);
    assert.ok(corruptFiles(dir).some(f => f.startsWith('restore-pcs-')), '外部内容应留证');
    assert.equal(readJson(shard(dir, '_meta.json')).version, 3, '_meta 也应被恢复写入');
  } finally { rm(dir); }
});

test('显式恢复：写前预检失败时整体不落盘并返回 ok:false', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    d.entities.npcs.push({ id: 'n1', name: '店主' });
    s.write(d);
    const b = s.backup();

    const pcsPath = shard(dir, 'pcs.json');
    const pcsBefore = readText(pcsPath);
    const npcsPath = shard(dir, 'npcs.json');
    fs.unlinkSync(npcsPath);
    fs.mkdirSync(npcsPath);                      // 目标被目录占用：写不进去

    const r = s.restore(b.name);
    assert.equal(r.ok, false, '预检失败必须返回失败，不得假成功');
    assert.match(r.error, /目录占用/);
    assert.equal(readText(pcsPath), pcsBefore, '预检失败时不得先写其他分片');
    assert.equal(s.lastWriteError().ok, false);
  } finally { rm(dir); }
});

test('显式恢复解除阻断：从备份恢复损坏分片后，readError 清空且后续保存恢复正常', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    s.write(d);
    const b = s.backup();

    const pcsPath = shard(dir, 'pcs.json');
    fs.writeFileSync(pcsPath, '{ 坏', 'utf8');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(s2.readErrors()[0].kind, 'pcs');
    assert.equal(doc.entities.pcs[0].name, '原始', '损坏分片先从备份找回（但仍阻断覆盖）');
    assert.equal(s2.readErrors()[0].recovered, 'history');
    assert.equal(s2.readErrors()[0].blocked, true);

    const r = s2.restore(b.name);
    assert.equal(r.ok, true);
    assert.equal(readJson(pcsPath)[0].name, '原始', '备份内容应覆盖损坏分片');
    assert.equal(s2.readErrors().length, 0, '恢复成功后该类型告警应清除');

    // 后续保存不再被阻断
    const cr = s2.crud('pcs', 'create', { name: '恢复后新增' });
    assert.equal(cr.ok, true);
    assert.equal(s2.lastWriteError().ok, true);
    assert.equal(readJson(pcsPath).length, 2);
  } finally { rm(dir); }
});

test('显式恢复：老备份缺 profiles/relations/audit 时补齐默认值，恢复后不再被判损坏', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const legacy = path.join(dir, 'backups', 'kp-backup-2020-06-01-00-00-00.json');
    writeJson(legacy, { version: 3, entities: { pcs: [{ id: 'old', name: '老备份调查员' }] }, settings: {} });

    const r = s.restore('kp-backup-2020-06-01-00-00-00.json');
    assert.equal(r.ok, true);
    assert.equal(readJson(shard(dir, 'pcs.json'))[0].name, '老备份调查员');

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(s2.readErrors().length, 0, '规范化后的 _meta 应满足必需结构，不得被判损坏');
    assert.equal(doc.entities.pcs[0].name, '老备份调查员');
    assert.deepEqual(doc.relations, { nodes: [], edges: [] });
    assert.deepEqual(doc.profiles, []);
    assert.deepEqual(doc.audit, []);
  } finally { rm(dir); }
});

test('显式恢复：含地图的文档恢复后 _meta 使用 $IMG_FILE: 且图片落盘（不内联 base64）', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);
    const d = s.load();
    const base64 = 'data:image/png;base64,' + 'QUJD'.repeat(200);
    d.entities.pcs.push({ id: 'p1', name: '原始' });
    d.maps = [{ id: 'm1', name: '地牢', img: base64 }];
    s.save(d);                                  // save 走 write()：外置落盘、内存保留 base64
    assert.equal(d.maps[0].img, base64, '内存态底图应保持原始 base64');
    const b = s.backup();                       // 备份为完整文档（含 base64）

    d.maps = [];                                // 先清空地图并落盘，确保恢复确实带回了地图
    s.write(d);
    assert.deepEqual(readJson(shard(dir, '_meta.json')).maps || [], []);

    const r = s.restore(b.name);
    assert.equal(r.ok, true);
    const metaText = readText(shard(dir, '_meta.json'));
    assert.ok(metaText.includes('$IMG_FILE:'), '_meta 应使用 $IMG_FILE 标记');
    assert.ok(!metaText.includes('data:image'), '_meta 不得内联 base64（真实地图可达数 MB）');
    assert.equal(listFiles(path.join(dir, 'maps')).filter(f => f.endsWith('.img')).length, 1, '底图应落盘到 maps/');
    assert.deepEqual(listFiles(shard(dir, '')).filter(f => f.endsWith('.restore-tmp')), [], '恢复后不应残留临时文件');

    const s2 = new DataStore(dir);
    const d2 = s2.load();
    assert.equal(d2.maps[0].img, base64, '重新加载应回填底图');
  } finally { rm(dir); }
});

test('恢复接口：损坏/结构非法/路径穿越一律拒绝', () => {
  const dir = mk();
  try {
    const s = new DataStore(dir);
    bootstrap(s);

    fs.writeFileSync(path.join(dir, 'backups', 'kp-backup-2020-01-01-00-00-00.json'), '{ 半写', 'utf8');
    const r1 = s.restore('kp-backup-2020-01-01-00-00-00.json');
    assert.equal(r1.ok, false);
    assert.match(r1.error, /损坏/);

    fs.writeFileSync(path.join(dir, 'backups', 'kp-backup-2021-01-01-00-00-00.json'), '[]', 'utf8');
    assert.equal(s.restore('kp-backup-2021-01-01-00-00-00.json').ok, false, '数组不是数据文档');

    fs.writeFileSync(path.join(dir, 'snapshots', 'snap-2020-01-01-00-00-00-1.json'), 'null', 'utf8');
    assert.equal(s.restoreSnapshot('snap-2020-01-01-00-00-00-1.json').ok, false);

    assert.equal(s.restore('../kp-main/pcs.json').ok, false, '路径穿越必须拒绝');
    assert.equal(s.restore('kp-backup-../x.json').ok, false);
    assert.equal(s.restoreSnapshot('..\\snap-x.json').ok, false);
    assert.equal(s.restoreSnapshot('sub/snap-x.json').ok, false);

    const good = s.backup();
    assert.equal(good.ok, true);
    assert.equal(s.restore(good.name).ok, true, '正常备份仍可恢复');
  } finally { rm(dir); }
});
