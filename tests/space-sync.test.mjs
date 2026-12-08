// 空间来源（P1）：卡片的 space/visibility 能不能穿过「导出 → 导入 → 云端 payload」这条链。
//
// 为什么单开一个文件：这条链每一段都出过同类事故（tags 丢、source 丢，都是「导出的字段在顶层、
// 导入只读 frontmatter」），所以这次的断言必须覆盖**每一段**，而不是只测最后一段。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { importChunk } from '../lib/import-batch.js'
import { spaceOfRoot, spaceDirOf, ensureSpaceDir, PRIMARY_SPACE } from '../lib/agent-registry.js'
import { getDb, closeAllDb } from '../lib/db.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-space-')); dirs.push(d); return d }
after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } }
})

test('spaceOfRoot：memory-spaces/<name>/ 下就是该空间，其余算主库', () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  assert.equal(spaceOfRoot(spaceDirOf('chatbot')), 'chatbot')
  assert.equal(spaceOfRoot(path.join(home, 'vault')), PRIMARY_SPACE)
  assert.equal(spaceOfRoot(''), PRIMARY_SPACE)
  assert.equal(spaceOfRoot(path.join(home, 'spaces', '..', 'x')), PRIMARY_SPACE, '越界路径一律回落主库')
})

test('writeCard：不传 space 时按库位置自动归属，并把它写进卡行', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = ensureSpaceDir('chatbot').dir || spaceDirOf('chatbot')
  await ensureVault(root)

  const r = await writeCard(root, { kind: 'knowledge', title: '空间卡', body: '写在 chatbot 空间里的卡。', status: 'approved' })
  assert.equal(r.ok, true)
  assert.equal(r.space, 'chatbot', '写入返回值要带上空间')
  const row = getDb(root).prepare('SELECT space FROM cards WHERE path = ?').get(r.path)
  assert.equal(row.space, 'chatbot', '卡行必须落到 space 列')
})

test('writeCard：显式传 space 优先于路径推导（导入/迁移用）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)
  const r = await writeCard(root, { kind: 'knowledge', title: '带着空间来', body: '从别的设备拉回来的卡。', status: 'approved', space: 'dsh' })
  assert.equal(r.space, 'dsh')
  assert.equal(getDb(root).prepare('SELECT space FROM cards WHERE path = ?').get(r.path).space, 'dsh')
})

test('importChunk：顶层 space/visibility 要能落库（别再走 tags/source 的老坑）', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)

  const r = await importChunk(root, [{
    title: '导入的空间卡',
    kind: 'knowledge',
    body: '这条应当记住自己来自 dsh 空间且是私有的。',
    // 导出/云同步的真实形状是「整卡 markdown」：importChunk 从 text 里拆 frontmatter+正文。
    // 只给 body 不给 text 会被判成空正文（这正是导入链路上真实存在的坑）。
    text: '---\ntitle: 导入的空间卡\nkind: knowledge\n---\n\n这条应当记住自己来自 dsh 空间且是私有的。',
    status: 'approved',
    space: 'dsh',
    visibility: 'private',
  }])
  assert.equal(r.imported, 1, JSON.stringify(r))
  const row = getDb(root).prepare('SELECT space, visibility FROM cards WHERE title = ?').get('导入的空间卡')
  assert.equal(row.space, 'dsh', '空间来源必须落库')
  assert.equal(row.visibility, 'private', '可见性必须落库')
})

test('导入没带空间时：按写入库推导，不留空', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault')
  await ensureVault(root)
  await importChunk(root, [{
    title: '无空间字段', kind: 'knowledge', body: '老备份没有 space 字段。',
    text: '---\ntitle: 无空间字段\nkind: knowledge\n---\n\n老备份没有 space 字段。',
    status: 'approved',
  }])
  const row = getDb(root).prepare('SELECT space FROM cards WHERE title = ?').get('无空间字段')
  assert.equal(row.space, PRIMARY_SPACE, '缺省按主库归属，不能是空串')
})

test('空间隔离照旧：写进 A 空间的卡不会出现在 B 空间的列表里', async () => {
  const home = tmp()
  process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const a = spaceDirOf('agent-a'); const b = spaceDirOf('agent-b')
  await ensureVault(a); await ensureVault(b)
  await writeCard(a, { kind: 'knowledge', title: 'A 的卡', body: 'A 空间内容', status: 'approved' })
  await writeCard(b, { kind: 'knowledge', title: 'B 的卡', body: 'B 空间内容', status: 'approved' })
  const ta = (await listCards(a, { status: ['approved'] })).map((c) => c.title)
  const tb = (await listCards(b, { status: ['approved'] })).map((c) => c.title)
  assert.deepEqual(ta, ['A 的卡'])
  assert.deepEqual(tb, ['B 的卡'])
})
