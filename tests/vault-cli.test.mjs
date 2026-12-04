// 本机多库的建库原语：`dsh-memory vault new <name>` / `vault ls`。
//
// 为什么要守：本地模式故意不开放 POST /vaults/create（API 不替用户造目录），
// 但手工建库要两步（建目录 + 初始化 schema），而**空目录在面板里切换会被正确拒绝**
// （缺 memory-eternal.db）。这条命令把两步做对，并守住库名/路径边界。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { probeDbFile, closeDb, getDb } from '../lib/db.js'
import { ensureVault, writeCard, setCardStatus } from '../lib/vault.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BIN = path.join(root, 'bin', 'dsh-memory.mjs')

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-vault-cli-'))
  const cleanup = () => { try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } catch { /* 忽略 */ } }
  return { home, cleanup }
}
const run = (args, home) => spawnSync(process.execPath, [BIN, ...args], {
  encoding: 'utf8',
  env: { ...process.env, DSH_HOME: home, MEMORY_VAULT_DIR: '' },
})

test('vault new：建目录 + 初始化 schema（面板能立刻列出并热切）', () => {
  const h = makeHome()
  try {
    const r = run(['vault', 'new', 'work'], h.home)
    assert.equal(r.status, 0, r.stderr || r.stdout)
    const dir = path.join(h.home, 'memory-vault-work')
    const dbFile = path.join(dir, 'memory-eternal.db')
    assert.ok(fs.existsSync(dbFile), '必须真的生成 memory-eternal.db（不是空目录）')
    const probe = probeDbFile(dbFile)
    assert.equal(probe.ok, true, '新建的库要能通过 quick_check：' + probe.error)
    assert.equal(probe.cards, 0, '新库卡片数必须是 0')
    assert.match(r.stdout, /已新建库/, '输出要说明是新建')

    // 幂等：再跑一次不报错、不重建
    const again = run(['vault', 'new', 'work'], h.home)
    assert.equal(again.status, 0, again.stderr)
    assert.match(again.stdout, /库已存在/)
    closeDb(dir)
  } finally { h.cleanup() }
})

test('vault new：非法库名一律拒绝（保留名 / 路径穿越 / 大写以外的怪字符）', () => {
  const h = makeHome()
  try {
    for (const bad of ['con', 'prn', 'nul', 'com1', '../evil', 'a/b', '有中文', '-leading', 'x'.repeat(40)]) {
      const r = run(['vault', 'new', bad], h.home)
      assert.equal(r.status, 1, '应当拒绝：' + bad)
    }
    // 一个目录都不该被创建（尤其 ../evil 不能逃出 DSH_HOME）
    assert.deepEqual(fs.readdirSync(h.home), [])
  } finally { h.cleanup() }
})

test('vault ls：列出本机所有 memory-vault*（含卡片数与路径）', () => {  const h = makeHome()
  try {
    fs.mkdirSync(path.join(h.home, 'memory-vault'), { recursive: true })
    const a = run(['vault', 'new', 'work'], h.home)
    assert.equal(a.status, 0, a.stderr)
    const r = run(['vault', 'ls', '--json'], h.home)
    assert.equal(r.status, 0, r.stderr)
    const j = JSON.parse(r.stdout)
    assert.equal(j.ok, true)
    const names = j.vaults.map((v) => v.name)
    assert.ok(names.includes('memory-vault-work'), '新建的库要列出来：' + names.join(','))
    assert.ok(names.includes('memory-vault'), '空目录也要列出来（标 -1 张），方便用户看到它还没初始化')
    const work = j.vaults.find((v) => v.name === 'memory-vault-work')
    assert.equal(work.cards, 0)
    assert.ok(work.sizeMB > 0)
    closeDb(work.path)
  } finally { h.cleanup() }
})

// ── 按项目拆库（多库 + 按目录自动路由的前提）───────────────────────────────
// 关键点：只建空库再切过去，agent 在项目目录里召回不到任何历史 —— 所以拆库必须
// 把「该项目的历史卡」一起搬过去。这里守住：前缀筛选、--move 软删（可恢复）、重复跳过、演练不改数据。
async function makeSourceVault(home, paths) {
  const root = path.join(home, 'memory-vault')
  await ensureVault(root)
  const db = getDb(root)
  for (let i = 0; i < paths.length; i++) {
    const r = await writeCard(root, { kind: 'knowledge', title: '卡 ' + i, tags: [], body: ('拆库用例正文 ' + i + '。').repeat(6), status: 'pending', submittedBy: 'test' }, { dedup: false })
    await setCardStatus(root, r.path, 'approved')
    db.prepare('UPDATE cards SET path = ? WHERE path = ?').run(paths[i], r.path)
  }
  closeDb(root)
  return root
}

test('vault split：按路径前缀把历史卡搬进新库，--move 软删源库（可恢复）', async () => {
  const h = makeHome()
  const srcRoot = await makeSourceVault(h.home, ['02-Projects/a.md', '02-Projects/b.md', '03-Knowledge/c.md'])
  try {
    const target = path.join(h.home, 'memory-vault-mengbot')
    const r = run(['vault', 'split', 'mengbot', '--from', srcRoot, '--prefix', '02-Projects', '--yes', '--move', '--json'], h.home)
    assert.equal(r.status, 0, r.stderr || r.stdout)
    const j = JSON.parse(r.stdout)
    assert.equal(j.matched, 2)
    assert.equal(j.copied, 2)
    assert.equal(j.moved, 2, '--move 应当把这 2 张从源库移到回收站')

    // 目标库：只含 2 张项目卡
    const dst = getDb(target)
    const dstPaths = dst.prepare('SELECT path FROM cards ORDER BY path').all().map((x) => x.path)
    assert.deepEqual(dstPaths, ['02-Projects/a.md', '02-Projects/b.md'])

    // 源库：项目卡不在了（进回收站），知识卡还在
    const src = getDb(srcRoot)
    assert.deepEqual(src.prepare('SELECT path FROM cards').all().map((x) => x.path), ['03-Knowledge/c.md'])
    const recycled = src.prepare("SELECT path FROM quarantine WHERE status='deleted' ORDER BY path").all().map((x) => x.path)
    assert.deepEqual(recycled, ['02-Projects/a.md', '02-Projects/b.md'], '必须是软删进回收站（30 天可恢复），不是永久删除')
    closeDb(target)
    closeDb(srcRoot)
  } finally { h.cleanup() }
})

test('vault split：演练（不带 --yes）只报数，不动任何数据；重复内容跳过', async () => {
  const h = makeHome()
  const srcRoot = await makeSourceVault(h.home, ['02-Projects/a.md', '03-Knowledge/c.md'])
  try {
    const target = path.join(h.home, 'memory-vault-mengbot')
    const dry = run(['vault', 'split', 'mengbot', '--from', srcRoot, '--prefix', '02-Projects', '--json'], h.home)
    assert.equal(dry.status, 0, dry.stderr)
    const dj = JSON.parse(dry.stdout)
    assert.equal(dj.dryRun, true)
    assert.equal(dj.matched, 1)
    assert.equal(dj.copied, 0, '演练不许写入')
    assert.equal(dj.wouldCopy, 1, '演练要报「会搬几张」，否则用户没法判断影响面')
    assert.equal(fs.existsSync(path.join(target, 'memory-eternal.db')), false, '演练连目标库都不该建')

    // 真跑一次，再跑一次：第二次应全部跳过（content_hash 判重）
    const first = run(['vault', 'split', 'mengbot', '--from', srcRoot, '--prefix', '02-Projects', '--yes', '--json'], h.home)
    assert.equal(first.status, 0, first.stderr)
    assert.equal(JSON.parse(first.stdout).copied, 1)
    const again = run(['vault', 'split', 'mengbot', '--from', srcRoot, '--prefix', '02-Projects', '--yes', '--json'], h.home)
    assert.equal(again.status, 0, again.stderr)
    const aj = JSON.parse(again.stdout)
    assert.equal(aj.copied, 0)
    assert.equal(aj.skipped, 1)

    const src = getDb(srcRoot)
    assert.equal(src.prepare('SELECT count(*) n FROM cards').get().n, 2, '没加 --move：源库一张都不能少')
    closeDb(srcRoot)
    closeDb(target)
  } finally { h.cleanup() }
})
