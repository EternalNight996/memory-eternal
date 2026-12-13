// 守卫：云端模式下「切空间」必须是「切云端库 + 本地同步切」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8').replace(/\r\n/g, '\n')

test('空间下拉在云端模式下走激活（不是纯视图过滤），且用模块级判断', () => {
  const i = src.indexOf('if (!inCloudMode()) { applyViewSpace(v); return }')
  assert.ok(i > 0, '空间下拉的 onChange 必须按云端/本地分流')
  const around = src.slice(Math.max(0, i - 400), i + 700)
  assert.match(around, /applyViewSpace\(v\)/, '本地模式仍要保留视图过滤')
  assert.match(around, /cloudSwitchSpace\(v\)/, '云端模式要真的去激活空间')
  // 用模块级判断，绝不能引用 ConfigPanel 里的 cloudDataActive（0.61.14 的 SSR/交互 ReferenceError）
  assert.ok(!/cloudDataActive/.test(around), '顶栏不能用 cloudDataActive（那是 ConfigPanel 的局部变量）')
  assert.match(src, /const inCloudMode = \(\) => !!String\(getApiTarget\(\)/, '要有模块级 inCloudMode')
  assert.match(src, /const cloudSwitchSpace = async/, '要有模块级 cloudSwitchSpace')
})

test('云端切库后必须同步切本地（库或空间），找不到要提示', () => {
  const i = src.indexOf('resolveLocalTargetForCloudName(nm, vaultList, spaceList)')
  assert.ok(i > 0, '云端分支里必须解析本地目标')
  const body = src.slice(i, i + 700)
  assert.match(body, /switchLocalVault\(localTarget\)/, '找到本机同名库就切库')
  assert.match(body, /applyViewSpaceGlobal\(spName\)/, '找到本机同名空间就切空间')
  assert.match(body, /cloudVaultLocalMissing/, '找不到要给提示，不能静默')
})

test('名字映射是模块级的（不能又落进组件作用域）', () => {
  const lines = src.split('\n')
  const at = lines.findIndex((l) => /const resolveLocalTargetForCloudName\s*=/.test(l))
  assert.ok(at > 0)
  assert.equal(lines[at].match(/^ */)[0].length, 0, '必须模块级')
})
