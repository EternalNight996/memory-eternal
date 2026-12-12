#!/usr/bin/env node
// 找卡：在一个 DSH 主目录下**所有** memory-eternal.db（含宿主空间库）里找某段文字。
//
// 为什么需要它（20261212 丢卡反馈的排查诉求）：
//   症状是「日志说写成功、目标库里没有、连 ledger/card_events 都没有」。
//   这三张表同时为空，最常见的解释不是"写入丢了"，而是**写进了另一个库**
//   （别的 vault 根 / 宿主空间库 / memory-vault-mem-purge 这类副本）。
//   这个脚本一次扫全，能直接回答"那张卡到底在哪"。
//
// 用法：
//   node scripts/find-card.mjs "记忆核心丢卡事故"
//   node scripts/find-card.mjs "关键词" --home "C:\Users\76393\.dsh"
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const argv = process.argv.slice(2)
const needle = argv.find((a) => !a.startsWith('--')) || ''
if (!needle.trim()) {
  console.error('用法：node scripts/find-card.mjs "<要找的文字>" [--home <DSH 主目录>]')
  process.exit(2)
}
const homeArg = (argv.find((a) => a.startsWith('--home=')) || '').split('=').slice(1).join('=')
const home = homeArg || String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh')

const walk = (dir, out = [], depth = 0) => {
  if (depth > 6) return out
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      walk(full, out, depth + 1)
    } else if (e.name === 'memory-eternal.db') out.push(full)
  }
  return out
}

const dbs = walk(home)
console.log('扫描根 =', home)
console.log('找到库文件', dbs.length, '个')

const q = String(needle).trim()
let hits = 0
for (const file of dbs) {
  let db = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const rel = path.relative(home, file)
    for (const table of ['cards', 'quarantine']) {
      let rows = []
      try {
        rows = db.prepare(
          'SELECT id, path, title, status, created_at FROM ' + table + ' WHERE title LIKE ? OR body LIKE ? LIMIT 5',
        ).all('%' + q + '%', '%' + q + '%')
      } catch { rows = [] }
      for (const r of rows) {
        hits++
        console.log('  ✔ ' + rel + '  [' + table + '] id=' + r.id + ' ' + r.status + ' ' + r.created_at + '  ' + r.path)
        console.log('      ' + String(r.title || '').slice(0, 80))
      }
    }
    // 顺带报告账本与同步事件的落点，便于判断"是不是整条写入都没发生"
    const led = (() => { try { return db.prepare('SELECT COUNT(*) n FROM ledger').get().n } catch { return -1 } })()
    const ev = (() => { try { return db.prepare('SELECT COUNT(*) n FROM card_events').get().n } catch { return -1 } })()
    const seq = (() => { try { return db.prepare("SELECT seq FROM card_sequence WHERE name='card'").get().seq } catch { return -1 } })()
    console.log('    ' + rel + '  seq=' + seq + ' ledger=' + led + ' card_events=' + ev)
  } catch (e) {
    console.log('  ! ' + path.relative(home, file) + ' 打不开：' + String((e && e.message) || e).slice(0, 80))
  } finally {
    try { if (db) db.close() } catch { /* 忽略 */ }
  }
}

console.log('\n命中 ' + hits + ' 处')
if (!hits) {
  console.log('所有库里都没有这段文字 → 更可能是"写入未完成"，用 forensic-lost-cards.mjs 看时间窗内的发号差')
} else {
  console.log('命中在哪个库，就说明那次写入的根目录是那个库所在的库根（而不是你以为的那个）')
}
