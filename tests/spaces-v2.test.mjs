// 空间 v2（联邦公共库）：可见性、联邦视图、共识声明、zip 备份还原
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createApi, API_PREFIX } from '../lib/api.js'
import { createAgent, spaceDirOf, ensureHostSpace, listAgents } from '../lib/agent-registry.js'
import { ensureVault, writeCard, listCards, countCards, search } from '../lib/vault.js'
import { getDb, dbFileIn, closeAllDb } from '../lib/db.js'
import { listSpaces, consensusMarkdown } from '../lib/spaces-doc.js'
import { exportSpaceZip, importSpaceZip } from '../lib/space-archive.js'
import { readZip } from '../lib/zip.js'

const dirs = []
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'me-v2-')); dirs.push(d); return d }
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

test('可见性：project 永远 private，其余默认 public，显式 private 生效', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault'); await ensureVault(root)
  await writeCard(root, { kind: 'knowledge', title: '公共知识', body: '默认可见性的知识卡。', visibility: 'public', status: 'approved' })
  await writeCard(root, { kind: 'project', title: '项目卡', body: '项目内容永远私有。', status: 'approved' })
  await writeCard(root, { kind: 'knowledge', title: '私有知识', body: '显式标记为私有的知识卡。', status: 'approved', visibility: 'private' })
  const pub = await listCards(root, { status: ['approved'], visibility: 'public' })
  const priv = await listCards(root, { status: ['approved'], visibility: 'private' })
  assert.deepEqual(pub.map((c) => c.title).sort(), ['公共知识'])
  assert.deepEqual(priv.map((c) => c.title).sort((a, b) => a.localeCompare(b, 'zh')), ['私有知识', '项目卡'].sort((a, b) => a.localeCompare(b, 'zh')))
  // 检索也必须能按可见性收口
  assert.equal((await search(root, '项目内容', { visibility: 'public' })).length, 0)
  assert.ok((await search(root, '项目内容', { visibility: 'private' })).length >= 1)
})

test('联邦视图：space=public 只给「公共且已批准」，私有与待审都不出现', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault'); await ensureVault(vault)
  createAgent(vault, { name: 'chatbot', grants: { privateAutoApprove: true } })
  const call = harness(vault)
  const key = createAgent(vault, { name: 'dsh', grants: { privateAutoApprove: true } }).key
  // dsh 空间：一公共已批准、一私有已批准、一公共待审
  await writeCard(spaceDirOf('dsh'), { kind: 'knowledge', title: 'D公共已批', body: '联邦视图应看到这张。', visibility: 'public', status: 'approved' })
  await writeCard(spaceDirOf('dsh'), { kind: 'knowledge', title: 'D私有已批', body: '联邦视图不该看到这张。', status: 'approved', visibility: 'private' })
  await writeCard(spaceDirOf('dsh'), { kind: 'knowledge', title: 'D公共待审', body: '待审的公共卡也不该联邦可见。', visibility: 'public', status: 'pending' })
  // 主库：一张公共已批准
  await writeCard(vault, { kind: 'knowledge', title: '主库公共', body: '主库的公共卡也应出现在联邦视图。', visibility: 'public', status: 'approved' })
  const pubView = await call('/cards?space=public&status=approved&limit=50', 'GET', null, { 'x-me-owner': '1' })
  assert.equal(pubView.status, 200, pubView.body)
  const titles = (JSON.parse(pubView.body).cards || []).map((c) => c.title)
  assert.ok(titles.includes('D公共已批'), '别的宿主的公共卡要出现')
  assert.ok(titles.includes('主库公共'))
  assert.ok(!titles.includes('D私有已批'), '私有卡绝不能出现在公共视图')
  assert.ok(!titles.includes('D公共待审'), '待审卡不能联邦可见')
  // 联邦视图只读
  // 联邦视图只读：写请求带 ?space=public 时，dispatch 必须用 SPACE_READ_ONLY 拦下
  const writeInFed = await call('/write?space=public', 'POST', { title: 'x', body: '联邦视图不能写' }, { 'x-me-owner': '1' })
  assert.equal(writeInFed.status, 403)
  assert.equal(JSON.parse(writeInFed.body).code, 'SPACE_READ_ONLY')
  void key
})

test('/spaces 与共识声明：列出主库 + 宿主，含 public/private 计数与存储标准', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault'); await ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  await writeCard(vault, { kind: 'knowledge', title: '主库公共', body: '主库公共卡计数用。', visibility: 'public', status: 'approved' })
  const call = harness(vault)
  const r = await call('/spaces', 'GET', null, { 'x-me-owner': '1' })
  assert.equal(r.status, 200)
  const body = JSON.parse(r.body)
  assert.equal(body.primary, 'memory-eternal')
  assert.ok(body.spaces.some((s) => s.name === 'memory-eternal' && s.system === true))
  assert.ok(body.spaces.some((s) => s.name === 'chatbot'))
  const primary = body.spaces.find((s) => s.name === 'memory-eternal')
  assert.ok(primary.public >= 1)
  const md = await call('/spaces/consensus', 'GET', null, { 'x-me-owner': '1' })
  assert.equal(md.status, 200)
  assert.match(md.body, /存储标准/)
  assert.match(md.body, /只能写自己的空间/)
  // 直接调库函数也应一致
  const spaces = listSpaces(vault)
  assert.ok(spaces.length >= 2)
  assert.match(consensusMarkdown(spaces), /memory-eternal/)
})

test('类型统一：knowledge 显示为记忆、新增 idea（创意）且默认公共、落在 11-Ideas', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const root = path.join(home, 'vault'); await ensureVault(root)
  const { KIND_ROOTS } = await import('../lib/vault.js')
  assert.equal(KIND_ROOTS.idea, '11-Ideas')
  const idea = await writeCard(root, { kind: 'idea', title: '创业点子：本地记忆交易所', body: '把宿主验证过的经验打包成可复用的经验包。', status: 'approved' })
  assert.match(idea.path, /^11-Ideas\//)
  assert.equal(idea.store, 'cards')
  assert.equal((await listCards(root, { status: ['approved'], visibility: 'public' })).filter((c) => c.kind === 'idea').length, 1)
  // 无 LLM 的启发式分类：点子/创意类文本应识别为 idea
  const { guessRawKind } = await import('../lib/capture.js')
  assert.equal(guessRawKind({ title: '一个创业点子', body: '我觉得可以做一个帮人整理灵感的工具，这个想法挺有意思。' }), 'idea')
  // 技能/核心仍是默认待审（配置豁免才生效），不影响本次类型扩展
  assert.ok(['knowledge', 'idea'].includes(guessRawKind({ title: '普通讨论', body: '今天聊了聊实现细节。' })))
})

test('系统宿主空间：ensureHostSpace 登记 dsh 并建出 dsh.db（进程内沉淀用）', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault'); await ensureVault(vault)
  const out = ensureHostSpace(vault, 'dsh')
  assert.equal(out.ok, true)
  assert.equal(path.basename(out.root), 'dsh')
  assert.ok(existsSync(path.join(out.root, 'dsh.db')), 'dsh 空间应建出自己的库')
  const names = listAgents(vault).map((a) => a.name)
  assert.ok(names.includes('dsh'), '注册表里要能看到 dsh（共识清单才列得出来）')
  // 幂等：再调一次不重复登记
  ensureHostSpace(vault, 'dsh')
  assert.equal(listAgents(vault).filter((a) => a.name === 'dsh').length, 1)
})

test('zip 备份还原：导出整空间 → 破坏 → 还原回来', async () => {
  const home = tmp(); process.env.MEMORY_SPACES_DIR = path.join(home, 'spaces')
  const vault = path.join(home, 'vault'); await ensureVault(vault)
  createAgent(vault, { name: 'chatbot' })
  const root = spaceDirOf('chatbot')
  await writeCard(root, { kind: 'knowledge', title: '要备份的卡', body: '导出后删掉，再从 zip 还原回来。', visibility: 'public', status: 'approved' })
  const out = await exportSpaceZip(vault, 'chatbot')
  assert.equal(out.ok, true, out.error)
  assert.ok(out.buf.length > 1000)
  const entries = readZip(out.buf)
  assert.ok(entries.some((e) => e.name === 'manifest.json'), '必须有 manifest')
  assert.ok(entries.some((e) => e.name.endsWith('.db')), '必须含库文件')
  const manifest = JSON.parse(entries.find((e) => e.name === 'manifest.json').data.toString('utf8'))
  assert.equal(manifest.space, 'chatbot')
  // 破坏：把库删掉
  const dbPath = path.join(root, dbFileIn(root))
  closeAllDb()
  rmSync(dbPath, { force: true })
  assert.equal(existsSync(dbPath), false)
  // 还原
  const imp = await importSpaceZip(vault, out.buf)
  assert.equal(imp.ok, true, imp.error)
  assert.ok(imp.cards >= 1, '还原后应读得到卡')
  const db = getDb(root)
  const row = db.prepare('SELECT title FROM cards WHERE title = ?').get('要备份的卡')
  assert.ok(row, '卡片必须还原回来')
})
