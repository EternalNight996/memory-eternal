// P4 的 HTTP 面：/sync/orphans 与 /sync/dlq（面板/CLI 要能看、能手点处置）。
// 关键口径：**默认 dryRun**。这些接口会改几万行事件，误触一次就是「一批卡状态莫名变化」，
// 所以没有 confirm:true 时只报告不执行。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi } from '../lib/api.js'
import { ensureVault } from '../lib/vault.js'
import { getDb, closeAllDb } from '../lib/db.js'
import { listOrphans } from '../lib/sync.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

function call(handler, { sub, method = 'GET', body = null, headers = {} }) {
  return new Promise((resolve) => {
    const chunks = []
    const h = { ...headers }
    if (body) h['Content-Type'] = 'application/json'
    const payload = body ? JSON.stringify(body) : ''
    const req = {
      method, url: '/memory-eternal/api' + sub, headers: h,
      socket: { remoteAddress: '127.0.0.1' },
      on(evt, cb) { if (evt === 'data' && payload) cb(Buffer.from(payload)); if (evt === 'end') cb(); return this },
      destroy() {},
    }
    const res = {
      statusCode: 200, headers: {},
      writeHead(code, hh) { this.statusCode = code; Object.assign(this.headers, hh || {}) },
      setHeader() {}, write() {}, on() {},
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        const text = Buffer.concat(chunks).toString('utf8')
        let parsed = text
        try { parsed = JSON.parse(text) } catch { /* 原文 */ }
        resolve({ status: this.statusCode, body: parsed })
      },
    }
    Promise.resolve(handler(req, res)).catch((e) => resolve({ status: 0, body: { threw: String((e && e.message) || e) } }))
  })
}

async function withVault(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-dlqapi-'))
  dirs.push(home)
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const db = getDb(root)
  const ins = db.prepare('INSERT INTO card_events (uid, op, patch, hlc, field_hlc, device, device_seq) VALUES (?, ?, ?, ?, ?, ?, ?)')
  ins.run('ok1', 'create', JSON.stringify({ title: 'A', status: 'approved' }), 'h1', '{}', 'old-device', 1)
  ins.run('del1', 'delete', JSON.stringify({ permanent: true }), 'h2', '{}', 'old-device', 2)
  const handler = createApi({ vaultDir: () => root })
  try { await fn({ root, handler }) } finally { try { closeAllDb() } catch { /* 忽略 */ } }
}

test('GET /sync/orphans 列出孤儿；状态里 orphanPending 与之一致', () => withVault(async ({ root, handler }) => {
  const r = await call(handler, { sub: '/sync/orphans', headers: { 'x-device-id': 'me' } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.count, 2)
  const st = await call(handler, { sub: '/sync/status', headers: { 'x-device-id': 'me' } })
  assert.equal(st.body.orphanPending, 2)
}))

test('POST /sync/orphans/adopt 默认 dryRun：不改任何行', () => withVault(async ({ root, handler }) => {
  const r = await call(handler, { sub: '/sync/orphans/adopt', method: 'POST', headers: { 'x-device-id': 'me' }, body: {} })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.dryRun, true, '没有 confirm:true 就只能是 dryRun')
  assert.equal(r.body.scanned, 2)
  assert.equal(r.body.adoptable, 1)
  assert.equal(r.body.dead, 1)
  assert.equal(listOrphans(root, 'me').length, 2, 'dryRun 后行数不变')
}))

test('确认后：approved 接管、delete 进死信；死信能从接口看到', () => withVault(async ({ root, handler }) => {
  const r = await call(handler, { sub: '/sync/orphans/adopt', method: 'POST', headers: { 'x-device-id': 'me' }, body: { confirm: true } })
  assert.equal(r.body.adopted, 1, JSON.stringify(r.body))
  assert.equal(r.body.parked, 1)
  assert.equal(listOrphans(root, 'me').length, 0)

  const dlq = await call(handler, { sub: '/sync/dlq', headers: { 'x-device-id': 'me' } })
  assert.equal(dlq.status, 200)
  assert.equal(dlq.body.count, 1)
  assert.equal(dlq.body.dlq[0].uid, 'del1')
  assert.equal(dlq.body.dlq[0].reason_code, 'op-not-replayable')
}))

test('POST /sync/dlq/replay 同样默认 dryRun，且不许绕过审核', () => withVault(async ({ root, handler }) => {
  await call(handler, { sub: '/sync/orphans/adopt', method: 'POST', headers: { 'x-device-id': 'me' }, body: { confirm: true } })
  const dry = await call(handler, { sub: '/sync/dlq/replay', method: 'POST', headers: { 'x-device-id': 'me' }, body: {} })
  assert.equal(dry.body.dryRun, true)
  assert.equal(dry.body.replayable, 0, 'delete 方向的死信不许重放')
  const real = await call(handler, { sub: '/sync/dlq/replay', method: 'POST', headers: { 'x-device-id': 'me' }, body: { confirm: true } })
  assert.equal(real.body.replayed, 0)
}))

test('缺设备标识 → 400 可执行错误（不是静默成功）', () => withVault(async ({ handler }) => {
  for (const [sub, method] of [['/sync/orphans/adopt', 'POST'], ['/sync/dlq/replay', 'POST']]) {
    const r = await call(handler, { sub, method, body: {} })
    assert.equal(r.status, 400, sub + ' 应 400，实际 ' + r.status)
    assert.ok(String(r.body.error || '').includes('设备'), JSON.stringify(r.body))
  }
}))
