// dsh.dataDirs（协议 v3）声明守卫：让备份/迁移工具自动发现 memory-eternal 的持久化数据。
//
// 声明必须和实际存储路径一致（从代码里的路径函数推导），且不能把凭据/瞬态文件声明进去。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { defaultVaultRoot } from '../lib/vault-resolve.js'
import { vaultPrefPath } from '../lib/vault-pref.js'
import { workingDir } from '../lib/working-memory.js'
import { spacesRoot } from '../lib/agent-registry.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const areas = Array.isArray(pkg.dsh && pkg.dsh.dataDirs) ? pkg.dsh.dataDirs : []
const byId = Object.fromEntries(areas.map((a) => [a.id, a]))
const rel = (abs, home) => path.relative(home, abs).split(path.sep).join('/')
const HOME = path.resolve('/fake-dsh-home')

test('package.json 声明了 dsh.dataDirs（协议 v3）且每个区域有 id/root/label', () => {
  assert.equal(pkg.dsh.dataDirsVersion, 3)
  assert.ok(areas.length >= 2, '至少声明主库与激活库偏好')
  for (const a of areas) {
    assert.ok(a.id && /^[a-z0-9][a-z0-9._-]*$/.test(a.id), 'bad id: ' + a.id)
    assert.equal(a.root, 'dshHome', a.id + ' 的 root 应为 dshHome')
    assert.ok(a.label && a.label.zh && a.label.en, a.id + ' 缺少中英文 label')
    if (a.allowOutsideHome) assert.ok(a.id, 'allowOutsideHome 必须带 id')
  }
})

test('声明路径与代码里的真实路径一致（DSH_HOME 基准）', () => {
  const env = { DSH_HOME: HOME }
  assert.equal(byId['memory-eternal-vault'].path, rel(defaultVaultRoot(env), HOME))
  assert.equal(byId['memory-eternal-vault'].path, 'memory-vault')
  assert.equal(byId['memory-eternal-spaces'].path, rel(spacesRoot(env), HOME))
  assert.equal(byId['memory-eternal-working'].path, rel(workingDir(env), HOME))
  assert.equal(byId['memory-eternal-active-vault'].path, rel(vaultPrefPath(env), HOME))
})

test('主库与宿主空间：允许环境变量迁出主目录（需 allowOutsideHome+id），SQLite WAL 一致性，排除锁/临时/日志', () => {
  for (const id of ['memory-eternal-vault', 'memory-eternal-spaces']) {
    const a = byId[id]
    assert.equal(a.allowOutsideHome, true, id + ' 需允许 env 指到主目录外')
    assert.equal(a.consistency, 'sqlite-wal', id + ' 含 SQLite WAL 库，需声明 sqlite-wal')
    assert.ok(a.exclude.includes('*.lock') && a.exclude.includes('*.tmp') && a.exclude.includes('*.log'), id + ' 排除项不完整')
  }
  assert.deepEqual(byId['memory-eternal-vault'].env, ['MEMORY_VAULT_DIR'])
  assert.deepEqual(byId['memory-eternal-spaces'].env, ['MEMORY_SPACES_DIR'])
})

test('凭据与瞬态文件绝不进声明（cloud token / embedding apiKey / peer secret / host heartbeat）', () => {
  const paths = areas.map((a) => String(a.path || '')).join('\n')
  for (const bad of ['cloud-conn', 'embedding', 'peer.json', 'config.host.json', 'cloud-queue', 'watchdog.json', 'capture.jsonl']) {
    assert.equal(paths.includes(bad), false, '不应把凭据/瞬态文件写进 dataDirs：' + bad)
  }
})
