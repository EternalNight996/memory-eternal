// 空间归档：整文件夹 → zip；还原时校验后替换（v2）。
//
// 业主口径：备份还原按空间分别导出整个文件夹并压缩 zip。
// 一次导出 = 一个空间：一致性快照 db（VACUUM INTO，经 backupDb）+ 历史 backups/ + manifest.json。
// 还原顺序：校验 manifest → 校验 SQLite → 关连接 → 旧库改名留证 → 落新库 → 重开校验；任一步失败回滚。
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeZip, readZip } from './zip.js'
import { backupDb, dbFileIn, closeDb, probeDbFile, getDb } from './db.js'
import { listAgents, agentSpaceRoot, spacesRoot, PRIMARY_SPACE } from './agent-registry.js'

export function spaceRootOf(publicRoot, name, env = process.env) {
  const want = String(name || '').trim()
  if (!want) return ''
  if (want === PRIMARY_SPACE) return publicRoot
  const reg = listAgents(publicRoot).find((a) => a.name === want && !a.revokedAt)
  if (!reg) return ''
  return agentSpaceRoot(want, env).root
}

/** 导出：返回 { ok, name, buf, bytes, manifest } */
export async function exportSpaceZip(publicRoot, name, { env = process.env, keepDays = 30, includeHistory = false } = {}) {
  const root = spaceRootOf(publicRoot, name, env)
  if (!root) return { ok: false, error: '空间不存在或未登记: ' + name }
  if (!fs.existsSync(root)) return { ok: false, error: '空间目录不存在: ' + root }
  let snap
  try { snap = await backupDb(root, { keepDays }) } catch (e) { return { ok: false, error: '快照失败: ' + String((e && e.message) || e) } }
  if (!snap || !snap.ok || !snap.path) return { ok: false, error: '快照失败: ' + ((snap && snap.error) || '未知') }
  const entries = []
  try {
    entries.push({ name: path.basename(root) + '/' + path.basename(snap.path), data: fs.readFileSync(snap.path) })
  } catch (e) { return { ok: false, error: '读快照失败: ' + String((e && e.message) || e) } }
  // 历史备份默认**不打包**：主库 200MB 时，带上 20 份历史备份会让 zip 从 200MB 涨到 370MB、
  // 服务端要在内存里同时压 db + 全部备份（实测 368MB / 单次导出 25 秒）。
  // 需要时间线回滚的人显式要：?history=1。
  try {
    if (!includeHistory) throw new Error('skip')
    const bdir = path.join(root, 'backups')
    for (const f of fs.readdirSync(bdir).slice(-20)) {
      const fp = path.join(bdir, f)
      try { if (fs.statSync(fp).isFile()) entries.push({ name: path.basename(root) + '/backups/' + f, data: fs.readFileSync(fp) }) } catch { /* 单个文件失败跳过 */ }
    }
  } catch { /* 没有 backups 目录 */ }
  const manifest = {
    format: 'memory-eternal-space-zip',
    formatVersion: 1,
    space: String(name),
    exportedAt: new Date().toISOString(),
    dbFile: path.basename(snap.path),
    cards: snap.cards || 0,
  }
  entries.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })
  const buf = makeZip(entries)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return { ok: true, name: String(name), buf, bytes: buf.length, manifest, file: name + '-' + stamp + '.zip' }
}

/** 还原：把 zip 里的库文件写回目标空间（旧库改名留证；失败回滚）。 */
/**
 * issue #75：还原前确认「没有别的连接持有这个库」。
 *
 * 为什么不能只靠 closeDb(root)：那只关掉**本进程**的句柄。GUI 宿主（另一个进程）手里
 * 还攥着旧 inode，rename 之后它的写入会静默落到 .bak —— 用户看到的就是「沉淀全消失」。
 * 这里用 SQLite 自己的排它锁来问「有没有别人」，跨平台、不依赖 lsof。
 */
function assertExclusiveForRestore(target) {
  let db = null
  try {
    db = new DatabaseSync(target)
    try { db.exec('PRAGMA locking_mode=EXCLUSIVE') } catch { /* 老版本忽略 */ }
    db.exec('BEGIN EXCLUSIVE')
    db.exec('ROLLBACK')
    return { ok: true }
  } catch (e) {
    const msg = String((e && e.message) || e)
    const busy = /busy|locked/i.test(msg)
    return busy
      ? {
        ok: false,
        code: 'DB_HELD_BY_OTHER',
        error: '目标库正被另一个进程占用（多半是 DeepSeek Harness 主程序还开着这个库）',
        hint: '请**完全退出 DeepSeek Harness**（不是最小化、不是关面板）后重试还原；'
          + '或让该进程释放连接再试。这样做是为了避免还原后「新卡写进 .bak、看起来全丢了」。',
      }
      : { ok: false, code: 'DB_PROBE_FAILED', error: '无法确认目标库是否被占用：' + msg }
  } finally {
    try { db && db.close() } catch { /* 忽略 */ }
  }
}

/** 盯一个文件在 ms 毫秒内是否还在长大（= 还有连接在写这个 inode）。 */
function watchFileGrowth(file, ms = 1200) {
  const sizeOf = (f) => { try { return fs.statSync(f).size } catch { return -1 } }
  return new Promise((resolve) => {
    const start = sizeOf(file)
    if (start < 0) return resolve({ exists: false, grew: false })
    setTimeout(() => {
      const end = sizeOf(file)
      resolve({ exists: true, from: start, to: end, grew: end > start })
    }, ms)
  })
}

export async function importSpaceZip(publicRoot, buf, { env = process.env } = {}) {
  let entries = []
  try { entries = readZip(buf) } catch (e) { return { ok: false, error: '不是有效 zip: ' + String((e && e.message) || e) } }
  const manRaw = entries.find((e) => e.name === 'manifest.json')
  let manifest = null
  try { manifest = manRaw ? JSON.parse(manRaw.data.toString('utf8')) : null } catch { manifest = null }
  if (!manifest || manifest.format !== 'memory-eternal-space-zip') return { ok: false, error: '缺 manifest.json（不是本产品的空间包）' }
  const name = String(manifest.space || '')
  const root = spaceRootOf(publicRoot, name, env)
  if (!root) return { ok: false, error: '空间不存在或未登记: ' + name }
  const dbEntry = entries.find((e) => e.name.endsWith('/' + manifest.dbFile) && !e.name.includes('/backups/'))
  if (!dbEntry) return { ok: false, error: '包里没有库文件: ' + manifest.dbFile }
  if (dbEntry.data.subarray(0, 15).toString('latin1') !== 'SQLite format 3') return { ok: false, error: '库文件头不对（不是 SQLite）' }
  try { fs.mkdirSync(root, { recursive: true }) } catch { /* 已存在 */ }
  const target = path.join(root, dbFileIn(root))
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const prev = target + '.import-' + stamp + '.bak'
  let moved = false
  // ★ issue #74：换主库文件时必须把 -wal / -shm 边车一起搬走。
  //   只换主库时，SQLite 打开新库会回放**旧库的 WAL** → 「database disk image is malformed」，
  //   而报错只会说「还原后的库校验失败」，排查成本极高（跨机迁移时 WAL 常有 4MB，很容易踩到）。
  const SIDECARS = ['-wal', '-shm']
  const movedSide = []
  try {
    try { closeDb(root) } catch { /* 没开 */ }
    // issue #75：先确认**没有别的进程**持有这个库，否则 rename 之后它的写入会静默落到 .bak
    if (fs.existsSync(target)) {
      const held = assertExclusiveForRestore(target)
      if (!held.ok) return { ...held, ok: false }
    }
    if (fs.existsSync(target)) { fs.renameSync(target, prev); moved = true }
    for (const suf of SIDECARS) {
      const sc = target + suf
      if (!fs.existsSync(sc)) continue
      try { fs.renameSync(sc, prev + suf); movedSide.push(suf) } catch { try { fs.unlinkSync(sc) } catch { /* 句柄占用：交给下一步的校验报错 */ } }
    }
    fs.writeFileSync(target, dbEntry.data)
    const probe = probeDbFile(target)
    if (!probe.ok) throw new Error('还原后的库校验失败: ' + (probe.error || ''))
    // issue #75：还有人写旧 inode（.bak 在长大）→ 说明有进程没退出，回滚而不是留下分叉
    if (moved) {
      const g = await watchFileGrowth(prev, 1200)
      if (g.grew) {
        const err = new Error('检测到另一个进程仍在写入旧库（.bak 从 ' + g.from + ' 增长到 ' + g.to + ' 字节）：'
          + '还原已回滚，避免「新卡写进 .bak、面板看起来全丢」。请完全退出 DeepSeek Harness 后重试。')
        err.code = 'IMPORT_INODE_SPLIT'
        throw err
      }
    }
    // 重开一次确认能读
    const db = getDb(root)
    const n = Number(db.prepare('SELECT COUNT(*) n FROM cards').get().n) || 0
    return { ok: true, space: name, root, cards: n, backup: moved ? prev : '', sidecarsMoved: movedSide.length }
  } catch (e) {
    try {
      if (moved) {
        closeDb(root)
        // 先清掉这次失败写入可能留下的边车（它们属于坏库，留着会毒害刚回滚回来的好库）
        for (const suf of SIDECARS) { try { fs.unlinkSync(target + suf) } catch { /* 不存在 */ } }
        fs.renameSync(prev, target)
      }
      // 边车也要回滚，否则「回滚」本身又把库弄坏了
      for (const suf of movedSide) {
        const sc = prev + suf
        if (fs.existsSync(sc)) { try { fs.renameSync(sc, target + suf) } catch { /* 单个失败不阻断其余 */ } }
      }
    } catch { /* 回滚也失败：如实报告 */ }
    return { ok: false, error: String((e && e.message) || e) }
  }
}

export function spaceArchivesDir(env = process.env) {
  return path.join(spacesRoot(env), 'archives')
}
