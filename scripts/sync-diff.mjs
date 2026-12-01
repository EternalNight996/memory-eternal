#!/usr/bin/env node
/**
 * sync-diff —— 本地库 vs 云端库的**状态对账**。
 *
 * 老实现是「两边各导一次全库再比 content_hash」。1.1 万张卡带正文导出约 30MB，
 * 线上会直接 ECONNRESET（2026-12-01 实测：fetch 阶段就挂）。
 * 也**不能**逐张探测云端（云端 rpm=150，逐张探测 90 张就打满 → 429）。
 * 现在走本机实例的 /api/sync/status-diff：分页读云端列表接口，24 个请求读全 1.1 万卡状态。
 *
 * 用法：
 *   node scripts/sync-diff.mjs                    # 人类可读摘要（只读）
 *   node scripts/sync-diff.mjs --json             # JSON（给脚本/CI 用）
 *   node scripts/sync-diff.mjs --limit 50         # 明细条数
 *   node scripts/sync-diff.mjs --apply            # 合并（dryRun：只打印计划，不动数据）
 *   node scripts/sync-diff.mjs --apply --yes      # 真的合并（只向「已审核」收敛，不删卡）
 *   node scripts/sync-diff.mjs --local http://127.0.0.1:7999/memory-eternal/api
 *
 * 前置：本机实例在跑（默认 7999），且设置里已是云端模式（服务端读 $DSH_HOME 的连接文件）。
 */
const args = process.argv.slice(2)
const opt = (name, def = '') => {
  const i = args.indexOf('--' + name)
  return i >= 0 ? String(args[i + 1] || '') : def
}
const asJson = args.includes('--json')
const apply = args.includes('--apply')
const yes = args.includes('--yes')
const limit = Math.max(1, Number(opt('limit', '30')) || 30)
const localBase = opt('local', 'http://127.0.0.1:7999/memory-eternal/api').replace(/\/+$/, '')

function fail(msg) {
  console.error('sync-diff:', msg)
  process.exit(2)
}

const j = async (r) => {
  const t = await r.text()
  try { return JSON.parse(t) } catch { return { ok: false, error: 'HTTP ' + r.status + ' ' + t.slice(0, 160) } }
}

let diff
try {
  const r = await fetch(localBase + '/sync/status-diff?limit=' + limit, { signal: AbortSignal.timeout(180000) })
  diff = await j(r)
} catch (e) {
  fail('连不上本机实例（先确认它在跑：node lib/web.js --port 7999）：' + String((e && e.message) || e))
}
if (!diff || diff.ok === false) fail(String((diff && diff.error) || '对账失败') + (diff && diff.code ? '（' + diff.code + '）' : ''))

if (asJson) {
  console.log(JSON.stringify(diff, null, 2))
} else {
  const c = diff.counts || {}
  console.log('设备: ' + (diff.device || '(空)') + '  云端: ' + (diff.cloud || '(空)') + '  ' + String(diff.at || ''))
  console.log('本地: approved=' + (c.localApproved || 0) + ' pending=' + (c.localPending || 0) + ' rejected=' + (c.localRejected || 0))
  console.log('云端: approved=' + (c.cloudApproved || 0) + ' pending=' + (c.cloudPending || 0) + ' rejected=' + (c.cloudRejected || 0) + ' 回收站=' + (c.cloudDeleted || 0))
  console.log('—— 状态差异 ' + (diff.entryTotal || 0) + ' 条（云端请求 ' + (c.requests || 0) + ' 次）')
  console.log('   云端待审 / 本地已批准: ' + (c.cloudPendingLocalApproved || 0) + '（要在云端批准）')
  console.log('   本地待审 / 云端已批准: ' + (c.localPendingCloudApproved || 0) + '（要在本地批准）')
  console.log('   云端缺卡（本机有、云端没有）: ' + (c.localOnly || 0) + '（人工决定上传/忽略）')
  console.log('   其它状态组合（驳回/回收站/标题多义，不自动处理）: ' + (c.manual || 0))
  console.log('   云端独有（云端有、本机没有）: ' + (c.cloudOnly || 0))
  console.log('   身份说明: 两侧路径不同、靠「标题+摘要」认出 ' + (c.matchedByContent || 0) + ' 张；只靠标题 ' + (c.matchedByTitle || 0) + ' 张；同名多副本无法确定 ' + (c.ambiguous || 0) + ' 张')
  const list = Array.isArray(diff.entries) ? diff.entries : []
  if (list.length) {
    console.log('\n明细（前 ' + list.length + ' 条 / 共 ' + (diff.entryTotal || 0) + '）：')
    for (const e of list) console.log('  - [' + String(e.local) + ' → ' + String(e.cloud) + '] ' + e.action + '  ' + (e.title || e.path) + '\n    ' + e.path)
  }
  console.log('\n' + String(diff.note || ''))
}

if (apply) {
  const body = { all: true, dryRun: !yes, limit: Math.max(1, Number(limit) || 200) }
  const r = await fetch(localBase + '/sync/status-merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  })
  const out = await j(r)
  if (!out || out.ok === false) fail(String((out && out.error) || '合并失败'))
  if (asJson) {
    console.log(JSON.stringify(out, null, 2))
  } else if (out.dryRun) {
    console.log('\n[dryRun] 计划合并 ' + (out.willWrite || 0) + ' 张（共 ' + (out.total || 0) + ' 条候选）。加 --yes 才真正写入。')
    for (const p of (out.planned || []).slice(0, 30)) console.log('  · ' + p.action + '  ' + (p.path || ''))
  } else {
    console.log('\n已合并：应用 ' + (out.applied || 0) + ' 张，失败 ' + (out.failed || 0) + ' 张，事件推送 ' + (out.pushed || 0) + ' 条' + (out.pushError ? '（推送失败：' + out.pushError + '）' : ''))
    for (const p of (out.results || []).filter((x) => !x.ok && !x.skipped).slice(0, 10)) console.log('  ✗ ' + (p.path || '') + '：' + (p.error || ''))
  }
}
