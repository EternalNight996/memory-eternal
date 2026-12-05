// 宿主空间 P0：注册表 / 密钥 / 可执行错误 / 写入落点
//
// 这些断言锁的是**契约本身**，不是实现细节：
//   · 每个错误码必须带 hint + example（否则宿主没法自纠，等于退化成黑话）；
//   · 身份只来自 mek_ 密钥（submittedBy / source 这类自述永远不许影响落点）；
//   · 无 key 的内容写入 = 401，且错误里写清怎么登记；
//   · 私有空间用 <宿主名>.db（不是默认库名），公共写入要授权 + kind 白名单。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX, writeTargetOf, readTargetsOf, requestIdentity } from '../lib/api.js'
import { FAIL_CODES, errorPayload } from '../lib/agent-errors.js'
import { createAgent, verifyAgentKey, revokeAgent, spaceDirOf, isSpacesPath, agentSpaceRoot, PUBLIC_SPACE } from '../lib/agent-registry.js'
import { ensureVault } from '../lib/vault.js'
import { getDb, dbFileIn, closeAllDb } from '../lib/db.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-spaces-')); dirs.push(d); return d }
test.after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* 忽略 */ } }
})

test('可执行错误契约：每个错误码都有 error / hint / example', () => {
  for (const [code, spec] of Object.entries(FAIL_CODES)) {
    assert.ok(spec.error, code + ' 缺 error')
    assert.ok(spec.hint && spec.hint.length > 10, code + ' 缺可执行的 hint')
    assert.ok(spec.example, code + ' 缺 example（宿主照抄就能改对）')
    assert.ok(Number(spec.status) >= 400, code + ' 的 status 不合法')
  }
  const p = errorPayload('NOT_REGISTERED', { route: '/write' })
  assert.equal(p.status, 401)
  assert.equal(p.body.ok, false)
  assert.equal(p.body.code, 'NOT_REGISTERED')
  assert.match(p.body.hint, /登记/)
})

test('登记宿主：key 只出现一次、可校验、可撤销', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  const r = createAgent(vault, { name: 'chatbot', grants: { publicWrite: false } })
  assert.equal(r.ok, true)
  assert.match(r.key, /^mek_chatbot_[0-9a-f]{48}$/)
  const row = getDb(vault).prepare('SELECT key_hash FROM agents WHERE name = ?').get('chatbot')
  assert.ok(row && row.key_hash.startsWith('sha256$'))
  assert.ok(!row.key_hash.includes(r.key), '库里不许出现明文 key')
  assert.equal(verifyAgentKey(vault, r.key).ok, true)
  assert.equal(verifyAgentKey(vault, r.key + 'x').ok, false)
  assert.equal(revokeAgent(vault, 'chatbot').ok, true)
  const after = verifyAgentKey(vault, r.key)
  assert.equal(after.ok, false)
  assert.equal(after.code, 'KEY_REVOKED')
  const r2 = createAgent(vault, { name: 'chatbot' })
  assert.equal(r2.ok, true)
  assert.notEqual(r2.key, r.key)
  assert.equal(verifyAgentKey(vault, r2.key).ok, true)
  assert.equal(verifyAgentKey(vault, r.key).ok, false)
})

test('私有空间目录：<宿主名>.db，而不是默认库名', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  const r = createAgent(vault, { name: 'autokill-purge' })
  assert.equal(r.ok, true)
  const dir = spaceDirOf('autokill-purge')
  assert.equal(path.resolve(dir), path.resolve(path.join(home, 'spaces', 'autokill-purge')))
  const db = getDb(dir)
  db.prepare("INSERT INTO config(key, value) VALUES('probe','1') ON CONFLICT(key) DO UPDATE SET value='1'").run()
  assert.equal(dbFileIn(dir), 'autokill-purge.db')
  assert.equal(existsSync(path.join(dir, 'autokill-purge.db')), true)
  assert.equal(agentSpaceRoot('autokill-purge').exists, true)
  assert.equal(isSpacesPath(dir), true)
  assert.equal(isSpacesPath(vault), false)
})

test('写入落点：宿主默认私有；公共要授权 + kind 白名单；无 key = 拒绝', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  const identity = { kind: 'agent', name: 'chatbot', agent: { name: 'chatbot', grants: { publicWrite: false, privateAutoApprove: false } } }
  const own = writeTargetOf(identity, '', 'content', { publicRoot: vault })
  assert.equal(own.ok, true)
  assert.equal(own.private, true)
  assert.equal(own.space, 'chatbot')
  assert.equal(path.basename(own.root), 'chatbot')
  const denied = writeTargetOf(identity, 'public', 'knowledge', { publicRoot: vault })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'SPACE_DENIED')
  identity.agent.grants.publicWrite = true
  const badKind = writeTargetOf(identity, 'public', 'content', { publicRoot: vault })
  assert.equal(badKind.ok, false)
  assert.equal(badKind.code, 'SPACE_DENIED')
  const good = writeTargetOf(identity, 'public', 'knowledge', { publicRoot: vault })
  assert.equal(good.ok, true)
  assert.equal(good.root, vault)
  assert.equal(good.autoApprove, false, '公共写入永远不能自动批准')
  assert.equal(writeTargetOf({ kind: 'legacy' }, '', 'content', { publicRoot: vault }).code, 'NOT_REGISTERED')
  assert.equal(writeTargetOf({ kind: 'invalid', code: 'KEY_REVOKED' }, '', 'content', { publicRoot: vault }).code, 'KEY_REVOKED')
})

test('读取范围：宿主先私有后公共；宿主不能跨到别人的私有空间', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  const identity = { kind: 'agent', name: 'chatbot', agent: { name: 'chatbot', grants: {} } }
  const def = readTargetsOf(identity, '', { publicRoot: vault })
  assert.equal(def[0].space, 'chatbot', '默认先读自己的私有空间')
  assert.equal(def[1].space, PUBLIC_SPACE, '公共空间作为兜底')
  const all = readTargetsOf(identity, 'all', { publicRoot: vault })
  assert.deepEqual(all.map((t) => t.space), [PUBLIC_SPACE], '宿主不能借 all 读别人的空间')
  const ownerAll = readTargetsOf({ kind: 'owner' }, 'all', { publicRoot: vault })
  assert.ok(ownerAll.length >= 2, '业主的「全部」要含公共 + 已有库的宿主空间')
})

test('身份：mek_ 前缀才当 key；旧脚本（无 Origin）不是业主', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  const r = createAgent(vault, { name: 'codex' })
  const req = (headers) => ({ headers, socket: { remoteAddress: '127.0.0.1' } })
  assert.equal(requestIdentity(req({ authorization: 'Bearer ' + r.key }), { publicRoot: vault }).kind, 'agent')
  assert.equal(requestIdentity(req({ authorization: 'Bearer sk-not-ours' }), { publicRoot: vault }).kind, 'legacy')
  assert.equal(requestIdentity(req({ 'x-me-owner': '1' }), { publicRoot: vault }).kind, 'owner')
  assert.equal(requestIdentity(req({ origin: 'http://127.0.0.1:7999' }), { publicRoot: vault }).kind, 'owner')
  assert.equal(requestIdentity(req({}), { publicRoot: vault }).kind, 'legacy')
  assert.equal(requestIdentity(req({ authorization: 'Bearer ' + r.key + 'dead' }), { publicRoot: vault }).kind, 'invalid')
})

test('提交到公共（promote）：业主发起 → 公共待审；宿主自己被拒', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const call = async (route, method, body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + route, method,
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
  const created = createAgent(vault, { name: 'chatbot' })
  const w = await call('/write', 'POST', { title: '私有经验', body: '只在私有空间里的内容' }, { authorization: 'Bearer ' + created.key })
  assert.equal(w.status, 200, w.body)
  const wp = JSON.parse(w.body)
  // 宿主自己 promote → 403（否则等于它自己给自己开公共写权限）
  const agentTry = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, { authorization: 'Bearer ' + created.key })
  assert.equal(agentTry.status, 403)
  assert.equal(JSON.parse(agentTry.body).code, 'AGENT_FORBIDDEN')
  // 旧脚本（无身份）也做不了
  const legacyTry = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, {})
  assert.equal(legacyTry.status, 403)
  assert.equal(JSON.parse(legacyTry.body).code, 'OWNER_ONLY')
  // 业主发起 → 公共待审
  const ok = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, { 'x-me-owner': '1' })
  assert.equal(ok.status, 200, ok.body)
  const ob = JSON.parse(ok.body)
  assert.equal(ob.action, 'promoted')
  const pubRow = getDb(vault).prepare('SELECT title, status, reason, submitted_by FROM quarantine WHERE path = ?').get(ob.path)
  assert.ok(pubRow, '公共隔离区里必须有这张卡')
  assert.equal(pubRow.status, 'pending', 'promote 永远是待审')
  assert.match(String(pubRow.reason || ''), /chatbot/)
  // 再提交一次：同内容已在公共 → exists，不重复建
  const again = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, { 'x-me-owner': '1' })
  const ab = JSON.parse(again.body)
  assert.equal(ab.action, 'exists')
})

test('多空间备份：公共库 + 每个有库的宿主空间都备一份', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const created = createAgent(vault, { name: 'codex' })
  assert.equal(created.ok, true)
  // 私有空间里真放一张卡（否则“有库”判据不成立）
  await ensureVault(spaceDirOf('codex'))
  const { backupAllSpaces } = await import('../lib/space-backup.js')
  const out = await backupAllSpaces(vault, { keepDays: 7 })
  assert.equal(out.ok, true, JSON.stringify(out.results))
  const names = out.results.map((r) => r.space).sort()
  assert.deepEqual(names, ['codex', 'public'])
  for (const r of out.results) {
    assert.equal(r.ok, true, r.space + ' 备份失败: ' + (r.error || ''))
    assert.ok(r.path && existsSync(r.path), r.space + ' 的备份文件不存在')
  }
})
test('/lookup 跟随宿主空间：写进私有空间后能查到状态（不是 missing）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const call = async (route, method, body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + route, method,
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
  const created = createAgent(vault, { name: 'autokill-purge' })
  const auth = { authorization: 'Bearer ' + created.key }
  const up = await call('/upsert', 'POST', { card: { key: 'probe.gear.plan', title: '装备方案', body: '私有空间里的装备计划正文' } }, auth)
  assert.equal(up.status, 200, up.body)
  const lk = await call('/lookup', 'POST', { keys: ['probe.gear.plan'], filter: { source: 'autokill-purge' } }, auth)
  const r0 = JSON.parse(lk.body).results[0]
  assert.notEqual(r0.state, 'missing', '写入自己的空间后必须查得到（/lookup 不能去查公共库）')
  assert.equal(r0.source, 'autokill-purge', 'source 由密钥身份决定')
})
test('删卡（/delete）也必须落在选中的空间：私有空间的卡删得掉，公共库不受影响', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const call = async (route, method, body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + route, method,
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
  const created = createAgent(vault, { name: 'chatbot' })
  const w = await call('/write', 'POST', { title: '待删卡', body: '这张卡只存在于私有空间，用来验证删卡落点。' }, { authorization: 'Bearer ' + created.key })
  const wp = JSON.parse(w.body)
  // 宿主（带 key）删卡 → 403（破坏性操作只能业主做）
  const denied = await call('/delete?space=chatbot&path=' + encodeURIComponent(wp.path) + '&permanent=1', 'POST', {}, { authorization: 'Bearer ' + created.key })
  assert.equal(denied.status, 403)
  assert.equal(JSON.parse(denied.body).code, 'AGENT_FORBIDDEN')
  // 业主在 chatbot 空间删 → 成功，且删的是私有空间那张
  const ok = await call('/delete?space=chatbot&path=' + encodeURIComponent(wp.path) + '&permanent=1', 'POST', {}, { 'x-me-owner': '1' })
  assert.equal(ok.status, 200, ok.body)
  const sdb = getDb(spaceDirOf('chatbot'))
  assert.equal(sdb.prepare('SELECT 1 AS x FROM quarantine WHERE path = ?').get(wp.path), undefined, '私有空间里的卡必须真的被删掉')
  const pdb = getDb(vault)
  assert.equal(pdb.prepare('SELECT 1 AS x FROM quarantine WHERE path = ?').get(wp.path), undefined, '公共库不该有这张卡')
})
test('免 token 模式：关闭=401；开启后无 key 写公共；带 X-Memory-Agent 写进该宿主空间', async () => {
  const home = tmp()
  process.env.DSH_HOME = home
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const { writeAnon, readAnon } = await import('../lib/anon-mode.js')
  writeAnon({ enabled: false }, process.env)
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const call = async (route, method, body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + route, method,
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
  createAgent(vault, { name: 'chatbot' })
  // 关闭：无 key 写入 401
  const off = await call('/write', 'POST', { title: '匿名A', body: '关闭免 token 时不该写进去' })
  assert.equal(off.status, 401)
  // 打开：无 key 写公共（老行为）
  writeAnon({ enabled: true }, process.env)
  const pub = await call('/write', 'POST', { title: '匿名公共卡', body: '免 token 模式下只能写公共空间的正文。' })
  assert.equal(pub.status, 200, pub.body)
  assert.equal(JSON.parse(pub.body).space, 'public')
  // 打开 + 自述名字：写进该宿主的私有空间（归位）
  const own = await call('/write', 'POST', { title: '匿名私有卡', body: '带 X-Memory-Agent 时应该归到该宿主空间。' }, { 'x-memory-agent': 'chatbot' })
  assert.equal(own.status, 200, own.body)
  assert.equal(JSON.parse(own.body).space, 'chatbot')
  // 未登记的名字：不猜，退回公共
  const stranger = await call('/write', 'POST', { title: '陌生名字卡', body: '未登记的名字不能被当成宿主身份。' }, { 'x-memory-agent': 'nobody-here' })
  assert.equal(stranger.status, 200)
  assert.equal(JSON.parse(stranger.body).space, 'public')
  // 开关本身只能业主动
  const forbid = await call('/anon', 'POST', { enabled: false })
  assert.equal(forbid.status, 403)
  assert.equal(JSON.parse(forbid.body).code, 'OWNER_ONLY')
  // 业主关掉 → 恢复 401
  const ownerOff = await call('/anon', 'POST', { enabled: false }, { 'x-me-owner': '1' })
  assert.equal(ownerOff.status, 200)
  assert.equal(readAnon(process.env).enabled, false)
  const again = await call('/write', 'POST', { title: '匿名B', body: '关掉后应恢复 401。' })
  assert.equal(again.status, 401)
})
test('HTTP：无 key 写 = 401 且带 hint；带 key 写落到自己的空间', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  const call = async (body, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + '/write',
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)) }
    await api(req, res)
    return out
  }
  const legacy = await call({ title: 't', body: 'b' })
  assert.equal(legacy.status, 401)
  const lb = JSON.parse(legacy.body)
  assert.equal(lb.code, 'NOT_REGISTERED')
  assert.match(lb.hint, /登记/)
  assert.ok(lb.example && lb.example.includes('Authorization'))
  const created = createAgent(vault, { name: 'chatbot' })
  const ok = await call({ title: '私有卡', body: '私有内容' }, { authorization: 'Bearer ' + created.key })
  assert.equal(ok.status, 200, ok.body)
  const ob = JSON.parse(ok.body)
  assert.equal(ob.ok, true)
  assert.equal(ob.space, 'chatbot')
  const privateDb = getDb(spaceDirOf('chatbot'))
  const row = privateDb.prepare('SELECT title, submitted_by, status FROM quarantine WHERE title = ?').get('私有卡')
  assert.ok(row, '私有空间里必须真的有这张卡')
  assert.equal(row.submitted_by, 'chatbot', '署名来自密钥，不来自 body')
  assert.equal(row.status, 'pending', '没授权 privateAutoApprove 时仍进待审')
  const pubRow = getDb(vault).prepare('SELECT 1 AS x FROM quarantine WHERE title = ?').get('私有卡')
  assert.ok(!pubRow, '私有写入不许漏进公共库')
})
