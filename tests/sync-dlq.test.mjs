// 孤儿事件 → 死信（CLOUD-PROD-GAP P4）。
//
// 现象（实测）：库里堆着 4.2 万条 `server_seq IS NULL` 的事件，但 `device` 与本设备不一致
// （recordSyncEvent 用 deviceId() 落库，同步循环推的是浏览器下发的 device id），
// 于是它们**永远不会被推出去**；而面板 pending=0，一片健康。
//
// 处置口径（业主定的「只放行 approved 方向的重放」）：
//   · create / update 且目标状态不是「非 approved」→ 可以把 device 改成本设备，自然重推；
//   · delete / restore / 目标状态 pending|rejected|deleted → 一律进死信，等人判
//     （放行等于绕过审核或复活已删卡）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureVault } from '../lib/vault.js'
import { getDb, closeAllDb } from '../lib/db.js'
import { listOrphans, adoptOrphans, listDlq, replayDlq, syncStatusOf } from '../lib/sync.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

async function withVault(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-dlq-'))
  dirs.push(home)
  const root = path.join(home, 'vault')
  await ensureVault(root)
  try { await fn({ root }) } finally { try { closeAllDb() } catch { /* 忽略 */ } }
}

/** 直接插事件（模拟「别的设备留下的、永远推不出去」的那些）。 */
function seed(root, rows, seqBase = 0) {
  const db = getDb(root)
  const ins = db.prepare('INSERT INTO card_events (uid, op, patch, hlc, field_hlc, device, device_seq) VALUES (?, ?, ?, ?, ?, ?, ?)')
  rows.forEach((r, i) => ins.run(r.uid, r.op, JSON.stringify(r.patch || {}), 'h' + (seqBase + i), '{}', r.device || 'old-device', seqBase + i + 1))
}

test('孤儿事件：能列出来，按 device 区分（本设备的不会混进来）', () => withVault(async ({ root }) => {
  seed(root, [
    { uid: 'u1', op: 'create', patch: { title: 'A', status: 'approved' } },
    { uid: 'u2', op: 'update', patch: { title: 'B', status: 'approved' } },
    { uid: 'u3', op: 'create', patch: { title: 'C', status: 'approved' }, device: 'me' },
  ])
  const orphans = listOrphans(root, 'me')
  assert.deepEqual(orphans.map((o) => o.uid).sort(), ['u1', 'u2'], '只有别的设备的才算孤儿')
  assert.equal(syncStatusOf(root, 'me').orphanPending, 2, '状态里要看得见')
}))

test('dryRun 不动任何东西（这东西会改几万行，必须先看）', () => withVault(async ({ root }) => {
  seed(root, [{ uid: 'u1', op: 'create', patch: { title: 'A', status: 'approved' } }])
  const r = adoptOrphans(root, 'me', { dryRun: true })
  assert.equal(r.ok, true)
  assert.equal(r.scanned, 1)
  assert.equal(r.adoptable, 1)
  assert.equal(r.dead, 0)
  assert.deepEqual(listOrphans(root, 'me').map((o) => o.uid), ['u1'], 'dryRun 后仍然是孤儿')
}))

test('接管：approved 方向改成本设备（下一步同步就会推出去）', () => withVault(async ({ root }) => {
  seed(root, [
    { uid: 'ok1', op: 'create', patch: { title: 'A', status: 'approved' } },
    { uid: 'ok2', op: 'update', patch: { title: 'B', status: 'approved' } },
  ])
  const r = adoptOrphans(root, 'me', { dryRun: false })
  assert.equal(r.adopted, 2, JSON.stringify(r))
  assert.equal(listOrphans(root, 'me').length, 0, '接管后不再是孤儿')
  const dev = getDb(root).prepare('SELECT device FROM card_events WHERE uid = ?').get('ok1').device
  assert.equal(dev, 'me', 'device 要改成当前设备')
}))

test('死信：delete / pending / rejected / restore 一律不自动放行', () => withVault(async ({ root }) => {
  seed(root, [
    { uid: 'd1', op: 'delete', patch: { permanent: true } },
    { uid: 'd2', op: 'create', patch: { title: '待审', status: 'pending' } },
    { uid: 'd3', op: 'create', patch: { title: '驳回', status: 'rejected' } },
    { uid: 'd4', op: 'restore', patch: { status: 'approved' } },
    { uid: 'd5', op: 'create', patch: { title: '正常', status: 'approved' } },
  ])
  const r = adoptOrphans(root, 'me', { dryRun: false })
  assert.equal(r.adopted, 1, '只有 approved 的 create 能接管：' + JSON.stringify(r))
  assert.equal(r.parked, 4)

  const dlq = listDlq(root)
  const byUid = Object.fromEntries(dlq.map((x) => [x.uid, x.reason_code]))
  assert.equal(byUid.d1, 'op-not-replayable')
  assert.equal(byUid.d4, 'op-not-replayable')
  assert.equal(byUid.d2, 'status-not-approved')
  assert.equal(byUid.d3, 'status-not-approved')
  for (const x of dlq) assert.ok(x.reason.length > 0, '死信必须写清原因：' + JSON.stringify(x))
}))

test('死信幂等：同样的接管跑两次不会重复堆行', () => withVault(async ({ root }) => {
  seed(root, [{ uid: 'd1', op: 'delete', patch: { permanent: true } }])
  adoptOrphans(root, 'me', { dryRun: false })
  // 再插一条同样的孤儿（模拟又冒出来一条，seq 用另一段避开唯一约束）→ 再接管
  seed(root, [{ uid: 'd1', op: 'delete', patch: { permanent: true } }], 100)
  adoptOrphans(root, 'me', { dryRun: false })
  const rows = listDlq(root).filter((x) => x.uid === 'd1')
  assert.equal(rows.length, 1, '同一 uid + 同一原因只留一条')
}))

test('重放死信：仍然走白名单，人工点了也不许绕过审核', () => withVault(async ({ root }) => {
  seed(root, [
    { uid: 'p1', op: 'create', patch: { title: '待审', status: 'pending' } },
  ])
  adoptOrphans(root, 'me', { dryRun: false })
  const dry = replayDlq(root, 'me', { dryRun: true })
  assert.equal(dry.replayable, 0, 'pending 方向的死信不许重放：' + JSON.stringify(dry))
  assert.equal(dry.refused, 1)

  const real = replayDlq(root, 'me', { dryRun: false })
  assert.equal(real.replayed, 0)
  assert.equal(listDlq(root)[0].state, 'new', '被拒的仍是 new，等人处理')
}))

test('状态口径：syncStatus 里能同时看到 orphanPending 与 dlq 计数', () => withVault(async ({ root }) => {
  seed(root, [{ uid: 'd1', op: 'delete', patch: {} }])
  adoptOrphans(root, 'me', { dryRun: false })
  const st = syncStatusOf(root, 'me')
  assert.equal(st.dlq, 1, '死信要出现在同步状态里（面板据此明示）')
  assert.equal(typeof st.orphanPending, 'number')
}))

test('已归入死信的孤儿不再计入 orphanPending（否则面板永远显示「有孤儿」）', () => withVault(async ({ root }) => {
  seed(root, [
    { uid: 'a1', op: 'create', patch: { title: 'A', status: 'approved' } },
    { uid: 'd1', op: 'delete', patch: { permanent: true } },
  ])
  const before = syncStatusOf(root, 'me')
  assert.equal(before.orphanPending, 2, '处置前：两条孤儿都算')

  adoptOrphans(root, 'me', { dryRun: false })
  const after = syncStatusOf(root, 'me')
  assert.equal(after.orphanPending, 0, '接管 + 归案之后不该再报孤儿（实测这里曾经差 2718 条）')
  assert.equal(after.dlq, 1, '死信仍要看得到')
}))
