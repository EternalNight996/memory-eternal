// 空间隔离（v3）：卡片必须按空间隔离，宿主默认看不到别的空间的任何卡。
//
// 为什么单开一个测试文件：这是**隐私边界**，不是普通功能。
// v2 的默认读是「自己的空间 + 其它所有空间的公共卡」，等于每个宿主都能默默读到别人的卡；
// v3 收紧成「默认只读自己的空间，公共视图必须显式请求且只读」。
// 谁把这个断言改松了，都应该在 CI 这里红灯。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX } from '../lib/api.js'
import { createAgent, spaceDirOf } from '../lib/agent-registry.js'
import { ensureVault, writeCard } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-iso-')); dirs.push(d); return d }
test.after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } }
})

function harness(vault) {
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  return async (route, method, body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = { url: API_PREFIX + route, method, headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers }, socket: { remoteAddress: '127.0.0.1' } }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
}

const titlesOf = (body) => {
  const j = JSON.parse(body)
  const list = Array.isArray(j) ? j : (j.cards || j.results || [])
  return list.map((c) => c.title)
}

test('空间隔离：宿主 A 默认读不到宿主 B 的卡（公共也不给）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)

  // 主库（业主）与两个宿主空间各写一张**已批准公共**卡
  await writeCard(root, { kind: 'knowledge', title: '主库公共卡', body: '主库内容', status: 'approved' })
  const a = createAgent(root, { name: 'agent-a' })
  const b = createAgent(root, { name: 'agent-b' })
  assert.ok(a.ok && b.ok)

  const dirA = spaceDirOf('agent-a')
  const dirB = spaceDirOf('agent-b')
  await ensureVault(dirA)
  await ensureVault(dirB)
  await writeCard(dirA, { kind: 'knowledge', title: 'A的卡', body: 'A 的私有内容', status: 'approved' })
  await writeCard(dirB, { kind: 'knowledge', title: 'B的卡', body: 'B 的内容', status: 'approved' })

  const call = harness(root)
  // A 用**不带 space 参数**的默认读（这是宿主最常走的路径）
  const r = await call('/cards?status=approved&limit=50', 'GET', null, { authorization: 'Bearer ' + a.key })
  assert.equal(r.status, 200)
  const got = titlesOf(r.body)
  assert.ok(got.includes('A的卡'), 'A 必须能看到自己的卡')
  assert.ok(!got.includes('B的卡'), 'A 不能看到 B 的卡（这就是空间隔离）')
  assert.ok(!got.includes('主库公共卡'), 'A 也不能默认看到主库的卡')

  // 反向同样成立
  const rb = await call('/cards?status=approved&limit=50', 'GET', null, { authorization: 'Bearer ' + b.key })
  const gotB = titlesOf(rb.body)
  assert.ok(gotB.includes('B的卡'))
  assert.ok(!gotB.includes('A的卡'))
})

test('空间隔离：宿主点名别人的空间 → SPACE_DENIED（可执行错误，不是空结果）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const a = createAgent(root, { name: 'agent-a' })
  createAgent(root, { name: 'agent-b' })
  const call = harness(root)

  const r = await call('/cards?space=agent-b', 'GET', null, { authorization: 'Bearer ' + a.key })
  assert.equal(r.status, 403)
  const body = JSON.parse(r.body)
  assert.equal(body.code, 'SPACE_DENIED')
  assert.ok(body.hint && body.hint.length > 10, '必须给可执行提示')
  assert.ok(body.example, '必须给 example')

  // 「全部」是业主排障能力，宿主同样不许
  const rAll = await call('/cards?space=all', 'GET', null, { authorization: 'Bearer ' + a.key })
  assert.equal(rAll.status, 403)
  assert.equal(JSON.parse(rAll.body).code, 'SPACE_DENIED')
})

test('空间隔离：检索与召回同样收口（不能靠换接口绕过）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const a = createAgent(root, { name: 'agent-a' })
  createAgent(root, { name: 'agent-b' })
  const dirB = spaceDirOf('agent-b')
  await ensureVault(dirB)
  await writeCard(dirB, { kind: 'knowledge', title: 'B的秘密', body: '只有 B 知道的独特词 zzqunique', status: 'approved' })
  const call = harness(root)

  const s = await call('/search?q=zzqunique', 'GET', null, { authorization: 'Bearer ' + a.key })
  assert.equal(s.status, 200)
  const j = JSON.parse(s.body)
  const hits = Array.isArray(j) ? j : (j.results || j.hits || [])
  assert.equal(hits.length, 0, 'A 搜不到 B 的正文')
})

test('空间隔离：显式 space=public 仍然可用（只读联邦视图，是 opt-in 不是默认）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const a = createAgent(root, { name: 'agent-a' })
  createAgent(root, { name: 'agent-b' })
  const dirB = spaceDirOf('agent-b')
  await ensureVault(dirB)
  await writeCard(dirB, { kind: 'knowledge', title: 'B的公共卡', body: '公共内容', status: 'approved', visibility: 'public' })
  await writeCard(dirB, { kind: 'knowledge', title: 'B的私有卡', body: '私有内容', status: 'approved', visibility: 'private' })
  const call = harness(root)

  const r = await call('/cards?space=public&status=approved&limit=50', 'GET', null, { authorization: 'Bearer ' + a.key })
  assert.equal(r.status, 200)
  const got = titlesOf(r.body)
  assert.ok(got.includes('B的公共卡'), '显式请求公共视图时应看到别人的公共卡')
  assert.ok(!got.includes('B的私有卡'), '公共视图永远不含私有卡')
})
