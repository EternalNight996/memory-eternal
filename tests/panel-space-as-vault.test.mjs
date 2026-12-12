// 守卫：云端模式下「切空间」必须是「切云端库 + 本地同步切」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8').replace(/\r\n/g, '\n')

test('空间下拉在云端模式下走切库（不是视图过滤）', () => {
  const i = src.indexOf('cloudDataActive) { void switchToLibrary(')
  assert.ok(i > 0, '空间下拉的 onChange 必须按云端/本地分流')
  const around = src.slice(Math.max(0, i - 200), i + 160)
  assert.match(around, /applyViewSpace\(e\.target\.value\)/, '本地模式仍要保留视图过滤')
})

test('云端切库后必须同步切本地（库或空间），找不到要提示', () => {
  const i = src.indexOf('resolveLocalTargetForCloudName(nm, vaultList, spaceList)')
  assert.ok(i > 0, '云端分支里必须解析本地目标')
  const body = src.slice(i, i + 700)
  assert.match(body, /switchLocalVault\(localTarget\)/, '找到本机同名库就切库')
  assert.match(body, /applyViewSpace\(spName\)/, '找到本机同名空间就切空间')
  assert.match(body, /cloudVaultLocalMissing/, '找不到要给提示，不能静默')
})

test('名字映射是模块级的（不能又落进组件作用域）', () => {
  const lines = src.split('\n')
  const at = lines.findIndex((l) => /const resolveLocalTargetForCloudName\s*=/.test(l))
  assert.ok(at > 0)
  assert.equal(lines[at].match(/^ */)[0].length, 0, '必须模块级')
})
