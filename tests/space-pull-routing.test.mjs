// 拉取路由（P1 后半）：从云端拉回来的卡必须回到**它原来的空间**，而不是当前库。
//
// 为什么单开一个文件：这是「空间隔离记忆卡片」的最后一段。
// 前半（卡片带 space 字段、导入/导出/推送都不丢）已经落地；但如果拉回来的卡一律写进
// 当前打开的库，别人空间的卡就会混进「我自己的记忆」—— 召回里根本分不清来源，
// 而且面板上看着一切正常（这是最难查的那类串数据）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { applyEvent } from '../lib/sync.js'
import { getDb, closeAllDb } from '../lib/db.js'
import { spaceDirOf, ensureSpaceDir, resolveSpaceRootForPull, INCOMING_SPACE, PRIMARY_SPACE } from '../lib/agent-registry.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-pull-')); dirs.push(d); return d }
after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } }
})

const evOf = (uid, space, title) => ({
  uid, op: 'create',
  patch: {
    path: '01-Knowledge/' + uid + '.md', kind: 'knowledge', title, body: '内容 ' + uid,
    tags: [], summary: '', source: '', status: 'approved', space, visibility: 'private',
  },
  field_hlc: {}, device: 'dev-1',
})

/** 与 index.js 拉取循环里的 applyRouted 等价 */
const applyRouted = (root, item) => {
  const sp = String((item && item.patch && item.patch.space) || '')
  const hit = resolveSpaceRootForPull(root, sp, process.env)
  return { hit, r: applyEvent(hit.root, item) }
}

test('拉取路由：本机已存在的空间 → 落回该空间，不落当前库', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)
  await ensureVault(ensureSpaceDir('chatbot').dir || spaceDirOf('chatbot'))

  const { hit } = applyRouted(cur, evOf('u1', 'chatbot', '别人空间的卡'))
  assert.equal(hit.space, 'chatbot')
  assert.equal(hit.fallback, false)

  const inSpace = getDb(spaceDirOf('chatbot')).prepare('SELECT title, space FROM cards WHERE uid = ?').get('u1')
  assert.ok(inSpace, '必须落进 chatbot 空间')
  assert.equal(inSpace.space, 'chatbot')
  assert.equal(getDb(cur).prepare('SELECT 1 AS x FROM cards WHERE uid = ?').get('u1'), undefined, '当前库不该有它')
})

test('拉取路由：本机没有这个空间 → 落 incoming，**绝不**混进当前库', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)

  const { hit } = applyRouted(cur, evOf('u2', 'ghost-host', '没登记过的空间'))
  assert.equal(hit.space, INCOMING_SPACE)
  assert.equal(hit.fallback, true, '必须标记 fallback，日志/诊断才看得出来')

  const row = getDb(hit.root).prepare('SELECT title, space FROM cards WHERE uid = ?').get('u2')
  assert.ok(row, '落进 incoming 空间')
  // 卡行里保留**原始空间名**（provenance）：物理位置是 incoming，但它记得自己本来属于谁，
  // 以后那个宿主在本机登记了，还能按这张表搬回去。物理位置与来源分开记，是刻意的。
  assert.equal(row.space, 'ghost-host', '来源要保留，别被 incoming 覆盖掉')
  assert.equal(getDb(cur).prepare('SELECT 1 AS x FROM cards WHERE uid = ?').get('u2'), undefined, '当前库必须干净')
})

test('拉取路由：老事件没有 space → 行为不变（落当前库）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)

  const { hit } = applyRouted(cur, evOf('u3', '', '老数据没有空间'))
  assert.equal(hit.space, '', '没有 space 就不改路由')
  assert.equal(hit.fallback, false)
  assert.ok(getDb(cur).prepare('SELECT 1 AS x FROM cards WHERE uid = ?').get('u3'), '落当前库')
})

test('拉取路由后，两个空间的列表互不可见（隔离闭环）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)
  await ensureVault(spaceDirOf('agent-a'))

  await writeCard(cur, { kind: 'knowledge', title: '我的卡', body: '当前库内容', status: 'approved' })
  applyRouted(cur, evOf('u4', 'agent-a', 'A 空间的卡'))

  const mine = (await listCards(cur, { status: ['approved'] })).map((c) => c.title)
  const a = (await listCards(spaceDirOf('agent-a'), { status: ['approved'] })).map((c) => c.title)
  assert.deepEqual(mine, ['我的卡'], '当前库只有自己的卡')
  assert.deepEqual(a, ['A 空间的卡'], 'A 空间只有 A 的卡')
})

test('resolveSpaceRootForPull：非法/空空间名不会把路径搞坏', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)
  for (const bad of ['../etc', '/abs', 'a b', '中文空间']) {
    const hit = resolveSpaceRootForPull(cur, bad, process.env)
    assert.equal(hit.space, INCOMING_SPACE, bad + ' 应落 incoming')
    assert.ok(hit.root.startsWith(path.join(home, 'spaces')), bad + ' 不许逃出 spaces 根')
  }
})

test('主库空间的卡：space=memory-eternal 落回当前库（那是我自己的卡，不该进 incoming）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const cur = path.join(home, 'vault')
  await ensureVault(cur)
  const hit = resolveSpaceRootForPull(cur, PRIMARY_SPACE, process.env)
  assert.equal(hit.space, PRIMARY_SPACE)
  assert.equal(hit.fallback, false)
  assert.equal(hit.root, cur, '主库就是当前库，落原地')
})
