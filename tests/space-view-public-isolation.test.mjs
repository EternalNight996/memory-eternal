// 「公共（全部）」视图的隔离：**只共享每个空间里显式 public 且已批准的卡**。
//
// 2026-12-15 业主反馈：公共视图把私有卡也算了进去（10936 里含 3364 张 project 私有卡），
// 且「记忆 / 核心记忆」默认就是各宿主私有的 —— 没有隔离就是 bug。
// 这组断言锁住：/cards、/overview、/stats、/graph、/type-cloud 在公共视图下口径完全一致。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX } from '../lib/api.js'
import { createAgent, spaceDirOf } from '../lib/agent-registry.js'
import { ensureVault, writeCard } from '../lib/vault.js'
import { setAuditConfig, closeAllDb } from '../lib/db.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-public-iso-')); dirs.push(d); return d }
test.after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* Windows 句柄 */ } }
})

function harness(vault) {
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  return async (route, headers = { 'x-me-owner': '1' }) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = { url: API_PREFIX + route, method: 'GET', headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers }, socket: { remoteAddress: '127.0.0.1' } }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from('{}') }
    await api(req, res)
    return out
  }
}

test('公共视图只统计显式 public 的卡：project / 缺省 knowledge / 缺省 core 都不出现', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  setAuditConfig(vault, { auditMode: 'none', auditExemptAgents: [], auditExemptKinds: [] })
  createAgent(vault, { name: 'scopehost', grants: { privateAutoApprove: true } })
  const hostRoot = spaceDirOf('scopehost')
  await ensureVault(hostRoot)
  setAuditConfig(hostRoot, { auditMode: 'none', auditExemptAgents: [], auditExemptKinds: [] })

  const tag = ['知识类型:部署运维']
  // 主库：1 张显式公共 + 1 张缺省（现在默认私有）+ 1 张 project + 1 张显式公共 core + 1 张缺省 core
  await writeCard(vault, { kind: 'knowledge', title: '主库公共', body: '显式 public，应该被共享。', status: 'approved', visibility: 'public', tags: tag })
  await writeCard(vault, { kind: 'knowledge', title: '主库缺省', body: '没写 visibility → 私有。', status: 'approved', tags: tag })
  await writeCard(vault, { kind: 'project', title: '主库项目', body: 'project 永远私有。', status: 'approved', visibility: 'public', tags: tag })
  await writeCard(vault, { kind: 'core', title: '公共核心', body: '显式 public 的核心，可共用。', status: 'approved', visibility: 'public' })
  await writeCard(vault, { kind: 'core', title: '私有核心', body: '缺省 private 的核心。', status: 'approved' })
  // 宿主空间：1 张显式公共 + 1 张缺省私有
  await writeCard(hostRoot, { kind: 'knowledge', title: '宿主公共', body: '宿主显式共享的卡。', status: 'approved', visibility: 'public', tags: tag })
  await writeCard(hostRoot, { kind: 'knowledge', title: '宿主私有', body: '宿主自己的记忆，不该被共享。', status: 'approved', tags: tag })

  const call = harness(vault)
  const j = async (route) => {
    const r = await call(route)
    assert.equal(r.status, 200, route + ' -> ' + r.status + ' ' + r.body.slice(0, 160))
    return JSON.parse(r.body)
  }

  // 公共视图应有：主库公共 + 主库公共核心 + 宿主公共 = 3
  const cards = await j('/cards?space=public&status=approved&limit=50')
  assert.equal(cards.total, 3, '公共视图卡片数只算显式 public')
  const titles = (cards.cards || []).map((c) => c.title).sort()
  assert.deepEqual(titles, ['主库公共', '宿主公共', '公共核心'].sort())

  const ov = await j('/overview?space=public')
  assert.equal(ov.total, 3, 'overview 公共视图必须只算公共卡')
  assert.equal(ov.byKind.project || 0, 0, 'project 永远不进公共统计')
  assert.equal(ov.byKind.knowledge, 2, '公共知识 = 主库公共 + 宿主公共')
  assert.equal(ov.byKind.core, 1, '公共核心只算显式 public 的那张')

  const st = await j('/stats?space=public')
  assert.equal(st.total, 3, 'stats 公共视图必须只算公共卡')
  assert.equal(st.byKind.knowledge, 2)
  assert.equal(st.byKind.core, 1)

  const g = await j('/graph?space=public')
  assert.equal(g.nodes.length, 3, '图谱公共视图只给公共节点')
  const nodeTitles = g.nodes.map((n) => n.title).sort()
  assert.deepEqual(nodeTitles, ['主库公共', '宿主公共', '公共核心'].sort())

  const tc = await j('/type-cloud?space=public')
  const n = (tc.items.find((x) => x.label === '部署运维') || {}).n || 0
  assert.equal(n, 2, '类型芯片公共视图只数公共卡（主库公共 + 宿主公共）')

  // 对照：主库自己的视图（默认）仍能看到全部 5 张主库卡
  const own = await j('/overview')
  assert.equal(own.total, 5, '主库视图不受公共过滤影响')
})
