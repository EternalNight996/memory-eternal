import { networkInterfaces } from 'node:os'
// 记忆核心 · SQLite 存储层（node:sqlite 内置，零依赖）
//
// 4 张表：config / cards / card_updates / feedback
// 首次启动自动从 .md 文件迁移（幂等）

import { DatabaseSync } from 'node:sqlite'
import { uuidv7, nowHlc } from './hlc.js'
import { promises as fs, mkdirSync, existsSync, renameSync, copyFileSync, readFileSync, writeFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import path from 'node:path'
import { parseCard, KIND_ROOTS } from './vault.js'
import { contentHash } from './card-hash.js'

/** 主库文件名（auto-restore / 备份工具都要拼它，别各自写死字符串）。 */
export const DEFAULT_DB_FILE = 'memory-eternal.db'
/** 兼容别名：老代码继续 import DB_FILE（等于默认名）。 */
export const DB_FILE = DEFAULT_DB_FILE

/**
 * 解析本实例要用的库文件名（env: MEMORY_DB_FILE）。
 * 非法值一律退回默认名，绝不拿用户输入拼路径。
 */
export function dbFileName(env = process.env) {
  const raw = String((env && env.MEMORY_DB_FILE) || '').trim()
  if (!raw) return DEFAULT_DB_FILE
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.db$/i.test(raw) || raw.length > 80) return DEFAULT_DB_FILE
  return raw
}

/**
 * 目录 dir 下**实际该用**的库文件名。
 * 设了自定义名、但该目录里已经是标准名的库（且自定义名不存在）时，继续用标准名 —— 防"打开空库"。
 */
export function dbFileIn(dir, env = process.env) {
  const exists = (name) => { try { return existsSync(path.join(dir, name)) } catch { return false } }

  // ① 显式环境变量最高优先
  const want = dbFileName(env)
  if (want !== DEFAULT_DB_FILE) {
    if (!exists(want) && exists(DEFAULT_DB_FILE)) return DEFAULT_DB_FILE
    return want
  }

  // ② 面板/接口"动态改名"留下的记录（重启也生效）
  //   标记存在但目标库还没建（宿主空间首次登记就是这种状态）→ 按标记名新建，
  //   不能回落到默认名（否则私有空间会莫名其妙叫 memory-eternal.db）。
  //   兼容保护仍在：目录里已经有默认库时，继续用默认库（防“打开空库”）。
  const marked = readDbNameMark(dir)
  if (marked) {
    if (exists(marked)) return marked
    if (!exists(DEFAULT_DB_FILE)) return marked
  }

  // ③ 目录里恰好只有一个 .db（改名后、或用户自己挪过来的库）→ 就用它
  if (!exists(DEFAULT_DB_FILE)) {
    try {
      const dbs = readdirSync(dir).filter((f) => /\.db$/i.test(f))
      if (dbs.length === 1) return dbs[0]
    } catch { /* 目录还不存在 */ }
  }

  return DEFAULT_DB_FILE
}

/** 库名记录文件（放在 vault 内，跟着库走）。 */
export const DBNAME_MARK = '.memory-eternal-dbname'

export function readDbNameMark(dir) {
  try {
    const v = readFileSync(path.join(dir, DBNAME_MARK), 'utf8').trim()
    return /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.db$/i.test(v) ? v : ''
  } catch { return '' }
}

export function writeDbNameMark(dir, name) {
  try {
    writeFileSync(path.join(dir, DBNAME_MARK), String(name) + '\n', 'utf8')
    return true
  } catch { return false }
}

/**
 * 每个库的「打开时健康检查」结果（issue #33）。
 *
 * 为什么需要：老实现打开后只执行 `PRAGMA journal_mode=WAL` 就往下走 —— 而这条 PRAGMA
 * **失败时不抛错**（只是把实际模式当一行返回），文件/目录不可写时也不会当场抱怨；于是插件
 * 会以「写不进去」的状态一路静默运行：探针仍报健康、看门狗仍在保活、面板只是统计空掉，
 * 用户看到的是一句没有上下文的 `attempt to write a readonly database`（有时还伴随看门狗误判）。
 * 现在打开时**读回真实 journal 模式 + 真写一次探针**，把结论记在这里，由 /overview 与
 * `dsh-memory doctor` 如实报出来。
 */
const healthByRoot = new Map()

const CORRUPT_RE = /malformed|not a database|corrupt|disk image/i

/** 真的写一次主库（建探针表→删掉）：验证「这个库现在能不能写」。temp 库不算，必须是主库。 */
function probeWrite(db) {
  try {
    db.exec('CREATE TABLE IF NOT EXISTS _me_write_probe(x INTEGER)')
    db.exec('DROP TABLE IF EXISTS _me_write_probe')
    return { writable: true, error: '' }
  } catch (e) {
    return { writable: false, error: String((e && e.message) || e) }
  }
}

/**
 * 打开后的健康检查：真实的 journal 模式 + 写探针（+ 损坏判定）。
 * @returns {{journalMode:string, writable:boolean, error:string, corrupt:boolean, checkedAt:number}}
 */
export function checkDbHealth(db) {
  const out = { journalMode: '', writable: false, error: '', corrupt: false, checkedAt: Date.now() }
  try {
    out.journalMode = String(db.prepare('PRAGMA journal_mode').get().journal_mode || '')
  } catch (e) {
    out.error = String((e && e.message) || e)
  }
  const w = probeWrite(db)
  out.writable = w.writable
  if (!w.writable) out.error = out.error || w.error
  out.corrupt = CORRUPT_RE.test(out.error || '')
  return out
}

/** 这个错误是不是「库被别人锁着」（SQLite 的 BUSY / locked），而不是数据或语法问题。 */
export function isDbBusyError(e) {
  const m = String((e && e.message) || e)
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(m)
}

/**
 * 撞锁时**在应用层异步重试**（issue #31/#33 的实测补充）。
 *
 * 为什么不用 `PRAGMA busy_timeout`：`node:sqlite` 的 `DatabaseSync` 是**同步 API**，
 * 忙等会阻塞宿主的事件循环（整个 DSH 卡住）—— 评审后**故意没做**。这里改成：失败 → 让出事件循环
 * 睡一小会儿 → 再试，最多几次。SQLite 在 BUSY 时不会留下半成品（事务回滚），所以重试是安全的；
 * 实测现场：外部进程持写事务时我方立刻拿到 `database is locked`，且对方被强杀后**仍然锁着** ——
 * 这种瞬时锁正好由短退避重试化解。
 *
 * @param {() => Promise<any>} fn
 * @param {{tries?:number, delayMs?:number}} opts
 */
export async function withDbRetry(fn, { tries = 3, delayMs = 120 } = {}) {
  const n = Math.max(1, Number(tries) || 3)
  let last
  for (let i = 0; i < n; i++) {
    try { return await fn() } catch (e) {
      last = e
      if (e && e.noRetry) throw e                       // 调用方显式禁止重试（例如响应已发出）
      if (!isDbBusyError(e) || i === n - 1) throw e
      await new Promise((r) => setTimeout(r, (Number(delayMs) || 120) * (i + 1)))   // 线性退避，异步让出
    }
  }
  throw last
}

/**
 * 带退避重试的改名（**异步版**：每次重试之间让出事件循环）。
 *
 * 为什么需要：win32 上 rename 在源文件被任何进程短暂打开时返回 EBUSY/EPERM —— 杀软扫描、
 * 搜索索引、以及我们自己几毫秒前刚打开过的 SQLite 连接（close 的完成还没落地）都算。
 * 留证改名一旦失败，整次恢复就被拒绝（"未做任何替换"），用户在最需要救命的时候被一个
 * 瞬时占用挡住。**根治**在"不要留句柄"（见 getDb 的失败放帧、probeDbFile 的文件头预检），
 * 这里只兜住外部进程造成的瞬时占用：给一段有限的退避窗口。
 *
 * 为什么重试之间要 await 而不是同步 sleep：恢复流程是异步的，同步阻塞（Atomics.wait）
 * 会把事件循环按住几百毫秒 —— 队列里正在收尾的文件操作回调全被推迟，等于自己制造占用。
 */
async function renameWithRetry(from, to, { retries = 15, delayMs = 200 } = {}) {
  for (let i = 0; ; i++) {
    try { renameSync(from, to); return }
    catch (e) {
      const code = e && e.code
      const retriable = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
      if (!retriable || i >= retries) throw e
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
}

/** 某个库最近一次打开时的健康结论（没打开过返回 null）。 */
export function dbStatus(root) {
  return healthByRoot.get(path.resolve(root)) || null
}

/** 损坏 / 不可写时给人看的下一步（引导，不自动动数据）。 */
export function rebuildGuidance(root, status) {
  const dir = path.resolve(root)
  const lines = []
  if (status && status.corrupt) {
    lines.push('数据库文件疑似损坏：' + status.error)
    lines.push('修复方式（不会自动删你的数据）：')
    lines.push('1) 先停下会写它的进程（退出 DSH / `dsh-memory stop --port 7999`），免得边恢复边写；')
    lines.push('2) 备份现场：把 ' + path.join(dir, dbFileIn(dir)) + '（连同 -wal / -shm）复制到别处留证；')
    lines.push('3) 查看可用备份：`dsh-memory doctor --vault "' + dir + '"`；')
    lines.push('4) 用备份替换（备份文件在 ' + path.join(dir, 'backups') + '）：把选中的 .db 复制成 ' + DB_FILE + '，并删掉同名 -wal / -shm；')
    lines.push('5) 重开 DSH，然后用 `dsh-memory doctor` 复核 writable=true。')
  } else if (status && !status.writable) {
    lines.push('数据库当前**不可写**：' + status.error)
    lines.push('配置仍可保存（配置不经过数据库），但卡片读写/审核/图谱会失败。')
    lines.push('排查方向：目录与文件的 ACL（' + dir + '）、盘符是否只读挂载、是否有别的进程以独占方式打开它。')
    lines.push('确认方式：`dsh-memory doctor --vault "' + dir + '"`。')
  }
  return lines
}

/** 获取或创建 SQLite 数据库连接（单例 per root）。 */
const instances = new Map()
export function getDb(root) {
  const resolved = path.resolve(root)
  if (instances.has(resolved)) return instances.get(resolved)
  // 确保目录存在（SQLite 需要目录才能创建 .db 文件）
  mkdirSync(resolved, { recursive: true })
  const dbPath = path.join(resolved, dbFileIn(resolved))
  let db = null
  try {
    db = new DatabaseSync(dbPath)
    db.exec('PRAGMA journal_mode=WAL')
    db.exec('PRAGMA foreign_keys=ON')
    // ★ 故意**不设** PRAGMA busy_timeout —— 实测会卡死事件循环。
    //
    //   一度想加 busy_timeout=500 兜住 api.js 那 25 处同步写，但实测证明这条思路不通：
    //   用两个连接做对照，A 持写事务、B 裸 INSERT 且 busy_timeout=2000，
    //   B 在 C 层等了整整 2005ms 才放弃 —— 期间 JS 线程被 DatabaseSync 占死，
    //   同进程里 setTimeout(300ms) 的提交回调**根本没机会执行**，于是 A 永远提交不了、
    //   B 永远等不到锁。死锁。整台 DSH 跟着僵住。
    //
    //   正确解法是应用层异步重试（见 withDbRetry），它每轮之间 await 让出事件循环。
    //   同步 API 上「等待锁」和「让出事件循环」物理上不可兼得，只能选后者。
    initTables(db)
    // 旧库遗留的 card_updates 外键会导致「带更新记录的卡搬不进隔离区」（见函数注释）。
    try { migrateSyncIdentity(db) } catch (e) { console.error('[memory-eternal] 同步身份迁移失败：' + String((e && e.message) || e)) }
    try { migrateDropCardUpdatesFk(db) } catch (e) { console.error('[memory-eternal] card_updates 外键迁移失败：' + String((e && e.message) || e)) }
    // 打开即体检：WAL 到底生效没有、这个库现在能不能写（#33）。结论供 /overview 与 doctor 使用。
    const health = checkDbHealth(db)
    healthByRoot.set(resolved, health)
    if (!health.writable || (health.journalMode && health.journalMode !== 'wal')) {
      for (const line of rebuildGuidance(resolved, health)) console.error('[memory-eternal] ' + line)
    }
    instances.set(resolved, db)
    return db
  } catch (e) {
    // 打开失败（文件是垃圾 / WAL 头坏了）**必须把帧放掉**：win32 上留着这个句柄，
    // 后面「现场留证」的整文件改名会一直 EBUSY，把本来能救回来的恢复挡在门外。
    try { if (db) db.close() } catch { /* 已经坏了就算了 */ }
    throw e
  }
}

/**
 * 建表。
 *
 * 存储模型（v0.10「两套存储体系」）：
 *   cards       = **主库 / 正常区**：物理上只存 approved。召回、检索、图谱、去重、
 *                 导出这些读路径**不再需要写 `WHERE status='approved'`** —— 查主库即安全。
 *   quarantine  = **隔离区 / 异常区**：pending（待审）/ rejected（驳回）/ deleted（回收站）。
 *                 审核中心与回收站的唯一数据源；除审核操作外无人读它。
 *
 * 这样做的原因：v0.9 及以前是「一张表 + status 列」，安全性依赖每一处 SQL 都记得加
 * 状态条件。审计发现三处漏了（去重池把新知识追加进待审卡、readCard 直读未审核正文、
 * /card 接口无状态校验）—— 只要有人再漏一处就会重演。物理分表后，漏写 `WHERE` 也不泄漏。
 */
function initTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY,
      path TEXT UNIQUE NOT NULL,
      kind TEXT NOT NULL DEFAULT 'knowledge',
      title TEXT NOT NULL DEFAULT '',
      tags TEXT DEFAULT '[]',
      body TEXT NOT NULL DEFAULT '',
      summary TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'approved',
      source TEXT DEFAULT '',
      submitted_by TEXT DEFAULT '',
      severity TEXT DEFAULT 'info',
      reason TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      deleted_at TEXT,
      -- 空间来源（P1）：这张卡是在哪个空间写的。空串 = 未知/老数据（按当前库归属处理）。
      -- 为什么落成列而不只靠「在哪个 db 文件」：卡被推到云端、再被另一台设备拉回来时，
      -- 文件路径已经换人，只有这列能把它送回原来的空间。
      space TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_cards_status ON cards(status);
    CREATE INDEX IF NOT EXISTS idx_cards_kind ON cards(kind);
    CREATE INDEX IF NOT EXISTS idx_cards_deleted ON cards(deleted_at);


    -- 隔离区：结构与主库一致，另加 quarantined_at（进隔离区的时间）与 quarantine_reason
    CREATE TABLE IF NOT EXISTS quarantine (
      id INTEGER PRIMARY KEY,
      path TEXT UNIQUE NOT NULL,
      kind TEXT NOT NULL DEFAULT 'knowledge',
      title TEXT NOT NULL DEFAULT '',
      tags TEXT DEFAULT '[]',
      body TEXT NOT NULL DEFAULT '',
      summary TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      source TEXT DEFAULT '',
      submitted_by TEXT DEFAULT '',
      severity TEXT DEFAULT 'info',
      reason TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      deleted_at TEXT,
      quarantined_at TEXT DEFAULT (datetime('now')),
      quarantine_reason TEXT DEFAULT '',
      -- 空间来源（P1）：与主库同义，待审卡也要记住自己属于哪个空间
      space TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_quarantine_status ON quarantine(status);
    CREATE INDEX IF NOT EXISTS idx_quarantine_kind ON quarantine(kind);
    CREATE INDEX IF NOT EXISTS idx_quarantine_deleted ON quarantine(deleted_at);

    -- 更新记录：card_id 指向 cards.id **或** quarantine.id（两表共享 id 空间）。
    -- 因此这里**不能**建外键：SQLite 的外键只认一张父表，卡被搬进隔离区时 FK 校验会直接失败
    -- （实测 FOREIGN KEY constraint failed）。永久删除卡片时由 deleteCard 手工清理更新记录。
    CREATE TABLE IF NOT EXISTS card_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_card_updates_card ON card_updates(card_id);

    -- 审核制修改：待审副本 → 原卡。agent 只能提交副本，通过后由 setCardStatus 覆盖原卡。
    -- 单独建表（而不是给两张卡表加列）：旧库打开时 CREATE TABLE IF NOT EXISTS 即可补上，无需迁移。
    CREATE TABLE IF NOT EXISTS card_revisions (
      revision_path TEXT PRIMARY KEY,
      target_path TEXT NOT NULL,
      target_id INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_card_revisions_target ON card_revisions(target_path);

    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      card_path TEXT NOT NULL,
      useful INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- 记忆账本：召回注入 / 蒸馏调用的开销流水（回答「到底省不省 token」）
    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      session TEXT DEFAULT '',
      results INTEGER DEFAULT 0,
      chars INTEGER DEFAULT 0,
      chars_in INTEGER DEFAULT 0,
      llm_calls INTEGER DEFAULT 0,
      provider TEXT DEFAULT '',
      model TEXT DEFAULT '',
      ms INTEGER DEFAULT 0,
      ok INTEGER DEFAULT 1,
      note TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_ts ON ledger(ts);
    CREATE INDEX IF NOT EXISTS idx_ledger_kind ON ledger(kind);

    -- 审核日志：记录所有 status 变更，不可篡改
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_path TEXT NOT NULL,
      old_status TEXT,
      new_status TEXT NOT NULL,
      changed_by TEXT DEFAULT 'system',
      reason TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- 卡片 id 发号器（两张表**共用**）。
    --
    -- 为什么不用 AUTOINCREMENT：cards 与 quarantine 是两张 AUTOINCREMENT 表，各有一份
    -- sqlite_sequence 计数器，且都从 1 开始 —— 于是两张表会同时出现 id=1，而卡需要在
    -- 两表间搬家并保留 id，必然撞 UNIQUE constraint failed。实测确认：
    -- 共享 id 空间 + 双 AUTOINCREMENT 在 SQLite 里无法自洽。
    -- 改为「显式发号 + 单一持久计数器」：id 全库唯一、单调递增、删除后也不复用，
    -- 而且任何一次 renumber 都是显式 error，不会静默串记录。
    CREATE TABLE IF NOT EXISTS card_sequence (
      name TEXT PRIMARY KEY,
      seq INTEGER NOT NULL
    );

    -- 宿主注册表（宿主空间 P0）：登记了 key 的客户端程序 = 一个身份，对应一个私有空间。
    -- 只存在**公共库**里；旧版本不认这张表也不会报错（它只 SELECT 自己已知的列/表）。
    -- 为什么放库不放 JSON：注册表要跟库一起备份/恢复，否则换机后所有宿主 key 集体失效。
    CREATE TABLE IF NOT EXISTS agents (
      name TEXT PRIMARY KEY,
      space_dir TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      grants TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now')),
      revoked_at TEXT,
      last_seen_at TEXT
    );
  `)
  // 种子：取两表最大 id（老库升级时把已有卡都覆盖进去）；没有则从 0 起
  db.prepare(`INSERT INTO card_sequence (name, seq) VALUES ('card', 0) ON CONFLICT(name) DO NOTHING`).run()
  db.prepare(`UPDATE card_sequence SET seq = (
      SELECT MAX(m) FROM (SELECT MAX(id) m FROM cards UNION ALL SELECT MAX(id) FROM quarantine)
    ) WHERE name = 'card' AND seq < (
      SELECT MAX(m) FROM (SELECT MAX(id) m FROM cards UNION ALL SELECT MAX(id) FROM quarantine)
    )`).run()
  migrateToQuarantine(db)
  migrateAddContentHash(db)
  migrateAddRecallCount(db)
  migrateAddCardKey(db)
  // 技能卡唯一约束放在**所有数据迁移之后**：先补 source、再清重复，最后才建唯一索引。
  // 顺序反了会在老库上直接创建失败（虽然函数内部 try/catch 不阻断，但会一直建不上）。
  migrateSkillSourceUniq(db)
  migrateAddCloudSync(db)
  migrateAddActivityLog(db)
  // 空间 v2：卡片可见性（public/private）。放在最后一并跑，老库打开即回填。
  migrateAddVisibility(db)
  // 空间来源（P1）：卡片属于哪个空间，供云端同步后把卡送回原空间。
  migrateAddSpace(db)
}

/**
 * 加召回计数列（幂等）：`recall_count` + `last_recalled_at`。
 *
 * 为什么这两列是垃圾判定的关键：时间只是弱信号 —— 三年前的架构卡可能每周被召回，
 * 三天前生成的废话卡一次都没用过。`recall_count == 0` 才是真正的僵尸判据。
 *
 * 不回填历史：回填只能瞎猜（老数据没有召回记录）。全留 0 反而**语义正确**：
 * "加这列之前从没记录过"，扫描规则里用 created_at 区分「新卡还没机会被召回」
 * 与「老卡真的从来没用过」。
 */
/**
 * 旧库的 card_updates 可能带着指向 `cards(id)` 的外键 —— 那是早期 schema 的遗留。
 *
 * 现在的设计是「两张卡表共享 id 空间、不建外键」（见 initTables 注释）：卡搬进隔离区时
 * 会把 `card_updates.card_id` 改绑成隔离区的新 id，而外键只认 `cards` 一张父表 ——
 * 2026-11-23 实测：清理带更新记录的卡时报 `FOREIGN KEY constraint failed`，卡删不掉。
 *
 * 迁移：没有外键直接跳过；有就重建表（保留全部数据与索引），只在打开库时跑一次。
 */
/**
 * P1 同步身份迁移（幂等）：
 *   · cards / quarantine 增加 uid（稳定身份）、field_hlc（每字段最后写入的 HLC）、origin_device；
 *   · 新增 card_events（append-only 事件日志，P2 的 outbox/pull 都从这里取）；
 *   · 老卡回填 uid（UUIDv7）+ field_hlc='{}'。
 * 只加列/建表/回填，不改任何读写语义，失败不影响主流程。
 */
export function migrateSyncIdentity(db) {
  const cols = (table) => {
    try { return new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map((r) => r.name)) } catch { return new Set() }
  }
  const ensureCol = (table, name, ddl) => {
    if (!cols(table).has(name)) {
      try { db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + ddl) } catch { /* 并发/已存在 */ }
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS upload_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target TEXT NOT NULL,
      state TEXT DEFAULT 'pending',
      total INTEGER DEFAULT 0,
      done INTEGER DEFAULT 0,
      error TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS upload_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      path TEXT DEFAULT '',
      title TEXT DEFAULT '',
      kind TEXT DEFAULT '',
      hash TEXT DEFAULT '',
      state TEXT DEFAULT 'pending',
      error TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_upload_items_batch ON upload_items(batch_id);
    CREATE INDEX IF NOT EXISTS idx_upload_batches_target ON upload_batches(target);
  `)
  try {
    db.exec("DELETE FROM upload_items WHERE batch_id IN (SELECT id FROM upload_batches WHERE state IN ('done','canceled') AND updated_at < datetime('now','-30 days'))")
    db.exec("DELETE FROM upload_batches WHERE state IN ('done','canceled') AND updated_at < datetime('now','-30 days')")
  } catch { /* 忽略 */ }

  for (const table of ['cards', 'quarantine']) {
    ensureCol(table, 'uid', 'TEXT')
    ensureCol(table, 'field_hlc', "TEXT DEFAULT '{}'")
    ensureCol(table, 'origin_device', "TEXT DEFAULT ''")
    ensureCol(table, 'vv', "TEXT DEFAULT '{}'")
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL,
      op TEXT NOT NULL,
      patch TEXT DEFAULT '{}',
      hlc TEXT NOT NULL,
      field_hlc TEXT DEFAULT '{}',
      device TEXT DEFAULT '',
      device_seq INTEGER,
      server_seq INTEGER,
      synced_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_card_events_uid ON card_events(uid);
    CREATE INDEX IF NOT EXISTS idx_card_events_id ON card_events(id);
  `)
  for (const col of [['server_seq', 'INTEGER'], ['synced_at', 'TEXT'], ['base_vv', 'TEXT'], ['base_field_hlc', 'TEXT']]) {
    if (!cols('card_events').has(col[0])) {
      try { db.exec('ALTER TABLE card_events ADD COLUMN ' + col[0] + ' ' + col[1]) } catch { /* 已存在 */ }
    }
  }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_card_events_server ON card_events(server_seq)') } catch { /* 老库补列后再建 */ }
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_card_events_devseq ON card_events(device, device_seq) WHERE device_seq IS NOT NULL') } catch { /* 忽略 */ }
  // 回填：老卡没有 uid 就补一个。
  // ⚠ 必须在**单个事务**里批量写：逐条自动提交时每条都要 fsync，8000 张卡能卡 200 秒以上
  //（2026-11-25 线上实测：首次打开租户库 214 秒，整个租户请求被冻住）。事务内 8k 条约 <1s。
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_devices (
      device TEXT PRIMARY KEY,
      last_seen TEXT,
      cursor INTEGER DEFAULT 0,
      digest TEXT DEFAULT '',
      pending INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sync_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device TEXT,
      kind TEXT DEFAULT 'align',
      state TEXT DEFAULT 'pending',
      attempts INTEGER DEFAULT 0,
      last_error TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_tasks_state ON sync_tasks(state);
    -- 死信（P4）：孤儿事件不该只是「数一数」——要么被安全重放，要么落这里等着人工判。
    -- 为什么要有独立的表而不是复用 sync_tasks：任务的语义是「做一件事」，死信的语义是
    -- 「一条具体的事件因为某个确定原因不能自动处理」，两者的生命周期与排查方式完全不同。
    CREATE TABLE IF NOT EXISTS sync_dlq (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL DEFAULT '',
      device TEXT DEFAULT '',
      op TEXT DEFAULT '',
      patch TEXT DEFAULT '{}',
      reason TEXT DEFAULT '',
      reason_code TEXT DEFAULT '',
      state TEXT DEFAULT 'new',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_dlq_state ON sync_dlq(state);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_dlq_uid ON sync_dlq(uid, reason_code);
  `)
  for (const table of ['cards', 'quarantine']) {
    let pending = []
    try { pending = db.prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE uid IS NULL OR uid = \'\'').get().n } catch { pending = 0 }
    if (pending > 0) {
      const upd = db.prepare('UPDATE ' + table + ' SET uid = ?, field_hlc = COALESCE(field_hlc, \'{}\') WHERE id = ?')
      let inTx = false
      try { db.exec('BEGIN IMMEDIATE'); inTx = true } catch { inTx = false }
      try {
        for (;;) {
          const rows = db.prepare('SELECT id FROM ' + table + ' WHERE uid IS NULL OR uid = \'\' LIMIT 2000').all()
          if (!rows.length) break
          for (const r of rows) upd.run(uuidv7(), r.id)
          if (rows.length < 2000) break
        }
        if (inTx) { db.exec('COMMIT'); inTx = false }
      } catch (e) {
        if (inTx) { try { db.exec('ROLLBACK') } catch { /* 忽略 */ } }
        throw e
      }
    }
    try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_' + table + '_uid ON ' + table + '(uid) WHERE uid IS NOT NULL') } catch { /* 忽略 */ }
  }
}

export function migrateDropCardUpdatesFk(db) {
  let fks = []
  try { fks = db.prepare('PRAGMA foreign_key_list(card_updates)').all() } catch { return false }
  if (!fks.length) return false
  db.exec('PRAGMA foreign_keys=OFF')
  try {
    db.exec('BEGIN')
    db.exec('ALTER TABLE card_updates RENAME TO card_updates_fk_old')
    db.exec(`CREATE TABLE card_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )`)
    db.exec('INSERT INTO card_updates (id, card_id, content, created_at) SELECT id, card_id, content, created_at FROM card_updates_fk_old')
    db.exec('DROP TABLE card_updates_fk_old')
    db.exec('CREATE INDEX IF NOT EXISTS idx_card_updates_card ON card_updates(card_id)')
    db.exec('COMMIT')
    return true
  } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* 已回滚 */ }
    throw e
  } finally {
    db.exec('PRAGMA foreign_keys=ON')
  }
}

/**
 * 技能卡唯一约束（幂等 + **失败不阻断**）。
 *
 * 为什么单独做成一个函数而不是写进 schema 的 db.exec 大字符串：
 * 老库里如果已经存在同名 skill 的多份 approved（历史 source 丢失导致的 -2/-3 残留），
 * 直接 CREATE UNIQUE INDEX 会抛错，进而让 ensureVault 失败、整个服务起不来。
 * 这里用 try/catch 吞掉，并且**在清理完重复后能自动补上**（每次 getDb 都会试一次）。
 */
export function migrateSkillSourceUniq(db) {
  try {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_source_uniq ON cards(source) " +
      "WHERE kind = 'skill' AND status = 'approved' AND source LIKE 'skill:%'"
    )
    return { ok: true }
  } catch (e) {
    // 老库还有重复：跳过即可，等用户清理
    return { ok: false, error: String((e && e.message) || e) }
  }
}

export function migrateAddRecallCount(db) {
  for (const t of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
      if (!cols.includes('recall_count')) db.exec(`ALTER TABLE ${t} ADD COLUMN recall_count INTEGER DEFAULT 0`)
      if (!cols.includes('last_recalled_at')) db.exec(`ALTER TABLE ${t} ADD COLUMN last_recalled_at TEXT`)
    } catch { /* 表还不存在就算了，下次 getDb 再来 */ }
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_cards_recall ON cards(recall_count)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_quarantine_recall ON quarantine(recall_count)')
  } catch { /* 同上 */ }
}

/**
 * 加 `content_hash` 列 + 索引，并回填已有行（幂等，每次 getDb 都会跑）。
 *
 * 为什么用列而不是另建一张表：去重要跟卡的生命周期同生共死（删卡时索引项也该消失），
 * 同一张表里加列最不容易出现「哈希表与卡不一致」的孤儿数据。
 *
 * 回填是分批的（每批 500），避免老库几万条时一次 UPDATE 把事件循环堵死。
 */
/**
 * 加 `card_key` 列 + 索引 + `schema_version`（外部集成方的稳定主键）。
 *
 * 背景：autokill-purge 这类外部工具要对 6–200 个条目问「这一条在库里什么状态」。
 * 存在性是查表问题，不是相关性排序问题 —— `recall` 的模糊召回对它们等于零判断力。
 * 稳定的 `card_key`（如 `purge.gear.plan_unpack`）配一个唯一索引，才能 O(1) 判态。
 *
 * 回填策略（有意保守）：
 *   · DB 里的 `body` **不含 frontmatter**（正文在落库时已拆开），所以老卡没有 key 可抽；
 *   · 因此老行一律留 NULL —— 文档也允许（"回填失败的不阻塞启动"）；
 *   · **新卡**在 capture/upsert 时写入 card_key。
 * 不做「按 id 兜底当 key」：那会把内部自增 id 暴露成外部契约，一旦重建库就全错位。
 *
 * 幂等：每次 getDb 都会跑，列/索引已存在就跳过。
 */
export function migrateAddCardKey(db) {
  for (const t of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
      if (!cols.includes('card_key')) db.exec(`ALTER TABLE ${t} ADD COLUMN card_key TEXT`)
    } catch { /* 表还没建好，下次 getDb 再来 */ }
  }
  // 唯一索引：同一 key 只能有一张卡（partial：NULL 不参与唯一约束）
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_key ON cards(card_key) WHERE card_key IS NOT NULL') } catch { /* 同上 */ }
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_quarantine_key ON quarantine(card_key) WHERE card_key IS NOT NULL') } catch { /* 同上 */ }
  // 存在性查询要按 source / kind / status 过滤，各建一个索引
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_source ON cards(source)') } catch { /* 同上 */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_quarantine_source ON quarantine(source)') } catch { /* 同上 */ }
  // schema 版本：外部集成方据此判断迁移是否到位。
  // 复用已有的 config(key,value) 表 —— 不另建，避免两处版本号。
  try {
    db.prepare("INSERT INTO config(key, value) VALUES('schema_version', '2') ON CONFLICT(key) DO UPDATE SET value = '2', updated_at = datetime('now')").run()
  } catch { /* 同上 */ }
}

/**
 * 空间 v2：卡片可见性。
 *
 * 语义（业主 2026-12-05 拍板）：
 *   · private —— 只在本空间可见，跨宿主绝不可见（例外：业主的「全部」排障视图）；
 *   · public  —— 对本机所有宿主只读可见（联邦公共视图）。
 * 默认由 kind 决定：project → private，其余 → public；写入时可用显式 visibility 覆盖
 * （但 project **永远** private，避免“项目内容被改成公开”这种事故）。
 *
 * 为什么落成列而不是只看 kind：以后加新 kind 时，不能靠“猜”决定它是否对全机公开。
 * 回填是幂等的：只动空值 / project 却没标 private 的行。
 */
export function migrateAddVisibility(db) {
  for (const t of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
      if (!cols.length) continue
      if (!cols.includes('visibility')) db.exec(`ALTER TABLE ${t} ADD COLUMN visibility TEXT DEFAULT 'public'`)
      db.prepare(`UPDATE ${t} SET visibility = CASE WHEN kind = 'project' THEN 'private' ELSE COALESCE(NULLIF(visibility,''),'public') END
        WHERE visibility IS NULL OR visibility = '' OR (kind = 'project' AND visibility <> 'private')`).run()
    } catch { /* 表还没建好，下次 getDb 再来 */ }
  }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_visibility ON cards(visibility, status)') } catch { /* 同上 */ }
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_quarantine_visibility ON quarantine(visibility, status)') } catch { /* 同上 */ }
}

/**
 * 空间来源列（P1）：老库补 `space` 列。
 *
 * 为什么需要：空间在本地是「每个宿主一个 db 文件」，但卡片一旦推到云端、被另一台设备
 * 拉回来，文件路径已经换人 —— 只有这一列能把卡送回它原来的空间。
 * 空串 = 老数据/未标注：读侧按「当前库所在空间」兜底，不改变历史行为。
 */
export function migrateAddSpace(db) {
  for (const t of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
      if (!cols.length) continue
      if (!cols.includes('space')) db.exec(`ALTER TABLE ${t} ADD COLUMN space TEXT DEFAULT ''`)
    } catch { /* 表还没建好，下次 getDb 再来 */ }
  }
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_cards_space ON cards(space, status)") } catch { /* 同上 */ }
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_quarantine_space ON quarantine(space, status)") } catch { /* 同上 */ }
}

/**
 * 云端同步标记：记录一张卡**最后一次成功推到云端**的时间。
 *
 * 为什么要落库而不是靠内存/日志：用户看到的「偏灰=未同步」必须是持久的 ——
 * 重启、换会话之后还要能正确显示。NULL 就表示从未同步过。
 *
 * 只加列不建索引：卡片列表按 status/时间排序后再在内存里看这个字段，
 * 不按它查询，索引没有收益。
 */
export function migrateAddCloudSync(db) {
  // 两张表都要加：listCards 用 UNION ALL 查 cards + quarantine，
  // 显式列清单里带了这个字段 —— 只给 cards 加会让 UNION 直接报列数不匹配。
  for (const table of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
      if (!cols.length) continue              // 表还不存在（老库），交给建表迁移
      if (!cols.includes('cloud_synced_at')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN cloud_synced_at TEXT`)
      }
    } catch { /* 单表失败不影响另一张 */ }
  }
}

/**
 * 操作日志表（activity_log）。
 *
 * 记录什么：谁（ip）、哪个智能体（agent）、什么时候（at）、做了什么事（action）、
 * 以及**标题**（title）—— **不存正文**。这是刻意的：
 *   · 正文可能有几十 KB，日志一天几千条就是几百 MB，纯浪费；
 *   · 日志的用途是"追溯发生了什么"，标题已经够定位，要看内容去卡片里看。
 *
 * day 列（YYYY-MM-DD）是"分日期存储"的落点：查询、导出、按天清理都走它，
 * 比每次 date(at) 计算快，也便于将来按天分文件归档。
 */
export function migrateAddActivityLog(db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS activity_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        day TEXT NOT NULL,
        ip TEXT DEFAULT '',
        agent TEXT DEFAULT '',
        action TEXT DEFAULT '',
        title TEXT DEFAULT '',
        target TEXT DEFAULT ''
      )
    `)
    db.exec('CREATE INDEX IF NOT EXISTS idx_log_day ON activity_log(day)')
    for (const [name, ddl] of [
      ['kind', "TEXT DEFAULT ''"],
      ['session', "TEXT DEFAULT ''"],
      ['card_key', "TEXT DEFAULT ''"],
      ['ok', 'INTEGER DEFAULT 1'],
      ['detail', "TEXT DEFAULT ''"],
    ]) {
      try { db.exec('ALTER TABLE activity_log ADD COLUMN ' + name + ' ' + ddl) } catch { /* 已存在 */ }
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_log_agent ON activity_log(agent)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_log_action ON activity_log(action)')
    try {
      db.exec("UPDATE activity_log SET kind = (SELECT kind FROM cards WHERE cards.path = activity_log.target LIMIT 1) WHERE (kind IS NULL OR kind = '') AND target <> ''")
    } catch { /* 回填失败不影响建表 */ }
  } catch { /* 建表失败不该拖垮整个 getDb */ }
}

/**
 * 写一条操作日志。
 *
 * 单条失败**绝不抛**：日志是旁路，写不进去也不能影响正常的读写卡。
 * 空白标题直接跳过 —— 没有标题的日志没有追溯价值，只会占地方。
 *
 * @param {string} root vault 路径
 * @param {{ip?:string, agent?:string, action?:string, title?:string, target?:string}} entry
 * @returns {boolean} 是否真的写进去了
 */
export function logActivity(root, entry) {
  const e = entry || {}
  const title = String(e.title || '').trim()
  if (!title) return false
  try {
    const db = getDb(root)
    const at = new Date()
    // 本地日期（用户看的是本地"今天"，不是 UTC）
    const day = at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0') + '-' + String(at.getDate()).padStart(2, '0')
    const detail = typeof e.detail === 'string' ? e.detail : (e.detail ? JSON.stringify(e.detail) : '')
    db.prepare('INSERT INTO activity_log (at, day, ip, agent, action, title, target, kind, session, card_key, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(at.toISOString(), day, String(e.ip || '').slice(0, 64), String(e.agent || '').slice(0, 64), String(e.action || '').slice(0, 32), title.slice(0, 300), String(e.target || '').slice(0, 400), String(e.kind || '').slice(0, 32), String(e.session || '').slice(0, 64), String(e.card_key || '').slice(0, 64), e.ok === false || e.ok === 0 ? 0 : 1, String(detail || '').slice(0, 2000))

    // 顺带按配置清一次超期日志（内部节流 6 小时，不会每条都扫）
    try { pruneActivityLogIfDue(root) } catch { /* 忽略 */ }
    return true
  } catch {
    return false
  }
}

/** 读日志保留天数（config 表，默认 30）。 */
export function logRetentionDays(db) {
  try {
    const row = db.prepare("SELECT value FROM config WHERE key = 'logRetentionDays'").get()
    const n = Number(row && row.value)
    if (Number.isFinite(n) && n >= 1) return Math.min(Math.floor(n), 3650)
  } catch { /* 表或键不存在 */ }
  return 30
}

/**
 * 删掉保留期之外的日志。
 *
 * @returns {number} 删除条数
 */
export function pruneActivityLog(db, days) {
  try {
    const keep = Number(days) > 0 ? Math.floor(Number(days)) : logRetentionDays(db)
    const cutoff = new Date(Date.now() - keep * 86400000)
    const cut = cutoff.getFullYear() + '-' + String(cutoff.getMonth() + 1).padStart(2, '0') + '-' + String(cutoff.getDate()).padStart(2, '0')
    const r = db.prepare('DELETE FROM activity_log WHERE day < ?').run(cut)
    return Number(r.changes) || 0
  } catch {
    return 0
  }
}

// 节流：一个进程内最多 6 小时清理一次。
// 为什么不在每次 logActivity 里都删：日志写入很频繁（每次 capture/recall 一条），
// 每条都做一次 DELETE 扫描是纯粹的浪费；而"超期一天半天再删"对用户毫无影响。
const PRUNE_INTERVAL_MS = 6 * 3600 * 1000
const lastPruneAt = new Map()

/** 到点才清理（由 logActivity 自动调用；也可手动触发）。 */
export function pruneActivityLogIfDue(root, days) {
  try {
    const now = Date.now()
    const last = lastPruneAt.get(root) || 0
    if (now - last < PRUNE_INTERVAL_MS) return 0
    lastPruneAt.set(root, now)
    return pruneActivityLog(getDb(root), days)
  } catch {
    return 0
  }
}

/**
 * 独立进程（web 服务 / CLI）启动时调一次：不做节流，直接按配置清一遍。
 * 插件那边靠 logActivity 的节流就够，但服务可能刚起来就想把陈年日志收掉。
 */
export function pruneActivityLogOnBoot(root) {
  try {
    return pruneActivityLog(getDb(root))
  } catch {
    return 0
  }
}

/** 取本机局域网 IPv4（日志里的"来源 IP"；没有就回 127.0.0.1）。 */
export function localIPv4() {
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const it of list || []) {
        if (it && it.family === 'IPv4' && !it.internal) return it.address
      }
    }
  } catch { /* 忽略 */ }
  return '127.0.0.1'
}

export function migrateAddContentHash(db) {
  for (const t of ['cards', 'quarantine']) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
      if (!cols.includes('content_hash')) db.exec(`ALTER TABLE ${t} ADD COLUMN content_hash TEXT`)
    } catch { /* 表还不存在就算了，下一次 getDb 再来 */ }
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_cards_hash ON cards(content_hash)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_quarantine_hash ON quarantine(content_hash)')
  } catch { /* 同上 */ }

  // 回填：只处理还没有 hash 的行
  for (const t of ['cards', 'quarantine']) {
    try {
      let guard = 0
      for (;;) {
        if (++guard > 200) break // 十万条以内最多 200 批，防止异常情况下死循环
        const rows = db.prepare(`SELECT id, title, body FROM ${t} WHERE content_hash IS NULL OR content_hash = '' LIMIT 500`).all()
        if (!rows.length) break
        const upd = db.prepare(`UPDATE ${t} SET content_hash = ? WHERE id = ?`)
        db.exec('BEGIN')
        try {
          for (const r of rows) upd.run(contentHash(r.title, r.body), r.id)
          db.exec('COMMIT')
        } catch (e) {
          try { db.exec('ROLLBACK') } catch { /* 忽略 */ }
          throw e
        }
      }
    } catch { /* 回填失败不影响主流程，下次再试 */ }
  }
}

/**
 * 确保发号器里有 'card' 这一行（没有就按现有最大 id 建出来）。
 *
 * 为什么必须有一个兜底：card_sequence 只有一张表、一行数据，看起来无关紧要，
 * 可一旦**这一行没了**，所有写卡路径都会抛「card_sequence 未初始化」——自动沉淀、
 * 审核通过、新建卡全挂，而界面上只表现为「静默地再也没有新卡片」。
 * 真实事故（2026-11-15）：恢复出厂把每张表都 DELETE 了，却只重建 schema_version，
 * 那台机器从此一张卡也沉淀不进来。
 *
 * @returns {number} 当前 seq（拿不到返回 0）
 */
export function ensureCardSequence(db) {
  try {
    const row = db.prepare("SELECT seq FROM card_sequence WHERE name = 'card'").get()
    if (row) return Number(row.seq) || 0
    const maxOf = (t) => {
      try { return Number(db.prepare('SELECT COALESCE(MAX(id),0) m FROM ' + t).get().m) || 0 } catch { return 0 }
    }
    // 用两张表的真实最大 id 校准，避免自愈后发出重复 id
    const maxId = Math.max(maxOf('cards'), maxOf('quarantine'))
    db.prepare("INSERT INTO card_sequence(name, seq) VALUES('card', ?) ON CONFLICT(name) DO UPDATE SET seq = MAX(card_sequence.seq, excluded.seq)").run(maxId)
    const after = db.prepare("SELECT seq FROM card_sequence WHERE name = 'card'").get()
    return after ? Number(after.seq) : 0
  } catch {
    return 0
  }
}

/** 分配一个新的卡片 id（跨两张表唯一、单调递增）。发号器丢了会**就地自愈**，不再让写卡永久失败。 */
export function nextCardId(db) {
  db.prepare("UPDATE card_sequence SET seq = seq + 1 WHERE name = 'card'").run()
  let row = db.prepare("SELECT seq FROM card_sequence WHERE name = 'card'").get()
  if (!row) {
    ensureCardSequence(db)   // 见 ensureCardSequence 的说明：这里是最后一道自救
    db.prepare("UPDATE card_sequence SET seq = seq + 1 WHERE name = 'card'").run()
    row = db.prepare("SELECT seq FROM card_sequence WHERE name = 'card'").get()
  }
  if (!row) throw new Error('card_sequence 未初始化')
  return Number(row.seq)
}

/** 主库里的每一个 status 常量：只有它算「正常区」。 */
export const MAIN_STATUS = 'approved'
/**
 * 归档状态：**不进主库检索，但数据完整保留**。
 *
 * 为什么需要它：垃圾清理时"从未被召回/陈旧"只是弱证据，直接删风险太高。
 * 归档等于「先藏起来」——搜索默认看不到，需要时能翻出来、能恢复。
 * 物理上它住在 quarantine 表（复用已有的两套存储隔离），所以主库检索天然看不到它，
 * 不会重演「忘了加 WHERE 就泄漏」那类问题。
 */
export const ARCHIVE_STATUS = 'archived'
/** 隔离区里的状态常量（含归档）。 */
export const QUARANTINE_STATUSES = ['pending', 'rejected', 'deleted', ARCHIVE_STATUS]
/** 状态 → 它应该待在哪张表。 */
export function tableForStatus(status) {
  return String(status) === MAIN_STATUS ? 'cards' : 'quarantine'
}

/**
 * 迁移到两套存储（幂等，可重复执行，每次 getDb 都会跑一遍）：
 * 把主库里所有非 approved 的行搬进隔离区，并带上它们的 card_updates。
 *
 * 关键性质：**绝不删除任何内容**，只换表。老版本代码回滚后看不到隔离区（审核队列会
 * 显示为空），但数据还在同一个 .db 文件里，升级回来即恢复。
 */
export function migrateToQuarantine(db) {
  let pending = []
  try {
    pending = db.prepare("SELECT id, path FROM cards WHERE status <> ?").all(MAIN_STATUS)
  } catch { return 0 }
  if (!pending.length) return 0

  // 老库的 card_updates 有指向 cards(id) 的外键：把卡搬走时 FK 会拒绝删除主库行。
  // 迁移期间**临时关掉外键校验**（SQLite 允许 PRAGMA foreign_keys 在无事务时切换），
  // 搬完立刻恢复 —— 之后建表/写入仍受外键保护。
  let fkWasOn = false
  try {
    fkWasOn = db.prepare('PRAGMA foreign_keys').get().foreign_keys === 1
    if (fkWasOn) db.exec('PRAGMA foreign_keys = OFF')
  } catch { fkWasOn = false }

  // card_key 必须跟着搬：外部集成方（autokill-purge 等）靠它查状态，
  // 审核途中丢掉 key 会让它们把「待审」误判成 missing，进而重复提交。
  const insertQuarantine = db.prepare(`
    INSERT OR IGNORE INTO quarantine
      (id, path, kind, title, tags, body, summary, status, source, submitted_by, severity, reason, created_at, updated_at, deleted_at, quarantined_at, quarantine_reason, card_key)
    SELECT id, path, kind, title, tags, body, summary, status, source, submitted_by, severity, reason, created_at, updated_at, deleted_at, datetime('now'), '迁移：主库只保留 approved', card_key
    FROM cards WHERE id = ?
  `)
  const dropFromMain = db.prepare('DELETE FROM cards WHERE id = ?')

  let moved = 0
  for (const row of pending) {
    try {
      db.exec('BEGIN')
      const info = insertQuarantine.run(row.id)
      // card_updates 按 card_id 关联，id 不变 → 更新记录跟着卡一起走，无需改写
      if (info.changes) moved++
      dropFromMain.run(row.id)
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { /* 已回滚 */ }
      process.stderr.write(`[memory-eternal] 隔离迁移失败（${row.path}）：${e?.message || e}\n`)
    }
  }
  if (fkWasOn) { try { db.exec('PRAGMA foreign_keys = ON') } catch { /* 恢复失败：下次 getDb 会再设一次 */ } }
  if (moved) process.stderr.write(`[memory-eternal] 已把 ${moved} 张未审核卡搬进隔离区（主库只留 approved）\n`)
  return moved
}

/**
 * 一致性不变量：主库只能有 approved。
 * 供测试与「用量/今日」体检使用 —— 正常永远是 0，非 0 说明有代码绕过写入闸门。
 */
export function checkMainStoreInvariant(root) {
  const db = getDb(root)
  try {
    const bad = db.prepare('SELECT status, COUNT(*) n FROM cards WHERE status <> ? GROUP BY status').all(MAIN_STATUS)
    const total = db.prepare('SELECT COUNT(*) n FROM cards').get().n
    const quarantined = db.prepare('SELECT status, COUNT(*) n FROM quarantine GROUP BY status').all()
    return { ok: bad.length === 0, violations: bad, mainTotal: total, quarantine: quarantined }
  } catch (e) {
    return { ok: false, violations: [], mainTotal: 0, quarantine: [], error: String(e?.message || e) }
  }
}

/**
 * 审核守卫：根据 config 表的审核规则决定新卡 status。
 * 所有写入路径必须经过此函数，杜绝越权。
 *
 * 规则：
 * - config 表无 auditMode 记录 → 用 fallback（调用方传入的 status）
 * - auditMode = 'none' → approved（全部免审）
 * - auditMode = 'all' → 检查免审白名单，命中→approved，否则→pending
 *
 * @param {string} root - vault 根目录
 * @param {string} kind - 卡片类型
 * @param {string} submittedBy - 提交者
 * @param {string} fallback - 调用方传入的 status（无配置时使用）
 * @returns {'pending' | 'approved'}
 */
export function enforceAudit(root, kind, submittedBy, fallback = 'pending') {
  // 核心记忆 / 技能卡：**默认必须人工审核**，但尊重业主的显式审核配置 ——
  //   · auditMode = 'none'（关审核）→ 直接通过；
  //   · auditExemptKinds 含 core/skill 或 __all__（业主明确加白）→ 直接通过；
  //   · 其余一律待审（含默认没配置的情况）。
  // 为什么保留这个口子：业主 2026-12-05 口径「根据配置处理，需要审批则审批」——
  // 配置是人的显式动作，硬编码会让“关审核”这个开关对 core 失效，反而更难解释。
  const db = getDb(root)
  const get = (key) => { try { return db.prepare('SELECT value FROM config WHERE key = ?').get(key)?.value } catch { return null } }
  if (String(kind) === 'core' || String(kind) === 'skill') {
    const mode0 = get('auditMode')
    if (mode0 === 'none') return 'approved'
    const kinds0Raw = get('auditExemptKinds') || '[]'
    let kinds0 = []
    try { kinds0 = JSON.parse(kinds0Raw) } catch { kinds0 = String(kinds0Raw).split(',').map((s) => s.trim()).filter(Boolean) }
    if (kinds0.includes('__all__') || kinds0.includes(String(kind))) return 'approved'
    return 'pending'
  }
  const mode = get('auditMode')
  // 无配置 → 用调用方传入的 status
  if (!mode) return fallback
  if (mode === 'none') return 'approved'
  const agentsRaw = get('auditExemptAgents') || '[]'
  const kindsRaw = get('auditExemptKinds') || '[]'
  let agents = [], kinds = []
  try { agents = JSON.parse(agentsRaw) } catch { agents = agentsRaw.split(',').map(s => s.trim()).filter(Boolean) }
  try { kinds = JSON.parse(kindsRaw) } catch { kinds = kindsRaw.split(',').map(s => s.trim()).filter(Boolean) }
  if (agents.includes('__all__') || agents.includes(submittedBy)) return 'approved'
  if (kinds.includes('__all__') || kinds.includes(kind)) return 'approved'
  return 'pending'
}

/** 写入审核配置到 config 表（供 index.js 同步 DSH settings）。 */
export function setAuditConfig(root, { auditMode, auditExemptAgents, auditExemptKinds }) {
  const db = getDb(root)
  const upsert = db.prepare(`INSERT INTO config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
  if (auditMode !== undefined) upsert.run('auditMode', String(auditMode))
  if (auditExemptAgents !== undefined) upsert.run('auditExemptAgents', JSON.stringify(auditExemptAgents))
  if (auditExemptKinds !== undefined) upsert.run('auditExemptKinds', JSON.stringify(auditExemptKinds))
}

/** 从 .md 文件迁移到 SQLite（幂等：已存在的卡跳过）。 */
export async function migrateFromMarkdown(root) {
  const db = getDb(root)
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM cards').get()
  if (existing.cnt > 0) return { migrated: 0, skipped: existing.cnt }

  let migrated = 0
  const walk = async (dir, base) => {
    let ents = []
    try { ents = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const ent of ents) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) { await walk(full, base); continue }
      if (!ent.name.endsWith('.md')) continue
      try {
        const text = await fs.readFile(full, 'utf8')
        const { meta, body, summary } = parseCard(text)
        const rel = path.relative(base, full).split(path.sep).join('/')
        const stat = await fs.stat(full)
        db.prepare(`
          INSERT OR IGNORE INTO cards (path, kind, title, tags, body, summary, status, source, submitted_by, severity, reason, created_at, updated_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          rel,
          meta.kind || 'knowledge',
          meta.title || rel.replace(/\.[^.]*$/, '').replace(/^[^/]*\//, ''),
          JSON.stringify(meta.tags || []),
          body.trim(),
          summary,
          meta.status || 'pending',
          meta.source || '',
          meta.submittedBy || '',
          meta.severity || 'info',
          meta.reason || '',
          meta.created || stat.mtime.toISOString(),
          meta.updated || stat.mtime.toISOString(),
          meta.deletedAt || null,
        )
        migrated++
      } catch { /* 跳过坏文件 */ }
    }
  }
  await walk(root, root)
  return { migrated, skipped: 0 }
}

export function closeDb(root) {
  const resolved = path.resolve(root)
  const db = instances.get(resolved)
  if (db) { db.close(); instances.delete(resolved) }
}

/**
 * 动态改名：把 dir 下的库文件改成 newName（同目录内 rename，数据不搬），然后重开连接。
 *
 * 为什么要"改名"而不是只切 env：用户要的是**运行时**改，不重启、不改环境变量。
 * 语义：move=true（默认）真正把现有 .db 改成新名字；move=false 只切换到这个名字
 *      （目标不存在就新建一个空库，已有的旧库留着不动）。
 *
 * 安全：
 *   · 新名字走与 env 相同的校验（纯文件名 + .db 结尾 + ≤80 字符），非法直接拒；
 *   · 新名字已存在 → 拒绝（不覆盖别人的库）；
 *   · 改名前先 closeDb，改名后立刻 getDb 打开，失败则回滚文件名。
 *
 * @returns {{ok:true, from:string, to:string, moved:boolean, bytes:number}|{ok:false, error:string}}
 */
export function renameDbFile(dir, newName, { move = true } = {}) {
  const resolved = path.resolve(dir)
  const from = dbFileIn(resolved)
  // 用同一套校验：先借 dbFileName 的规则（env 注入方式最省事）
  const to = dbFileName({ MEMORY_DB_FILE: newName })
  if (to !== String(newName || '').trim()) return { ok: false, error: '库名不合法：只允许字母数字 . _ -，必须以 .db 结尾（≤80 字符）' }
  if (to === from) return { ok: true, from, to, moved: false, bytes: 0, note: 'unchanged' }

  const fromPath = path.join(resolved, from)
  const toPath = path.join(resolved, to)
  if (existsSync(toPath)) return { ok: false, error: '目标库已存在：' + to + '（不覆盖已有库）' }

  let bytes = 0
  try { bytes = statSync(fromPath).size } catch { /* 还没建库 */ }

  // 先关连接（Windows 上开着句柄改名会 EBUSY）
  try { closeDb(resolved) } catch { /* 没开过就算了 */ }

  let moved = false
  if (move && existsSync(fromPath)) {
    try {
      renameSync(fromPath, toPath)
      for (const suffix of ['-wal', '-shm']) {
        const a = fromPath + suffix
        const b = toPath + suffix
        if (existsSync(a)) { try { renameSync(a, b) } catch { /* 单文件失败不影响主库 */ } }
      }
      moved = true
    } catch (e) {
      // 回滚：把连接重新打开，文件名保持原样
      try { getDb(resolved) } catch { /* 忽略 */ }
      return { ok: false, error: '改名失败：' + String((e && e.message) || e) }
    }
  }

  // 立刻重开（失败也要把原库重新打开，别让服务处于"没有库"的状态）
  try {
    getDb(resolved)
  } catch (e) {
    if (moved) { try { renameSync(toPath, fromPath) } catch { /* 忽略 */ } }
    try { getDb(resolved) } catch { /* 忽略 */ }
    return { ok: false, error: '新库打开失败，已回滚：' + String((e && e.message) || e) }
  }

  writeDbNameMark(resolved, to)
  return { ok: true, from, to, moved, bytes }
}

/**
 * 关闭全部缓存连接（测试清理用：Windows 上开着连接删目录会 EBUSY）。 */
export function closeAllDb() {
  for (const db of instances.values()) { try { db.close() } catch {} }
  instances.clear()
}

// ── 备份清单 / 保留策略 / 「上次成功备份时间」 ─────────────────────────────
//
// 为什么这些要放在 db.js：定时器（index.js）、HTTP 状态接口（lib/api.js）、
// 容灾还原（lib/auto-restore.js）与 CLI 演练（scripts/backup-drill.mjs）都读同一份
// 备份目录。各自 `readdirSync` 一遍就会出现「面板说有 5 份、定时器认为只有 3 份」
// 这种各说各话的现场。

/** 备份目录（与主库同盘）。 */
export function backupDirOf(root) {
  return path.join(path.resolve(root), 'backups')
}

// memory-eternal-YYYY-MM-DD_HHMM.db（插件/定时器）或 memory-eternal-YYYY-MM-DD.db（drill 镜像）
const BACKUP_NAME_RE = /^memory-eternal-(\d{4})-(\d{2})-(\d{2})(?:[_-]\d{2,4})?\.db$/

/**
 * 从备份文件名里取出「哪一天」（`YYYY-MM-DD`）；认不出返回 ''。
 *
 * 为什么按文件名而不按 mtime：复制 / 镜像 / 从另一台机器救回来的备份，mtime 全是
 * 「被复制的那一刻」，按 mtime 算保留期会把这些备份集体当新的留下、把真该留的删掉。
 * 文件名里的日期是备份**那一刻**的时间，也是 restore 排序（latest）用的同一个口径。
 */
export function backupDayOf(name) {
  const m = BACKUP_NAME_RE.exec(String(name || ''))
  return m ? `${m[1]}-${m[2]}-${m[3]}` : ''
}

const pad2 = (n) => String(n).padStart(2, '0')
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

/**
 * 列出备份清单（新 → 旧）。
 * @returns {Promise<Array<{name:string,path:string,at:string,atMs:number,sizeMB:number,day:string}>>}
 */
export async function listBackupFiles(root) {
  const dir = backupDirOf(root)
  let names = []
  try { names = await fs.readdir(dir) } catch { return [] }
  const out = []
  for (const name of names) {
    if (!name.startsWith('memory-eternal-') || !name.endsWith('.db')) continue
    const file = path.join(dir, name)
    let st
    try { st = await fs.stat(file) } catch { continue }
    if (!st.isFile()) continue
    out.push({
      name,
      path: file,
      // at 给前端展示（「最近一次备份时间」），mtime 只是文件时间；文件名表示备份时点，
      // 但对 `memory-eternal-YYYY-MM-DD_HHMM.db` 来说两者相差不到一分钟，用 mtime 更精确到分钟。
      at: new Date(st.mtimeMs).toISOString(),
      atMs: st.mtimeMs,
      sizeMB: +(st.size / 1048576).toFixed(2),
      day: backupDayOf(name),
    })
  }
  // 文件名里带日期+时间，字典序 = 时间序（同一天内 HHMM 也单调）
  out.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
  return out
}

/** 「上次成功备份」状态文件：<vault>/backups/.last-backup.json（进程重启也要记得）。 */
export function backupStatePath(root) {
  return path.join(backupDirOf(root), '.last-backup.json')
}

/** 读「上次成功备份」状态（没有 / 坏了都返回空状态，不抛）。 */
export function readBackupState(root) {
  const empty = { at: '', atMs: 0, name: '', cards: null, kept: 0, pruned: 0 }
  try {
    const d = JSON.parse(readFileSync(backupStatePath(root), 'utf8'))
    if (!d || typeof d !== 'object') return empty
    const atMs = Number(d.atMs) || (d.at ? Date.parse(String(d.at)) || 0 : 0)
    return {
      at: String(d.at || (atMs ? new Date(atMs).toISOString() : '')),
      atMs,
      name: String(d.name || ''),
      cards: Number.isFinite(Number(d.cards)) && Number(d.cards) >= 0 ? Number(d.cards) : null,
      kept: Number(d.kept) || 0,
      pruned: Number(d.pruned) || 0,
    }
  } catch { return empty }
}

/** 原子写「上次成功备份」状态（写失败不影响备份本身）。 */
export function writeBackupState(root, info = {}) {
  const dir = backupDirOf(root)
  const at = String(info.at || new Date().toISOString())
  const atMs = Number(info.atMs) || Date.parse(at) || Date.now()
  const data = {
    at,
    atMs,
    name: String(info.name || ''),
    cards: Number.isFinite(Number(info.cards)) ? Number(info.cards) : null,
    kept: Number(info.kept) || 0,
    pruned: Number(info.pruned) || 0,
  }
  try {
    mkdirSync(dir, { recursive: true })
    const file = backupStatePath(root)
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch { /* 状态文件写不进去不影响备份可用性 */ }
  return data
}

/**
 * 「上次成功备份是什么时候」（毫秒）。定时器只靠它判断周期 —— 进程内变量一重启就归零，
 * 会导致每次重启都立刻补一遍备份、或反过来一整天不再备份。
 *
 * 优先状态文件；没有（老版本 / 只用 scripts/backup-drill.mjs 备过）时退回最新备份文件的 mtime，
 * 这样升级后第一次也不会因为「没有状态文件」而立刻重复备份。
 */
export function lastBackupAt(root) {
  const st = readBackupState(root)
  if (st.atMs > 0) return st.atMs
  try {
    const dir = backupDirOf(root)
    let newest = 0
    for (const name of readdirSync(dir)) {
      if (!name.startsWith('memory-eternal-') || !name.endsWith('.db')) continue
      try { newest = Math.max(newest, statSync(path.join(dir, name)).mtimeMs) } catch { /* 忽略单个文件 */ }
    }
    return newest
  } catch { return 0 }
}

/**
 * 归一保留参数。
 *   keepDays：按天过期（<=0 = 关闭按天过期）
 *   maxKeep ：份数上限（<=0 = 不限份数，只受 keepDays 约束）
 *
 * 为什么 maxKeep 默认从 7 改成「不限」：同日去重已经保证「一天最多一份」，
 * 30 天保留期自然会收敛到 30 份；再用一个 7 份的硬上限去兜底，等于把 keepDays
 * 变成摆设（永远只有 7 天历史）。需要硬上限的场景（CI / 小磁盘）显式传 maxKeep 即可。
 */
export function normalizeRetention({ maxKeep = 0, keepDays = 30 } = {}) {
  const days = Number(keepDays)
  const keep = Number(maxKeep)
  return {
    keepDays: Number.isFinite(days) && days > 0 ? Math.floor(days) : 0,
    maxKeep: Number.isFinite(keep) && keep > 0 ? Math.floor(keep) : 0,
  }
}

/**
 * 这份备份是否已超过保留天数（按文件名里的日期算；当天算第 1 天）。
 * 认不出日期的一律**不删**（宁可留着，也不猜）。
 */
export function isExpiredBackup(name, keepDays, now = new Date()) {
  const days = Number(keepDays) || 0
  if (days <= 0) return false
  const day = backupDayOf(name)
  if (!day) return false
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  cutoff.setDate(cutoff.getDate() - (days - 1))
  // ISO 日期字符串的字典序 = 时间序，直接比字符串，避免时区换算
  return day < dayKey(cutoff)
}

/**
 * 拿只读连接**当场**检查一个 .db 文件是否可用（quick_check），并尽可能数出卡片数。
 * 为什么不复用 dbStatus()：那是**缓存**的打开时结论，文件可能在那之后被写坏/替换 ——
 * 恢复流程必须看**此刻**的真相。
 * @returns {{ok:boolean, cards:number, error:string}}
 */
/**
 * 文件头是不是 SQLite 库（`SQLite format 3\0`）。
 *
 * 为什么先看头再打开：win32 上对**已经坏掉的文件**调 `new DatabaseSync(...)` + `PRAGMA quick_check`
 * 时，语句报错后连接 close() 可能返回 SQLITE_BUSY（未 finalize 的语句），句柄要等 GC 才释放；
 * 紧接着「现场留证」的整文件改名就会撞 EBUSY，把一次本来能成功的恢复拒掉。
 * 只读头 16 字节就足以判定「这不是库」，既准确又完全不产生 SQLite 句柄。
 * 空文件（0 字节）算可用：SQLite 会把它当成空库打开。
 */
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1')
function looksLikeSqlite(file) {
  let fd = -1
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(16)
    const n = readSync(fd, buf, 0, 16, 0)
    if (n === 0) return true
    return n === 16 && buf.equals(SQLITE_MAGIC)
  } catch {
    return true // 读不到就交给 SQLite 自己判定，别在这里改变语义
  } finally {
    if (fd >= 0) { try { closeSync(fd) } catch { /* 忽略 */ } }
  }
}

export function probeDbFile(file) {
  if (!looksLikeSqlite(file)) return { ok: false, cards: -1, error: 'file is not a database（文件头不是 SQLite）' }
  let probe = null
  try {
    probe = new DatabaseSync(file, { readOnly: true })
    const row = probe.prepare('PRAGMA quick_check').get()
    const verdict = String((row && (row.quick_check || Object.values(row)[0])) || '')
    if (verdict.toLowerCase() !== 'ok') return { ok: false, cards: -1, error: 'quick_check 未通过：' + verdict }
    let cards = -1
    try { cards = Number(probe.prepare('SELECT count(*) AS n FROM cards').get().n) } catch { cards = -1 }
    return { ok: true, cards, error: '' }
  } catch (e) {
    return { ok: false, cards: -1, error: String((e && e.message) || e) }
  } finally {
    // close 可能因为残留语句返回 BUSY：试几次，别把句柄留给 GC（Windows 上会卡住后续改名）
    for (let i = 0; probe && i < 3; i++) {
      try { probe.close(); probe = null; break } catch { /* 再试一次 */ }
    }
  }
}

/**
 * 从备份恢复数据库（issue #31 的现实出路：WAL 头一旦损坏，代码修不了**数据**，只能用备份重建）。
 *
 * 硬约束 —— **宁可拒绝，也不破坏现场**：
 *   1. **不删任何东西**：当前库连同 -wal/-shm 一律改名成 `*.corrupt-<时间戳>` 留证；
 *   2. 替换前先**校验备份真的可用**（能打开 + `PRAGMA quick_check` 通过 + 能数出卡片）；
 *   3. 拒绝「拿正在使用的库当备份」（自己替换自己）；
 *   4. 当前库**明明可写**时需要显式 `force`（防止手滑覆盖好数据）；
 *   5. 恢复后**复核**（重新打开 + 写探针 + 卡片数），结果如实返回。
 *
 * @param {string} root vault 目录
 * @param {{from?:string, force?:boolean, dryRun?:boolean, lockRetries?:number, lockDelayMs?:number}} opts
 *   from：'latest' | 备份文件名 | 绝对路径
 *   lockRetries / lockDelayMs：留证改名的退避窗口（默认 15 次 × 200ms）。
 *     导入还原路径会先让别的进程放掉句柄，对方退出需要一点时间 → 传更大的窗口（40 × 250ms）。
 */
export async function restoreFromBackup(root, { from = '', force = false, dryRun = false, lockRetries = 15, lockDelayMs = 200 } = {}) {
  const dir = path.resolve(root)
  const dbPath = path.join(dir, dbFileIn(dir))
  const backupsDir = path.join(dir, 'backups')
  let src = String(from || '').trim()
  if (!src) return { ok: false, error: '缺少备份来源（--restore latest 或 --restore <备份文件名>' + '）' }
  if (src === 'latest') {
    const files = (await fs.readdir(backupsDir).catch(() => []))
      .filter((f) => f.startsWith('memory-eternal-') && f.endsWith('.db')).sort().reverse()
    if (!files.length) return { ok: false, error: '没有可用备份：' + backupsDir }
    src = path.join(backupsDir, files[0])
  } else if (!src.includes('/') && !src.includes('\\')) {
    src = path.join(backupsDir, src)
  }
  src = path.resolve(src)
  if (src === path.resolve(dbPath)) return { ok: false, error: '备份文件不能是正在使用的库本身' }
  let st
  try { st = await fs.stat(src) } catch { return { ok: false, error: '备份文件不存在：' + src } }
  if (!st.isFile()) return { ok: false, error: '不是文件：' + src }

  // ② 校验备份可用（只读连接 + quick_check + 卡片数）
  const backup = probeDbFile(src)
  if (!backup.ok) return { ok: false, error: '备份不可用（' + src + '）：' + backup.error }
  const cards = backup.cards

  // ④ 当前库**此刻**仍然健康时要求显式 force（手滑保护）—— 用当场探测，别信缓存。
  //    force 已经给了就不必再探：目的只是「拦手滑」，而 force 表示用户明确要覆盖。
  //    少一次打开还有一个实际好处——Windows 上刚被探测过（哪怕是只读、哪怕文件是坏的）
  //    的库文件，句柄释放有延迟，紧接着的整文件改名会撞 EBUSY。
  const curNow = (!force && existsSync(dbPath)) ? probeDbFile(dbPath) : { ok: false }
  if (curNow.ok && !force) {
    return { ok: false, code: 'DB_HEALTHY', error: '当前库此刻是完好的（quick_check 通过），恢复会覆盖它 —— 确认要恢复请加 --force', cards }
  }
  if (dryRun) return { ok: true, dryRun: true, from: src, cards, note: '仅演练：未改任何文件' }

  // ① 先关掉本进程里这个库的连接（Windows 上不关会改名失败）
  try { closeDb(dir) } catch { /* 忽略 */ }
  // ② 现场留证：**顺序很关键** —— 先挪 -wal / -shm（它们最容易被别的进程锁着），
  //    最后才挪主库。老实现是主库优先，一旦 -wal 改名 EBUSY，主库已经挪走、WAL 还在原地，
  //    结果就是「库文件凭空消失 + 打开报 malformed」的半残状态（真实踩过）。
  //    任何一步失败都把已挪的**改回原名**，最坏情况是「什么都没变」。
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const movedAside = []
  const movedPairs = []
  const rollback = () => {
    for (let i = movedPairs.length - 1; i >= 0; i--) {
      const [from, to] = movedPairs[i]
      try { renameSync(to, from) } catch { /* 回滚失败只能如实报告 */ }
    }
  }
  for (const suffix of ['-wal', '-shm', '']) {
    const f = dbPath + suffix
    if (!existsSync(f)) continue
    const to = f + '.corrupt-' + stamp
    try {
      // **必须 await**：renameWithRetry 是 async 的。不 await 时它 reject 的 EBUSY
      // 不会被这里的 try/catch 接住（同步 try 抓不到未 await 的 Promise），而是变成
      // unhandled rejection 把宿主进程带走 —— 而且下面的 rollback 分支成了死代码。
      // issue #72 复现 3：面板「导入备份」选 mac 产出的 .db → fatal load failure。
      await renameWithRetry(f, to, { retries: lockRetries, delayMs: lockDelayMs })
      movedAside.push(to)
      movedPairs.push([f, to])
    } catch (e) {
      rollback()
      return {
        ok: false,
        error: '现场留证失败（' + f + '）：' + String((e && e.message) || e) +
          '（已改名的文件已还原，本次未做任何替换。别的进程还占着库时，先完全退出 DSH 再试）',
        movedAside: [],
      }
    }
  }
  // ③ 备份 → 库
  try { copyFileSync(src, dbPath) } catch (e) {
    return { ok: false, error: '写入新库失败：' + String((e && e.message) || e), movedAside }
  }
  // ⑤ 复核
  try {
    const db = getDb(dir)
    const health = checkDbHealth(db)
    const n = Number(db.prepare('SELECT count(*) AS n FROM cards').get().n)
    // ⑥ 索引补偿（issue: 导入还原后召回静默变差）
    //    备份里的 cards_fts 可能本来就不全（写卡增量索引只在写路径维护，存量卡靠脚本补），
    //    而 ensureIndex 在生产代码里**没有调用点** —— 恢复完索引缺口会一直留着，
    //    召回悄悄退化成「全表扫描 + 子串计数」。这里恢复成功后立刻对账一次。
    //    只做增量 diff（不是无条件重建）：索引完整时它几乎零成本。
    let fts = null
    if (health.writable) {
      try {
        const { ensureIndex, indexStats } = await import('./search-index.js')
        const r = ensureIndex(db)
        const st = indexStats(db)
        // ensureIndex 正常返回 {rebuilt:'none'|'partial'|'skipped'}；整表重建时走 reindexAll，返回 {ok,indexed}
        fts = { ok: true, rebuilt: (r && (r.rebuilt || (r.ok ? 'all' : 'none'))) || 'none', cards: st.cards, indexed: st.indexed }
      } catch (e) {
        // 索引补不上不影响数据可用性（召回会回落旧路径），但要让调用方看得见
        fts = { ok: false, error: String((e && e.message) || e) }
      }
    }
    return {
      ok: Boolean(health.writable),
      from: src,
      cards: n,
      backupCards: cards,
      health,
      fts,
      movedAside,
      note: health.writable
        ? '已用备份重建；原现场已改名留证（可人工检查后再删）'
        : '已替换文件，但写探针仍失败：请贴 doctor 输出',
    }
  } catch (e) {
    return { ok: false, error: '复核失败：' + String((e && e.message) || e), movedAside, from: src }
  }
}

/**
 * SQLite 备份：用 `VACUUM INTO` 创建紧凑副本，备份后立刻自校验。
 *
 * 保留策略（两条**都**生效，先按天过期、再按份数兜底）：
 *   keepDays = 30  超过保留天数的备份删掉（按文件名里的日期算，当天算第 1 天）
 *   maxKeep  = 0   份数上限（0 = 不限；同日去重后一天最多一份，份数天然收敛）
 *
 * @param {string} root vault 目录
 * @param {{maxKeep?:number, keepDays?:number}} [opts]
 * @returns {Promise<{ok:boolean, path?:string, cards?:number, kept?:number, pruned?:number,
 *   prunedExpired?:number, prunedMaxKeep?:number, deduped?:number, retention?:object, error?:string}>}
 */
export async function backupDb(root, { maxKeep = 0, keepDays = 30 } = {}) {
  const resolved = path.resolve(root)
  const dbPath = path.join(resolved, dbFileIn(resolved))
  const backupDir = path.join(resolved, 'backups')
  await fs.mkdir(backupDir, { recursive: true })
  const now = new Date()
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const time = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
  const backupPath = path.join(backupDir, `memory-eternal-${date}_${time}.db`)
  const listBackups = async () => (await fs.readdir(backupDir).catch(() => []))
    .filter(f => f.startsWith('memory-eternal-') && f.endsWith('.db')).sort().reverse()
  try {
    const db = getDb(root)
    // VACUUM INTO 遇到已存在的目标文件会直接报 "output file already exists"，
    // 而同一分钟内重复触发（手动点备份、进程重启后补跑）是完全正常的 —— 先让路。
    try { await fs.unlink(backupPath) } catch { /* 不存在就算了 */ }
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`)

    // ① 备份后**立刻**自校验：写坏的备份必须在这里被抓住，不能等它把保留窗口里
    //    唯一一份好备份挤掉之后才发现（原来的实现只报 ok，实际上等于不校验）。
    const probe = probeDbFile(backupPath)
    let liveCards = -1
    try { liveCards = Number(db.prepare('SELECT count(*) AS n FROM cards').get().n) } catch { liveCards = -1 }
    const short = probe.ok && probe.cards >= 0 && liveCards >= 0 && probe.cards < liveCards
    if (!probe.ok || short) {
      try { await fs.unlink(backupPath) } catch { /* 忽略 */ }
      return {
        ok: false,
        error: '备份自校验失败（坏备份已删除）：' + (probe.error || `备份 ${probe.cards} 张 < 主库 ${liveCards} 张`),
      }
    }

    // ② 同一天只留最新一份：小时级重复触发（进程重启、手动点备份）会把保留窗口
    //    挤成只覆盖更少的天数，这里按「天」去重。
    let deduped = 0
    for (const f of await listBackups()) {
      if (f === path.basename(backupPath)) continue
      if (!f.startsWith(`memory-eternal-${date}`)) continue
      try { await fs.unlink(path.join(backupDir, f)); deduped++ } catch { /* 忽略 */ }
    }

    // ③ 保留策略：**先**按天过期清理，**再**按份数上限兜底（两条都生效）。
    //    顺序有意义：先删过期的，份数上限才不会因为「过期文件还占着名额」而误删近期备份。
    const retention = normalizeRetention({ maxKeep, keepDays })
    let prunedExpired = 0
    if (retention.keepDays) {
      for (const f of await listBackups()) {
        if (f === path.basename(backupPath)) continue
        if (!isExpiredBackup(f, retention.keepDays)) continue
        try { await fs.unlink(path.join(backupDir, f)); prunedExpired++ } catch { /* 忽略 */ }
      }
    }
    let prunedMaxKeep = 0
    if (retention.maxKeep) {
      for (const old of (await listBackups()).slice(retention.maxKeep)) {
        try { await fs.unlink(path.join(backupDir, old)); prunedMaxKeep++ } catch { /* 忽略 */ }
      }
    }

    // ③-1 孤儿「导入介质」清理：面板导入还原会先把上传内容落成 backups/import-<时间>.db
    //      再交给 restoreFromBackup（统一走留证改名那条路）。旧实现失败时不删这个文件，
    //      而保留策略只认 `memory-eternal-*.db` —— 于是每次失败的导入都在这里永久留下一份**整库体积**的
    //      副本（实测 4 次失败积了 749MB）。这里兜住历史残留与进程被杀的情况：
    //      超过 24h 的 import-* 一律清掉；正在进行的导入 mtime 是刚才，不会误删。
    let prunedOrphanImport = 0
    try {
      for (const f of await fs.readdir(backupDir)) {
        if (!/^import-[^\\/]*\.db(?:-(?:wal|shm))?$/i.test(f)) continue
        const abs = path.join(backupDir, f)
        let st
        try { st = await fs.stat(abs) } catch { continue }
        if (Date.now() - st.mtimeMs < 24 * 3600 * 1000) continue
        try { await fs.unlink(abs); prunedOrphanImport++ } catch { /* 被占用就算了，下次再来 */ }
      }
    } catch { /* 目录读不到就跳过：孤儿清理永远不该让备份失败 */ }

    const remain = await listBackups()
    const pruned = prunedExpired + prunedMaxKeep

    // ④ 记下「上次成功备份时间」：定时器跨越进程重启也要知道该不该再备（见 lastBackupAt）
    writeBackupState(resolved, {
      at: new Date().toISOString(),
      atMs: Date.now(),
      name: path.basename(backupPath),
      cards: probe.cards,
      kept: remain.length,
      pruned,
    })

    return {
      ok: true,
      path: backupPath,
      kept: remain.length,
      cards: probe.cards,
      // pruned = 本次被保留策略清掉的份数（过期 + 超限），与 kept 分开报，便于前端展示「清理了 N 份」
      pruned,
      prunedExpired,
      prunedMaxKeep,
      // 孤儿导入介质（失败的导入留下的整库副本）单独计数：它们不属于保留策略
      prunedOrphanImport,
      deduped,
      retention,
    }
  } catch (e) {
    try { await fs.unlink(backupPath) } catch { /* 忽略 */ }
    return { ok: false, error: String(e.message || e) }
  }
}
