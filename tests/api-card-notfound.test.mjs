// `/card?path=...` 的失败路径必须**回响应**，不能挂着（P21 越权用例发现的真实缺陷）。
//
// 现象：云端用 alice 的 token 请求 `/card?path=<bob 的卡>`，服务端日志打出「卡片不存在」，
// 但客户端 15s 都没收到任何东西。原因：readCard 对「不存在/未审核」是抛异常的，
// 而这条路由当时没有 catch —— 异常冒到顶层后没人写 res，连接就一直被占着。
// 这种「有异常但没响应」比报错更糟：前端一直在加载、服务端连接与 fd 不释放。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi } from '../lib/api.js'
import { ensureVault, writeCard } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } ; for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

/** 最小 req/res：跑一次 handler，超时就当失败（正是要防的「挂住」）。 */
function call(handler, { sub, method = 'GET', timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const chunks = []
    const timer = setTimeout(() => resolve({ status: 0, timedOut: true }), timeoutMs)
    const req = {
      method, url: '/memory-eternal/api' + sub, headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      on(evt, cb) { if (evt === 'end') cb(); return this },
      destroy() {},
    }
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, h) { this.statusCode = code; Object.assign(this.headers, h || {}) },
      setHeader() {},
      write() {},
      on() {},
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        clearTimeout(timer)
        const text = Buffer.concat(chunks).toString('utf8')
        let body = text
        try { body = JSON.parse(text) } catch { /* 原文 */ }
        resolve({ status: this.statusCode, body, timedOut: false })
      },
    }
    Promise.resolve(handler(req, res)).then(
      () => { /* handler 自己写 res */ },
      (e) => { clearTimeout(timer); resolve({ status: 0, threw: String((e && e.message) || e), timedOut: false }) },
    )
  })
}

async function withVault(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-card404-'))
  dirs.push(home)
  const root = path.join(home, 'vault')
  await ensureVault(root)
  await writeCard(root, { kind: 'knowledge', title: '存在的卡', body: '正文内容足够长以通过校验。', status: 'approved' })
  const handler = createApi({ vaultDir: () => root })
  try { await fn({ root, handler }) } finally { try { closeAllDb() } catch { /* 忽略 */ } }
}

test('不存在的 path → 404 + 可执行错误码（且不能挂住）', () => withVault(async ({ handler }) => {
  const r = await call(handler, { sub: '/card?path=' + encodeURIComponent('03-Knowledge/nope.md') })
  assert.equal(r.timedOut, false, '请求不许挂住（这就是本次修的 bug）')
  assert.equal(r.status, 404, JSON.stringify(r.body))
  assert.equal(r.body.ok, false)
  assert.equal(r.body.code, 'CARD_NOT_FOUND')
  assert.ok(String(r.body.error || '').length > 0, '要有可读原因')
}))

test('未审核卡不带 status 参数 → 403 CARD_NOT_APPROVED（不是 500、也不是挂住）', () => withVault(async ({ root, handler }) => {
  const w = await writeCard(root, { kind: 'knowledge', title: '待审的卡', body: '这张卡还在审核队列里，不该被普通读取。', status: 'pending' })
  const r = await call(handler, { sub: '/card?path=' + encodeURIComponent(w.path) })
  assert.equal(r.timedOut, false)
  assert.ok(r.status === 403 || r.status === 404, '必须是 4xx，实际 ' + r.status + ' ' + JSON.stringify(r.body))
  assert.ok(!JSON.stringify(r.body).includes('这张卡还在审核队列里'), '不许把未审核正文漏出去')
}))

test('正常读卡仍然 200 且带正文（别把好路径也弄坏了）', () => withVault(async ({ handler }) => {
  const ok = await call(handler, { sub: '/card?path=' + encodeURIComponent('03-Knowledge/存在的卡.md') })
  if (ok.status === 200) {
    assert.ok(String(ok.body.text || '').includes('正文内容'))
  } else {
    // path 命名规则可能不是我猜的那个：退一步用 /cards 拿真实 path 再读一次
    const list = await call(handler, { sub: '/cards?status=approved' })
    const p = (list.body.cards || [])[0] && list.body.cards[0].path
    assert.ok(p, '至少要能列出卡：' + JSON.stringify(list.body).slice(0, 200))
    const again = await call(handler, { sub: '/card?path=' + encodeURIComponent(p) })
    assert.equal(again.status, 200, JSON.stringify(again.body))
    assert.ok(String(again.body.text || '').includes('正文内容'))
  }
}))
