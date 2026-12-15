// 面板切空间必须**显式带 ?space=**，不能只靠 cookie。
//
// 2026-12-15 实测：DSH 里面板是 iframe，document.cookie 写不进去/带不出来，
// 顶栏切到 autokill-purge 后列表与统计仍是主库 10829（服务端压根没收到空间）。
// 现在模块级 VIEW_SPACE_ACTIVE + 全局 fetch 包装，把所有 GET 数据请求补上 ?space=。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')
const built = readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8')

test('模块级记录当前空间，并且不再依赖 cookie 才能生效', () => {
  assert.match(src, /let VIEW_SPACE_ACTIVE = ''/, '需要模块级空间状态')
  assert.match(src, /function meWithSpace\(url\)/, '需要 ?space= 注入函数')
  assert.match(src, /searchParams\.set\('space', VIEW_SPACE_ACTIVE\)/, '要把 space 写进查询参数')
  // cookie 写失败也必须生效：try 里先赋值
  const i = src.indexOf('const setViewSpaceCookie')
  const seg = src.slice(i, i + 420)
  assert.match(seg, /VIEW_SPACE_ACTIVE = v/, 'setViewSpaceCookie 必须先更新模块级状态')
})

test('全局 fetch 包装：所有 GET 数据请求自动带 space（含构建产物）', () => {
  for (const [name, text] of [['src', src], ['built', built]]) {
    assert.match(text, /__meSpaceFetch/, name + ' 缺 fetch 包装标记')
    assert.match(text, /method === ['"]GET['"]/, name + ' 包装必须只处理 GET')
    assert.match(text, /\/memory-eternal\/api/, name + ' 必须只作用于本插件 API')
  }
})

test('静态资源与显式 space 不重复注入', () => {
  assert.match(src, /raw\.includes\('\/ui\/'\)/, '静态资源要跳过')
  assert.match(src, /\[\?&\]space=/, '已有 space 参数不再追加')
})
