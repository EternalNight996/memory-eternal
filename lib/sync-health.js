// P0 同步健康：失败队列可视化 + 状态差异「按内容合并」。
//
// 两条取数与比对的经验（都是 2026-12-01 实测踩出来的）：
//
// ① **不能导全库**：/vaults/export 带正文，1.1 万卡约 30MB，线上直连 ECONNRESET
//    （老版 scripts/sync-diff.mjs 稳定挂在 fetch 阶段）。
// ② **不能逐张探测**：云端每分钟 150 次滑动窗口（PLAN_QUOTA.personal.rpm=150），
//    逐张探测 90 张就打满额度 → 429「已达套餐上限」。
//    现在改为分页读列表接口：status=all（约 23 页）+ deleted（1 页），1.1 万卡约 24 个请求。
//
// ③ **path / 标题都不是身份**：云端 import 去重会给同内容卡改路径（`x.md` / `x-2.md`），
//    而标题在这个库里重复严重（实测 1.1 万卡里 2158 张两边 path 不同；只按标题认
//    会有 2030 条「同名多张、无法确定」。所以身份判定顺序是：
//      path 精确命中 → 标题+摘要（keywords 相同，摘要=正文前 200 字，两侧同一份代码截断）唯一命中
//      → 标题唯一命中 → 标题多义（ambiguous，只报不动）→ 真的缺卡。
//
// 合并方向**只有一条：向「已审核」收敛**（pending → approved）。
// 反向（把审过的卡退回待审，或删卡）永远不做 —— 那不是合并，是数据事故。
//
// 本模块不依赖 HTTP 服务器：api.js 的 /sync/status-diff、/sync/status-merge
// 与 scripts/sync-diff.mjs 都走这里，行为只有一份。
import { readCloudConn, readQueue, cloudQueuePath } from './cloud-push.js'
import { getDb } from './db.js'
import { setCardStatus } from './vault.js'
import { pendingEvents, markEventsSynced } from './sync.js'

/** 每页 500（接口上限），20000 卡上限 → 最多 40 页。 */
const PAGE = 500
const MAX_PAGES = 40
/** 翻页间隔：串行 + 120ms，24 页约 3 秒，对服务端和 rpm 额度都留余量。 */
const PAGE_DELAY_MS = 120
/** 单次对账的请求预算（远低于 rpm=150；超了明确报 budget，不静默少算）。 */
const MAX_REQUESTS = 60

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const titleKey = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ')
/**
 * 内容身份（不导全库也能算）：标题 + 摘要。
 * 摘要列两侧都是「正文前 200 字」（写入时 slice 的），所以同一份内容两边摘要一致；
 * 同标题不同正文的卡在这里会被区分开 —— 这正是只按标题认人时那 2030 条歧义的来源。
 */
const identityKey = (title, summary) => titleKey(title) + '\u0000' + String(summary == null ? '' : summary).trim().slice(0, 200)

/** 云端连接（不可用时返回 null —— 调用方据此给 400 not-cloud，而不是抛异常）。 */
function cloudOf(env = process.env) {
  const c = readCloudConn(env)
  if (c.mode !== 'cloud' || !c.active || !c.token || !/^https?:\/\//i.test(c.url)) return null
  return c
}

/** 发一个云端 JSON 请求。永不抛：失败以 { status: 0, error } 返回。 */
async function cloudJson(conn, p, { method = 'GET', body = null, timeout = 20000 } = {}) {
  const headers = { Accept: 'application/json', Authorization: 'Bearer ' + conn.token }
  if (conn.deviceId) headers['X-Device-Id'] = conn.deviceId
  if (body !== null) headers['Content-Type'] = 'application/json'
  try {
    const r = await fetch(String(conn.url).replace(/\/+$/, '') + p, {
      method, headers,
      body: body === null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
    const text = await r.text()
    let data = null
    try { data = JSON.parse(text) } catch { data = { raw: String(text).slice(0, 200) } }
    return { status: r.status, ok: r.ok, data }
  } catch (e) {
    return { status: 0, ok: false, data: null, error: String((e && e.message) || e) }
  }
}

/** 把云端一次响应归一成 { ok, code, error } —— 429/401 要能被单独识别出来。 */
function classify(r) {
  const code = String((r.data && r.data.code) || '')
  if (r.status === 429 || code === 'quota_exceeded') {
    return { ok: false, code: 'cloud-busy', error: '触发了云端套餐限速（每分钟请求数）：' + String((r.data && r.data.error) || '429') + '，等一分钟再试' }
  }
  if (r.status === 401 || code === 'invalid_token') {
    return { ok: false, code: 'cloud-denied', error: '令牌无效或已过期：' + String((r.data && r.data.error) || 'HTTP 401') }
  }
  if (r.status === 403) return { ok: false, code: 'cloud-denied', error: String((r.data && r.data.error) || 'HTTP 403') }
  if (!r.ok || !r.data || r.data.ok === false) {
    return { ok: false, code: 'cloud-unreachable', error: String((r.data && (r.data.error || r.data.raw)) || r.error || ('HTTP ' + r.status)) }
  }
  return { ok: true }
}

/**
 * 云端全量状态表：path → { title, summary, status }。
 *
 * 只读列表接口（不含正文），单页 500 条约 300KB，1.1 万卡 ≈ 24 个请求。
 * 单页服务端约 2 秒，串行要 ~50 秒；这里 3 路并发把耗时压到 20 秒内，
 * 同时 24 请求 / 20 秒 ≈ 72 次每分钟，仍远低于 rpm=150。
 * @returns {Promise<{ok:boolean, map?:Map<string,object>, requests?:number, code?:string, error?:string}>}
 */
async function cloudStatusMap(conn) {
  const map = new Map()
  let requests = 0
  const budgetLeft = () => MAX_REQUESTS - requests

  const take = async (status, offset) => {
    if (budgetLeft() <= 0) return { ok: false, code: 'budget', error: '本次对账请求数超过预算（' + MAX_REQUESTS + ' 次），已中止；请稍后再试' }
    requests++
    const r = await cloudJson(conn, '/api/cards?status=' + status + '&limit=' + PAGE + '&offset=' + offset)
    const cls = classify(r)
    if (!cls.ok) return cls
    const cards = Array.isArray(r.data.cards) ? r.data.cards : []
    for (const c of cards) {
      if (c && c.path) map.set(String(c.path), {
        title: String(c.title || ''),
        summary: String(c.summary || ''),
        status: String(c.status || ''),
        // 内容指纹（P5）：云端 import 去重会改写 path，hash 才是「同一张卡」的稳定身份
        hash: String(c.contentHash || c.content_hash || ''),
      })
    }
    return { ok: true, count: cards.length, total: Number(r.data.total) || 0 }
  }

  for (const status of ['all', 'deleted']) {
    const first = await take(status, 0)
    if (!first.ok) return { ...first, map, requests }
    if (first.count < PAGE) continue
    const pages = Math.min(MAX_PAGES, Math.ceil((first.total || first.count * 2) / PAGE))
    const offsets = []
    for (let i = 1; i < pages; i++) offsets.push(i * PAGE)
    // 3 路并发翻页；任何一页失败就整体报错（不静默少算，少算会假报「云端缺卡」）
    for (let i = 0; i < offsets.length; i += 3) {
      const batch = offsets.slice(i, i + 3)
      const got = await Promise.all(batch.map((off) => take(status, off)))
      for (let k = 0; k < got.length; k++) {
        if (!got[k].ok) return { ...got[k], map, requests }
        if (got[k].count < PAGE) return { ok: true, map, requests } // 已到末尾（deleted 为空等）
      }
      await sleep(PAGE_DELAY_MS)
    }
  }
  return { ok: true, map, requests }
}

/** 本地全量（只取对账要用的列，不碰正文）。 */
function localRows(root) {
  const db = getDb(root)
  const rows = []
  rows.push(...db.prepare("SELECT path, kind, title, summary, status, uid, content_hash, 'cards' AS store FROM cards").all())
  rows.push(...db.prepare("SELECT path, kind, title, summary, status, uid, content_hash, 'quarantine' AS store FROM quarantine").all())
  return rows
}

/**
 * 身份匹配：本地每张卡 → 云端哪张卡。
 * 顺序：path 精确 → 标题+摘要唯一 → 标题唯一 → 标题多义（ambiguous）/ 真缺失。
 */
function matchLocal(local, cloudMap) {
  const byTitle = new Map()
  const byKey = new Map()
  const byHash = new Map()
  for (const [p, v] of cloudMap) {
    const t = titleKey(v.title)
    if (t) {
      const arr = byTitle.get(t) || []
      arr.push(p)
      byTitle.set(t, arr)
    }
    const k = identityKey(v.title, v.summary)
    if (k !== '\u0000') {
      const arr = byKey.get(k) || []
      arr.push(p)
      byKey.set(k, arr)
    }
    // 内容指纹（P5）：优先于 path 与标题 —— 云端 import 去重会把同内容卡改成 `x-2.md`，
    // 只按 path 认身份会把同一张卡判成「两边各缺一张」（实测 2136 张靠标题+摘要猜）。
    const h = String(v.hash || '')
    if (h) {
      const arr = byHash.get(h) || []
      arr.push(p)
      byHash.set(h, arr)
    }
  }
  const matched = []
  const usedCloudPaths = new Set()
  for (const l of local) {
    const p = String(l.path)
    // ① 内容指纹唯一命中 → 同一张卡（不管 path 被改成什么）
    const lh = String(l.content_hash || '')
    const byH = lh ? byHash.get(lh) : null
    if (byH && byH.length === 1) {
      matched.push({ local: l, cloudPath: byH[0], cloud: cloudMap.get(byH[0]), via: 'hash' })
      usedCloudPaths.add(byH[0])
      continue
    }
    // ② path 精确
    if (cloudMap.has(p)) {
      matched.push({ local: l, cloudPath: p, cloud: cloudMap.get(p), via: 'path' })
      usedCloudPaths.add(p)
      continue
    }
    const k = identityKey(l.title, l.summary)
    const byK = k !== '\u0000' ? byKey.get(k) : null
    if (byK && byK.length === 1) {
      matched.push({ local: l, cloudPath: byK[0], cloud: cloudMap.get(byK[0]), via: 'content' })
      usedCloudPaths.add(byK[0])
      continue
    }
    const t = titleKey(l.title)
    const byT = t ? byTitle.get(t) : null
    if ((!byK || byK.length === 0) && byT && byT.length === 1) {
      matched.push({ local: l, cloudPath: byT[0], cloud: cloudMap.get(byT[0]), via: 'title' })
      usedCloudPaths.add(byT[0])
      continue
    }
    const cand = (byK && byK.length > 1) ? byK : (byT || [])
    if (cand.length > 1) {
      matched.push({ local: l, cloudPath: '', cloud: null, via: 'ambiguous', candidates: cand.slice(0, 5) })
    } else {
      matched.push({ local: l, cloudPath: '', cloud: null, via: 'missing' })
    }
  }
  return { matched, usedCloudPaths }
}

/**
 * 只读对账：列出状态差异（不写库、不写云端）。
 *
 * @param {string} root vault root
 * @param {{ env?: object, limit?: number }} [opts]
 * @returns {Promise<object>}
 */
export async function statusDiff(root, { env = process.env, limit = 50 } = {}) {
  const conn = cloudOf(env)
  if (!conn) return { ok: false, code: 'not-cloud', error: '当前不是云端模式（或没有令牌），无法对账' }

  const cloud = await cloudStatusMap(conn)
  if (!cloud.ok) return { ok: false, code: cloud.code, error: cloud.error }
  const cloudMap = cloud.map

  const local = localRows(root)
  const { matched, usedCloudPaths } = matchLocal(local, cloudMap)

  const entries = []
  for (const m of matched) {
    const lst = String(m.local.status || '')
    if (m.via === 'ambiguous') {
      entries.push({ path: String(m.local.path), cloudPath: '', title: String(m.local.title || ''), kind: String(m.local.kind || ''), local: lst, cloud: 'ambiguous', action: 'manual', reason: '标题在云端有多张同名卡，无法确定对应哪一张' })
      continue
    }
    if (!m.cloud) {
      entries.push({ path: String(m.local.path), cloudPath: '', title: String(m.local.title || ''), kind: String(m.local.kind || ''), local: lst, cloud: 'missing', action: 'skip-missing' })
      continue
    }
    const cst = String(m.cloud.status || '')
    if (lst === cst) continue
    const base = { path: String(m.local.path), cloudPath: m.cloudPath, title: String(m.local.title || ''), kind: String(m.local.kind || ''), local: lst, cloud: cst, via: m.via }
    // 只把「一边已审核、一边待审」当成可自动合并的差异；
    // rejected↔approved / deleted↔approved 一律 manual，让人看了再决定。
    if (cst === 'pending' && lst === 'approved') entries.push({ ...base, action: 'approve-cloud' })
    else if (lst === 'pending' && cst === 'approved') entries.push({ ...base, action: 'approve-local' })
    else entries.push({ ...base, action: 'manual' })
  }
  const cloudOnly = cloudMap.size - usedCloudPaths.size

  const countBy = (st) => [...cloudMap.values()].filter((x) => x.status === st).length
  const counts = {
    cloudTotal: cloudMap.size,
    cloudApproved: countBy('approved'),
    cloudPending: countBy('pending'),
    cloudRejected: countBy('rejected'),
    cloudDeleted: countBy('deleted'),
    localApproved: local.filter((r) => r.status === 'approved').length,
    localPending: local.filter((r) => r.status === 'pending').length,
    localRejected: local.filter((r) => r.status === 'rejected').length,
    // 两侧都有、但路径不同（云端 import 去重加了 -2 之类）——按内容指纹认出来的
    matchedByHash: matched.filter((m) => m.via === 'hash').length,
    matchedByContent: matched.filter((m) => m.via === 'content').length,
    matchedByTitle: matched.filter((m) => m.via === 'title').length,
    ambiguous: matched.filter((m) => m.via === 'ambiguous').length,
    // 需要动云端（云端还挂着待审，本地早已批准）
    cloudPendingLocalApproved: entries.filter((e) => e.action === 'approve-cloud').length,
    // 需要动本地（本地还挂在待审，云端早就批准了）
    localPendingCloudApproved: entries.filter((e) => e.action === 'approve-local').length,
    // 云端确实没有这张卡 —— 只能人工决定上传/忽略
    localOnly: entries.filter((e) => e.action === 'skip-missing').length,
    // 云端有、本机没有
    cloudOnly,
    // 其它状态组合（驳回/回收站/标题多义），不自动处理
    manual: entries.filter((e) => e.action === 'manual').length,
    requests: cloud.requests,
  }
  return {
    ok: true,
    at: new Date().toISOString(),
    device: String(conn.deviceId || ''),
    cloud: String(conn.url || ''),
    counts,
    entries: entries.slice(0, Math.max(1, Number(limit) || 50)),
    entryTotal: entries.length,
    note: '只读对账：不写库、不写云端。身份按 path → 标题唯一 判定（云端去重会改路径）；合并方向只向「已审核」收敛。',
  }
}

/** 把一批本地事件推给云端并标记已同步（合并后立刻生效，不用等 30 秒轮询）。 */
async function pushEvents(root, conn, dev, uids) {
  const all = pendingEvents(root, dev, 500).filter((e) => uids.has(String(e.uid)))
  if (!all.length) return { pushed: 0 }
  const r = await cloudJson(conn, '/api/sync/push', {
    method: 'POST',
    body: { events: all.map((e) => ({ uid: e.uid, op: e.op, patch: e.patch, hlc: e.hlc, field_hlc: e.field_hlc, device: e.device, device_seq: e.device_seq })) },
  })
  const cls = classify(r)
  if (!cls.ok) return { pushed: 0, error: cls.error }
  markEventsSynced(root, all.map((e) => e.id), r.data.server_seq)
  return { pushed: all.length }
}

/**
 * 状态差异合并（默认 dryRun：只算计划，不动任何数据）。
 *
 * @param {string} root
 * @param {{ paths?: string[], all?: boolean, dryRun?: boolean, env?: object, limit?: number }} opts
 * @returns {Promise<object>}
 */
export async function mergeStatus(root, { paths = [], all = false, dryRun = true, env = process.env, limit = 200 } = {}) {
  const conn = cloudOf(env)
  if (!conn) return { ok: false, code: 'not-cloud', error: '当前不是云端模式（或没有令牌），无法合并' }

  const cap = Math.max(1, Math.min(Number(limit) || 200, 500))
  let want = Array.isArray(paths) ? paths.map((p) => String(p || '').trim()).filter(Boolean) : []
  if (!want.length && !all) return { ok: false, code: 'empty-selection', error: '没有指定要合并的卡（paths 为空）；全量合并请显式传 all=true' }

  // 云端状态只取一次（分页列表），不逐张探测 —— 逐张探测会打满 rpm 额度（150/分钟）
  const cloud = await cloudStatusMap(conn)
  if (!cloud.ok) return { ok: false, code: cloud.code, error: cloud.error }
  const cloudMap = cloud.map

  const local = localRows(root)
  const { matched } = matchLocal(local, cloudMap)
  const byLocalPath = new Map(matched.map((m) => [String(m.local.path), m]))

  if (all) {
    // 全量合并 = 只针对「可自动合并」的那两类；missing / ambiguous 不碰
    const auto = []
    for (const m of matched) {
      if (!m.cloud) continue
      const lst = String(m.local.status || '')
      const cst = String(m.cloud.status || '')
      if ((cst === 'pending' && lst === 'approved') || (lst === 'pending' && cst === 'approved')) auto.push(String(m.local.path))
    }
    want = auto
  }
  const truncated = want.length > cap
  want = [...new Set(want)].slice(0, cap)

  const planned = []
  for (const p of want) {
    const m = byLocalPath.get(p)
    if (!m) { planned.push({ path: p, action: 'skip-unknown', reason: '本地没有这张卡' }); continue }
    const lst = String(m.local.status || '')
    const cst = m.cloud ? String(m.cloud.status || '') : 'missing'
    if (cst === 'approved' && lst !== 'approved') {
      planned.push({ path: p, cloudPath: m.cloudPath, action: 'approve-local', from: lst, to: 'approved' })
    } else if (lst === 'approved' && cst === 'pending') {
      // 注意 HTTP 目标是**云端的路径**（可能带 -2 后缀），不是本地路径
      planned.push({ path: p, cloudPath: m.cloudPath, action: 'approve-cloud', from: 'pending', to: 'approved' })
    } else if (cst === 'missing') {
      planned.push({ path: p, action: 'skip-missing', reason: '云端没有这张卡' })
    } else {
      planned.push({ path: p, action: 'skip-same', local: lst, cloud: cst })
    }
  }

  if (dryRun) {
    return { ok: true, dryRun: true, truncated, planned, total: planned.length, willWrite: planned.filter((x) => x.action === 'approve-local' || x.action === 'approve-cloud').length, requests: cloud.requests }
  }

  // 真正写入：本地批准 / 云端批准。任何一条失败都不影响其它条（逐条记结果）
  const results = []
  const changedUids = new Set()
  // 合并产生的同步事件必须记在**本设备**名下，否则永远不会被推走（deviceId() 默认 'local'）。
  if (conn.deviceId && process.env.MEMORY_ETERNAL_DEVICE !== conn.deviceId) {
    process.env.MEMORY_ETERNAL_DEVICE = String(conn.deviceId)
  }
  for (const plan of planned) {
    if (plan.action === 'approve-local') {
      try {
        await setCardStatus(root, plan.path, 'approved', { changedBy: 'sync-merge', reason: '按内容合并：云端已批准' })
        const row = localRows(root).find((r) => String(r.path) === plan.path)
        if (row && row.uid) changedUids.add(String(row.uid))
        results.push({ ...plan, ok: true })
      } catch (e) {
        results.push({ ...plan, ok: false, error: String((e && e.message) || e) })
      }
    } else if (plan.action === 'approve-cloud') {
      try {
        const target = plan.cloudPath || plan.path
        const r = await cloudJson(conn, '/api/audit/approve', { method: 'POST', body: { path: target } })
        const cls = classify(r)
        results.push({ ...plan, ok: cls.ok, error: cls.ok ? '' : cls.error })
      } catch (e) {
        results.push({ ...plan, ok: false, error: String((e && e.message) || e) })
      }
    } else {
      results.push({ ...plan, ok: false, skipped: true })
    }
  }
  // 本地批准后立刻把事件推给云端（否则要等同步循环下一轮，界面会显示"已合并但云端没变"）
  const dev = String(conn.deviceId || '')
  const pushed = changedUids.size && dev ? await pushEvents(root, conn, dev, changedUids) : { pushed: 0 }
  return {
    ok: true,
    dryRun: false,
    truncated,
    total: planned.length,
    applied: results.filter((r) => r.ok).length,
    failed: results.filter((r) => r.ok === false && !r.skipped).length,
    results,
    pushed: pushed.pushed || 0,
    pushError: pushed.error || '',
    requests: cloud.requests,
  }
}

/** 失败推送队列概览（设置页同步健康卡用）。 */
export function queueSummary(env = process.env) {
  const rows = readQueue(env)
  const last = rows.length ? rows[rows.length - 1] : null
  const c = readCloudConn(env)
  return {
    ok: true,
    total: rows.length,
    path: cloudQueuePath(env),
    canPush: c.mode === 'cloud' && c.active && !!c.token && /^https?:\/\//i.test(c.url),
    lastError: String((last && last.error) || ''),
    lastAt: String((last && last.at) || ''),
    lastTitle: String((last && last.title) || ''),
  }
}

/** 仅测试用：把身份匹配函数暴露出去（生产路径只用 statusDiff/mergeStatus）。 */
export const matchLocalForTest = matchLocal
