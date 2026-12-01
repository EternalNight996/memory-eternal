// P0 同步健康：状态差异对账 / 按内容合并 / 失败队列概览 / 积压事件按设备拆分。
//
// 这里用**假云端**（本地 http server）而不是真 mem.mengbot.vip：
// 门禁必须在无网、无令牌的环境下也能跑（verify.mjs 的测试步骤就是这种环境）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { ensureVault, writeCard, setCardStatus } from '../lib/vault.js'
import { closeDb, getDb } from '../lib/db.js'
import { syncStatusOf, pendingEvents } from '../lib/sync.js'
import { statusDiff, mergeStatus, queueSummary } from '../lib/sync-health.js'

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

/** 假云端：只实现这次要用到的四个接口。 */
function startCloud(state) {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    const readJson = async () => { let b = ''; for await (const c of req) b += c; try { return JSON.parse(b || '{}') } catch { return {} } }
    if (req.method === 'GET' && u.pathname === '/api/cards') {
      // 云端 rpm 限速：状态里打开 ratelimit 就一律 429（真实行为：quota_exceeded）
      if (state.ratelimit) return send(429, { ok: false, code: 'quota_exceeded', error: '已达套餐上限：请求 150/150（personal 套餐）' })
      const st = u.searchParams.get('status')
      const pick = (bucket, status) => (state[bucket] || []).map((p) => ({
        path: p,
        // 默认标题/摘要都带云端前缀（与本地不同）；需要「路径不同但内容相同」的用例时用 state.titles/state.summaries 覆盖
        title: (state.titles && state.titles[p]) || ('cloud:' + p),
        summary: (state.summaries && state.summaries[p]) || '',
        kind: 'knowledge',
        status,
      }))
      if (st === 'all') {
        const cards = [...pick('approved', 'approved'), ...pick('pending', 'pending'), ...pick('rejected', 'rejected')]
        return send(200, { ok: true, cards, total: cards.length })
      }
      if (st === 'deleted') {
        const cards = pick('deleted', 'deleted')
        return send(200, { ok: true, cards, total: cards.length })
      }
      if (st === 'pending') {
        const cards = pick('pending', 'pending')
        return send(200, { ok: true, cards, total: cards.length })
      }
      return send(200, { ok: true, cards: [], total: 0 })
    }
    if (req.method === 'GET' && u.pathname === '/api/card') {
      const p = u.searchParams.get('path') || ''
      const wantPending = u.searchParams.get('status') === 'pending'
      if (!wantPending && state.approved.includes(p)) return send(200, { ok: true, path: p, status: 'approved', text: 'x' })
      if (wantPending && state.pending.includes(p)) return send(200, { ok: true, path: p, status: 'pending', text: 'x' })
      // 与线上一致：未审核卡按 approved 读 → 500「卡片不存在」
      return send(500, { ok: false, error: '卡片不存在: ' + p })
    }
    if (req.method === 'POST' && u.pathname === '/api/audit/approve') {
      const { path: p } = await readJson()
      state.pending = state.pending.filter((x) => x !== p)
      if (!state.approved.includes(p)) state.approved.push(p)
      state.approvedCalls.push(p)
      return send(200, { ok: true, path: p, status: 'approved' })
    }
    if (req.method === 'POST' && u.pathname === '/api/sync/push') {
      const { events } = await readJson()
      state.pushed += Array.isArray(events) ? events.length : 0
      state.pushedDevices.push(...(Array.isArray(events) ? events.map((e) => e.device) : []))
      return send(200, { ok: true, accepted: Array.isArray(events) ? events.length : 0, skipped: 0, server_seq: 1 })
    }
    send(404, { ok: false, error: 'not found: ' + u.pathname })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function writeConn(home, url, deviceId = 'devA') {
  fs.writeFileSync(path.join(home, 'memory-eternal-cloud-conn.json'), JSON.stringify({
    mode: 'cloud', url, token: 'me_testtoken_0123456789', active: true, deviceId, owner: 'test', updatedAt: new Date().toISOString(),
  }), 'utf8')
}

async function setup() {
  const root = tmp('me-sh-vault-')
  const home = tmp('me-sh-home-')
  process.env.MEMORY_ETERNAL_DEVICE = 'devA'
  await ensureVault(root)
  return { root, home }
}

async function teardown(ctx, cloud) {
  try { closeDb(ctx.root) } catch { /* 忽略 */ }
  try { fs.rmSync(ctx.root, { recursive: true, force: true }) } catch { /* 忽略 */ }
  try { fs.rmSync(ctx.home, { recursive: true, force: true }) } catch { /* 忽略 */ }
  if (cloud && cloud.server) await new Promise((r) => cloud.server.close(r))
}

test('P0 对账：本地待审 / 云端已批准 → 判为 approve-local', async () => {
  const ctx = await setup()
  const state = { pending: [], approved: [], rejected: [], deleted: [], approvedCalls: [], pushed: 0, pushedDevices: [], ratelimit: false }
  const cloud = await startCloud(state)
  try {
    // 本地 A 卡：待审；云端说它已批准
    const a = await writeCard(ctx.root, { kind: 'knowledge', title: 'A 本地待审', body: '正文 A', status: 'pending' }, { dedup: false })
    // 本地 B 卡：已批准；云端挂在待审
    const b = await writeCard(ctx.root, { kind: 'knowledge', title: 'B 云端待审', body: '正文 B', status: 'pending' }, { dedup: false })
    await setCardStatus(ctx.root, b.path, 'approved', { changedBy: 'test' })
    // 本地 C 卡：待审；云端没有
    await writeCard(ctx.root, { kind: 'knowledge', title: 'C 云端没有', body: '正文 C', status: 'pending' }, { dedup: false })

    state.approved = [a.path]
    state.pending = [b.path]
    writeConn(ctx.home, 'http://127.0.0.1:' + cloud.port)

    const d = await statusDiff(ctx.root, { env: { DSH_HOME: ctx.home }, limit: 10, probeMax: 50 })
    assert.equal(d.ok, true, JSON.stringify(d))
    assert.equal(d.counts.cloudPending, 1)
    assert.equal(d.counts.cloudPendingLocalApproved, 1, '唯一一条 approve-cloud 必须是 B 卡')
    assert.equal(d.counts.localPendingCloudApproved, 1, '唯一一条 approve-local 必须是 A 卡')
    assert.equal(d.counts.localOnly, 1, 'C 卡应判为云端缺卡')
    const byPath = new Map(d.entries.map((e) => [e.path, e]))
    assert.equal(byPath.get(a.path).action, 'approve-local')
    assert.equal(byPath.get(b.path).action, 'approve-cloud')
    assert.equal(byPath.get(b.path).local, 'approved')
    assert.equal(byPath.get(b.path).cloud, 'pending')
  } finally { await teardown(ctx, cloud) }
})

test('P0 合并：dryRun 不动数据；真合并只向「已审核」收敛，并把事件推回云端', async () => {
  const ctx = await setup()
  const state = { pending: [], approved: [], rejected: [], deleted: [], approvedCalls: [], pushed: 0, pushedDevices: [], ratelimit: false }
  const cloud = await startCloud(state)
  try {
    const a = await writeCard(ctx.root, { kind: 'knowledge', title: 'A 本地待审', body: '正文 A', status: 'pending' }, { dedup: false })
    const b = await writeCard(ctx.root, { kind: 'knowledge', title: 'B 云端待审', body: '正文 B', status: 'pending' }, { dedup: false })
    await setCardStatus(ctx.root, b.path, 'approved', { changedBy: 'test' })
    state.approved = [a.path]
    state.pending = [b.path]
    writeConn(ctx.home, 'http://127.0.0.1:' + cloud.port)

    // ① dryRun：只出计划
    const dry = await mergeStatus(ctx.root, { all: true, dryRun: true, env: { DSH_HOME: ctx.home } })
    assert.equal(dry.ok, true, JSON.stringify(dry))
    assert.equal(dry.dryRun, true)
    assert.ok(dry.willWrite >= 2, 'A 与 B 都应在计划里：' + JSON.stringify(dry.planned))
    assert.equal(getDb(ctx.root).prepare("SELECT status FROM quarantine WHERE path = ?").get(a.path).status, 'pending', 'dryRun 不能改本地')
    assert.equal(state.approvedCalls.length, 0, 'dryRun 不能改云端')

    // ② 真合并
    const out = await mergeStatus(ctx.root, { paths: [a.path, b.path], dryRun: false, env: { DSH_HOME: ctx.home } })
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.equal(out.applied, 2, '两张都该合并成功：' + JSON.stringify(out.results))
    // 本地 A：待审 → 已批准（搬表）
    const aRow = getDb(ctx.root).prepare('SELECT status FROM cards WHERE path = ?').get(a.path)
    assert.equal(aRow && aRow.status, 'approved', '本地 A 应已批准')
    // 云端 B：走 /audit/approve
    assert.deepEqual(state.approvedCalls, [b.path], '云端批准必须只针对 B 卡')
    assert.equal(state.pending.includes(b.path), false, '云端 B 应已离队')
    // 本地改状态产生的事件必须推回云端（否则别的设备看不到）
    assert.ok(state.pushed >= 1, '应至少推 1 条事件，实际 ' + state.pushed)
    assert.ok(state.pushedDevices.every((x) => x === 'devA'), '事件必须记在本设备名下：' + JSON.stringify(state.pushedDevices))
    // 被合并那张卡的事件应已推送（B 卡本地没动，它的 create 事件仍等在队列里，属正常）
    const left = pendingEvents(ctx.root, 'devA')
    assert.ok(left.every((e) => String(e.uid) !== String(a.uid)), 'A 卡的事件应已推送，剩余：' + JSON.stringify(left.map((e) => e.uid)))
  } finally { await teardown(ctx, cloud) }
})

test('P0 合并：没有指定卡且没有 all=true → 明确拒绝（不猜）', async () => {
  const ctx = await setup()
  const state = { pending: [], approved: [], rejected: [], deleted: [], approvedCalls: [], pushed: 0, pushedDevices: [], ratelimit: false }
  const cloud = await startCloud(state)
  try {
    writeConn(ctx.home, 'http://127.0.0.1:' + cloud.port)
    const out = await mergeStatus(ctx.root, { env: { DSH_HOME: ctx.home } })
    assert.equal(out.ok, false)
    assert.equal(out.code, 'empty-selection')
  } finally { await teardown(ctx, cloud) }
})

test('P0 身份：云端路径与本地不同（import 去重加了 -2）→ 按标题认人，云端批准打到云端路径', async () => {
  const ctx = await setup()
  const state = { pending: [], approved: [], rejected: [], deleted: [], approvedCalls: [], pushed: 0, pushedDevices: [], ratelimit: false, titles: {} }
  const cloud = await startCloud(state)
  try {
    const a = await writeCard(ctx.root, { kind: 'knowledge', title: '同名卡（路径会分叉）', body: '正文 X', status: 'pending' }, { dedup: false })
    await setCardStatus(ctx.root, a.path, 'approved', { changedBy: 'test' })
    const cloudPath = a.path.replace(/\.md$/, '-2.md')
    state.pending = [cloudPath]
    // 同一份内容：标题相同 + 摘要相同（摘要 = 正文前 200 字，两侧同一份代码截断）
    state.titles = { [cloudPath]: '同名卡（路径会分叉）' }
    state.summaries = { [cloudPath]: '正文 X' }
    writeConn(ctx.home, 'http://127.0.0.1:' + cloud.port)

    const d = await statusDiff(ctx.root, { env: { DSH_HOME: ctx.home }, limit: 10 })
    assert.equal(d.ok, true, JSON.stringify(d))
    assert.equal(d.counts.matchedByContent, 1, '应靠标题+摘要认出同一张卡：' + JSON.stringify(d.counts))
    assert.equal(d.counts.ambiguous || 0, 0, '同标题同摘要不应被判为多义')
    assert.equal(d.counts.cloudPendingLocalApproved, 1)
    assert.equal(d.counts.localOnly, 0, '不应因为路径不同就误报「本地独有」')
    const e = d.entries.find((x) => x.action === 'approve-cloud')
    assert.ok(e, JSON.stringify(d.entries))
    assert.equal(e.cloudPath, cloudPath, '云端路径必须跟着云端那份走')

    // 真合并：HTTP 目标必须是**云端路径**（打到本地路径会 500「卡片不存在」）
    const out = await mergeStatus(ctx.root, { paths: [a.path], dryRun: false, env: { DSH_HOME: ctx.home } })
    assert.equal(out.applied, 1, JSON.stringify(out.results))
    assert.deepEqual(state.approvedCalls, [cloudPath])
  } finally { await teardown(ctx, cloud) }
})

test('P0 对账：云端 429（rpm 限速）→ cloud-busy，且说清等一下再试', async () => {
  const ctx = await setup()
  const state = { pending: [], approved: [], rejected: [], deleted: [], approvedCalls: [], pushed: 0, pushedDevices: [], ratelimit: true }
  const cloud = await startCloud(state)
  try {
    await writeCard(ctx.root, { kind: 'knowledge', title: '限速卡', body: '正文', status: 'pending' }, { dedup: false })
    writeConn(ctx.home, 'http://127.0.0.1:' + cloud.port)
    const d = await statusDiff(ctx.root, { env: { DSH_HOME: ctx.home } })
    assert.equal(d.ok, false)
    assert.equal(d.code, 'cloud-busy')
    assert.match(String(d.error), /限速|套餐/)
    // 合并同样不能把 429 吞掉
    const m = await mergeStatus(ctx.root, { all: true, dryRun: true, env: { DSH_HOME: ctx.home } })
    assert.equal(m.ok, false)
    assert.equal(m.code, 'cloud-busy')
  } finally { await teardown(ctx, cloud) }
})

test('P0 对账：不是云端模式 → not-cloud（不抛异常、不发请求）', async () => {
  const ctx = await setup()
  try {
    fs.writeFileSync(path.join(ctx.home, 'memory-eternal-cloud-conn.json'), JSON.stringify({ mode: 'local', active: false, url: '', token: '' }), 'utf8')
    const d = await statusDiff(ctx.root, { env: { DSH_HOME: ctx.home } })
    assert.equal(d.ok, false)
    assert.equal(d.code, 'not-cloud')
  } finally { await teardown(ctx, null) }
})

test('P0 队列概览：读 JSONL 条数与最近一条失败原因（只读）', async () => {
  const home = tmp('me-sh-queue-')
  try {
    writeConn(home, 'https://example.invalid')
    fs.writeFileSync(path.join(home, 'memory-eternal-cloud-queue.jsonl'), [
      JSON.stringify({ at: '2026-12-01T01:00:00.000Z', title: '第一张', error: 'HTTP 502' }),
      JSON.stringify({ at: '2026-12-01T02:00:00.000Z', title: '第二张', error: 'HTTP 503' }),
    ].join('\n') + '\n', 'utf8')
    const q = queueSummary({ DSH_HOME: home })
    assert.equal(q.total, 2)
    assert.equal(q.lastError, 'HTTP 503')
    assert.equal(q.lastTitle, '第二张')
    assert.equal(q.canPush, true)
    // 只读：文件必须原样还在
    assert.equal(fs.readFileSync(path.join(home, 'memory-eternal-cloud-queue.jsonl'), 'utf8').trim().split('\n').length, 2)
  } finally {
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
})

test('P0 状态：pending 按设备拆分，本设备为 0 但有孤儿事件时 stalled=true', async () => {
  const root = tmp('me-sh-status-')
  try {
    process.env.MEMORY_ETERNAL_DEVICE = 'devOther'
    await ensureVault(root)
    await writeCard(root, { kind: 'knowledge', title: '孤儿事件卡', body: '正文', status: 'pending' }, { dedup: false })
    // 事件记在 devOther 名下；查询用的却是 devA → 本设备 pending=0，但库里有未发送事件
    const st = syncStatusOf(root, 'devA')
    assert.equal(st.pending, 0)
    assert.ok(st.pendingAll >= 1, 'pendingAll 必须把其它设备的未发送事件算进来：' + JSON.stringify(st))
    assert.ok(st.orphanPending >= 1)
    assert.equal(st.stalled, true, 'pending=0 且存在孤儿事件 → 必须标 stalled')
    assert.ok(st.devices.some((d) => d.device === 'devOther' && d.unsent >= 1))
  } finally {
    try { closeDb(root) } catch { /* 忽略 */ }
    try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* 忽略 */ }
    process.env.MEMORY_ETERNAL_DEVICE = 'devA'
  }
})
