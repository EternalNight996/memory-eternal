// 回归守卫：极简版 chunk 在「独立 Web」和「宿主内嵌面板」两条路上都必须能取到。
// 这次线上事故：app.js 写死 /minimal.js → 内嵌面板打到宿主源 404 →「极简版没能加载」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

test('app.js 里的 chunk 地址按 app.js 自身目录推导（不写死绝对路径）', () => {
  const app = read('web/app.js')
  assert.ok(app.includes('__MX_Minimal'), 'app.js 应引用极简版 chunk 的注册标记')
  // 关键：从 script 标签 src 推目录，而不是 '/minimal.js'
  assert.match(app, /document\.scripts/, 'app.js 应从 document.scripts 里找 app.js 的地址')
  assert.ok(!/["']\/minimal\.js["']/.test(app), '不能写死 "/minimal.js"：内嵌面板会打到宿主源 404')
})

test('两条入口都提供 minimal.js：独立 Web + 宿主内嵌面板', () => {
  const web = read('lib/web.js')
  assert.ok(web.includes("'/minimal.js'"), 'lib/web.js 缺 /minimal.js 路由（独立 Web UI）')
  const idx = read('index.js')
  assert.ok(idx.includes("API_PREFIX + '/ui/minimal.js'"), 'index.js 缺 /ui/minimal.js 路由（DSH 内嵌面板）')
  assert.ok(idx.includes("path.join(webRoot, 'minimal.js')"), 'index.js 没有真的去读 web/minimal.js')
})
