// 空间发现：`readTargetsOf(..., 'all')` 必须能看到**磁盘上**的空间目录。
//
// 现场（云端）：空间登记走 tenant_spaces + 目录，agents 表里没有记录，
// 于是聚合读只看 agents 表 → 认为"没有别的空间" → `/search?space=all` 恒 0 命中，
// 而卡片明明就在 `memory-spaces/<空间>/<空间>.db` 里。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { readTargetsOf } from '../lib/api.js'
import { listSpaceDirs } from '../lib/agent-registry.js'

const homes = []
after(() => { for (const h of homes) { try { fs.rmSync(h, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

const mkSpace = (vault, name, { withDb = true } = {}) => {
  const dir = path.join(vault, 'memory-spaces', name)
  fs.mkdirSync(dir, { recursive: true })
  if (withDb) {
    const db = new DatabaseSync(path.join(dir, name + '.db'))
    db.exec('CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT)')
    db.prepare('INSERT INTO cards(title) VALUES (?)').run('卡-' + name)
    db.close()
  }
  return dir
}

test('磁盘上的空间会被聚合进 readTargets（不依赖 agents 表）', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-disc-'))
  homes.push(home)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  mkSpace(vault, 'alpha')
  mkSpace(vault, 'beta')
  mkSpace(vault, 'empty-shell', { withDb: false })   // 空壳目录不算空间

  assert.deepEqual(listSpaceDirs(vault), ['alpha', 'beta'], '只列有库文件的目录')

  const all = readTargetsOf({ kind: 'owner' }, 'all', { publicRoot: vault, spacesVaultRoot: vault })
  assert.deepEqual(all.map((t) => t.space).sort(), ['alpha', 'beta', 'memory-eternal'], '聚合要含主空间 + 两个空间')

  const single = readTargetsOf({ kind: 'owner' }, 'beta', { publicRoot: vault, spacesVaultRoot: vault })
  assert.deepEqual(single.map((t) => t.space), ['beta'], '指定空间只给那一个')

  const pub = readTargetsOf({ kind: 'owner' }, 'all-public', { publicRoot: vault, spacesVaultRoot: vault })
  assert.ok(pub.every((t) => t.visibility === 'public'), '公共视图要带 visibility 标记')
})

test('名字不合法的目录不会被当成空间（防穿越/脏目录）', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-disc2-'))
  homes.push(home)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  mkSpace(vault, 'ok-name')
  mkSpace(vault, 'Bad Name')
  mkSpace(vault, '..d')
  assert.deepEqual(listSpaceDirs(vault), ['ok-name'])
})
