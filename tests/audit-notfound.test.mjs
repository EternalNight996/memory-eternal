// P5 收尾：审核接口打错路径 → 404 可执行错误（不是 500）。
// 对账合并是按内容核对出来的，云端路径可能被 import 去重改写过；
// 这时候调用方需要看到「这张卡不在」，而不是一个笼统的 500（那会让人以为服务端炸了）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi } from '../lib/api.js'
import { ensureVault } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

function call(handler, { sub, method = 'GET', body = null }) {
  return new Promise((resolve) => {
    const chunks = []
    const payload = body ? JSON.stringify(body) : ''
    const req = {
      method, url: '/memory-eternal/api' + sub,
      headers: body ? { 'Content-Type': 'application/json' } : {},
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-p5api-'))
  dirs.push(home)
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const handler = createApi({ vaultDir: () => root })
  try { await fn({ root, handler }) } finally { try { closeAllDb() } catch { /* 忽略 */ } }
}

test('/audit/approve 打错路径 → 404 + 可执行错误（不是 500、不是挂住）', () => withVault(async ({ handler }) => {
  const r = await call(handler, { sub: '/audit/approve', method: 'POST', body: { path: '03-Knowledge/不存在的卡.md' } })
  assert.ok(r.status === 404 || r.status === 400, '应是 4xx：' + r.status + ' ' + JSON.stringify(r.body))
  assert.equal(r.body.ok, false)
  assert.ok(r.body.code && r.body.error, '要有 code 与可读原因：' + JSON.stringify(r.body))
}))

test('/audit/reject 打错路径 → 4xx + 可执行错误', () => withVault(async ({ handler }) => {
  const r = await call(handler, { sub: '/audit/reject', method: 'POST', body: { path: '03-Knowledge/查无此卡.md', reason: 'x' } })
  assert.ok(r.status === 404 || r.status === 400, '应是 4xx：' + r.status + ' ' + JSON.stringify(r.body))
  assert.equal(r.body.ok, false)
  assert.ok(r.body.code && r.body.error, JSON.stringify(r.body))
}))

test('正常路径不受影响：待审卡仍能被批准', () => withVault(async ({ root, handler }) => {
  const { writeCard } = await import('../lib/vault.js')
  const w = await writeCard(root, { kind: 'knowledge', title: '待批卡', body: '这张卡在待审队列里，等着被批准。', status: 'pending' })
  const r = await call(handler, { sub: '/audit/approve', method: 'POST', body: { path: w.path } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.ok, true)
  assert.equal(r.body.status, 'approved')
}))
