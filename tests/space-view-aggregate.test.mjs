// 切空间后**统计类接口也要跟着切**。
//
// 2026-12 实测：/cards 跟着 space 变了，但 /overview /stats /graph /type-cloud 仍只读主库，
// 用户看到的就是「切了空间，顶部数字 / 类型芯片 / 图谱还是旧的」。
// 这组断言把这几条路由的按空间聚合锁住（cookie=me_view_space 的服务端视角）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX, isViewScopedRoute } from '../lib/api.js'
import { createAgent, spaceDirOf } from '../lib/agent-registry.js'
import { ensureVault, writeCard } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-space-view-')); dirs.push(d); return d }
test.after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* Windows 句柄 */ } }
})

function harness(vault) {
  const api = createApi({ vaultDir: () => vault, getSettings: () => ({}) })
  return async (route, method = 'GET', body = null, headers = {}) => {
    const out = { status: 0, body: '' }
    const res = { writeHead(s) { out.status = s }, end(b) { out.body = String(b || '') }, setHeader() {}, on() {}, once() {}, emit() {} }
    const req = {
      url: API_PREFIX + route,
      method,
      headers: { 'content-type': 'application/json', host: '127.0.0.1:19387', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body || {})) }
    await api(req, res)
    return out
  }
}

test('/type-cloud 属于空间数据面（否则类型芯片永远读主库）', () => {
  assert.equal(isViewScopedRoute('/type-cloud'), true, '/type-cloud 必须跟随空间')
})

test('切空间后统计类接口同步切换（overview / stats / graph / type-cloud 按空间聚合）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault')
  await ensureVault(vault)
  createAgent(vault, { name: 'scopehost', grants: { privateAutoApprove: true } })
  const hostRoot = spaceDirOf('scopehost')
  const call = harness(vault)
  const owner = { 'x-me-owner': '1' }

  // 主库 2 张、宿主空间 3 张，都带同一个类型标签，便于断言「求和」
  await writeCard(vault, { kind: 'knowledge', title: '主库一', body: '主库正文一。', status: 'approved', visibility: 'public', tags: ['知识类型:部署运维'] })
  await writeCard(vault, { kind: 'knowledge', title: '主库二', body: '主库正文二。', status: 'approved', visibility: 'public', tags: ['知识类型:部署运维'] })
  for (const i of [1, 2, 3]) {
    await writeCard(hostRoot, { kind: 'knowledge', title: '宿主' + i, body: '宿主正文' + i + '。', status: 'approved', visibility: 'public', tags: ['知识类型:部署运维'] })
  }

  const j = async (route, headers = owner) => {
    const r = await call(route, 'GET', null, headers)
    assert.equal(r.status, 200, route + ' -> ' + r.status + ' ' + r.body.slice(0, 200))
    return JSON.parse(r.body)
  }
  const asHost = { ...owner, cookie: 'me_view_space=scopehost' }
  const asPublic = { ...owner, cookie: 'me_view_space=public' }

  // overview / stats：默认 = 主库；宿主空间 = 3；公共联邦 = 2 + 3
  assert.equal((await j('/overview')).total, 2, '默认视图 = 主库')
  assert.equal((await j('/stats')).total, 2, 'stats 默认 = 主库')
  assert.equal((await j('/overview', asHost)).total, 3, 'cookie=宿主空间 → overview 必须切')
  assert.equal((await j('/stats', asHost)).total, 3, 'cookie=宿主空间 → stats 必须切')
  assert.equal((await j('/overview', asPublic)).total, 5, '公共联邦 = 主库 + 各宿主公共卡')
  assert.equal((await j('/stats', asPublic)).total, 5)

  // graph：节点数跟着空间走
  assert.equal((await j('/graph')).nodes.length, 2, '图谱默认 = 主库 2 个节点')
  assert.equal((await j('/graph', asHost)).nodes.length, 3, '图谱要跟着空间切')
  assert.equal((await j('/graph', asPublic)).nodes.length, 5, '公共联邦图谱 = 5 个节点')

  // type-cloud：同一个标签在公共联邦里必须是两边之和
  const nOf = (r) => (r.items.find((x) => x.label === '部署运维') || {}).n || 0
  assert.equal(nOf(await j('/type-cloud')), 2, 'type-cloud 默认 = 主库 2 张')
  assert.equal(nOf(await j('/type-cloud', asHost)), 3, 'type-cloud 要跟着空间切')
  assert.equal(nOf(await j('/type-cloud', asPublic)), 5, 'type-cloud 公共联邦 = 2 + 3')
})
