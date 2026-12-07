// 云调用的重试 / 退避 / 超时 / 幂等键契约（CLOUD-PROD-GAP P2 / P3）。
//
// 这一层最容易写错的地方不是「重试几次」，而是**什么时候不许重试**：
// 业务 4xx 重试 = 反复打同一个错；没幂等键的写重试 = 多写一张卡。
// 所以下面把「重试矩阵」和「幂等键随重试保持不变」两条钉死。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { requestJson, backoffMs, retryAfterMs, idempotencyKey } from '../lib/cloud-http.js'

const jsonRes = (status, obj = {}, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
  text: async () => JSON.stringify(obj),
})

/** 可编排的假 fetch：按 sequence 依次返回（或抛错） */
function scriptedFetch(sequence, calls = []) {
  let i = 0
  return {
    calls,
    async fetch(url, init) {
      calls.push({ url, init })
      const step = sequence[Math.min(i, sequence.length - 1)]
      i++
      if (typeof step === 'function') return step(url, init)
      if (step instanceof Error) throw step
      return step
    },
  }
}

const noSleep = async () => {}

// ---- 退避 / Retry-After ------------------------------------------------------
test('backoffMs：指数增长 + 抖动在 [0.5,1) 区间，且有上限', () => {
  const half = () => 0 // random=0 → 系数 0.5
  assert.equal(backoffMs(1, { baseMs: 250, random: half }), 125)
  assert.equal(backoffMs(2, { baseMs: 250, random: half }), 250)
  assert.equal(backoffMs(3, { baseMs: 250, random: half }), 500)
  assert.equal(backoffMs(10, { baseMs: 250, maxMs: 8000, random: half }), 4000, '封顶后再乘抖动')
  assert.ok(backoffMs(1, { baseMs: 250, random: () => 0.999 }) <= 250, '抖动不超过 base')
})

test('retryAfterMs：支持秒数与 HTTP 日期', () => {
  assert.equal(retryAfterMs({ get: () => '2' }), 2000)
  assert.equal(retryAfterMs({ get: () => '' }), 0)
  assert.equal(retryAfterMs({ get: () => 'garbage' }), 0)
  const soon = new Date(Date.now() + 3000).toUTCString()
  const ms = retryAfterMs({ get: () => soon })
  assert.ok(ms > 1000 && ms <= 3000, 'HTTP 日期按剩余时间算，实际 ' + ms)
})

// ---- 重试矩阵 ---------------------------------------------------------------
test('503 会重试，最终成功后返回第几次成功', async () => {
  const s = scriptedFetch([jsonRes(503, { error: 'busy' }), jsonRes(200, { ok: true })])
  const r = await requestJson({ url: 'http://x/api/sync/pull', retrySafe: true, fetchImpl: s.fetch, sleep: noSleep, random: () => 0 })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 2)
  assert.equal(s.calls.length, 2)
})

test('429 读 Retry-After 再重试（不是固定退避）', async () => {
  const waits = []
  const s = scriptedFetch([jsonRes(429, {}, { 'retry-after': '1' }), jsonRes(200, { ok: true })])
  const r = await requestJson({
    url: 'http://x/api/cards', retrySafe: true, fetchImpl: s.fetch,
    sleep: async (ms) => { waits.push(ms) }, random: () => 0,
  })
  assert.equal(r.ok, true)
  assert.deepEqual(waits, [1000], '必须按 Retry-After 等，而不是拍脑袋退避')
})

test('业务 4xx 不重试（400/404 重试只会反复打同一个错）', async () => {
  for (const status of [400, 404, 422]) {
    const s = scriptedFetch([jsonRes(status, { error: 'nope' })])
    const r = await requestJson({ url: 'http://x/api/cards', retrySafe: true, fetchImpl: s.fetch, sleep: noSleep })
    assert.equal(r.ok, false)
    assert.equal(r.attempts, 1, status + ' 不应重试')
    assert.equal(s.calls.length, 1)
  }
})

test('网络错误重试到上限后返回最后一次错误（不抛）', async () => {
  const s = scriptedFetch([new Error('ECONNRESET')])
  const r = await requestJson({ url: 'http://x/api/sync/pull', retrySafe: true, retries: 3, fetchImpl: s.fetch, sleep: noSleep })
  assert.equal(r.ok, false)
  assert.equal(r.attempts, 3)
  assert.match(r.error, /ECONNRESET/)
})

test('超时算网络错误并可重试', async () => {
  const timeoutErr = Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })
  const s = scriptedFetch([timeoutErr, jsonRes(200, { ok: true })])
  const r = await requestJson({ url: 'http://x/api/sync/pull', retrySafe: true, fetchImpl: s.fetch, sleep: noSleep })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 2)
})

test('不允许重试时（写请求关掉自动幂等键 / 读请求未标 retrySafe）一次就返回', async () => {
  const s = scriptedFetch([jsonRes(503, {})])
  const r = await requestJson({
    url: 'http://x/api/pay', method: 'POST', body: { a: 1 }, retrySafe: false,
    // 关掉自动幂等键 = 这次写不可重放，绝不允许重试
    autoIdempotency: false, fetchImpl: s.fetch, sleep: noSleep,
  })
  assert.equal(r.attempts, 1)
  assert.equal(s.calls[0].init.headers['Idempotency-Key'], undefined, '关掉后不该发键')
  assert.equal(r.idempotencyKey, '')
})

// ---- 幂等键 -----------------------------------------------------------------
test('写请求自动带 Idempotency-Key，且重试时**保持不变**', async () => {
  const s = scriptedFetch([jsonRes(503, {}), jsonRes(200, { ok: true })])
  const r = await requestJson({
    url: 'http://x/api/import/chunk', method: 'POST', body: { cards: [1] },
    retrySafe: true, fetchImpl: s.fetch, sleep: noSleep, random: () => 0,
  })
  assert.equal(r.ok, true)
  const k1 = s.calls[0].init.headers['Idempotency-Key']
  const k2 = s.calls[1].init.headers['Idempotency-Key']
  assert.ok(k1 && k1.length > 8, '写请求必须有幂等键')
  assert.equal(k1, k2, '重试必须复用同一个键，否则服务端去重不了')
})

test('同一份内容重复提交 → 同一个幂等键（服务端能直接命中上次结果）', async () => {
  const mk = async () => {
    const s = scriptedFetch([jsonRes(200, { ok: true })])
    await requestJson({ url: 'http://x/api/import/chunk', method: 'POST', body: { cards: [{ t: 'a' }] }, fetchImpl: s.fetch, sleep: noSleep })
    return s.calls[0].init.headers['Idempotency-Key']
  }
  assert.equal(await mk(), await mk())
})

test('GET 不带幂等键（读没有副作用）', async () => {
  const s = scriptedFetch([jsonRes(200, { ok: true })])
  await requestJson({ url: 'http://x/api/cards', fetchImpl: s.fetch, sleep: noSleep })
  assert.equal(s.calls[0].init.headers['Idempotency-Key'], undefined)
})

test('idempotencyKey：带 seed 时稳定，不带 seed 时随机', () => {
  assert.equal(idempotencyKey({ seed: 'x' }), idempotencyKey({ seed: 'x' }))
  assert.notEqual(idempotencyKey(), idempotencyKey())
})

// ---- 返回值形态 --------------------------------------------------------------
test('返回值固定形状：ok/status/json/error/attempts/idempotencyKey（调用方不用各自 try/catch）', async () => {
  const s = scriptedFetch([jsonRes(200, { ok: true, n: 1 })])
  const r = await requestJson({ url: 'http://x/api/cards', fetchImpl: s.fetch, sleep: noSleep })
  assert.deepEqual(Object.keys(r).sort(), ['attempts', 'error', 'idempotencyKey', 'json', 'ok', 'status', 'text'])
  assert.equal(r.json.n, 1)
  assert.equal(r.error, '')
})

test('非 JSON 响应不抛：json 为 null，text 保留原文（服务端 502 的 HTML 也要能进日志）', async () => {
  const s = scriptedFetch([{ ok: false, status: 502, headers: { get: () => null }, text: async () => '<html>bad gateway</html>' }])
  const r = await requestJson({ url: 'http://x/api/cards', retrySafe: true, retries: 1, fetchImpl: s.fetch, sleep: noSleep })
  assert.equal(r.ok, false)
  assert.equal(r.json, null)
  assert.match(r.text, /bad gateway/)
  assert.match(r.error, /HTTP 502/)
})
