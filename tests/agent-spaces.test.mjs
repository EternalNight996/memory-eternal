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

test('写入落点（v2）：写自己的库；project 永远私有；显式 private 生效；无 key = 拒绝', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  const identity = { kind: 'agent', name: 'chatbot', agent: { name: 'chatbot', grants: { publicWrite: false, privateAutoApprove: false } } }
  // 2026-12-15 业主口径：记忆（knowledge）与核心记忆（core）默认都是各宿主私有的
  const own = writeTargetOf(identity, '', 'knowledge', { publicRoot: vault })
  assert.equal(own.ok, true)
  assert.equal(own.space, 'chatbot')
  assert.equal(own.visibility, 'private')
  assert.equal(path.basename(own.root), 'chatbot')
  // 要共用必须显式 public（真实写入仍要业主人工批准）
  const shared = writeTargetOf(identity, '', 'knowledge', { publicRoot: vault, visibility: 'public' })
  assert.equal(shared.visibility, 'public')
  // project：永远 private（哪怕显式 public）
  const proj = writeTargetOf(identity, '', 'project', { publicRoot: vault, visibility: 'public' })
  assert.equal(proj.visibility, 'private')
  // 显式 private 覆盖
  const priv = writeTargetOf(identity, '', 'knowledge', { publicRoot: vault, visibility: 'private' })
  assert.equal(priv.visibility, 'private')
  // 旧参数 space=public 仍然可用（=写自己的库）；没给 visibility 时仍是私有
  const pub = writeTargetOf(identity, 'public', 'knowledge', { publicRoot: vault })
  assert.equal(pub.ok, true)
  assert.equal(pub.space, 'chatbot')
  assert.equal(pub.visibility, 'private')
  // 写别人的库：拒绝
  const other = writeTargetOf(identity, 'dsh', 'knowledge', { publicRoot: vault })
  assert.equal(other.ok, false)
  assert.equal(other.code, 'SPACE_DENIED')
  // 业主默认写主库
  const owner = writeTargetOf({ kind: 'owner' }, '', 'knowledge', { publicRoot: vault })
  assert.equal(owner.ok, true)
  assert.equal(owner.space, 'memory-eternal')
  assert.equal(owner.root, vault)
  // 无身份：拒绝
  assert.equal(writeTargetOf({ kind: 'legacy' }, '', 'content', { publicRoot: vault }).code, 'NOT_REGISTERED')
  assert.equal(writeTargetOf({ kind: 'invalid', code: 'KEY_REVOKED' }, '', 'content', { publicRoot: vault }).code, 'KEY_REVOKED')
})
test('读取范围（v3 隔离）：宿主 = 只有自己；业主 public = 全部公共；all = 全部', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  createAgent(vault, { name: 'dsh' })
  const identity = { kind: 'agent', name: 'chatbot', agent: { name: 'chatbot', grants: {} } }
  const def = readTargetsOf(identity, '', { publicRoot: vault })
  // v3：默认**不再**带别人的公共卡。空间是记忆卡片的隔离边界，公共视图改为显式请求。
  assert.equal(def.length, 1, '宿主默认只读自己的空间')
  assert.equal(def[0].space, 'chatbot', '唯一目标必须是自己（含私有）')
  assert.equal(def[0].visibility, undefined)
  // 显式请求 public 时才给联邦公共视图（只读）
  const ownPublic = readTargetsOf(identity, 'public', { publicRoot: vault })
  assert.ok(ownPublic.length >= 2, 'public 视图要含主库 + 各宿主空间')
  assert.ok(ownPublic.every((t) => t.visibility === 'public'), 'public 视图全是公共卡')
  const ownerAll = readTargetsOf({ kind: 'owner' }, 'all', { publicRoot: vault })
  assert.ok(ownerAll.length >= 3, '业主 all 要含主库 + 各宿主空间')
  const ownerDefault = readTargetsOf({ kind: 'owner' }, '', { publicRoot: vault })
  assert.equal(ownerDefault[0].space, 'memory-eternal', '业主默认看主库')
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

test('私有→公共（promote）：本空间内改 visibility 并重回待审；宿主自己被拒', async () => {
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
  const created = createAgent(vault, { name: 'chatbot', grants: { privateAutoApprove: true } })
  const auth = { authorization: 'Bearer ' + created.key }
  // 先写一张**私有且免审**的 knowledge 卡
  const w = await call('/write', 'POST', { title: '私有经验', body: '这张卡先私有（已批准），再提交为公共。', visibility: 'private' }, auth)
  assert.equal(w.status, 200, w.body)
  const wp = JSON.parse(w.body)
  assert.equal(wp.space, 'chatbot')
  assert.equal(wp.visibility, 'private')
  assert.equal(wp.status, 'approved', '私有免审 + 已批准')
  // 宿主自己 promote → 403
  const agentTry = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, auth)
  assert.equal(agentTry.status, 403)
  // 旧脚本 → 403
  const legacyTry = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, {})
  assert.equal(legacyTry.status, 403)
  // 业主 → 改可见性 + 重回待审（不再复制到别的库）
  const ok = await call('/promote', 'POST', { space: 'chatbot', path: wp.path }, { 'x-me-owner': '1' })
  assert.equal(ok.status, 200, ok.body)
  const ob = JSON.parse(ok.body)
  assert.equal(ob.action, 'promoted')
  assert.equal(ob.visibility, 'public')
  assert.equal(ob.status, 'pending')
  const sdb = getDb(spaceDirOf('chatbot'))
  const row = sdb.prepare('SELECT status, visibility FROM quarantine WHERE path = ?').get(wp.path)
  assert.ok(row, '转为公共后应回到隔离区待审')
  assert.equal(row.visibility, 'public')
  // 项目卡不能提交为公共
  const proj = await call('/write', 'POST', { kind: 'project', title: '项目卡', body: '项目卡按设计永远是私有。' }, auth)
  const pp = JSON.parse(proj.body)
  const projPromote = await call('/promote', 'POST', { space: 'chatbot', path: pp.path }, { 'x-me-owner': '1' })
  assert.equal(projPromote.status, 400)
  assert.equal(JSON.parse(projPromote.body).code, 'SPACE_DENIED')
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
test('免 token 模式：关闭=401；开启后无 key 写主库；带 X-Memory-Agent 写进该宿主空间', async () => {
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
  const off = await call('/write', 'POST', { title: '匿名A', body: '关闭免 token 时不该写进去' })
  assert.equal(off.status, 401)
  writeAnon({ enabled: true }, process.env)
  // 没自述名字：写主库（memory-eternal 空间）
  const pub = await call('/write', 'POST', { title: '匿名主库卡', body: '免 token 且无自述时写入主库空间。' })
  assert.equal(pub.status, 200, pub.body)
  assert.equal(JSON.parse(pub.body).space, 'memory-eternal')
  // 带自述名字：写进该宿主自己的库
  const own = await call('/write', 'POST', { title: '匿名私有卡', body: '带 X-Memory-Agent 时归到该宿主空间。' }, { 'x-memory-agent': 'chatbot' })
  assert.equal(own.status, 200, own.body)
  assert.equal(JSON.parse(own.body).space, 'chatbot')
  // 未登记的名字：不猜，退回主库
  const stranger = await call('/write', 'POST', { title: '陌生名字卡', body: '未登记的名字不能被当成宿主身份。' }, { 'x-memory-agent': 'nobody-here' })
  assert.equal(stranger.status, 200)
  assert.equal(JSON.parse(stranger.body).space, 'memory-eternal')
  // 开关只能业主动
  const forbid = await call('/anon', 'POST', { enabled: false })
  assert.equal(forbid.status, 403)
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
