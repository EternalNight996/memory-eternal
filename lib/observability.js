// 生产可观测性与优雅退出（云端 / 常驻实例共用）。
//
// 为什么单独一个模块：这三件事（指标、结构化日志、优雅退出）过去全都不存在，
// 结果是「线上出事只能靠用户报障」和「重启一刀切在飞请求」。它们又必须能被单测覆盖，
// 所以做成不依赖 http 的纯函数 + 一个很薄的 install 包装。
//
// 设计约束：
//   · 零依赖（只用 node 内置）—— 云端镜像是 alpine + node，不装 npm 包。
//   · 标签基数可控：路由名会**归一化**（数字/UUID/长串替换成 :id），否则 /cards/<path> 一多
//     就把指标打爆（Prometheus 侧内存爆炸的经典原因）。
//   · 日志默认**不打印**鉴权头与正文；要开就显式 MEMORY_LOG_REQUESTS=1。

/** 默认延迟桶（毫秒）：覆盖 5ms~10s，够看 p50/p95/p99。 */
const DEFAULT_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]

/**
 * 路由归一化：把高基数片段换成 `:id`，避免指标标签爆炸。
 * 例：/memory-eternal/api/card/%E5%8D%A1/123 → /memory-eternal/api/card/:id/:id
 *     /api/cloud/auth/callback?code=xxx      → /api/cloud/auth/callback
 */
export function normalizeRoute(pathname, { maxSegments = 5 } = {}) {
  const raw = String(pathname || '/').split('?')[0]
  const segs = raw.split('/').filter(Boolean).slice(0, maxSegments)
  const out = segs.map((s) => {
    if (/^\d+$/.test(s)) return ':id'
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) return ':uuid'
    if (/^[0-9a-f]{16,}$/i.test(s)) return ':hash'
    if (s.length > 40) return ':long'
    if (/%[0-9a-f]{2}/i.test(s)) return ':id' // URL 编码过的东西（中文路径等）
    return s
  })
  return '/' + out.join('/')
}

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')

/**
 * 极简指标注册表：计数器 + 直方图 + 即时值，输出 Prometheus 文本格式。
 * 不引第三方库，指标名遵循 `_total` / `_bucket` 约定。
 */
export function createMetrics({ buckets = DEFAULT_BUCKETS, maxRouteLabels = 400 } = {}) {
  const counters = new Map()   // key → { name, labels, value }
  const histos = new Map()     // key → { name, labels, counts[], sum, count }
  const gauges = new Map()
  const overflow = new Map()   // 路由标签超限后的兜底计数

  const keyOf = (name, labels) => name + '\u0000' + Object.keys(labels || {}).sort().map((k) => k + '=' + labels[k]).join(',')

  function inc(name, labels = {}, by = 1) {
    const k = keyOf(name, labels)
    const cur = counters.get(k)
    if (cur) cur.value += by
    else counters.set(k, { name, labels, value: by })
  }

  function set(name, labels = {}, value = 0) {
    gauges.set(keyOf(name, labels), { name, labels, value })
  }

  function observe(name, labels = {}, ms = 0) {
    const k = keyOf(name, labels)
    let h = histos.get(k)
    if (!h) { h = { name, labels, counts: new Array(buckets.length).fill(0), sum: 0, count: 0 }; histos.set(k, h) }
    h.sum += ms
    h.count += 1
    for (let i = 0; i < buckets.length; i++) if (ms <= buckets[i]) h.counts[i] += 1
  }

  /** HTTP 请求一条流：计数 + 延迟 + 在飞。route 已归一化。 */
  function observeRequest({ route, method = 'GET', status = 200, ms = 0, tenant = '' }) {
    let r = route
    // 基数闸门：路由标签超过上限就归到 'other'，并在 overflow 里记原始名字的次数，
    // 这样指标不会因为扫描器/爬虫乱打路径而爆炸，但也不会假装没发生。
    if (![...counters.keys()].some((k) => k.includes('route=' + r))) {
      const distinct = new Set([...counters.values()].map((c) => c.labels.route).filter(Boolean))
      if (distinct.size >= maxRouteLabels && !distinct.has(r)) {
        overflow.set(r, (overflow.get(r) || 0) + 1)
        r = 'other'
      }
    }
    const base = { route: r, method, status: String(status) }
    const labels = tenant ? { ...base, tenant } : base
    inc('memory_web_requests_total', labels)
    observe('memory_web_request_duration_ms', { route: r, method }, ms)
    if (status >= 500) inc('memory_web_errors_total', { route: r, status: String(status) })
  }

  function render() {
    const lines = []
    for (const { name, labels, value } of counters.values()) lines.push(fmtLine(name, labels, value))
    for (const { name, labels, value } of gauges.values()) lines.push(fmtLine(name, labels, value))
    for (const h of histos.values()) {
      let cum = 0
      for (let i = 0; i < buckets.length; i++) {
        cum = h.counts[i] // 已是「≤ bucket」累计口径（observe 时按 ≤ 累加）
        lines.push(fmtLine(h.name + '_bucket', { ...h.labels, le: String(buckets[i]) }, cum))
      }
      lines.push(fmtLine(h.name + '_bucket', { ...h.labels, le: '+Inf' }, h.count))
      lines.push(fmtLine(h.name + '_sum', h.labels, round(h.sum)))
      lines.push(fmtLine(h.name + '_count', h.labels, h.count))
    }
    for (const [route, n] of overflow) lines.push(fmtLine('memory_web_route_overflow_total', { route }, n))
    return lines.filter(Boolean).join('\n') + '\n'
  }

  function reset() { counters.clear(); histos.clear(); gauges.clear(); overflow.clear() }

  return { inc, set, observe, observeRequest, render, reset, snapshot: () => ({ counters: counters.size, histos: histos.size, gauges: gauges.size }) }
}

const round = (n) => Math.round(n * 1000) / 1000
function fmtLine(name, labels = {}, value) {
  // 标签**按字母序**输出：Prometheus 不要求顺序，但固定顺序让 diff/测试/人眼比对都稳定。
  const ks = Object.keys(labels).filter((k) => labels[k] !== undefined && labels[k] !== '').sort()
  if (!ks.length) return `${name} ${value}`
  return `${name}{${ks.map((k) => `${k}="${esc(labels[k])}"`).join(',')}} ${value}`
}

/** 日志里必须抹掉的东西（值一律替换成 [redacted]，不保留长度等侧信道）。 */
const SECRET_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-me-key', 'x-api-key', 'x-metrics-token', 'proxy-authorization']
const SECRET_FIELDS = ['password', 'token', 'secret', 'apiKey', 'api_key', 'access_token', 'refresh_token', 'code']

export function redactHeaders(headers = {}) {
  const out = {}
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = SECRET_HEADERS.includes(String(k).toLowerCase()) ? '[redacted]' : v
  }
  return out
}

export function redactObject(obj) {
  if (!obj || typeof obj !== 'object') return obj
  const out = Array.isArray(obj) ? [] : {}
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELDS.includes(k)) out[k] = '[redacted]'
    else if (v && typeof v === 'object') out[k] = redactObject(v)
    else out[k] = v
  }
  return out
}

/**
 * 结构化请求日志：一行一个 JSON（便于 Loki/ELK 直接吃）。
 * `MEMORY_LOG_REQUESTS=1` 才逐请求打；错误（5xx）始终打。
 */
export function createRequestLogger({ env = process.env, out = (line) => process.stderr.write(line + '\n'), now = () => Date.now() } = {}) {
  const enabled = String(env.MEMORY_LOG_REQUESTS || '') === '1'
  const level = String(env.MEMORY_LOG_LEVEL || 'info')
  const emit = (rec) => {
    try { out(JSON.stringify(rec)) } catch { /* 日志失败不许影响请求 */ }
  }
  return {
    /** @param {{method:string,route:string,status:number,ms:number,ip?:string,tenant?:string,requestId?:string,err?:string}} p */
    request(p) {
      const rec = {
        ts: new Date(now()).toISOString(),
        level: p.status >= 500 ? 'error' : 'info',
        msg: 'http',
        method: p.method,
        route: p.route,
        status: p.status,
        ms: Math.round(p.ms),
        ip: p.ip || '',
        tenant: p.tenant || '',
        request_id: p.requestId || '',
      }
      if (p.err) rec.err = String(p.err).slice(0, 500)
      if (!enabled && p.status < 500) return
      if (level === 'error' && p.status < 500) return
      emit(rec)
    },
    event(name, fields = {}) {
      emit({ ts: new Date(now()).toISOString(), level: 'info', msg: String(name), ...redactObject(fields) })
    },
    enabled,
  }
}

/**
 * 优雅退出：收到 SIGTERM/SIGINT 后
 *   1) 停止接受新连接（server.close）
 *   2) 等在飞请求结束，最多 timeoutMs
 *   3) 执行 onClose（关 SQLite / 刷队列），再退出
 * 幂等：连按两次 Ctrl+C / docker 再发一次 SIGTERM 不会重复执行。
 *
 * @param {{server:any, onClose?:()=>any, exit?:(code:number)=>void, signals?:string[],
 *          timeoutMs?:number, log?:(msg:string)=>void}} opts
 */
export function installGracefulShutdown({
  server, onClose = null, exit = (code) => process.exit(code),
  signals = ['SIGTERM', 'SIGINT'], timeoutMs = 8000,
  log = (msg) => process.stderr.write(msg + '\n'),
} = {}) {
  let started = false
  let finished = false

  const finish = async (code, why) => {
    if (finished) return
    finished = true
    try { await onClose?.() } catch (e) { log('[shutdown] onClose 失败：' + String((e && e.message) || e)) }
    log(`[shutdown] 退出（${why}，code=${code}）`)
    exit(code)
  }

  const handler = (sig) => {
    if (started) {
      log(`[shutdown] 已在退出中，忽略重复的 ${sig}`)
      return
    }
    started = true
    const t0 = Date.now()
    log(`[shutdown] 收到 ${sig}：停止收新请求，等待在飞请求（上限 ${timeoutMs}ms）`)
    const timer = setTimeout(() => {
      log(`[shutdown] 等待超时（${timeoutMs}ms），强制退出`)
      void finish(0, 'timeout')
    }, timeoutMs)
    timer.unref?.()
    try {
      server.close(() => {
        clearTimeout(timer)
        log(`[shutdown] 在飞请求已排空（${Date.now() - t0}ms）`)
        void finish(0, sig)
      })
      // Node 18+：把空闲 keep-alive 连接也关掉，否则 server.close 会一直等
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections()
    } catch (e) {
      clearTimeout(timer)
      log('[shutdown] server.close 失败：' + String((e && e.message) || e))
      void finish(0, 'close-error')
    }
  }

  const attached = signals.map((s) => { process.once(s, handler); return s })
  return {
    /** 测试用：直接触发一次退出流程 */
    trigger: handler,
    uninstall() {
      for (const s of attached) { try { process.removeListener(s, handler) } catch { /* 忽略 */ } }
    },
  }
}
