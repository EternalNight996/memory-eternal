// P2 同步核心：事件应用（字段级 HLC）、outbox、pull、digest。
//
// 不依赖 HTTP，纯函数作用于某个 vault root；api.js 的 /sync/* 与 index.js 的
// 后台同步循环都调用这里。云端与本地是同一份代码。
import { createHash } from 'node:crypto'
import { getDb, nextCardId, tableForStatus, MAIN_STATUS } from './db.js'
import { compareHlc, deviceId, uuidv7, deviceFromHlc } from './hlc.js'
import { recordSyncEvent } from './vault.js'
import { contentHash } from './card-hash.js'

const FIELDS = ['title', 'body', 'tags', 'summary', 'source', 'reason', 'kind']
const nowIso = () => new Date().toISOString()

function parse(s, d) { try { const v = JSON.parse(s); return v == null ? d : v } catch { return d } }
function sha(s) { return createHash('sha256').update(String(s)).digest('hex').slice(0, 32) }
function inTx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } throw e }
}
function tableInfo(db, t) { return db.prepare('PRAGMA table_info(' + t + ')').all().map((r) => r.name) }
function findRowByHash(db, h) {
  if (!h) return null
  return db.prepare('SELECT * FROM cards WHERE content_hash = ? LIMIT 1').get(h)
    || db.prepare('SELECT * FROM quarantine WHERE content_hash = ? LIMIT 1').get(h)
    || null
}
function findRow(db, uid) {
  return db.prepare('SELECT * FROM cards WHERE uid = ?').get(uid)
    || db.prepare('SELECT * FROM quarantine WHERE uid = ?').get(uid)
    || null
}
function tableOf(row) { return row && Object.prototype.hasOwnProperty.call(row, 'quarantined_at') ? 'quarantine' : row ? 'cards' : '' }

/** 复制一行到另一张表（自动按目标列裁剪；id 重新分配，uid 不变）。 */
function moveRow(db, from, to, row, overrides = {}) {
  const cols = tableInfo(db, to).filter((c) => c !== 'id' && Object.prototype.hasOwnProperty.call(row, c))
  const merged = { ...row, ...overrides }
  const sql = 'INSERT INTO ' + to + ' (id, ' + cols.join(',') + ') VALUES (?, ' + cols.map(() => '?').join(',') + ')'
  const newId = nextCardId(db)
  db.prepare(sql).run(newId, ...cols.map((c) => merged[c]))
  db.prepare('DELETE FROM ' + from + ' WHERE uid = ?').run(row.uid)
  return newId
}

function freePath(db, want, uid, kind) {
  const base = String(want || '').trim() || (String(kind) === 'skill' ? '10-Skills/' : '03-Knowledge/') + 'sync-' + String(uid).slice(0, 8) + '.md'
  const taken = (p) => db.prepare('SELECT 1 FROM cards WHERE path = ? UNION ALL SELECT 1 FROM quarantine WHERE path = ?').get(p, p)
  if (!taken(base)) return base
  const dot = base.lastIndexOf('.md')
  const stem = dot > 0 ? base.slice(0, dot) : base
  for (let i = 2; i < 5000; i++) { const c = stem + '-' + i + '.md'; if (!taken(c)) return c }
  return stem + '-' + Date.now() + '.md'
}

/**
 * 应用一个远端事件（幂等由调用方按 device+device_seq 保证）。
 * 字段合并规则：只有 incoming 的字段 HLC 严格大于本地才覆盖（LWW-per-field）。
 */
/** 按事件快照创建一行（同源技能卡先合并）。调用方需已处于事务中。 */
function createRow(db, uid, patch, incomingFh, device, now) {
  const status = String(patch.status || 'pending')
  if (status === MAIN_STATUS && String(patch.kind || '') === 'skill' && String(patch.source || '').startsWith('skill:')) {
    const twin = db.prepare("SELECT * FROM cards WHERE kind = 'skill' AND status = 'approved' AND source = ? LIMIT 1").get(String(patch.source))
    if (twin) return mergeInto(db, twin, patch, incomingFh, device, now)
  }
  const table = tableForStatus(status)
  const kind = String(patch.kind || 'knowledge')
  const body = String(patch.body || patch.text || '')
  const title = String(patch.title || '')
  const tags = Array.isArray(patch.tags) ? patch.tags : parse(patch.tags, [])
  const pathRel = freePath(db, patch.path, uid, kind)
  const id = nextCardId(db)
  // 空间来源与可见性（P1）：从云端拉回来的卡要记住自己属于哪个空间，
  // 否则「推到云上再拉回来」会丢掉空间归属（本地隔离了，过一趟云端又串了）。
  const space = String(patch.space || '')
  const visibility = String(kind) === 'project' ? 'private'
    : (String(patch.visibility || '').toLowerCase() === 'private' ? 'private' : 'public')
  db.prepare(`INSERT INTO ${table} (id, path, kind, title, tags, body, summary, status, source, submitted_by, severity, reason, created_at, updated_at, deleted_at, content_hash, uid, field_hlc, origin_device, vv, visibility, space)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, pathRel, kind, title, JSON.stringify(tags), body, String(patch.summary || body.slice(0, 200)), status,
    String(patch.source || ''), '', 'info', String(patch.reason || ''), patch.created_at || now, now, patch.deleted_at || null,
    contentHash(title, body), uid, JSON.stringify(incomingFh), device, JSON.stringify({ [device || 'unknown']: Object.keys(incomingFh).map((k) => String(incomingFh[k])).sort().pop() || '' }),
    visibility, space,
  )
  return { ok: true, applied: 'create', uid }
}

export function applyEvent(root, ev) {
  const db = getDb(root)
  const uid = String(ev && ev.uid || '')
  if (!uid) return { ok: false, error: 'uid 为空' }
  const op = String(ev.op || '')
  const patch = ev.patch && typeof ev.patch === 'object' ? ev.patch : parse(ev.patch, {})
  const incomingFh = ev.field_hlc && typeof ev.field_hlc === 'object' ? ev.field_hlc : parse(ev.field_hlc || ev.fieldHlc, {})
  const device = String(ev.device || '')
  const now = nowIso()

  return inTx(db, () => {
    const row = findRow(db, uid)
    if (op === 'create') {
      if (row) return mergeInto(db, row, patch, incomingFh, device, now)
      if (!ev.forceDuplicate) {
        // 同一内容已在本地（uid 可能不同）：合并到现有卡，避免 snapshot 重复建卡
        const _h = contentHash(String(patch.title || ''), String(patch.body || ''))
        const same = findRowByHash(db, _h)
        if (same && String(same.uid || '') !== uid) return mergeInto(db, same, patch, incomingFh, device, now)
      }
      return createRow(db, uid, patch, incomingFh, device, now)
    }
    if (!row) {
      // 未知 uid：delete/restore 直接忽略（本机没有这张卡，无需处理）；
      // update/create 按 create 兜底（事件可能先于 create 到达，或需要据此补建保留卡）。
      if (op === 'delete' || op === 'restore') return { ok: true, applied: 'ignored-' + op, uid }
      // 不完整 patch（只有部分字段的 update）不能当 create，否则会造出空标题 junk
      if (!String(patch.title || '').trim() || !String(patch.body || '').trim()) return { ok: true, applied: 'ignored-incomplete', uid }
      // 未知 uid 的 update：若同内容已存在，合并而不是新建（否则 snapshot/乱序事件会重复建卡）
      if (!ev.forceDuplicate) {
        const _h2 = contentHash(String(patch.title || ''), String(patch.body || ''))
        const same2 = findRowByHash(db, _h2)
        if (same2 && String(same2.uid || '') !== uid) return mergeInto(db, same2, patch, incomingFh, device, now)
      }
      return createRow(db, uid, { ...patch, status: patch.status || 'pending' }, incomingFh, device, now)
    }
    if (op === 'delete') {
      if (patch.permanent) { db.prepare('DELETE FROM ' + tableOf(row) + ' WHERE uid = ?').run(uid); return { ok: true, applied: 'purge', uid } }
      const src = tableOf(row)
      if (src === 'cards') {
        moveRow(db, 'cards', 'quarantine', row, { status: 'deleted', deleted_at: now, updated_at: now, quarantine_reason: '同步删除', origin_device: device })
      } else {
        db.prepare("UPDATE quarantine SET status = 'deleted', deleted_at = ?, updated_at = ?, origin_device = ? WHERE uid = ?").run(now, now, device, uid)
      }
      return { ok: true, applied: 'delete', uid }
    }
    if (op === 'restore') {
      const want = String(patch.status || MAIN_STATUS)
      const row2 = findRow(db, uid) || row
      if (want === MAIN_STATUS) {
        if (tableOf(row2) === 'quarantine') moveRow(db, 'quarantine', 'cards', row2, { status: MAIN_STATUS, deleted_at: null, updated_at: now, origin_device: device })
        else db.prepare('UPDATE cards SET status = ?, deleted_at = NULL, updated_at = ? WHERE uid = ?').run(MAIN_STATUS, now, uid)
      } else {
        db.prepare('UPDATE quarantine SET status = ?, deleted_at = NULL, updated_at = ? WHERE uid = ?').run(want, now, uid)
      }
      return { ok: true, applied: 'restore', uid }
    }
    // update
    return mergeInto(db, row, patch, incomingFh, device, now, ev.base_vv || ev.baseVv || null, ev.base_field_hlc || null)
  })
}

function createConflictCard(db, row, loser, fields, device, now) {
  const uid = uuidv7()
  const kind = String(loser.kind || row.kind || 'knowledge')
  const title = String(loser.title || row.title || '') + '（冲突副本）'
  const body = String(loser.body || '')
  const tags = Array.isArray(loser.tags) ? loser.tags : parse(loser.tags, [])
  const fh = loser.fieldHlc && typeof loser.fieldHlc === 'object' ? loser.fieldHlc : parse(loser.fieldHlc || row.field_hlc, {})
  const vv = loser.vv && typeof loser.vv === 'object' ? loser.vv : parse(loser.vv || row.vv, {})
  const id = nextCardId(db)
  const pathRel = freePath(db, '', uid, kind)
  db.prepare(`INSERT INTO quarantine (id, path, kind, title, tags, body, summary, status, source, submitted_by, severity, reason, created_at, updated_at, deleted_at, quarantined_at, quarantine_reason, content_hash, uid, field_hlc, origin_device, vv)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'sync-conflict', '', 'info', ?, ?, ?, NULL, datetime('now'), '同步并发冲突', ?, ?, ?, ?, ?)`).run(
    id, pathRel, kind, title, JSON.stringify(tags), body, body.slice(0, 200),
    '并发编辑冲突（字段：' + fields.join(',') + '，对方设备：' + device + '）',
    now, now, contentHash(title, body), uid, JSON.stringify(fh), String(device || ''), JSON.stringify(vv),
  )
  return uid
}

function mergeInto(db, row, patch, incomingFh, device, now, baseVv = null, baseFieldHlc = null) {
  const table = tableOf(row)
  const fh = parse(row.field_hlc, {})
  const curVv = parse(row.vv, {})
  const base = baseVv && typeof baseVv === 'object' ? baseVv : null
  const baseFh = baseFieldHlc && typeof baseFieldHlc === 'object' ? baseFieldHlc : null
  const seen = (d) => String((base && base[d]) || '')
  const conflictFields = []
  const sets = {}
  for (const f of FIELDS) {
    if (patch[f] === undefined) continue
    const inc = String(incomingFh[f] || '')
    if (!inc) continue
    const cur = String(fh[f] || '')
    const writer = deviceFromHlc(cur)
    // 并发判定：本字段当前 HLC 比发送者读到的基线更新，且写入者是另一台设备
    const concurrent = Boolean(cur && writer && writer !== device && baseFh && compareHlc(cur, String(baseFh[f] || '')) > 0)
    if (cur && compareHlc(inc, cur) <= 0) {
      if (concurrent) conflictFields.push(f) // 本次是输家
      continue
    }
    if (concurrent) conflictFields.push(f)
    sets[f] = f === 'tags' ? (Array.isArray(patch[f]) ? JSON.stringify(patch[f]) : String(patch[f])) : String(patch[f])
    fh[f] = inc
  }
  if (conflictFields.length) {
    const loser = Object.keys(sets).length
      ? { title: row.title, body: row.body, tags: row.tags, summary: row.summary, kind: row.kind, source: row.source, fieldHlc: row.field_hlc, vv: row.vv, origin_device: row.origin_device }
      : { title: patch.title !== undefined ? String(patch.title) : row.title, body: patch.body !== undefined ? String(patch.body) : row.body, tags: patch.tags !== undefined ? patch.tags : row.tags, summary: patch.summary !== undefined ? String(patch.summary) : row.summary, kind: patch.kind !== undefined ? String(patch.kind) : row.kind, source: patch.source !== undefined ? String(patch.source) : row.source, fieldHlc: incomingFh }
    createConflictCard(db, row, loser, conflictFields, device, now)
  }
  if (Object.keys(sets).length) {
    const setSql = Object.keys(sets).map((k) => k + ' = ?').join(', ')
    const hlcNew = Object.keys(sets).map((f) => String(incomingFh[f])).sort().pop()
    const nextVv = { ...curVv, [device]: hlcNew }
    db.prepare('UPDATE ' + table + ' SET ' + setSql + ', field_hlc = ?, origin_device = ?, vv = ?, updated_at = ? WHERE uid = ?')
      .run(...Object.values(sets), JSON.stringify(fh), device, JSON.stringify(nextVv), now, row.uid)
    if (sets.title !== undefined || sets.body !== undefined) {
      const t2 = sets.title !== undefined ? sets.title : row.title
      const b2 = sets.body !== undefined ? sets.body : row.body
      db.prepare('UPDATE ' + table + ' SET content_hash = ?, summary = ? WHERE uid = ?').run(contentHash(t2, b2), String(b2).slice(0, 200), row.uid)
    }
  }
  // 状态变更（批准/驳回/归档）：搬表，不参与字段 HLC
  if (patch.status && patch.status !== row.status) {
    const want = String(patch.status)
    const current = findRow(db, row.uid) || row
    const from = tableOf(current)
    const to = tableForStatus(want)
    if (to === 'cards' && String(current.kind || '') === 'skill' && String(current.source || '').startsWith('skill:')) {
      const twin = db.prepare("SELECT uid FROM cards WHERE kind = 'skill' AND status = 'approved' AND source = ? AND uid <> ? LIMIT 1").get(String(current.source), current.uid)
      if (twin) return { ok: true, applied: 'status-skipped', uid: row.uid, reason: '同源技能卡已存在：' + twin.uid }
    }
    if (from !== to) moveRow(db, from, to, current, { status: want, deleted_at: want === 'deleted' ? now : null, updated_at: now, origin_device: device })
    else db.prepare('UPDATE ' + to + ' SET status = ?, updated_at = ? WHERE uid = ?').run(want, now, row.uid)
  }
  return { ok: true, applied: 'update', uid: row.uid, fields: Object.keys(sets), conflicts: conflictFields }
}

/** 服务端/接收端：幂等接收一批事件（按 device+device_seq 去重），应用并分配 server_seq。 */
export function appendRemoteEvents(root, events) {
  const db = getDb(root)
  const list = Array.isArray(events) ? events : []
  let accepted = 0
  let skipped = 0
  const applied = []
  let seq = Number(db.prepare('SELECT COALESCE(MAX(server_seq), 0) n FROM card_events').get().n) || 0
  for (const ev of list) {
    const dev = String(ev.device || '')
    const dseq = Number(ev.device_seq)
    if (dev && Number.isFinite(dseq)) {
      const hit = db.prepare('SELECT id FROM card_events WHERE device = ? AND device_seq = ?').get(dev, dseq)
      if (hit) { skipped++; continue }
    }
    const r = applyEvent(root, ev)
    if (!r.ok) { skipped++; continue }
    seq += 1
    try {
      db.prepare(`INSERT INTO card_events (uid, op, patch, hlc, field_hlc, device, device_seq, server_seq, synced_at, base_vv, base_field_hlc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        String(ev.uid), String(ev.op || ''), JSON.stringify(ev.patch || {}), String(ev.hlc || ev.fieldHlc || ''),
        JSON.stringify(ev.field_hlc || {}), dev, Number.isFinite(dseq) ? dseq : null, seq, nowIso(), ev.base_vv ? JSON.stringify(ev.base_vv) : null, ev.base_field_hlc ? JSON.stringify(ev.base_field_hlc) : null,
      )
    } catch { /* 幂等索引冲突：忽略 */ }
    accepted++
    applied.push(r)
  }
  return { ok: true, accepted, skipped, applied, server_seq: seq }
}

/** 本地 outbox：本设备尚未被服务端确认的事件。 */
export function pendingEvents(root, device, limit = 200) {
  const db = getDb(root)
  const rows = db.prepare(`SELECT id, uid, op, patch, hlc, field_hlc, device, device_seq, base_vv, base_field_hlc
    FROM card_events WHERE device = ? AND server_seq IS NULL ORDER BY device_seq LIMIT ?`).all(String(device || ''), Number(limit) || 200)
  return rows.map((r) => ({ ...r, patch: parse(r.patch, {}), field_hlc: parse(r.field_hlc, {}), base_vv: parse(r.base_vv, null), base_field_hlc: parse(r.base_field_hlc, null) }))
}

/** 服务端确认后标记已同步（避免重复推送）。 */
export function markEventsSynced(root, ids, serverSeq = null) {
  const db = getDb(root)
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite)
  if (!list.length) return 0
  const upd = db.prepare('UPDATE card_events SET server_seq = COALESCE(server_seq, ?), synced_at = ? WHERE id = ?')
  let n = 0
  db.exec('BEGIN IMMEDIATE')
  try { for (const id of list) n += upd.run(serverSeq == null ? id : serverSeq, nowIso(), id).changes; db.exec('COMMIT') }
  catch (e) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } throw e }
  return n
}

/** 拉取 since 之后的事件（server_seq 递增）。 */
export function pullEvents(root, since = 0, limit = 500) {
  const db = getDb(root)
  const rows = db.prepare(`SELECT id, uid, op, patch, hlc, field_hlc, device, device_seq, server_seq
    FROM card_events WHERE server_seq IS NOT NULL AND server_seq > ? ORDER BY server_seq LIMIT ?`).all(Number(since) || 0, Math.min(Math.max(Number(limit) || 500, 1), 2000))
  const events = rows.map((r) => ({ ...r, patch: parse(r.patch, {}), field_hlc: parse(r.field_hlc, {}) }))
  return { events, nextSince: events.length ? Number(events[events.length - 1].server_seq) : Number(since) || 0, hasMore: events.length >= Math.min(Math.max(Number(limit) || 500, 1), 2000) }
}

/** 同步摘要：uid + 每字段 HLC + 状态 + 墓碑。两边相等 = 版本集一致。 */
export function digestOf(root) {
  const db = getDb(root)
  const rows = db.prepare("SELECT DISTINCT COALESCE(NULLIF(content_hash, ''), uid) AS k, status, deleted_at FROM (SELECT content_hash, uid, status, deleted_at FROM cards UNION ALL SELECT content_hash, uid, status, deleted_at FROM quarantine)").all()
  const lines = rows.map((r) => String(r.k || '') + '|' + String(r.status || '') + '|' + String(r.deleted_at || '')).sort()
  return { digest: sha(lines.join('\n')), count: lines.length, cards: rows.length }
}

/** 读写本设备的 pull cursor（存在 config 表，跟库走）。 */
export function readCursor(root, device) {
  try {
    const db = getDb(root)
    const r = db.prepare("SELECT value FROM config WHERE key = ?").get('sync_cursor:' + String(device || ''))
    return r && Number(r.value) > 0 ? Number(r.value) : 0
  } catch { return 0 }
}
export function writeCursor(root, device, seq) {
  try {
    const db = getDb(root)
    db.prepare("INSERT INTO config(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run('sync_cursor:' + String(device || ''), String(Number(seq) || 0))
    return true
  } catch { return false }
}

/**
 * P3a 历史对账：同一 content_hash 存在多张卡（不同 uid，通常来自两台设备各自导入/
 * P1 之前各自回填）时，保留一张（优先 approved → 最早 created_at → 最小 id），
 * 其余删除并广播事件；同时给保留卡广播一次全量 update，让缺这张卡的其他设备能补上。
 * @returns {{ok:boolean, groups:number, removed:number, kept:number}}
 */
/** 把某个设备在本机产生的未发布事件分配 server_seq（服务端对账后必须调用，否则 pull 看不到）。 */
function publishLocalEvents(db, device) {
  let seq = Number(db.prepare('SELECT COALESCE(MAX(server_seq), 0) n FROM card_events').get().n) || 0
  const rows = db.prepare('SELECT id FROM card_events WHERE device = ? AND server_seq IS NULL ORDER BY device_seq').all(String(device || ''))
  const upd = db.prepare('UPDATE card_events SET server_seq = ?, synced_at = ? WHERE id = ?')
  let n = 0
  for (const r of rows) { seq += 1; n += upd.run(seq, nowIso(), r.id).changes }
  return n
}

/** 把库里所有未发布事件（含服务端本机写入，device=local）分配 server_seq。 */
export function publishAllLocalEvents(root) {
  const db = getDb(root)
  let seq = Number(db.prepare('SELECT COALESCE(MAX(server_seq), 0) n FROM card_events').get().n) || 0
  const rows = db.prepare('SELECT id FROM card_events WHERE server_seq IS NULL ORDER BY id').all()
  const upd = db.prepare('UPDATE card_events SET server_seq = ?, synced_at = ? WHERE id = ?')
  let n = 0
  db.exec('BEGIN IMMEDIATE')
  try { for (const r of rows) { seq += 1; n += upd.run(seq, nowIso(), r.id).changes } db.exec('COMMIT') }
  catch (e) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } throw e }
  return n
}

export function publishDeviceEvents(root, device) {
  return publishLocalEvents(getDb(root), device)
}

export function reconcileContentDuplicates(root, device = '', { publish = false } = {}) {
  const db = getDb(root)
  const dev = String(device || deviceId())
  const rows = db.prepare(`SELECT id, uid, path, kind, title, tags, body, summary, status, source, reason,
      created_at, field_hlc, content_hash, 'cards' AS store FROM cards
    UNION ALL
    SELECT id, uid, path, kind, title, tags, body, summary, status, source, reason,
      created_at, field_hlc, content_hash, 'quarantine' AS store FROM quarantine`).all()
  const groups = new Map()
  for (const r of rows) {
    if (!r.content_hash || !r.uid) continue
    const list = groups.get(r.content_hash) || []
    list.push(r)
    groups.set(r.content_hash, list)
  }
  const dup = [...groups.values()].filter((g) => g.length > 1)
  if (!dup.length) return { ok: true, groups: 0, removed: 0, kept: 0 }
  const removed = []
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const g of dup) {
      const rank = (r) => (r.status === MAIN_STATUS ? 0 : r.status === 'pending' ? 1 : 2)
      g.sort((a, b) => rank(a) - rank(b) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || (Number(a.id) - Number(b.id)))
      const keeper = g[0]
      for (const loser of g.slice(1)) {
        recordSyncEvent(db, { uid: loser.uid, op: 'delete', patch: { permanent: true, reason: 'sync-reconcile' }, device: dev })
        db.prepare('DELETE FROM ' + loser.store + ' WHERE uid = ?').run(loser.uid)
        removed.push(loser.uid)
      }
      // 广播保留卡全量：缺这张卡（uid）的设备可以据此补建
      recordSyncEvent(db, {
        uid: keeper.uid, op: 'update', device: dev,
        patch: { path: keeper.path, kind: keeper.kind, title: keeper.title, body: keeper.body, tags: JSON.parse(keeper.tags || '[]'), summary: keeper.summary, source: keeper.source, reason: keeper.reason, status: keeper.status },
        fieldHlc: JSON.parse(keeper.field_hlc || '{}') || {},
      })
    }
    if (publish) publishLocalEvents(db, dev)
    db.exec('COMMIT')
  } catch (e) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } throw e }
  return { ok: true, groups: dup.length, removed: removed.length, kept: dup.length }
}

/**
 * P4a 全量快照：新设备首次同步时云端历史卡没有事件，pull 拉不到。
 * 按 uid 升序分页返回「卡当前状态」（当成 update 事件应用；未知 uid 会走 createRow 补建）。
 * @returns {{items:Array, nextCursor:string, hasMore:boolean}}
 */
export function snapshotOf(root, cursor = '', limit = 200) {
  const db = getDb(root)
  const n = Math.min(Math.max(Number(limit) || 200, 1), 1000)
  const after = String(cursor || '')
  const rows = db.prepare(`SELECT uid, path, kind, title, tags, body, summary, status, source, reason,
      created_at, deleted_at, field_hlc, 'cards' AS store FROM cards WHERE uid > ?
    UNION ALL
    SELECT uid, path, kind, title, tags, body, summary, status, source, reason,
      created_at, deleted_at, field_hlc, 'quarantine' AS store FROM quarantine WHERE uid > ?
    ORDER BY uid LIMIT ?`).all(after, after, n)
  const items = rows.map((r) => ({
    uid: r.uid,
    op: 'update',
    patch: {
      path: r.path, kind: r.kind, title: r.title, tags: parse(r.tags, []), body: r.body,
      summary: r.summary, status: r.status, source: r.source, reason: r.reason,
      created_at: r.created_at, deleted_at: r.deleted_at,
    },
    field_hlc: parse(r.field_hlc, {}),
    device: '',
    device_seq: null,
  }))
  return { items, nextCursor: items.length ? items[items.length - 1].uid : after, hasMore: items.length >= n }
}

/** 本库卡总数（含隔离区），用于判断「是否全新空库」。 */
export function vaultCardCount(root) {
  try {
    const db = getDb(root)
    return Number(db.prepare('SELECT (SELECT COUNT(*) FROM cards) + (SELECT COUNT(*) FROM quarantine) n').get().n) || 0
  } catch { return 0 }
}

/** P4b：设置页同步状态（一行数据）。 */
export function syncStatusOf(root, device = '') {
  const db = getDb(root)
  const dev = String(device || '')
  const pending = Number(db.prepare('SELECT COUNT(*) n FROM card_events WHERE device = ? AND server_seq IS NULL').get(dev).n) || 0
  const conflicts = Number(db.prepare("SELECT COUNT(*) n FROM quarantine WHERE source = 'sync-conflict' AND status = 'pending'").get().n) || 0
  const ev = db.prepare('SELECT COUNT(*) n, MAX(created_at) t FROM card_events').get()
  // 按设备拆开报积压（P0，2026-12-01 实测的坑）：
  // 只报**本设备**的 pending 会掩盖「别的设备遗留、永远推不出去」的孤儿事件 ——
  // 面板上 pending=0 一片健康，实际库里躺着 4.2 万条 server_seq 为空的记录。
  // 事件由 recordSyncEvent 按 deviceId() 落库，而 deviceId() 默认 'local'；
  // 同步循环用的却是浏览器下发的 deviceId，两者不一致时这些事件就再也没人推。
  let devices = []
  try {
    devices = db.prepare("SELECT device, COUNT(*) n, SUM(CASE WHEN server_seq IS NULL THEN 1 ELSE 0 END) unsent FROM card_events GROUP BY device ORDER BY unsent DESC").all()
      .map((r) => ({ device: String(r.device || ''), total: Number(r.n) || 0, unsent: Number(r.unsent) || 0 }))
  } catch { devices = [] }
  const pendingAll = devices.reduce((s, d) => s + d.unsent, 0)
  // 孤儿事件：别的设备留下、本设备永远不会推的事件。
  // **必须扣掉已归入死信的**：否则面板会一直显示「有 N 千条孤儿」，而它们其实已经处置过
  // （adoptOrphans 把不可重放的落进 sync_dlq，扫描时也排除了）—— 实测 2718 条被归案后
  // 面板仍报 2824，就是这个口径不一致。
  const dlqUids = new Set()
  try {
    for (const r of db.prepare("SELECT uid FROM sync_dlq WHERE state = 'new'").all()) dlqUids.add(String(r.uid))
  } catch { /* 老库无此表 */ }
  const orphanCount = (device) => {
    try {
      const rows = db.prepare('SELECT uid FROM card_events WHERE server_seq IS NULL AND device = ?').all(device)
      return rows.filter((r) => !dlqUids.has(String(r.uid))).length
    } catch { return 0 }
  }
  const orphanPending = devices
    .filter((d) => d.device !== dev)
    .reduce((s, d) => s + orphanCount(d.device), 0)
  let dlqNew = 0
  try { dlqNew = Number(db.prepare("SELECT COUNT(*) n FROM sync_dlq WHERE state = 'new'").get().n) || 0 } catch { dlqNew = 0 }
  return {
    device: dev,
    pending,
    // pending=0 但 pendingAll>0 = 本设备没有待推事件，库里却有别的设备的孤儿事件
    stalled: pending === 0 && pendingAll > 0,
    pendingAll,
    orphanPending,
    // 死信里还有多少条没处置（P4）：面板据此显示「有事件推不出去，需要处理」
    dlq: dlqNew,
    devices,
    conflicts,
    cursor: readCursor(root, dev),
    events: Number(ev.n) || 0,
    lastEventAt: String(ev.t || ''),
    ...digestOf(root),
  }
}

// ── P4：孤儿事件 → 要么安全重放，要么进死信 ────────────────────────────────
//
// 背景（实测）：库里堆了 4.2 万条 `server_seq IS NULL` 的事件，但它们的 `device`
// 与当前设备不一致（`recordSyncEvent` 用 deviceId() 落库，同步循环推的是浏览器下发的
// device id）——两条口径对不上，这些事件**永远不会被推出去**，而面板 pending=0 一片健康。
//
// 处置原则（业主口径「只放行 approved 方向的重放」）：
//   · 可以自动接管的：create/update 且目标状态是 approved —— 重放最多是把已经审核通过的
//     内容再推一遍，幂等，不会复活任何东西；
//   · 不能自动接管的：delete / restore / 目标状态为 pending/rejected/deleted ——
//     放行它们等于绕过审核或复活已删卡，一律进死信，等人决定。

const DLQ_REPLAYABLE = (ev) => {
  const op = String((ev && ev.op) || '')
  const st = String((ev && ev.patch && ev.patch.status) || '')
  if (op !== 'create' && op !== 'update') return { ok: false, code: 'op-not-replayable', reason: 'op=' + (op || '空') + ' 不在可重放白名单（只放行 create/update）' }
  if (st && st !== 'approved') return { ok: false, code: 'status-not-approved', reason: '目标状态是 ' + st + '，放行等于绕过审核或复活已删卡' }
  return { ok: true, code: '', reason: '' }
}

/** 列出孤儿事件（别的设备留下、永远不会被本设备推出的事件）。 */
export function listOrphans(root, device = '', { limit = 200 } = {}) {
  const db = getDb(root)
  const dev = String(device || '')
  try {
    const rows = db.prepare("SELECT uid, device, op, patch, created_at, server_seq FROM card_events WHERE server_seq IS NULL AND device <> ? AND uid NOT IN (SELECT uid FROM sync_dlq WHERE state = 'new') ORDER BY id ASC LIMIT ?").all(dev, Number(limit) || 200)
    return rows.map((r) => ({ uid: r.uid, device: r.device, op: r.op, patch: parse(r.patch, {}), created_at: r.created_at }))
  } catch { return [] }
}

function pushDlq(db, ev, code, reason) {
  try {
    db.prepare(`INSERT INTO sync_dlq (uid, device, op, patch, reason, reason_code, state)
      VALUES (?, ?, ?, ?, ?, ?, 'new')
      ON CONFLICT(uid, reason_code) DO UPDATE SET updated_at = datetime('now'), reason = excluded.reason`)
      .run(String(ev.uid || ''), String(ev.device || ''), String(ev.op || ''), JSON.stringify(ev.patch || {}), reason, code)
    return true
  } catch { return false }
}

/**
 * 接管孤儿事件：可重放的把 device 改成本设备（下一轮同步自然推出），
 * 不可重放的落死信。默认 dryRun —— 这东西会改 4 万行，必须显式确认。
 */
export function adoptOrphans(root, device, { limit = 500, dryRun = true } = {}) {
  const db = getDb(root)
  const dev = String(device || '')
  if (!dev) return { ok: false, error: 'device 为空' }
  const rows = db.prepare("SELECT uid, device, op, patch, created_at FROM card_events WHERE server_seq IS NULL AND device <> ? AND uid NOT IN (SELECT uid FROM sync_dlq WHERE state = 'new') ORDER BY id ASC LIMIT ?").all(dev, Number(limit) || 500)
  const adoptable = []
  const dead = []
  for (const r of rows) {
    const ev = { uid: r.uid, device: r.device, op: r.op, patch: parse(r.patch, {}) }
    const verdict = DLQ_REPLAYABLE(ev)
    if (verdict.ok) adoptable.push(ev)
    else dead.push({ ev, code: verdict.code, reason: verdict.reason })
  }
  if (dryRun) return { ok: true, dryRun: true, scanned: rows.length, adoptable: adoptable.length, dead: dead.length, sample: dead.slice(0, 5).map((d) => ({ uid: d.ev.uid, op: d.ev.op, code: d.code, reason: d.reason })) }

  let adopted = 0
  let parked = 0
  const upd = db.prepare('UPDATE card_events SET device = ? WHERE uid = ? AND server_seq IS NULL AND device <> ?')
  for (const ev of adoptable) { try { adopted += upd.run(dev, ev.uid, dev).changes || 0 } catch { /* 单条失败不影响其余 */ } }
  for (const d of dead) { if (pushDlq(db, d.ev, d.code, d.reason)) parked++ }
  return { ok: true, dryRun: false, scanned: rows.length, adopted, parked, dead: dead.length }
}

/** 死信列表（new=待处置，replayed=已重放，dropped=人工判定不再处理）。 */
export function listDlq(root, { state = '', limit = 200 } = {}) {
  const db = getDb(root)
  try {
    const sql = state
      ? "SELECT * FROM sync_dlq WHERE state = ? ORDER BY id DESC LIMIT ?"
      : "SELECT * FROM sync_dlq ORDER BY id DESC LIMIT ?"
    const rows = state ? db.prepare(sql).all(String(state), Number(limit) || 200) : db.prepare(sql).all(Number(limit) || 200)
    return rows.map((r) => ({ id: r.id, uid: r.uid, device: r.device, op: r.op, patch: parse(r.patch, {}), reason: r.reason, reason_code: r.reason_code, state: r.state, created_at: r.created_at }))
  } catch { return [] }
}

/**
 * 重放死信：把卡的 device 改成本设备让它重新排队（默认只处理 new，默认 dryRun）。
 * 判定仍然走同一套白名单 —— 「人工点了重放」不等于「可以绕过审核」。
 */
export function replayDlq(root, device, { ids = [], state = 'new', limit = 200, dryRun = true } = {}) {
  const db = getDb(root)
  const dev = String(device || '')
  if (!dev) return { ok: false, error: 'device 为空' }
  const rows = (Array.isArray(ids) && ids.length)
    ? db.prepare('SELECT * FROM sync_dlq WHERE id IN (' + ids.map(() => '?').join(',') + ')').all(...ids.map(Number))
    : db.prepare('SELECT * FROM sync_dlq WHERE state = ? ORDER BY id ASC LIMIT ?').all(String(state), Number(limit) || 200)
  const replay = []
  const refuse = []
  for (const r of rows) {
    const ev = { uid: r.uid, device: r.device, op: r.op, patch: parse(r.patch, {}) }
    const verdict = DLQ_REPLAYABLE(ev)
    if (verdict.ok) replay.push(r)
    else refuse.push({ id: r.id, uid: r.uid, code: verdict.code, reason: verdict.reason })
  }
  if (dryRun) return { ok: true, dryRun: true, scanned: rows.length, replayable: replay.length, refused: refuse.length, sampleRefused: refuse.slice(0, 5) }

  let replayed = 0
  const upd = db.prepare('UPDATE card_events SET device = ? WHERE uid = ? AND server_seq IS NULL')
  const mark = db.prepare("UPDATE sync_dlq SET state = 'replayed', updated_at = datetime('now') WHERE id = ?")
  for (const r of replay) { try { upd.run(dev, r.uid); mark.run(r.id); replayed++ } catch { /* 单条失败 */ } }
  for (const x of refuse) { try { db.prepare("UPDATE sync_dlq SET state = 'new', updated_at = datetime('now'), reason = ? WHERE id = ?").run(x.reason, x.id) } catch { /* 忽略 */ } }
  return { ok: true, dryRun: false, scanned: rows.length, replayed, refused: refuse.length }
}

/**
 * P5a 设备心跳 + 对齐任务：设备上报 cursor/digest，与服务端摘要比对；
 * 不一致就登记一条 align 任务（幂等：同一设备只保留一条 pending）。
 */
export function recordDeviceHello(root, { device = '', cursor = 0, digest = '', pending = 0 } = {}) {
  const db = getDb(root)
  const dev = String(device || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64)
  if (!dev) return { ok: false, error: 'device 为空' }
  const now = nowIso()
  const cur = Number(cursor) || 0
  db.prepare(`INSERT INTO sync_devices (device, last_seen, cursor, digest, pending) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(device) DO UPDATE SET last_seen = excluded.last_seen, cursor = excluded.cursor, digest = excluded.digest, pending = excluded.pending`)
    .run(dev, now, cur, String(digest || ''), Number(pending) || 0)
  const server = digestOf(root)
  const mismatch = Boolean(digest) && String(digest) !== server.digest
  let task = null
  if (mismatch) {
    const exist = db.prepare("SELECT * FROM sync_tasks WHERE device = ? AND state = 'pending' ORDER BY id DESC LIMIT 1").get(dev)
    if (exist) task = exist
    else {
      const r = db.prepare("INSERT INTO sync_tasks (device, kind, state) VALUES (?, 'align', 'pending')").run(dev)
      task = db.prepare('SELECT * FROM sync_tasks WHERE id = ?').get(r.lastInsertRowid)
    }
  }
  return { ok: true, device: dev, serverDigest: server.digest, serverCount: server.count, mismatch, task }
}

/** 设备完成对齐后把任务标 done（幂等）。 */
export function completeSyncTask(root, id, { ok = true, error = '' } = {}) {
  const db = getDb(root)
  const n = Number(id)
  if (!Number.isFinite(n)) return { ok: false }
  const row = db.prepare('SELECT * FROM sync_tasks WHERE id = ?').get(n)
  if (!row) return { ok: false }
  db.prepare("UPDATE sync_tasks SET state = ?, attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?")
    .run(ok ? 'done' : 'failed', String(error || ''), nowIso(), n)
  return { ok: true }
}

export function listSyncTasks(root, { state = '' } = {}) {
  const db = getDb(root)
  const rows = state
    ? db.prepare('SELECT * FROM sync_tasks WHERE state = ? ORDER BY id DESC LIMIT 200').all(String(state))
    : db.prepare('SELECT * FROM sync_tasks ORDER BY id DESC LIMIT 200').all()
  return { ok: true, tasks: rows }
}

/**
 * P5b 事件日志 GC：只删「已被服务端确认（server_seq 非空）」且超过 keepDays 的事件；
 * 未同步/在途事件一律保留。返回值给出删除数量。
 */
export function compactEvents(root, { keepDays = 30, maxPerRun = 5000 } = {}) {
  const db = getDb(root)
  const days = Math.max(1, Number(keepDays) || 30)
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19)
  const rows = db.prepare('SELECT id FROM card_events WHERE server_seq IS NOT NULL AND created_at < ? LIMIT ?').all(cutoff, Math.max(1, Number(maxPerRun) || 5000))
  if (!rows.length) return { ok: true, removed: 0 }
  const del = db.prepare('DELETE FROM card_events WHERE id = ?')
  db.exec('BEGIN IMMEDIATE')
  try { for (const r of rows) del.run(r.id); db.exec('COMMIT') } catch (e) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } throw e }
  return { ok: true, removed: rows.length, cutoff }
}
