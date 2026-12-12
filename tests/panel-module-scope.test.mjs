// 守卫：跨组件用的模块级辅助函数必须真的在模块级，并且真的进了 bundle。
//
// 事故（2026-12-12）：normalizeCloudVaultName 被写进了某个组件的 useState 初始化函数里，
// ConfigPanel 引用它 → 面板整块报 `ReferenceError: normalizeCloudVaultName is not defined`。
// 门禁当时全绿：语法合法、构建成功、测试全过，**只有真打开面板才炸**。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8').replace(/\r\n/g, '\n')

test('normalizeCloudVaultName 必须定义在模块级（缩进 0），不能藏在组件里', () => {
  const defs = []
  src.split('\n').forEach((l, i) => {
    if (/const normalizeCloudVaultName\s*=/.test(l)) defs.push({ line: i + 1, indent: l.match(/^ */)[0].length })
  })
  assert.equal(defs.length, 1, '定义必须只有一处：' + JSON.stringify(defs))
  assert.equal(defs[0].indent, 0, '必须模块级（缩进 0）；缩进 >0 说明落在了某个组件作用域里：' + JSON.stringify(defs))
})

test('模块级定义的后面不能紧跟组件的 useState（防止再插回组件体内）', () => {
  const lines = src.split('\n')
  const at = lines.findIndex((l) => /^const normalizeCloudVaultName\s*=/.test(l))
  assert.ok(at > 0)
  // 往上 20 行内不应出现 useState（说明它被塞进了某个 hooks 块）
  const back = lines.slice(Math.max(0, at - 20), at).join('\n')
  assert.ok(!/useState\(/.test(back), '定义前 20 行出现了 useState —— 很可能又被塞进组件作用域')
})

test('构建产物里必须包含这个函数（防 edit 没落盘）', () => {
  let bundle = ''
  try { bundle = readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8') } catch { bundle = '' }
  if (!bundle) return // 没构建过就跳过（verify.mjs 会构建）
  assert.ok(bundle.includes('normalizeCloudVaultName'), 'lib/client.js 里没有该函数：构建没落盘或被打掉')
})
