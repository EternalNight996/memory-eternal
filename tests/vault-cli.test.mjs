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
import { probeDbFile, closeDb } from '../lib/db.js'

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

test('vault ls：列出本机所有 memory-vault*（含卡片数与路径）', () => {
  const h = makeHome()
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
