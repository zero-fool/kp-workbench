'use strict';
/* tests/store-safety.test.js —— WP-02 DataStore 数据安全回归
 * 覆盖四类真实故障：
 *   1) 损坏分片：不再静默降级为空文档——隔离留证 + 结构化报错 + 从历史尽量找回；
 *   2) 防覆盖校验：分片在读取后被外部改写/半写时拒绝覆盖，保住别的进程写进来的数据；
 *   3) 中断写入：残留 .tmp 不参与读取；备份/快照改为 tmp → 校验 → rename，落地后无残留；
 *   4) 多份回退恢复：备份/快照混排按时间倒序逐份尝试，坏档跳过而不是“最新一份坏了就放弃”。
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
function writeJson(p, v) { fs.writeFileSync(p, JSON.stringify(v), 'utf8'); return v; }
function listFiles(dir) { try { return fs.readdirSync(dir); } catch (_) { return []; } }

/* ---------------- 1. 损坏分片：隔离 + 报错，不再静默覆盖 ---------------- */

test('损坏分片：隔离留证 + 结构化报错，meta 暴露 readError', () => {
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
    assert.equal(errs[0].recovered, null);
    assert.ok(errs[0].preserved, '应留证损坏分片');
    assert.equal(fs.readFileSync(errs[0].preserved, 'utf8'), bad, '留证字节须与原文件完全一致');
    assert.ok(!fs.existsSync(p), '损坏分片应被隔离移出原路径');
    assert.ok(fs.existsSync(shard(dir, '_meta.json')), '档案标识文件必须保留，档案不能“消失”');

    const meta = s2.meta();
    assert.ok(meta.readError, 'meta 应暴露读失败');
    assert.deepEqual(meta.readError.kinds, ['pcs']);
    assert.ok(meta.readError.errors[0].preserved);

    // 保存新数据：落盘正常，且此前的坏内容已有留证（非“无留证覆盖”）
    s2.crud('pcs', 'create', { name: '新调查员' });
    const after = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(after[0].name, '新调查员');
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
    assert.equal(fs.readFileSync(err.preserved, 'utf8'), bad, '应留证');
    assert.equal(fs.readFileSync(metaPath, 'utf8'), bad, '原文件必须留在原位；移走会让档案目录“消失”');

    s2.crud('pcs', 'create', { name: '新增' });
    const werr = s2.lastWriteError();
    assert.equal(werr.ok, false, '保存应报出 _meta 写入失败');
    assert.ok(werr.kinds.includes('_meta'));
    assert.equal(fs.readFileSync(metaPath, 'utf8'), bad, '_meta 原文件不得被覆盖');
    const pcs = JSON.parse(fs.readFileSync(shard(dir, 'pcs.json'), 'utf8'));
    assert.equal(pcs.length, 2, '实体分片仍应正常落盘');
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

/* ---------------- 2. 保存前防覆盖校验 ---------------- */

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
    assert.equal(fs.readFileSync(npcs, 'utf8'), external, '外部内容不得被覆盖');

    const conflict = listFiles(path.join(dir, 'backups', 'corrupt')).filter(f => f.startsWith('conflict-npcs-'));
    assert.equal(conflict.length, 1, '应留存冲突现场');
    assert.equal(fs.readFileSync(path.join(dir, 'backups', 'corrupt', conflict[0]), 'utf8'), external);

    // 重新加载后基线重建：外部内容被当作权威数据读入，后续写入恢复正常
    const s3 = new DataStore(dir);
    const d3 = s3.load();
    assert.equal(d3.entities.npcs[0].name, '别的进程写的内容');
    s3.crud('npcs', 'create', { name: '重新加载后新增' });
    assert.equal(s3.lastWriteError().ok, true);
    assert.equal(JSON.parse(fs.readFileSync(npcs, 'utf8')).length, 2);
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
    const good = fs.readFileSync(logs, 'utf8');
    fs.writeFileSync(logs + '.tmp', '{ 半写', 'utf8');   // 上次写入中途断电留下的临时文件

    const s2 = new DataStore(dir);
    const doc = s2.load();
    assert.equal(doc.entities.logs.length, 1, '应读正式文件，忽略残留 tmp');
    assert.equal(doc.entities.logs[0].name, '第一条日志');
    assert.equal(s2.readErrors().length, 0, '残留 tmp 不应被当成损坏分片');
    assert.equal(fs.readFileSync(logs, 'utf8'), good);

    // 备份原子写：落地即可解析，且不残留 .tmp
    const b = s2.backup();
    assert.equal(b.ok, true);
    assert.deepEqual(listFiles(path.join(dir, 'backups')).filter(f => f.endsWith('.tmp')), []);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(dir, 'backups', b.name), 'utf8')));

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
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'snapshots', snaps[0].file), 'utf8'));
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

/* ---------------- 5. 显式恢复的完整性校验 ---------------- */

test('显式恢复：损坏或结构非法的备份/快照一律拒绝应用', () => {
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

    const good = s.backup();
    assert.equal(good.ok, true);
    assert.equal(s.restore(good.name).ok, true, '正常备份仍可恢复');
  } finally { rm(dir); }
});
