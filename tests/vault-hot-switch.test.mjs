// 切库不生效的回归守卫（2026-12-01 实测于另一台机器）：
// 用户在图里切库 → 偏好文件写入新库 → 重启，但 7999 上还是旧库实例；
// ensureWebServer 原来无条件复用「活着的自家实例」，于是 config 说新库、界面还是旧库。
// 修复点：复用前必须比对 /api/overview 自报的 vaultDir。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isStaleVaultInstance } from '../lib/web.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('旧库实例判定：路径不同才算不一致', () => {
  const alive = { ok: true, vaultDir: 'D:\\dsh记忆' }
  assert.equal(isStaleVaultInstance(alive, 'D:\\dsh记忆'), false, '同一个库必须复用（不然每次启动都重启实例）')
  assert.equal(isStaleVaultInstance(alive, 'C:\\Users\\black\\.dsh\\memory-vault-workwork'), true, '换了库必须接管')
})

test('旧库实例判定：空值/缺字段一律不算不一致（宁可复用，不误杀）', () => {
  assert.equal(isStaleVaultInstance({ vaultDir: '' }, 'D:\\x'), false)
  assert.equal(isStaleVaultInstance({}, 'D:\\x'), false)
  assert.equal(isStaleVaultInstance(null, 'D:\\x'), false)
  assert.equal(isStaleVaultInstance({ vaultDir: 'D:\\x' }, ''), false)
  assert.equal(isStaleVaultInstance({ vaultDir: 'D:\\x' }, undefined), false)
})

test('旧库实例判定：Windows 下大小写/尾部斜杠不敏感', { skip: process.platform !== 'win32' && '仅 Windows 路径语义' }, () => {
  assert.equal(isStaleVaultInstance({ vaultDir: 'D:\\dsh记忆' }, 'd:\\dsh记忆'), false, '大小写不同不是切库')
  assert.equal(isStaleVaultInstance({ vaultDir: 'D:\\dsh记忆\\' }, 'D:\\dsh记忆'), false, '尾部斜杠不是切库')
})

test('ensureWebServer 复用前必须调用 isStaleVaultInstance（防回退）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/web.js'), 'utf8')
  const fn = src.slice(src.indexOf('export async function ensureWebServer'))
  const probe = fn.indexOf('const alive = await probeWebServer(p)')
  const check = fn.indexOf('isStaleVaultInstance(alive, vaultRoot)')
  const reuse = fn.indexOf('found = { url: `http://127.0.0.1:${p}`')
  assert.ok(probe > 0 && check > probe, '探活之后必须马上做库比对')
  assert.ok(reuse > check, '比对必须发生在「复用」之前（顺序反了等于没修）')
  assert.match(fn.slice(check, reuse), /takeoverOwnWeb\(/, '不一致时要接管重起，而不是默默复用')
})
