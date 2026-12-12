// 写卡事务不变量（针对 20261212 丢卡反馈）：
//   ① 一次成功写入 = seq 恰好 +1 且目标表行数恰好 +1；
//   ② 任何失败都必须回滚 —— **seq 不许比行数先跑**（这正是反馈里的"seq 涨了、行没了"）；
//   ③ 提交后必须能被**独立连接**读到（同连接读到不算落库）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ensureVault, writeCard } from '../lib/vault.js'
import { getDb, closeAllDb } from '../lib/db.js'

const dirs = []
const mk = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'me-txn-'))
  dirs.push(root)
  ensureVault(root)
  return root
}
after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } }
})

const statOf = (root) => {
  const db = new DatabaseSync(path.join(root, 'memory-eternal.db'), { readOnly: true })
  const seq = Number((db.prepare("SELECT seq FROM card_sequence WHERE name='card'").get() || {}).seq)
  const q = Number((db.prepare('SELECT COUNT(*) n FROM quarantine').get() || {}).n)
  const c = Number((db.prepare('SELECT COUNT(*) n FROM cards').get() || {}).n)
  db.close()
  return { seq, q, c }
}

test('成功写入：seq 恰好 +1，目标表行数恰好 +1（独立连接可读）', async () => {
  const root = mk()
  const before = statOf(root)
  const r = await writeCard(root, { kind: 'knowledge', title: '事务不变量-1', body: '第一次写入' })
  assert.equal(r.ok, true, JSON.stringify(r))
  const after = statOf(root)
  assert.equal(after.seq - before.seq, 1, 'seq 必须恰好 +1')
  assert.equal((after.q - before.q) + (after.c - before.c), 1, '目标表行数必须恰好 +1')
})

test('连写 5 张：seq 增量与新增行数始终相等（不许出现空洞）', async () => {
  const root = mk()
  const before = statOf(root)
  for (let i = 0; i < 5; i++) {
    const r = await writeCard(root, { kind: 'knowledge', title: '事务不变量-连写-' + i, body: '第 ' + i + ' 张，内容要各不相同，避免被去重拦下' })
    assert.equal(r.ok, true, '第' + i + '次写入失败：' + JSON.stringify(r))
  }
  const after = statOf(root)
  assert.equal(after.seq - before.seq, 5, 'seq 应 +5')
  assert.equal((after.q - before.q) + (after.c - before.c), 5, '行数应 +5')
})

test('事务内失败必须回滚：seq 不许比数据先跑', () => {
  const root = mk()
  const before = statOf(root)
  const db = getDb(root)
  db.exec('BEGIN IMMEDIATE')
  try {
    // 模拟"发号成功、INSERT 失败"的现场
    db.prepare("UPDATE card_sequence SET seq = seq + 1 WHERE name = 'card'").run()
    throw new Error('模拟写入失败')
  } catch { /* 预期 */ } finally {
    db.exec('ROLLBACK')
  }
  const after = statOf(root)
  assert.equal(after.seq, before.seq, '回滚后 seq 必须退回（否则就是反馈里那个空洞）')
})
