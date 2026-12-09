// 空间 zip 还原必须处理 -wal / -shm 边车（issue #74）。
//
// 用户现场：Windows 导出空间 zip → macOS 还原，目标空间库正被服务打开、目录里有 4MB 的
// `dsh.db-wal`，于是还原报「还原后的库校验失败: database disk image is malformed」，还原被回滚。
// 根因：只把主库文件改名留证，旧库的 WAL 留在原地；新库一打开就回放旧 WAL → 判成损坏。
//
// 这条测试就是那个现场：目标目录里放一个非空 -wal 再还原（zip 被改成「还原到目标空间」，
// 与跨机还原一致 —— 包里带的是空间名，目标机同名空间就地替换）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createAgent, spaceDirOf } from '../lib/agent-registry.js'
import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { getDb, dbFileIn, closeAllDb } from '../lib/db.js'
import { exportSpaceZip, importSpaceZip } from '../lib/space-archive.js'
import { makeZip, readZip } from '../lib/zip.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-74-'))
  dirs.push(home)
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const publicRoot = path.join(home, 'vault')
  await ensureVault(publicRoot)
  createAgent(publicRoot, { name: 'srcspace' })
  createAgent(publicRoot, { name: 'dstspace' })
  const srcRoot = spaceDirOf('srcspace')
  const dstRoot = spaceDirOf('dstspace')
  await ensureVault(srcRoot)
  await ensureVault(dstRoot)
  await writeCard(srcRoot, { kind: 'knowledge', title: '源卡一', body: '源空间第一张卡：记录 PostgreSQL 连接池上限与超时参数。', status: 'approved' })
  await writeCard(srcRoot, { kind: 'knowledge', title: '源卡二', body: '源空间第二张卡：CSS Grid 布局在窄屏下的断点选择。', status: 'approved' })
  await writeCard(dstRoot, { kind: 'knowledge', title: '目标旧卡', body: '目标空间原有的卡，回滚时必须还在。', status: 'approved' })
  return { home, publicRoot, srcRoot, dstRoot }
}

/** 把 zip 的 manifest.space 改成目标空间名（模拟跨机还原：包里带空间名，目标机同名空间就地被替换）。 */
function retarget(expBuf, spaceName) {
  const entries = readZip(expBuf).map((e) => {
    if (e.name !== 'manifest.json') return e
    const m = JSON.parse(e.data.toString('utf8'))
    m.space = spaceName
    return { name: 'manifest.json', data: Buffer.from(JSON.stringify(m, null, 2)) }
  })
  return makeZip(entries)
}

test('目标库带非空 -wal/-shm 时，还原仍然成功（issue #74 现场）', async () => {
  const { publicRoot, dstRoot } = await setup()
  const exp = await exportSpaceZip(publicRoot, 'srcspace')
  assert.equal(exp.ok, true, JSON.stringify(exp))

  const target = path.join(dstRoot, dbFileIn(dstRoot))
  // 先放掉本进程的句柄：现场是「另一个进程（服务）开着库、留着 WAL」，
  // 本进程是在还原时才第一次打开它。不关会连写都写不进去（Windows 文件锁）。
  closeAllDb()
  // 造一份**真正的 WAL**（不是全 0x5a 的假字节：假字节会被 SQLite 当无效 WAL 忽略，
  // 那样测不出真实故障）。做法：另建一个 WAL 模式的库写一行，趁句柄还开着抄走它的 -wal。
  const { DatabaseSync } = await import('node:sqlite')
  const otherDb = path.join(path.dirname(target), 'other.db')
  const odb = new DatabaseSync(otherDb)
  odb.exec('PRAGMA journal_mode=WAL')
  odb.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)')
  const realWal = fs.readFileSync(otherDb + '-wal')
  odb.close()
  fs.writeFileSync(target + '-wal', realWal)
  fs.writeFileSync(target + '-shm', Buffer.alloc(32768, 0x00))

  const imp = await importSpaceZip(publicRoot, retarget(exp.buf, 'dstspace'))
  assert.equal(imp.ok, true, '还原应成功，实际：' + JSON.stringify(imp))
  assert.equal(imp.cards, 2, '应换成源空间的 2 张卡')
  // 注：还原前的排它锁探测会短暂打开旧库，SQLite 会顺手做 WAL 恢复/回收 ——
  // 旧 WAL 要么被搬成 .bak-wal、要么被 SQLite 消费掉，两种都满足 issue #74 的意图
  // （新库绝不能再回放旧 WAL）。这里只钉「还原成功 + 内容正确 + 旧库留证」。
  const baks = fs.readdirSync(dstRoot).filter((f) => f.includes('.import-'))
  assert.ok(baks.length > 0, '旧库要留证：' + JSON.stringify(baks))

  const titles = (await listCards(dstRoot, { status: ['approved'] })).map((c) => c.title).sort()
  assert.deepEqual(titles, ['源卡一', '源卡二'], '还原后内容应是源空间的')
  assert.ok(getDb(dstRoot), '还原后库必须能正常打开')
})

test('没有边车时行为不变（别把正常路径弄坏）', async () => {
  const { publicRoot, dstRoot } = await setup()
  const exp = await exportSpaceZip(publicRoot, 'srcspace')
  const imp = await importSpaceZip(publicRoot, retarget(exp.buf, 'dstspace'))
  assert.equal(imp.ok, true, JSON.stringify(imp))
  assert.equal(imp.cards, 2)
  assert.equal(imp.sidecarsMoved, 0)
  assert.ok(fs.existsSync(path.join(dstRoot, dbFileIn(dstRoot))))
})

test('坏包回滚：主库与内容必须原样回来，且不留坏库边车', async () => {
  const { publicRoot, dstRoot } = await setup()
  const target = path.join(dstRoot, dbFileIn(dstRoot))
  closeAllDb()

  // 造一个「库文件头对、内容是垃圾」的包：能过头部检查，但 probe 会失败
  const bad = makeZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: 'memory-eternal-space-zip', formatVersion: 1, space: 'dstspace', dbFile: path.basename(target) })) },
    { name: 'dstspace/' + path.basename(target), data: Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(400, 0x00)]) },
  ])
  const imp = await importSpaceZip(publicRoot, bad)
  assert.equal(imp.ok, false, '坏包必须失败：' + JSON.stringify(imp))

  assert.ok(fs.existsSync(target), '主库必须回滚回来')
  const titles = (await listCards(dstRoot, { status: ['approved'] })).map((c) => c.title)
  assert.ok(titles.includes('目标旧卡'), '回滚后原有内容必须还在：' + JSON.stringify(titles))
  const leftovers = fs.readdirSync(dstRoot).filter((f) => f.includes('.import-') && /-(wal|shm)$/.test(f))
  assert.deepEqual(leftovers, [], '不许留下失败写入的边车：' + JSON.stringify(leftovers))
})
