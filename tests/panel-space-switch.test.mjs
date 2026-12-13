// 守卫：面板切「空间」必须走 /spaces/activate（不是 /vaults/switch），且切完要设置 ?space= 视图。
//
// 事故（2026-12-13）：面板把空间当成库去 POST /vaults/switch { path: <空间目录> }，
// 服务端路径守卫直接 403 PATH_NOT_ALLOWED → 用户看到「空间切换失效、库没同步」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8').replace(/\r\n/g, '\n')

test('空间目标必须走 /spaces/activate，不能走 /vaults/switch', () => {
  const i = src.indexOf('const isSpaceTarget =')
  assert.ok(i > 0, '切库函数里必须识别空间目标')
  const body = src.slice(i, i + 1400)
  assert.match(body, /cloudApi\('\/spaces\/activate'\)/, '空间要走激活接口')
  assert.match(body, /applyViewSpace\(nm\)/, '激活后要把视图切到该空间（请求才会带 ?space=）')
  assert.ok(!/vaults\/switch[\s\S]{0,200}isSpaceTarget/.test(body), '空间分支里不该再调 /vaults/switch')
})

test('切到「库」时要清空空间视图，否则读数仍被旧 ?space= 限制', () => {
  const i = src.indexOf("applyViewSpace('')")
  assert.ok(i > 0, '切库分支必须清空视图空间')
  const around = src.slice(Math.max(0, i - 300), i + 300)
  assert.match(around, /resolveLocalTargetForCloudName|targetPath/, '清空动作应发生在云端切库分支内')
})
