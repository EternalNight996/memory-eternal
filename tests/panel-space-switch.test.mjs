// 守卫：面板切「空间」必须走 /spaces/activate（不是 /vaults/switch），且切完要设置 ?space= 视图；
// 请求一律走 cloudPostWithFallback（基址/token 回退 + 两套前缀都试 + 错误带状态码）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8').replace(/\r\n/g, '\n')

test('空间目标必须走 /spaces/activate，不能走 /vaults/switch', () => {
  const i = src.indexOf('const isSpaceTarget =')
  assert.ok(i > 0, '切库函数里必须识别空间目标')
  // 只取「空间分支」这一段：到 `const targetPath`（库分支开始）为止
  const end = src.indexOf('const targetPath', i)
  assert.ok(end > i, '空间分支之后应当还有库分支')
  const body = src.slice(i, end)
  assert.match(body, /cloudPostWithFallback\('\/spaces\/activate'/, '空间要走激活接口')
  assert.match(body, /applyViewSpace\(nm\)/, '激活后要把视图切到该空间（请求才会带 ?space=）')
  assert.ok(!/vaults\/switch/.test(body), '空间分支里不该出现 /vaults/switch')
})

test('切到「库」时要清空空间视图，否则读数仍被旧 ?space= 限制', () => {
  const i = src.indexOf("applyViewSpace('')")
  assert.ok(i > 0, '切库分支必须清空视图空间')
  const around = src.slice(Math.max(0, i - 300), i + 300)
  assert.match(around, /resolveLocalTargetForCloudName|targetPath/, '清空动作应发生在云端切库分支内')
})

test('云端 POST 必须带前缀兜底与明确报错（治「静默无效」）', () => {
  const i = src.indexOf('const cloudPostWithFallback = async')
  assert.ok(i > 0, '要有 cloudPostWithFallback')
  const body = src.slice(i, i + 1500)
  assert.match(body, /getApiTarget\(\)/, '基址要回退到 getApiTarget()')
  assert.match(body, /cloudConn && cloudConn\.token/, '令牌要回退到 cloudConn.token')
  assert.match(body, /'\/memory-eternal\/api'/, '要试 /memory-eternal/api 前缀')
  assert.match(body, /'\/api'/, '要试 /api 前缀')
  assert.match(body, /HTTP ' \+ r\.status/, '失败要把状态码透出来')
})
