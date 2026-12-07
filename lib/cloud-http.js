// 云端 HTTP 客户端（重试 / 退避 / 超时 / 幂等键）。
//
// 为什么要有这一层（CLOUD-PROD-GAP P2 / P3）：
//   · 以前所有云调用都是「一次 fetch，没超时、没重试」—— 一次抖动就是一次丢失，
//     而写卡是旁路，丢了没人知道；面板 pending 也可能是 0。
//   · 重试必须配幂等，否则「重试一次」= 「多写一张卡 / 多扣一次钱」。
//     所以这里有两条硬规则：
//       1) 只有**明确标注可重试**（retrySafe）或**带了幂等键**的请求才会重试；
//       2) 写请求默认自动生成 Idempotency-Key，随重试原样重放（服务端按 key 去重）。
//
// 不引依赖：只用 node 内置 fetch / AbortSignal / crypto。

import { randomUUID, createHash } from 'node:crypto'

/** 哪些状态码值得重试：网络层错误、限流、网关抖动。4xx 业务错误一律不重试。 */
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

const envNum = (env, key, def) => {
  const n = Number(env && env[key])
  return Number.isFinite(n) && n >= 0 ? n : def
}

/** 指数退避 + 抖动：第 n 次重试等待 base * 2^(n-1)，再乘 [0.5,1) 的随机，封顶 maxMs。 */
export function backoffMs(attempt, { baseMs = 250, maxMs = 8000, random = Math.random } = {}) {
  const raw = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)))
  const jittered = raw * (0.5 + random() * 0.5)
  return Math.max(0, Math.round(jittered))
}

/** 从 Retry-After 头解析等待时间（秒数或 HTTP 日期），拿不到返回 0。 */
export function retryAfterMs(headers, now = Date.now()) {
  const raw = headers && (typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'])
  if (!raw) return 0
  const s = String(raw).trim()
  if (/^\d+$/.test(s)) return Number(s) * 1000
  const t = Date.parse(s)
  return Number.isFinite(t) ? Math.max(0, t - now) : 0
}

/**
 * 为一次写操作生成幂等键。
 * 默认随机（同一次调用内重试复用同一个键）；也支持「按内容算键」——
 * 同一份内容重复提交时，服务端能直接返回上一次的结果。
 */
export function idempotencyKey({ scope = 'write', seed = '' } = {}) {
  if (seed) return scope + '-' + createHash('sha256').update(String(seed)).digest('hex').slice(0, 32)
  return scope + '-' + randomUUID()
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 发一个 JSON 请求，带超时与可控重试。
 *
 * @param {{url:string, method?:string, headers?:object, body?:any, timeoutMs?:number,
 *          retries?:number, retrySafe?:boolean, idempotencyKey?:string,
 *          env?:object, fetchImpl?:Function, sleep?:Function, random?:Function}} opts
 * @returns {Promise<{ok:boolean, status:number, json:any, text:string, error:string, attempts:number, idempotencyKey:string}>}
 *          永不抛（调用方按 ok/error 分支即可，避免各调用点各写一遍 try/catch）
 */
export async function requestJson(opts) {
  const {
    url, method = 'GET', headers = {}, body = undefined,
    env = process.env, fetchImpl = globalThis.fetch.bind(globalThis),
    sleep: sleepImpl = sleep, random = Math.random,
    retrySafe = false, idempotencyKey: givenKey = '',
  } = opts
  const timeoutMs = opts.timeoutMs ?? envNum(env, 'MEMORY_CLOUD_TIMEOUT_MS', 20000)
  const maxAttempts = Math.max(1, opts.retries ?? envNum(env, 'MEMORY_CLOUD_RETRIES', 3))
  const isWrite = method !== 'GET' && method !== 'HEAD'
  // 写请求自动带幂等键：重试原样重放，服务端按 key 去重。
  // autoIdempotency:false 用于「确实不该重放」的写（调用方自己承担一次语义），此时不重试。
  const idem = isWrite
    ? (givenKey || (opts.autoIdempotency === false ? '' : idempotencyKeyWith(env, url, method, body)))
    : ''
  const canRetry = retrySafe || (isWrite && !!idem)

  let lastErr = ''
  let lastStatus = 0
  let lastText = ''
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res
    try {
      const h = { ...headers }
      if (idem) h['Idempotency-Key'] = idem
      res = await fetchImpl(url, {
        method,
        headers: h,
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
        signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
      })
    } catch (e) {
      lastErr = String((e && (e.name === 'TimeoutError' ? 'timeout' : e.message)) || e)
      lastStatus = 0
      if (attempt < maxAttempts && canRetry) { await sleepImpl(backoffMs(attempt, { random })); continue }
      return { ok: false, status: 0, json: null, text: '', error: lastErr, attempts: attempt, idempotencyKey: idem }
    }

    lastStatus = res.status
    lastText = await res.text().catch(() => '')
    let json = null
    try { json = lastText ? JSON.parse(lastText) : null } catch { json = null }

    if (res.ok) return { ok: true, status: res.status, json, text: lastText, error: '', attempts: attempt, idempotencyKey: idem }

    lastErr = 'HTTP ' + res.status + (lastText ? ' ' + lastText.slice(0, 160) : '')
    if (attempt >= maxAttempts || !RETRY_STATUS.has(res.status) || !canRetry) {
      return { ok: false, status: res.status, json, text: lastText, error: lastErr, attempts: attempt, idempotencyKey: idem }
    }
    const wait = retryAfterMs(res.headers) || backoffMs(attempt, { random })
    await sleepImpl(wait)
  }
  return { ok: false, status: lastStatus, json: null, text: lastText, error: lastErr, attempts: maxAttempts, idempotencyKey: idem }
}

/** 写请求的默认幂等键：按「URL + 方法 + 内容」算，同一份内容重复提交能命中上一次结果。 */
function idempotencyKeyWith(env, url, method, body) {
  const scope = String((env && env.MEMORY_IDEMPOTENCY_SCOPE) || 'me')
  const seed = method + ' ' + url + ' ' + (typeof body === 'string' ? body : JSON.stringify(body ?? null))
  // 默认用内容键：网络重试天然复用；同一张卡重复提交也不会写两次。
  return idempotencyKey({ scope, seed })
}
