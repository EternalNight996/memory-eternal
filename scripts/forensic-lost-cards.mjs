#!/usr/bin/env node
// 丢卡取证（对齐 2026-12-12 反馈）：按**时间窗**核对「发号数」与「落库行数」。
//
// 为什么不做「1..seq 全必须在」：id 也会被删除、合并、回收站清理正常消耗，
// 那样算出来满屏都是"缺失"，等于没结论。
//
// 正确判据：在一段时间窗内，
//     发号增量（seq 的净增） > 该窗口内新增的行数（cards + quarantine）
// 差值就是**这段时间里发号但没落库的卡** —— 反馈里的三次正是这种形态。
//
// 用法：
//   node scripts/forensic-lost-cards.mjs <库目录|.db> --since="2026-12-12 08:00" --until="2026-12-12 09:10"
//   node scripts/forensic-lost-cards.mjs <库目录|.db>            # 默认看最近 24 小时
//   node scripts/forensic-lost-cards.mjs <库目录|.db> --all      # 全量分桶（按天）
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const argv = process.argv.slice(2)
const arg = argv.find((a) => !a.startsWith('--')) || ''
if (!arg) {
  console.error('用法：node scripts/forensic-lost-cards.mjs <库目录|.db> [--since=..] [--until=..] [--all]')
  process.exit(2)
}
const opt = (name) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.split('=').slice(1).join('=') : ''
}
const file = arg.endsWith('.db') ? arg : path.join(arg, 'memory-eternal.db')
if (!fs.existsSync(file)) { console.error('找不到库文件：' + file); process.exit(2) }

const db = new DatabaseSync(file, { readOnly: true })
const one = (sql, ...p) => { try { return db.prepare(sql).get(...p) } catch { return null } }
const all = (sql, ...p) => { try { return db.prepare(sql).all(...p) } catch { return [] } }

const seqNow = Number((one("SELECT seq FROM card_sequence WHERE name='card'") || {}).seq) || 0
const nCards = Number((one('SELECT COUNT(*) n FROM cards') || {}).n) || 0
const nQ = Number((one('SELECT COUNT(*) n FROM quarantine') || {}).n) || 0
const nEv = Number((one('SELECT COUNT(*) n FROM card_events') || {}).n) || 0
const nLedger = Number((one('SELECT COUNT(*) n FROM ledger') || {}).n) || 0
console.log('库文件 =', file)
console.log('journal_mode =', (one('PRAGMA journal_mode') || {}).journal_mode, '| WAL 大小 =', (() => {
  try { return (fs.statSync(file + '-wal').size / 1024).toFixed(0) + ' KB' } catch { return '无' }
})())
console.log(`seq=${seqNow} cards=${nCards} quarantine=${nQ} card_events=${nEv} ledger=${nLedger}`)

const parse = (s, fallback) => {
  if (!s) return fallback
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? fallback : d
}
const until = parse(opt('until'), new Date())
const since = parse(opt('since'), new Date(until.getTime() - 86400000))
console.log('\n时间窗 =', since.toISOString(), '→', until.toISOString())

/** 该窗口内新增的行（按 created_at 文本比，两种格式都吃） */
const rowsInWindow = (table) => all(
  'SELECT id, path, status, created_at FROM ' + table + ' WHERE created_at >= ? AND created_at <= ? ORDER BY id',
  since.toISOString(), until.toISOString(),
)

const cIn = rowsInWindow('cards')
const qIn = rowsInWindow('quarantine')
const added = cIn.length + qIn.length
const idsIn = [...cIn, ...qIn].map((r) => Number(r.id)).filter((n) => Number.isFinite(n))
const maxId = idsIn.length ? Math.max(...idsIn) : 0
// 窗口起点之前的发号数：窗口内出现的最大 id 减去窗口内新增行数（粗略但足够定性）
const seqAtStart = maxId ? maxId - added : seqNow
const delta = seqNow - Math.max(0, seqAtStart)

console.log('窗口内新增行 =', added, '（cards ' + cIn.length + ' / quarantine ' + qIn.length + '）')
console.log('发号净增（估） =', delta, '| 窗口内最大 id =', maxId)

const lost = delta - added
console.log('\n结论：' + (lost > 0
  ? '本窗口有 ' + lost + ' 个号发出后没落库 ❌（就是反馈里的形态）'
  : '本窗口发号与落库同步 ✅（没有丢卡迹象）'))

if (lost > 0) {
  // 把缺失的 id 精确算出来：窗口内 id 集合 + 发号区间
  const have = new Set()
  for (const t of ['cards', 'quarantine']) for (const r of all('SELECT id FROM ' + t)) have.add(Number(r.id))
  const lo = Math.max(1, seqNow - Math.max(delta, added) - 5)
  const gaps = []
  for (let i = lo; i <= seqNow; i++) if (!have.has(i)) gaps.push(i)
  if (gaps.length) console.log('可疑 id（区间尾部）：' + gaps.slice(-Math.min(gaps.length, 20)).join(', '))
  console.log('\n对照证据：')
  const ev = Number((one('SELECT COUNT(*) n FROM card_events WHERE created_at >= ? AND created_at <= ?', since.toISOString(), until.toISOString()) || {}).n) || 0
  const au = Number((one('SELECT COUNT(*) n FROM audit_log WHERE created_at >= ? AND created_at <= ?', since.toISOString(), until.toISOString()) || {}).n) || 0
  const lg = Number((one('SELECT COUNT(*) n FROM ledger WHERE ts >= ? AND ts <= ?', since.getTime(), until.getTime()) || {}).n) || 0
  console.log('  card_events 事件 =', ev, '| audit_log =', au, '| ledger 条数 =', lg)
  console.log(ev === 0 && au === 0
    ? '  → 事件与审核都为空：这些写卡**没有走到事件记录**，即事务未完成（连接/事务问题）'
    : '  → 有事件/审核痕迹：更可能是写完后行被搬走或删除，查 audit_log 与 recycle')
}

if (argv.includes('--all')) {
  console.log('\n按天分桶（发号 - 落库，正数=当天丢了这么多号）：')
  const days = all("SELECT substr(created_at,1,10) d, COUNT(*) n FROM quarantine GROUP BY d ORDER BY d DESC LIMIT 30")
  for (const row of days) {
    const c = Number((one('SELECT COUNT(*) n FROM cards WHERE substr(created_at,1,10) = ?', row.d) || {}).n) || 0
    const mx = Number((one('SELECT MAX(id) n FROM quarantine WHERE substr(created_at,1,10) = ?', row.d) || {}).n) || 0
    console.log('  ' + row.d + '  新增行 ' + (row.n + c) + '  当日最大 id ' + mx)
  }
}
db.close()
