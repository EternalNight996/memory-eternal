// 云端额度闸门（浏览器侧）：命中 429 后**停止一切自动请求**，等窗口重置再恢复。
//
// 为什么要有：用户现场是「资源受限时界面一直重试刷新，把 150 次/分的额度几分钟内刷完」。
// 云端确实在 429 上给了 `Retry-After` 与 `X-RateLimit-Remaining`，但面板没读，
// 于是每个轮询/重渲染都再打一次云 → 额度永远回不来，界面还一直转圈。
//
// 设计要点（纯函数，方便单测）：
//   · 一次 429 就把「闸门」关到 now + waitMs（默认取 Retry-After，没有就 60s）；
//   · 闸门关着时，任何请求**不发网络**，直接返回 blocked（快速失败）；
//   · `X-RateLimit-Remaining: 0` 也提前关闸，避免「最后一发」把窗口继续占满；
//   · 闸门到期自动恢复，不需要刷新页面。

export const DEFAULT_BLOCK_MS = 60 * 1000

/**
 * 设备数超限（403 device_limit）时的默认冻结时长。
 *
 * 为什么不是 60s：这个限制**不会自己好** —— 用户必须先到控制台删掉旧设备（或升级套餐）。
 * 冻 5 分钟是给「用户去另一台机器操作」留时间；期间面板不再打云，避免把额度也刷光。
 * 用户也可以点横幅上的「立即重试」提前放行。
 */
export const DEVICE_LIMIT_BLOCK_MS = 5 * 60 * 1000

/** 解析 Retry-After（秒数或 HTTP 日期）；拿不到返回 0。 */
export function parseRetryAfter(value, now = Date.now()) {
  const raw = String(value == null ? '' : value).trim()
  if (!raw) return 0
  const secs = Number(raw)
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 10 * 60 * 1000)
  const at = Date.parse(raw)
  if (Number.isFinite(at)) return Math.max(0, Math.min(at - now, 10 * 60 * 1000))
  return 0
}

/**
 * @param {{ now?: () => number }} [opts]
 */
export function createQuotaGate({ now = () => Date.now() } = {}) {
  let until = 0
  let lastReason = ''
  let lastLimit = 0
  let lastUsed = 0
  let hits = 0

  return {
    /** 闸门是否关着；返回还要等多少毫秒（0 = 通行）。 */
    waitMs() {
      const left = until - now()
      return left > 0 ? left : 0
    },
    isBlocked() { return this.waitMs() > 0 },
    /** 429（或 Remaining=0）时调用；返回关到什么时候。 */
    trip({ retryAfter = 0, remaining = null, reason = 'quota' } = {}) {
      const wait = Number(retryAfter) > 0 ? Number(retryAfter) : DEFAULT_BLOCK_MS
      const next = now() + wait
      if (next > until) { until = next; lastReason = String(reason || 'quota') }
      hits++
      return until
    },
    /** 从响应头读取额度信息（不改状态，只判断要不要关闸）。 */
    observe(headers = {}) {
      const get = (k) => (typeof headers.get === 'function' ? headers.get(k) : headers[k] ?? headers[k.toLowerCase()])
      const remainRaw = get('x-ratelimit-remaining')
      const limitRaw = get('x-ratelimit-limit')
      const remain = remainRaw == null ? null : Number(remainRaw)
      const limit = limitRaw == null ? 0 : Number(limitRaw)
      if (Number.isFinite(limit) && limit > 0) lastLimit = limit
      if (remain === 0) this.trip({ retryAfter: parseRetryAfter(get('retry-after'), now()), remaining: 0, reason: 'remaining-0' })
      return { remaining: remain, limit: lastLimit }
    },
    /**
     * 403 device_limit：本机被「设备数上限」挡住（用户现场：另一台设备测试 → 一直重试）。
     *
     * 与 429 的区别：这个不会自己好，必须用户去控制台删旧设备或升级套餐。
     * 所以冻结更久（默认 5 分钟），并在 state() 里带上 limit/used 供横幅展示。
     */
    tripDevice({ limit = 0, used = 0, retryAfter = DEVICE_LIMIT_BLOCK_MS } = {}) {
      if (Number(limit) > 0) lastLimit = Number(limit)
      lastUsed = Number(used) || 0
      return this.trip({ retryAfter, reason: 'device_limit' })
    },
    /** 面板展示用。 */
    state() {
      return { waitMs: this.waitMs(), reason: lastReason, limit: lastLimit, used: lastUsed, hits }
    },
    /** 手动「立即重试」：清掉闸门（用户明确动作，允许再试一次）。 */
    reset() { until = 0; lastReason = '' },
  }
}
