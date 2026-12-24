// issue #79：空间备份从 zip 还原被 2MB 默认请求体上限误拦（413）。
//
// 前端把 zip 转 base64 放 JSON body {data: ...} POST /spaces/import；zip 经 base64 膨胀 ~1.33×，
// 真实空间备份（>1.5MB zip）必然超过默认 2MB。handler 本身按 256MB 读，只是 BODY_LIMITS 漏登记。
// 这条用**真实导出的 zip**走完整 HTTP 路径：必须越过 2MB 闸门并真的还原成功。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApi, API_PREFIX, MAX_BODY_BYTES, LARGE_BODY_BYTES, bodyLimitFor } from '../lib/api.js'
import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'
import { exportSpaceZip } from '../lib/space-archive.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-spaces-import-'))
process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* Windows 句柄 */ }
})

test('issue #79：>2MB 的真实空间备份 zip 能走 /spaces/import 还原成功（旧前缀同样放行）', async () => {
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  // 高熵正文（随机字节的 base64）→ zip 压不小 → base64 后的 JSON body 必然 > 2MB
  const body = crypto.randomBytes(1800 * 1024).toString('base64')
  const w = await writeCard(vault, { kind: 'knowledge', title: '大正文卡-79', body, status: 'approved', visibility: 'public' })
  assert.equal(w.ok, true, '写大卡失败：' + JSON.stringify(w).slice(0, 160))

  const zip = await exportSpaceZip(vault, 'memory-eternal')
  assert.equal(zip.ok, true, '导出失败：' + JSON.stringify(zip).slice(0, 160))
  const buf = zip.buf
  assert.ok(Buffer.isBuffer(buf) && buf.length > 1.6 * 1024 * 1024, 'zip 必须 > 1.6MB（实际 ' + (buf && buf.length) + '）')

  const payload = Buffer.from(JSON.stringify({ data: buf.toString('base64') }), 'utf8')
  assert.ok(payload.length > MAX_BODY_BYTES, '请求体必须真的超过默认 2MB（实际 ' + payload.length + '）')

  // ① 上限常数：该路由走 256MB 档
  assert.equal(bodyLimitFor('/spaces/import'), LARGE_BODY_BYTES)

  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const callImport = async (url) => {
    const out = { status: 0, body: '', headers: {} }
    const res = {
      writeHead(s, h) { out.status = s; if (h) out.headers = { ...out.headers, ...h } },
      setHeader(k, v) { out.headers[k] = v },
      end(b) { out.body = b === undefined || b === null ? '' : String(b) },
      on() {}, once() {}, emit() {},
    }
    const req = {
      url, method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: '127.0.0.1:19387',
        'x-me-owner': '1',
        'content-length': String(payload.length),
      },
      socket: { remoteAddress: '127.0.0.1' },
      destroy() {},
      [Symbol.asyncIterator]: async function* () { yield payload },
    }
    await api(req, res)
    return out
  }

  // ② 标准前缀：>2MB 不被 413，真的还原成功
  const r1 = await callImport(API_PREFIX + '/spaces/import')
  assert.notEqual(r1.status, 413, '超过 2MB 的合法空间备份不能再被默认上限拦下：' + r1.body.slice(0, 200))
  assert.equal(r1.status, 200, '还原应成功：' + r1.body.slice(0, 240))
  const j1 = JSON.parse(r1.body)
  assert.equal(j1.ok, true, '还原结果 ok=true：' + r1.body.slice(0, 200))

  // ③ 还原后卡片还在（内容真落回来了）
  const rows = await listCards(vault, { kind: 'knowledge', limit: 50 })
  assert.ok(rows.some((c) => c.title === '大正文卡-79'), '还原后应能读回那张大正文卡')

  // ④ 旧前缀 /memory-eternal/api 仍然放行（legacy 别名，不能被默认 2MB 拦）
  const r2 = await callImport('/memory-eternal/api/spaces/import')
  assert.notEqual(r2.status, 413, '旧前缀同样不能 413：' + r2.body.slice(0, 200))
  assert.equal(r2.status, 200, '旧前缀还原应成功：' + r2.body.slice(0, 240))
})
