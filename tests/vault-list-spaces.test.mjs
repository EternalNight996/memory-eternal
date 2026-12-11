// 业主口径：**空间就是库**（本地、云端都是"多库"）。
// `/vaults` 必须把空间列出来，并标 `kind:'space'`，这样面板「记忆库位置」和「空间下拉」说的是同一件事。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX } from '../lib/api.js'
import { ensureVault, writeCard } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'
import { createAgent, ensureSpaceDir } from '../lib/agent-registry.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-vspace-')); dirs.push(d); return d }
after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } }
})

const callJson = (port, p) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: API_PREFIX + p, headers: { 'X-Device-Id': 'vspace-dev' } }, (res) => {
    let b = ''
    res.on('data', (d) => { b += d })
    res.on('end', () => { let j = b; try { j = JSON.parse(b) } catch { /* 原文 */ } resolve({ status: res.statusCode, body: j }) })
  }).on('error', (e) => resolve({ status: 0, body: { error: e.message } }))
})

test('本机 /vaults 把空间列成库（kind=space），且卡数来自各自的 .db', async () => {
  const home = tmp()
  const vault = path.join(home, 'vault')
  const spacesDir = path.join(home, 'spaces')
  process.env.MEMORY_SPACES_DIR = spacesDir
  process.env.DSH_HOME = home
  ensureVault(vault)

  // 建一个宿主空间 dsh（走生产同一条路径：写 .memory-eternal-dbname 标记 + 落空库）
  const ag = createAgent(vault, { name: 'dsh' })
  assert.equal(ag.ok, true)
  const made = ensureSpaceDir('dsh', process.env, vault)
  assert.equal(made.ok, true, JSON.stringify(made))
  const spaceRoot = made.dir
  await writeCard(spaceRoot, { kind: 'knowledge', title: '空间里的卡', body: '内容' }, { status: 'approved' })

  const handler = createApi({ vaultDir: () => vault, spacesVaultRootOf: () => vault })
  const srv = http.createServer(async (req, res) => { await handler(req, res) })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const v = await callJson(srv.address().port, '/vaults')
    assert.equal(v.status, 200, JSON.stringify(v.body))
    const list = v.body.vaults || []
    const spaceEntry = list.find((x) => x.name === 'dsh')
    assert.ok(spaceEntry, '空间 dsh 应该出现在库列表里：' + JSON.stringify(list.map((x) => x.name + ':' + x.kind)))
    assert.equal(spaceEntry.kind, 'space', '空间的 kind 必须是 space，不能伪装成普通库')
    assert.equal(spaceEntry.spaceOf, 'dsh', '要带 spaceOf 便于面板标注')
    // 新写的卡进隔离区（审核前置），所以卡数看 cards+pending+quarantined 之和 —— 关键是它来自**这个空间自己的 .db**
    const total = Number(spaceEntry.cards || 0) + Number(spaceEntry.pending || 0) + (Number(spaceEntry.quarantined || 0))
    assert.ok(total >= 1, '空间条目的计数应来自它自己的 .db：' + JSON.stringify(spaceEntry))

    const main = list.find((x) => x.path === path.resolve(vault))
    assert.ok(main, '主库本身也要在列表里')
    assert.equal(main.kind === 'space', false, '主库不该被标成空间')
  } finally {
    await new Promise((r) => srv.close(r))
  }
})
