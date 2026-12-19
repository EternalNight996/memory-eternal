// 回归：append_to 目标归一（模型给裸 slug 时不再抛「卡片不存在」）
//
// 现场：蒸馏提示词要求 append_to 填「已有卡片的 path 字段原样」，但模型常给
// 标题派生的裸 slug（safeSlug 产物：无 kind 根目录、无 .md），appendUpdate 精确匹配
// 必然落空 → 抛「卡片不存在」→ 整轮沉淀被记成异常、内容白丢。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureVault, writeCard, appendUpdate, readCard, resolveCardPath, safeSlug } from '../lib/vault.js'
import { closeAllDb, getDb } from '../lib/db.js'

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'me-appendtarget-'))
let seq = 0
/** 每个用例一个干净库：同名卡写进同一个库会被写卡逻辑加 -2/-3 后缀，串台。 */
const freshRoot = () => path.join(tmpRoot, 'vault-' + (++seq))
after(async () => {
  closeAllDb()
  await fs.rm(tmpRoot, { recursive: true, force: true })
})

const TITLE = '本机 GitHub Release 下载可行线路（2026-12-17 实测）'
const BODY = '本机下载 GitHub Release 的可行线路：直连超时，走镜像可用。'.repeat(8)

async function seed(root, title = TITLE) {
  await ensureVault(root)
  const w = await writeCard(root, { kind: 'content', title, body: BODY, source: 'test', status: 'approved' }, { dedup: false })
  assert.equal(w.ok, true)
  return w
}

test('裸 slug 能归一成真实 path（本次修复点）', async () => {
  const root = freshRoot()
  const w = await seed(root)
  const bare = safeSlug(TITLE)
  assert.equal(bare, '本机-github-release-下载可行线路2026-12-17-实测')
  assert.equal(resolveCardPath(root, bare), w.path)
})

test('真实 path 原样返回，补 .md 也能命中', async () => {
  const root = freshRoot()
  const w = await seed(root)
  assert.equal(resolveCardPath(root, w.path), w.path)
  assert.equal(resolveCardPath(root, w.path.replace(/\.md$/, '')), w.path)
})

test('不存在的目标返回 null（不瞎猜）', async () => {
  const root = freshRoot()
  await seed(root)
  assert.equal(resolveCardPath(root, '完全-不存在的卡片xyz'), null)
})

test('同名歧义时放弃匹配（不写错卡）', async () => {
  const root = freshRoot()
  await seed(root)
  await writeCard(root, { kind: 'knowledge', title: '同名卡片', body: '知识正文'.repeat(20), source: 'test', status: 'approved' }, { dedup: false })
  await writeCard(root, { kind: 'tool', title: '同名卡片', body: '工具正文'.repeat(20), source: 'test', status: 'approved' }, { dedup: false })
  assert.equal(resolveCardPath(root, '同名卡片'), null)
  await assert.rejects(() => appendUpdate(root, '同名卡片', '一段足够长的追加内容用于测试。'), /卡片不存在/)
})

test('appendUpdate 用裸 slug 成功，且只加更新记录、不覆盖正文', async () => {
  const root = freshRoot()
  const w = await seed(root)
  const before = await readCard(root, w.path)
  const r = await appendUpdate(root, safeSlug(TITLE), '追加记录：验证不覆盖原正文。')
  assert.equal(r.ok, true)
  assert.equal(r.path, w.path)
  const after = await readCard(root, w.path)
  // 追加只往「更新记录」里加，原正文必须原样还在（readCard 的 text 含更新记录段，故用包含断言）
  assert.ok(String(after.text || after.body).includes(BODY))
  assert.ok(String(after.text || after.body).includes('追加记录：验证不覆盖原正文。'))
  const db = getDb(root)
  const row = db.prepare('SELECT id FROM cards WHERE path = ?').get(w.path)
  const n = db.prepare('SELECT COUNT(*) AS n FROM card_updates WHERE card_id = ?').get(row.id).n
  assert.equal(n, 1)
})

test('真实 path 追加仍然正常（不回归）', async () => {
  const root = freshRoot()
  const w = await seed(root)
  const r = await appendUpdate(root, w.path, '真实 path 追加测试内容。')
  assert.equal(r.ok, true)
  assert.equal(r.path, w.path)
})

test('大小写/空格差异也能归一', async () => {
  const root = freshRoot()
  const w = await seed(root, 'Alpha Beta Gamma')
  assert.equal(resolveCardPath(root, 'alpha  beta gamma'), w.path)
})
