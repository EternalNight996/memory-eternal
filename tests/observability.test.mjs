// 生产三件套的回归护栏（CLOUD-PROD-GAP P11 / P15 / P16）：
//   指标能不能被 Prometheus 吃、标签会不会把基数打爆；
//   日志是不是真的 JSON 行、密钥有没有被抹掉；
//   优雅退出是不是「先排空再关库再退」，而不是一刀切。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createMetrics, normalizeRoute, createRequestLogger, redactHeaders, redactObject, installGracefulShutdown,
} from '../lib/observability.js'

// ---- 路由归一化（基数控制）----------------------------------------------------
test('normalizeRoute：数字/UUID/长串/URL 编码都归一，路由标签不会爆炸', () => {
  assert.equal(normalizeRoute('/memory-eternal/api/cards'), '/memory-eternal/api/cards')
  assert.equal(normalizeRoute('/memory-eternal/api/card/123'), '/memory-eternal/api/card/:id')
  assert.equal(normalizeRoute('/a/0f8fad5b-d9cb-469f-a165-70867728950e'), '/a/:uuid')
  assert.equal(normalizeRoute('/a/deadbeefdeadbeefdeadbeef'), '/a/:hash')
  assert.equal(normalizeRoute('/a/%E5%8D%A1%E7%89%87'), '/a/:id')
  assert.equal(normalizeRoute('/a/' + 'x'.repeat(50)), '/a/:long')
  assert.equal(normalizeRoute('/a/b?x=1'), '/a/b', '查询串不进标签')
  assert.equal(normalizeRoute('/' + Array.from({ length: 9 }, (_, i) => 's' + i).join('/')), '/s0/s1/s2/s3/s4', '段数封顶')
})

// ---- 指标 -------------------------------------------------------------------
test('createMetrics：计数 / 直方图 / 5xx 错误率，输出合法 Prometheus 文本', () => {
  const m = createMetrics()
  m.observeRequest({ route: '/api/cards', method: 'GET', status: 200, ms: 12 })
  m.observeRequest({ route: '/api/cards', method: 'GET', status: 200, ms: 40 })
  m.observeRequest({ route: '/api/cards', method: 'GET', status: 500, ms: 900 })
  const text = m.render()

  assert.match(text, /memory_web_requests_total\{method="GET",route="\/api\/cards",status="200"\} 2/)
  assert.match(text, /memory_web_requests_total\{method="GET",route="\/api\/cards",status="500"\} 1/)
  assert.match(text, /memory_web_errors_total\{route="\/api\/cards",status="500"\} 1/)
  // 直方图必须有三段式：bucket / sum / count，且 +Inf 等于 count
  assert.match(text, /memory_web_request_duration_ms_bucket\{[^}]*le="100"[^}]*\} 2/)
  assert.match(text, /memory_web_request_duration_ms_bucket\{[^}]*le="\+Inf"[^}]*\} 3/)
  assert.match(text, /memory_web_request_duration_ms_sum\{[^}]*\} 952/)
  assert.match(text, /memory_web_request_duration_ms_count\{[^}]*\} 3/)
})

test('createMetrics：路由标签超过上限后归到 other，并在 overflow 里留痕（不假装没发生）', () => {
  const m = createMetrics({ maxRouteLabels: 3 })
  for (let i = 0; i < 6; i++) m.observeRequest({ route: '/scan/:id', method: 'GET', status: 404, ms: 1 })
  // 再用一批各不相同的路由把标签数顶过上限
  for (const r of ['/a', '/b', '/c', '/d']) m.observeRequest({ route: r, method: 'GET', status: 404, ms: 1 })
  const text = m.render()
  assert.match(text, /route="other"/, '超限后落 other')
  assert.match(text, /memory_web_route_overflow_total\{route="[^"]+"\} \d+/, '被折叠的原始路由要留计数')
})

test('createMetrics：tenant 标签可选，空值不产生空标签', () => {
  const m = createMetrics()
  m.observeRequest({ route: '/x', method: 'GET', status: 200, ms: 1, tenant: 'acme' })
  m.observeRequest({ route: '/x', method: 'GET', status: 200, ms: 1 })
  const text = m.render()
  assert.match(text, /tenant="acme"/)
  assert.doesNotMatch(text, /tenant=""/, '空 tenant 不该出现')
})

// ---- 日志 -------------------------------------------------------------------
test('redactHeaders / redactObject：鉴权头与敏感字段一律抹成 [redacted]', () => {
  const h = redactHeaders({ authorization: 'Bearer sekret', cookie: 'a=1', 'x-metrics-token': 't', accept: 'json' })
  assert.equal(h.authorization, '[redacted]')
  assert.equal(h.cookie, '[redacted]')
  assert.equal(h['x-metrics-token'], '[redacted]')
  assert.equal(h.accept, 'json')

  const o = redactObject({ user: 'a', password: 'p', nested: { token: 't', keep: 1 } })
  assert.equal(o.password, '[redacted]')
  assert.equal(o.nested.token, '[redacted]')
  assert.equal(o.nested.keep, 1)
})

test('createRequestLogger：默认只打 5xx；MEMORY_LOG_REQUESTS=1 时逐请求打 JSON 行', () => {
  const lines = []
  const log = createRequestLogger({ env: {}, out: (l) => lines.push(l), now: () => 0 })
  log.request({ method: 'GET', route: '/a', status: 200, ms: 3 })
  assert.equal(lines.length, 0, '200 默认不打（避免生产日志刷屏）')
  log.request({ method: 'GET', route: '/a', status: 500, ms: 3 })
  assert.equal(lines.length, 1, '5xx 必须打')
  const rec = JSON.parse(lines[0])
  assert.equal(rec.level, 'error')
  assert.equal(rec.msg, 'http')
  assert.equal(rec.status, 500)
  assert.equal(typeof rec.ts, 'string')

  const lines2 = []
  const log2 = createRequestLogger({ env: { MEMORY_LOG_REQUESTS: '1' }, out: (l) => lines2.push(l), now: () => 0 })
  log2.request({ method: 'GET', route: '/b', status: 200, ms: 1, tenant: 'acme' })
  assert.equal(lines2.length, 1)
  const rec2 = JSON.parse(lines2[0])
  assert.equal(rec2.tenant, 'acme')
  assert.equal(rec2.level, 'info')
})

// ---- 优雅退出 ---------------------------------------------------------------
function fakeServer({ closeDelayMs = 0, onClose } = {}) {
  return {
    closed: 0,
    idleClosed: 0,
    close(cb) { this.closed++; setTimeout(cb, closeDelayMs) },
    closeIdleConnections() { this.idleClosed++ },
  }
}

test('installGracefulShutdown：先 stop 收新连接、再等在飞、再关库、最后退出', async () => {
  const order = []
  const server = fakeServer({ closeDelayMs: 20 })
  const installed = installGracefulShutdown({
    server,
    exit: (code) => order.push('exit:' + code),
    onClose: async () => order.push('onClose'),
    log: () => {},
    signals: ['SIGTERM'],
  })
  installed.trigger('SIGTERM')
  assert.equal(server.closed, 1, '必须调 server.close')
  assert.equal(server.idleClosed, 1, '必须清掉空闲 keep-alive 连接，否则 close 永远不回调')
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(order, ['onClose', 'exit:0'], 'onClose 必须在 exit 之前')
  installed.uninstall()
})

test('installGracefulShutdown：重复信号不重复执行（docker 连发两次不会双关库）', async () => {
  let calls = 0
  let exits = 0
  const server = fakeServer({ closeDelayMs: 10 })
  const installed = installGracefulShutdown({
    server, exit: () => exits++, onClose: async () => { calls++ }, log: () => {}, signals: ['SIGTERM'],
  })
  installed.trigger('SIGTERM')
  installed.trigger('SIGTERM')
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(calls, 1)
  assert.equal(exits, 1)
  assert.equal(server.closed, 1)
  installed.uninstall()
})

test('installGracefulShutdown：排空超时要强制退出（不能卡死在 close 上）', async () => {
  const order = []
  const server = { close() { /* 永远不回调：模拟卡住的连接 */ }, closeIdleConnections() {} }
  const installed = installGracefulShutdown({
    server, exit: (c) => order.push('exit:' + c), onClose: async () => order.push('onClose'),
    log: () => {}, timeoutMs: 20, signals: ['SIGTERM'],
  })
  installed.trigger('SIGTERM')
  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(order, ['onClose', 'exit:0'], '超时也必须走到 onClose 再退出')
  installed.uninstall()
})
