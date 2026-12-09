// 云端额度闸门（issue：资源受限时界面疯狂重试，把 150 次/分额度刷完）。
//
// 用户现场：额度用完后界面一直在刷新尝试，额度永远回不来；自己都不知道为什么。
// 这个闸门要保证三件事：
//   ① 一次 429 之后**不再发任何请求**（不是"慢一点"，是直接不发）；
//   ② 等待时间优先听服务端的 Retry-After，没有才回退 60s；
//   ③ 到期自动恢复，用户也能点「立即重试」手动放行一次。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createQuotaGate, parseRetryAfter, DEFAULT_BLOCK_MS, DEVICE_LIMIT_BLOCK_MS } from '../src/client/quota-gate.js'

const fakeClock = () => {
  let t = 1_000_000
  return { now: () => t, advance: (ms) => { t += ms }, set: (v) => { t = v } }
}

const headers = (o) => ({ get: (k) => o[String(k).toLowerCase()] })

test('Retry-After 解析：秒数 / HTTP 日期 / 非法值', () => {
  const now = Date.parse('2026-12-09T00:00:00Z')
  assert.equal(parseRetryAfter('30', now), 30_000)
  assert.equal(parseRetryAfter('0', now), 0)
  assert.equal(parseRetryAfter('Wed, 09 Dec 2026 00:00:45 GMT', now), 45_000)
  assert.equal(parseRetryAfter('', now), 0)
  assert.equal(parseRetryAfter('abc', now), 0)
  // 上限 10 分钟，避免服务端给个夸张值把界面锁死
  assert.equal(parseRetryAfter('99999', now), 10 * 60 * 1000)
})

test('429 + Retry-After：关闸到服务端说的时间，期间 isBlocked=true', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  assert.equal(g.isBlocked(), false)
  g.trip({ retryAfter: 30_000, reason: 'rpm' })
  assert.equal(g.isBlocked(), true)
  assert.equal(g.waitMs(), 30_000)
  clk.advance(29_999)
  assert.equal(g.isBlocked(), true, '没到点不许放行')
  clk.advance(1)
  assert.equal(g.isBlocked(), false, '到点自动恢复')
  assert.equal(g.waitMs(), 0)
})

test('没有 Retry-After 时回退默认 60s（而不是立刻重试）', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.trip({ reason: 'rpm' })
  assert.equal(g.waitMs(), DEFAULT_BLOCK_MS)
})

test('X-RateLimit-Remaining: 0 提前关闸（别等 429 再关）', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  const info = g.observe(headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '150', 'retry-after': '45' }))
  assert.deepEqual(info, { remaining: 0, limit: 150 })
  assert.equal(g.isBlocked(), true)
  assert.equal(g.waitMs(), 45_000)
})

test('Remaining > 0 不动闸门（不能因为看到头就停）', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  const info = g.observe(headers({ 'x-ratelimit-remaining': '12', 'x-ratelimit-limit': '150' }))
  assert.equal(info.remaining, 12)
  assert.equal(g.isBlocked(), false)
})

test('多次 429 不叠加延长；以更晚的那个为准', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.trip({ retryAfter: 30_000 })
  clk.advance(10_000)
  g.trip({ retryAfter: 5_000 })   // 更短：不缩短已有的闸门
  assert.equal(g.waitMs(), 20_000)
  g.trip({ retryAfter: 60_000 })  // 更长：延长
  assert.equal(g.waitMs(), 60_000)
})

test('手动 reset 放行一次（用户点「立即重试」）', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.trip({ retryAfter: 60_000 })
  assert.equal(g.isBlocked(), true)
  g.reset()
  assert.equal(g.isBlocked(), false)
})

test('state() 给面板展示用：等待时长 / 原因 / 上限 / 命中次数', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.observe(headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '150', 'retry-after': '20' }))
  const s = g.state()
  assert.equal(s.waitMs, 20_000)
  assert.equal(s.limit, 150)
  assert.equal(s.reason, 'remaining-0')
  assert.equal(s.hits, 1)
})

test('403 device_limit：冻结 5 分钟（不会自己好，别 1 分钟后又去打云）', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.tripDevice({ limit: 1, used: 1 })
  assert.equal(g.isBlocked(), true)
  assert.equal(g.waitMs(), DEVICE_LIMIT_BLOCK_MS)
  const st = g.state()
  assert.equal(st.reason, 'device_limit')
  assert.equal(st.limit, 1, '横幅要能说出套餐允许几台')
  assert.equal(st.used, 1, '横幅要能说出已用几台')
  // 用户去控制台删了旧设备 → 点「立即重试」放行
  g.reset()
  assert.equal(g.isBlocked(), false)
})

test('device_limit 冻结期间普通 429 不会把闸门缩短', () => {
  const clk = fakeClock()
  const g = createQuotaGate({ now: clk.now })
  g.tripDevice({ limit: 1, used: 1 })
  clk.advance(1000)
  g.trip({ retryAfter: 5000, reason: 'rpm' })
  assert.ok(g.waitMs() > 4 * 60 * 1000, '不能被 429 的短等待顶掉')
})
