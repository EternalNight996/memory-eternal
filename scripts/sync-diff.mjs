#!/usr/bin/env node
/**
 * sync-diff —— 本地库 vs 云端库的**只读**对账。
 *
 * 用途：同步通道修好后，剩下的差异通常是「状态/hash 表示」而不是内容缺失。
 * 这个脚本不写任何库，只输出分类计数与样本，供人工决定下一步。
 *
 * 用法：
 *   node scripts/sync-diff.mjs                 # 人类可读摘要
 *   node scripts/sync-diff.mjs --json          # JSON
 *   node scripts/sync-diff.mjs --limit 50      # 样本条数
 *   node scripts/sync-diff.mjs --local http://127.0.0.1:7999/memory-eternal/api
 *
 * 环境：读取 $DSH_HOME/memory-eternal-cloud-conn.json（默认 ~/.dsh）拿 url/token。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, def = '') => {
  const i = args.indexOf('--' + name)
  return i >= 0 ? String(args[i + 1] || '') : def
}
const asJson = args.includes('--json')
const limit = Math.max(1, Number(opt('limit', '20')) || 20)
const localBase = opt('local', 'http://127.0.0.1:7999/memory-eternal/api').replace(/\/+$/, '')
const home = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh')
const connPath = path.join(home, 'memory-eternal-cloud-conn.json')

function fail(msg) {
  console.error('sync-diff:', msg)
  process.exit(2)
}

let conn
try { conn = JSON.parse(fs.readFileSync(connPath, 'utf8')) } catch { fail('读不到 ' + connPath) }
if (!conn.token || !conn.url) fail('云端连接缺少 url/token')

const cloudBase = String(conn.url).replace(/\/+$/, '') + '/api'
const H = { Authorization: 'Bearer ' + conn.token }

const j = async (r) => {
  const t = await r.text()
  try { return JSON.parse(t) } catch { return { raw: t.slice(0, 200) } }
}

const get = async (url, headers) => {
  const r = await fetch(url, { headers })
  const d = await j(r)
  if (!r.ok || d.ok === false) fail('请求失败 ' + url + ' → HTTP ' + r.status + ' ' + String(d.error || d.raw || ''))
  return d
}

// 两边都带 pending（待审在隔离区，includePending=1 才导得出来）
const [local, cloud] = await Promise.all([
  get(localBase + '/vaults/export?includePending=1'),
  get(cloudBase + '/vaults/export?includePending=1', H),
])
const lc = Array.isArray(local.cards) ? local.cards : []
const cc = Array.isArray(cloud.cards) ? cloud.cards : []
const key = (c) => String(c.content_hash || '') || ('t:' + String(c.title || ''))
const status = (c) => String(c.status || 'approved')

const lm = new Map(lc.map((c) => [key(c), c]))
const cm = new Map(cc.map((c) => [key(c), c]))

const both = []
const localOnly = []
const cloudOnly = []
const statusDiff = []
for (const [k, c] of lm) {
  const o = cm.get(k)
  if (!o) localOnly.push(c)
  else {
    both.push([c, o])
    if (status(c) !== status(o)) statusDiff.push({ hash: k, local: status(c), cloud: status(o), title: c.title || o.title || '', path: c.path || o.path || '' })
  }
}
for (const [k, c] of cm) if (!lm.has(k)) cloudOnly.push(c)

const sample = (arr) => arr.slice(0, limit).map((c) => ({ title: String(c.title || '').slice(0, 60), path: String(c.path || '').slice(0, 80), status: status(c) }))
const out = {
  ok: true,
  local: { total: lc.length, approved: lc.filter((c) => status(c) === 'approved').length, pending: lc.filter((c) => status(c) === 'pending').length },
  cloud: { total: cc.length, approved: cc.filter((c) => status(c) === 'approved').length, pending: cc.filter((c) => status(c) === 'pending').length },
  both: both.length,
  localOnly: { n: localOnly.length, sample: sample(localOnly) },
  cloudOnly: { n: cloudOnly.length, sample: sample(cloudOnly) },
  statusDiff: { n: statusDiff.length, sample: statusDiff.slice(0, limit) },
  note: '只读对账；不写库、不删卡。状态差异需人工确认后再决定方向。',
}

if (asJson) {
  console.log(JSON.stringify(out, null, 2))
} else {
  console.log('本地: total=' + out.local.total + ' approved=' + out.local.approved + ' pending=' + out.local.pending)
  console.log('云端: total=' + out.cloud.total + ' approved=' + out.cloud.approved + ' pending=' + out.cloud.pending)
  console.log('两边都有: ' + out.both)
  console.log('本地独有: ' + out.localOnly.n)
  console.log('云端独有: ' + out.cloudOnly.n)
  console.log('状态不同: ' + out.statusDiff.n)
  if (out.cloudOnly.n) {
    console.log('\n云端独有样本:')
    for (const x of out.cloudOnly.sample) console.log('  - [' + x.status + '] ' + x.title + '  ' + x.path)
  }
  if (out.localOnly.n) {
    console.log('\n本地独有样本:')
    for (const x of out.localOnly.sample) console.log('  - [' + x.status + '] ' + x.title + '  ' + x.path)
  }
  if (out.statusDiff.n) {
    console.log('\n状态差异样本:')
    for (const x of out.statusDiff.sample) console.log('  - 本地=' + x.local + ' 云端=' + x.cloud + '  ' + x.title + '  ' + x.path)
  }
  console.log('\n' + out.note)
}
