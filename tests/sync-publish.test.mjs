// 云端发布：本机写入事件的 server_seq 必须可被分配，否则 pull 永远为空。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureVault, writeCard } from '../lib/vault.js'
import { closeDb } from '../lib/db.js'
import { pullEvents, publishAllLocalEvents, publishDeviceEvents } from '../lib/sync.js'

test('publishAllLocalEvents：NULL server_seq 事件发布后可被 pullEvents 拉到', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'me-syncpub-'))
  const root = path.join(parent, 'v')
  await ensureVault(root)
  try {
    await writeCard(root, { kind: 'knowledge', title: '同步发布甲', body: 'A' }, { dedup: false })
    await writeCard(root, { kind: 'knowledge', title: '同步发布乙', body: 'B' }, { dedup: false })
    const before = pullEvents(root, 0, 100)
    assert.equal(before.events.length, 0, '发布前 pull 应为空')
    const n = publishAllLocalEvents(root)
    assert.ok(n >= 2, '应至少发布 2 条事件')
    const after = pullEvents(root, 0, 100)
    assert.ok(after.events.length >= 2, '发布后 pull 应有事件')
    assert.ok(after.nextSince > 0)
    const seqs = after.events.map((e) => Number(e.server_seq))
    assert.deepEqual([...seqs].sort((a, b) => a - b), seqs, 'server_seq 应递增')
    assert.equal(new Set(seqs).size, seqs.length, 'server_seq 不应重复')
    // 二次发布应为 0（幂等）
    assert.equal(publishAllLocalEvents(root), 0)
    // 按设备发布接口仍可用（不存在的设备返回 0）
    assert.equal(publishDeviceEvents(root, 'no-such-device'), 0)
  } finally {
    try { closeDb(root) } catch { /* 忽略 */ }
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
