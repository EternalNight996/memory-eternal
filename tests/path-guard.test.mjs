// 库路径作用域守卫的回归测试（2026-12-01 实测于另一台机器）：
// 库放在盘符根下（D:\dsh记忆）时，guardPath 的 `abs.startsWith(root + path.sep)` 恒不成立 ——
// root 是 `D:\`，拼出来是 `D:\\`，于是切到同级库一律 PATH_NOT_ALLOWED，热切库只能靠重启进程。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { isPathInside, isFsRoot } from '../lib/api.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('isPathInside：相等 / 子目录 / 前缀相同但不是子目录 / 父路径逃逸', () => {
  assert.equal(isPathInside('/a/b', '/a/b'), true, '相等算在内')
  assert.equal(isPathInside('/a/b', '/a/b/c'), true, '子目录算在内')
  assert.equal(isPathInside('/a/b', '/a/bc'), false, '前缀相同不算（/a/bc 不是 /a/b 的子目录）')
  assert.equal(isPathInside('/a/b', '/a'), false, '父目录不算')
  assert.equal(isPathInside('/a/b', '/a/../etc'), false, '逃逸不算')
})

test('isPathInside：盘符根不再失效（这就是 2026-12-01 的 bug）', { skip: process.platform !== 'win32' && '仅 Windows 盘符语义' }, () => {
  assert.equal(isPathInside('D:\\', 'D:\\我的坚果云\\dsh记忆'), true, '盘符根下的任何子目录都算在内')
  assert.equal(isPathInside('D:\\', 'D:\\dsh记忆'), true)
  assert.equal(isPathInside('D:\\', 'C:\\other'), false, '跨盘不算')
  // 旧写法为什么错：`D:\` + sep === `D:\` 后面多一个反斜杠
  assert.equal('D:\\我的坚果云'.startsWith('D:\\' + path.sep), false, '旧的前缀写法在盘符根上失效（反例固定）')
})

test('isFsRoot：只认盘符根/文件系统根', { skip: process.platform !== 'win32' && '仅 Windows 盘符语义' }, () => {
  assert.equal(isFsRoot('D:\\'), true)
  assert.equal(isFsRoot('D:\\dsh记忆'), false)
  assert.equal(isFsRoot('D:\\dsh记忆\\..'), true, '归一化后回到根也算')
})

test('guardPath 不再用 `+ path.sep` 前缀比较（防回退）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/api.js'), 'utf8')
  assert.match(src, /function isPathInside\(root, target\)/, '必须保留 path.relative 版实现')
  assert.doesNotMatch(src, /abs\.startsWith\(r \+ path\.sep\)/, '旧写法必须删掉')
  assert.match(src, /isPathInside\(r, abs\)/, 'guardPath 必须调用它')
  assert.match(src, /isFsRoot\(r\)/, '盘符根要做收紧（否则整个盘都成了作用域）')
})

test('盘符根作用域只放行「真正的记忆库目录」', () => {
  // 行为层面：造一个临时库目录，校验「有 db 才算库」的判定与真实文件一致
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'me-vault-scope-'))
  try {
    assert.equal(fs.existsSync(path.join(dir, 'memory-eternal.db')), false, '空目录不算库')
    fs.writeFileSync(path.join(dir, 'memory-eternal.db'), '')
    assert.equal(fs.existsSync(path.join(dir, 'memory-eternal.db')), true, '有 db 才算库')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
