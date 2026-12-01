// 内容身份去重：uid 不同但内容相同的 create 事件不得重复建卡；digest 按内容比较。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureVault, writeCard } from '../lib/vault.js'
import { getDb, closeDb } from '../lib/db.js'
import { applyEvent, digestOf } from '../lib/sync.js'

function tmpVault(prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const root = path.join(parent, 'v')
  return { parent, root }
}

test('digest 按内容比较：不同 uid、相同内容 → digest 相同', async () => {
  const a = tmpVault('me-sd-a-')
  const b = tmpVault('me-sd-b-')
  try {
    await ensureVault(a.root)
    await ensureVault(b.root)
    await writeCard(a.root, { kind: 'knowledge', title: '同一内容', body: 'BODY', source: 'a' }, { dedup: false })
    await writeCard(b.root, { kind: 'knowledge', title: '同一内容', body: 'BODY', source: 'b' }, { dedup: false })
    // 确认两边 uid 不同
    const ua = getDb(a.root).prepare('SELECT uid FROM cards UNION ALL SELECT uid FROM quarantine LIMIT 1').get().uid
    const ub = getDb(b.root).prepare('SELECT uid FROM cards UNION ALL SELECT uid FROM quarantine LIMIT 1').get().uid
    assert.notEqual(ua, ub)
    assert.equal(digestOf(a.root).digest, digestOf(b.root).digest)
  } finally {
    try { closeDb(a.root); closeDb(b.root) } catch { /* 忽略 */ }
    fs.rmSync(a.parent, { recursive: true, force: true })
    fs.rmSync(b.parent, { recursive: true, force: true })
  }
})

test('applyEvent create：同内容不同 uid 合并，不重复建卡', async () => {
  const { parent, root } = tmpVault('me-sd-c-')
  try {
    await ensureVault(root)
    await writeCard(root, { kind: 'knowledge', title: '去重卡', body: 'SAME', source: 'local' }, { dedup: false })
    const db = getDb(root)
    const total = () => db.prepare('SELECT (SELECT COUNT(*) FROM cards) + (SELECT COUNT(*) FROM quarantine) AS n').get().n
    const before = total()
    const uid2 = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
    const r = applyEvent(root, {
      uid: uid2,
      op: 'create',
      device: 'other-device',
      field_hlc: { title: '2026-01-01T00:00:00.000Z:other', body: '2026-01-01T00:00:00.000Z:other' },
      patch: { title: '去重卡', body: 'SAME', kind: 'knowledge', status: 'approved', source: 'cloud' },
    })
    assert.equal(r.ok, true)
    const after = total()
    assert.equal(after, before, '同内容不应新增卡片')
    // 新内容仍应建卡
    applyEvent(root, {
      uid: '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002',
      op: 'create',
      device: 'other-device',
      field_hlc: { title: '2026-01-01T00:00:00.000Z:other', body: '2026-01-01T00:00:00.000Z:other' },
      patch: { title: '另一张', body: 'NEW', kind: 'knowledge', status: 'approved' },
    })
    assert.equal(total(), before + 1)
  } finally {
    try { closeDb(root) } catch { /* 忽略 */ }
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
