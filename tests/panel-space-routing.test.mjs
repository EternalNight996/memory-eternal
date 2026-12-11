// 面板空间路由守卫：云端模式必须把「当前查看空间」带给服务端，且不能把聚合视图收窄。
//
// 现场：面板顶栏能选空间（本机宿主空间用），但云端请求从来不带 space →
// 用户在面板里选了 dsh，看到的还是服务端"激活空间"的数据，等于选择器是假的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')

test('云端请求拼接会调用 appendSpaceParam', () => {
  assert.match(src, /const appendSpaceParam = \(input\) =>/, '要有 appendSpaceParam')
  assert.match(src, /const target = API_TARGET_URL \+ appendSpaceParam\(input\)/, '云端拼接必须经过它')
})

test('聚合视图与主空间不加 space 参数（否则聚合被收窄成单个空间）', () => {
  const i = src.indexOf('const appendSpaceParam')
  assert.ok(i > 0)
  const body = src.slice(i, i + 900)
  for (const v of ["'public'", "'all'", "'all-public'", "'memory-eternal'"]) {
    assert.ok(body.includes(v), '要显式跳过 ' + v + '：否则服务端会把聚合收窄')
  }
  assert.match(body, /qs\.has\('space'\)/, '别的调用方已经带了 space 就不要覆盖')
})

test('选择器写回 cookie（切空间后所有请求跟随）', () => {
  const i = src.indexOf('const applyViewSpace')
  assert.ok(i > 0)
  const body = src.slice(i, i + 400)
  assert.match(body, /setViewSpaceCookie\(next\)/, '切空间要落 cookie')
})
