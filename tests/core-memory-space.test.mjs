// 核心记忆的「私有 / 共用」区分（2026-12-14 业主口径）。
//
// 契约：
//   · 私有 = 本宿主自己空间里的已批准 core 卡（读全部，不要求 visibility=public）；
//   · 共用 = 主库 / 其它宿主空间里 **visibility=public** 的已批准 core 卡，注入时带 [共用·<空间>] 标记；
//   · 别人的私有 core 卡绝不出现（否则等于把宿主私有约束塞进所有 agent 的 systemPrompt）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { coreMemoryPrompt, normalizeCoreTargets, CORE_HEADER } from '../lib/core-memory.js'
import { writeCard, setCardStatus } from '../lib/vault.js'
import { setAuditConfig, closeAllDb } from '../lib/db.js'

const roots = []
const makeRoot = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'me-core-space-')); roots.push(d); return d }
test.after(() => {
  try { closeAllDb() } catch { /* 忽略 */ }
  for (const d of roots) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* Windows 句柄 */ }
  }
})

async function seedCore(root, title, body, visibility = 'public') {
  setAuditConfig(root, { auditMode: 'all', auditExemptAgents: [], auditExemptKinds: [] })
  const r = await writeCard(root, { kind: 'core', title, body, status: 'approved', visibility, submittedBy: 'test' })
  assert.equal(r.ok, true, '写核心卡失败：' + JSON.stringify(r))
  assert.equal(r.status, 'pending', 'core 默认必须待审')
  await setCardStatus(root, r.path, 'approved')
  return r.path
}

test('normalizeCoreTargets：字符串=私有单库；数组按 root+visibility 去重', () => {
  const one = normalizeCoreTargets('/tmp/a')
  assert.deepEqual(one.map((t) => [t.root, t.visibility]), [['/tmp/a', '']])
  const many = normalizeCoreTargets([
    { space: 'dsh', root: '/tmp/a' },
    { space: 'dsh', root: '/tmp/a' },
    { space: 'memory-eternal', root: '/tmp/b', visibility: 'public' },
    { space: 'chatbot', root: '/tmp/c', visibility: 'public' },
    { space: 'x', root: '' },
  ])
  assert.equal(many.length, 3)
  assert.equal(many[1].shared, true, '公共目标应标成 shared')
  assert.equal(many[0].shared, false)
})

test('私有 + 共用：两边都注入，共用带来源标记', async () => {
  const own = makeRoot()
  const shared = makeRoot()
  await seedCore(own, '私有：内部思考用中文', '本宿主私有约束。', 'private')
  await seedCore(shared, '共用：回答简洁', '全宿主共享约束。', 'public')
  const out = await coreMemoryPrompt([
    { space: 'dsh', root: own, visibility: '' },
    { space: 'memory-eternal', root: shared, visibility: 'public' },
  ])
  assert.equal(out.ok, true)
  assert.equal(out.count, 2)
  assert.ok(out.text.startsWith(CORE_HEADER))
  assert.match(out.text, /内部思考用中文/, '私有核心必须注入')
  assert.match(out.text, /\[共用·memory-eternal\] 共用：回答简洁/, '共用核心要带来源标记')
  assert.deepEqual(out.spaces.slice().sort(), ['dsh', 'memory-eternal'])
})

test('别人的私有 core 卡不会被注入（只读 public）', async () => {
  const own = makeRoot()
  const other = makeRoot()
  await seedCore(own, '我的私有', '只有我能看到。', 'private')
  await seedCore(other, '别人的私有', '不该被别人读到。', 'private')
  await seedCore(other, '别人的公共', '可以被共用。', 'public')
  const out = await coreMemoryPrompt([
    { space: 'dsh', root: own, visibility: '' },
    { space: 'chatbot', root: other, visibility: 'public' },
  ])
  assert.match(out.text, /我的私有/)
  assert.match(out.text, /别人的公共/)
  assert.doesNotMatch(out.text, /别人的私有/, '别人的私有核心绝不能进我的 prompt')
})

test('预算优先给私有：共用卡不会挤掉自己空间的核心', async () => {
  const own = makeRoot()
  const shared = makeRoot()
  for (let i = 1; i <= 3; i++) await seedCore(own, '私有' + i, '自己空间第' + i + '条。', 'private')
  for (let i = 1; i <= 3; i++) await seedCore(shared, '共用' + i, '公共第' + i + '条。', 'public')
  const out = await coreMemoryPrompt([
    { space: 'dsh', root: own, visibility: '' },
    { space: 'memory-eternal', root: shared, visibility: 'public' },
  ], { limit: 2, maxChars: 400 })
  assert.equal(out.count, 2)
  assert.match(out.text, /私有/, '前两条必须来自私有空间')
  assert.doesNotMatch(out.text, /共用/, '预算用完后不能再塞共用卡')
})

test('core 缺省可见性 = private（要共用必须显式 public）', async () => {
  const root = makeRoot()
  setAuditConfig(root, { auditMode: 'none', auditExemptAgents: [], auditExemptKinds: [] })
  const r = await writeCard(root, { kind: 'core', title: '默认私有核心', body: '没写 visibility。', status: 'approved', submittedBy: 'test' })
  assert.equal(r.ok, true, JSON.stringify(r))
  const { listCards } = await import('../lib/vault.js')
  const priv = await listCards(root, { kind: 'core', visibility: 'private' })
  assert.ok(priv.some((c) => c.title === '默认私有核心'), 'core 缺省必须落 private')
  const pub = await listCards(root, { kind: 'core', visibility: 'public' })
  assert.equal(pub.some((c) => c.title === '默认私有核心'), false, '缺省 core 不能出现在公共视图里')
  // 显式 public 才进共用
  const r2 = await writeCard(root, { kind: 'core', title: '显式共用核心', body: '写了 visibility:public。', status: 'approved', visibility: 'public', submittedBy: 'test' })
  assert.equal(r2.ok, true, JSON.stringify(r2))
  const pub2 = await listCards(root, { kind: 'core', visibility: 'public' })
  assert.ok(pub2.some((c) => c.title === '显式共用核心'), '显式 public 的 core 才进共用视图')
})

test('读不到的空间不影响其它空间（坏库/无权限不炸）', async () => {
  const own = makeRoot()
  await seedCore(own, '仍然可用', '坏目标不影响这里。', 'private')
  const out = await coreMemoryPrompt([
    { space: 'ghost', root: path.join(own, 'no-such-dir', 'ghost'), visibility: 'public' },
    { space: 'dsh', root: own, visibility: '' },
  ])
  assert.equal(out.ok, true)
  assert.match(out.text, /仍然可用/)
})
