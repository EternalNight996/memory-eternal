// issue #75 回归：还原空间 zip 时，若**另一个连接仍持有目标库**，必须拒绝而不是静默分叉。
//
// 用户现场（macOS / 0.60.0）：导入成功后所有自动沉淀静默消失，面板待审恒为 0，
// capture 日志里 created 持续出现；实测旧库被 rename 成 .bak 后，GUI 宿主仍往 .bak 写
// （454,656 → 729,088 字节），新库 mtime 冻结在导入那一刻。完全退出 DSH 重启才恢复。
//
// 这里钉两条：
//   ① 有别的连接持有目标库 → 直接拒绝（DB_HELD_BY_OTHER），且**一个字节都不动**；
//   ② 没别的连接时，正常还原（不能因为加了检查就坏掉正常路径）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { createAgent, spaceDirOf } from '../lib/agent-registry.js'
import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { getDb, dbFileIn, closeAllDb } from '../lib/db.js'
import { exportSpaceZip, importSpaceZip } from '../lib/space-archive.js'
import { makeZip, readZip } from '../lib/zip.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-75-'))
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
  await writeCard(srcRoot, { kind: 'knowledge', title: '源卡', body: '源空间内容：PostgreSQL 连接池参数与超时。', status: 'approved' })
  await writeCard(dstRoot, { kind: 'knowledge', title: '目标旧卡', body: '目标空间原有内容：CSS Grid 断点选择。', status: 'approved' })
  return { publicRoot, dstRoot }
}

function retarget(expBuf, spaceName) {
  const entries = readZip(expBuf).map((e) => {
    if (e.name !== 'manifest.json') return e
    const m = JSON.parse(e.data.toString('utf8'))
    m.space = spaceName
    return { name: 'manifest.json', data: Buffer.from(JSON.stringify(m, null, 2)) }
  })
  return makeZip(entries)
}

test('别的连接还持有目标库 → 拒绝还原，且不动任何文件（issue #75）', async () => {
  const { publicRoot, dstRoot } = await setup()
  const exp = await exportSpaceZip(publicRoot, 'srcspace')
  const target = path.join(dstRoot, dbFileIn(dstRoot))
  closeAllDb()   // 放掉本进程的句柄，模拟「只有别的进程持有」

  // 模拟 GUI 宿主：另一个连接持着这个库
  const held = new DatabaseSync(target)
  held.exec('PRAGMA journal_mode=WAL')
  held.exec('CREATE TABLE IF NOT EXISTS probe_marker (x INTEGER)')

  try {
    const before = fs.statSync(target).size
    const imp = await importSpaceZip(publicRoot, retarget(exp.buf, 'dstspace'))
    assert.equal(imp.ok, false, '必须拒绝：' + JSON.stringify(imp))
    assert.equal(imp.code, 'DB_HELD_BY_OTHER', '要给出可执行错误码：' + JSON.stringify(imp))
    assert.ok(String(imp.hint || '').includes('退出'), '提示要说清「先完全退出」：' + JSON.stringify(imp))
    assert.equal(fs.statSync(target).size >= before, true, '原库不能被破坏')
    // 不应该留下 .bak（说明根本没走到 rename）
    const baks = fs.readdirSync(dstRoot).filter((f) => f.includes('.import-'))
    assert.deepEqual(baks, [], '拒绝时不该产生 .bak：' + JSON.stringify(baks))
  } finally {
    try { held.close() } catch { /* 忽略 */ }
  }

  const titles = (await listCards(dstRoot, { status: ['approved'] })).map((c) => c.title)
  assert.ok(titles.includes('目标旧卡'), '原来的卡必须还在：' + JSON.stringify(titles))
})

test('没有别的连接时正常还原（别因为加了检查就坏掉正常路径）', async () => {
  const { publicRoot, dstRoot } = await setup()
  const exp = await exportSpaceZip(publicRoot, 'srcspace')
  closeAllDb()
  const imp = await importSpaceZip(publicRoot, retarget(exp.buf, 'dstspace'))
  assert.equal(imp.ok, true, JSON.stringify(imp))
  assert.equal(imp.cards, 1)
  const titles = (await listCards(dstRoot, { status: ['approved'] })).map((c) => c.title)
  assert.deepEqual(titles, ['源卡'])
  assert.ok(getDb(dstRoot), '还原后库能正常打开')
})
