// 宿主（agent）注册表 + 私有空间目录
//
// 术语（业主口径）：
//   · 宿主 = 接入本记忆库的客户端程序（DSH / autokill-purge / chatbot / codex …），
//     代码里仍叫 agent（Host 在 HTTP / hostRole / hostAllowed 里已有别的含义，不能撞）。
//   · 空间 = 一个独立的库（目录 + 自己的 .db）。公共空间是业主原有的 memory-vault；
//     每个宿主登记后分配一个私有空间。
//
// 身份的唯一来源是 **密钥**：
//   · 宿主带 key 调用 → 身份 = 该宿主 → 默认写自己的私有空间；
//   · 没有 key → 只读公共空间，写入 401（错误里写明怎么登记）。
//   请求体里的 submittedBy / source / agent / x-memory-agent 一律**不采信**（只作为日志字段）。
//
// 为什么要单独一个模块：api.js 已经 3000+ 行，密钥解析 / 空间目录 / 注册表读写
// 塞进去以后没人敢改；这里保持纯函数 + 显式 root 参数，便于单测。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { getDb, dbFileIn, writeDbNameMark } from './db.js'

/** 公共空间的固定名字（面板切换器、space 参数都用它）。 */
export const PUBLIC_SPACE = 'public'
/** 主库空间名：官方 memory-eternal.db 就属于这个空间（业主自己的库）。 */
export const PRIMARY_SPACE = 'memory-eternal'
/** 私有空间的根目录名（放在 $DSH_HOME 下，刻意不叫 memory-vault*，见 isSpacesPath）。 */
export const SPACES_DIR_NAME = 'memory-spaces'
/** 写入公共空间允许的卡片类型：只有「知识/技能/核心」配进公共库。 */
export const PUBLIC_WRITE_KINDS = ['skill', 'knowledge', 'core']

/** 宿主名规则：会被用作目录名与卡片署名，所以只允许安全字符。 */
const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,39}$/

export function isValidAgentName(name) {
  return NAME_RE.test(String(name || ''))
}

export function homeDir(env = process.env) {
  return String((env && env.DSH_HOME) || '').trim() || path.join(os.homedir(), '.dsh')
}

export function spacesRoot(env = process.env, vaultRoot = '') {
  // 云端「一库多空间」：给了库目录就以它为界（<库>/memory-spaces），
  // 否则沿用全局 ~/.dsh/memory-spaces（本机行为一字不改）。
  const v = String(vaultRoot || '').trim()
  if (v) return path.join(path.resolve(v), SPACES_DIR_NAME)
  const custom = String((env && env.MEMORY_SPACES_DIR) || '').trim()
  if (custom) return path.resolve(custom)
  return path.join(homeDir(env), SPACES_DIR_NAME)
}

/** 某个宿主的私有空间目录（纯路径推导，不建目录、不碰磁盘）。 */
export function spaceDirOf(name, env = process.env, vaultRoot = '') {
  const safe = String(name || '')
  if (!isValidAgentName(safe)) return ''
  return path.join(spacesRoot(env, vaultRoot), safe)
}

/**
 * 从库路径反推「这张卡属于哪个空间」（P1 空间来源）。
 *
 * `memory-spaces/<name>/<name>.db` → `<name>`；其余（含自定义目录的主库）→ `memory-eternal`。
 * 纯路径推导：不读注册表、不碰磁盘，任何写入路径都能安全调用。
 */
export function spaceOfRoot(root, env = process.env, vaultRoot = '') {
  try {
    const p = path.resolve(String(root || ''))
    const rel = path.relative(path.resolve(spacesRoot(env, vaultRoot)), p)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return PRIMARY_SPACE
    const seg = rel.split(/[\\/]/)[0]
    return isValidAgentName(seg) ? seg : PRIMARY_SPACE
  } catch { return PRIMARY_SPACE }
}

/**
 * 确保私有空间目录存在，并**先把库名标记写进目录**再返回。
 *
 * 为什么要先写标记：getDb(root) 用 dbFileIn(root) 决定库文件名，目录里一个 .db 都没有时
 * 会回落到默认名 memory-eternal.db。而业主定的是 <宿主名>.db —— 标记文件
 * （.memory-eternal-dbname）是唯一能让首次打开就用对名字的入口。
 */
export function ensureSpaceDir(name, env = process.env, vaultRoot = '') {
  const dir = spaceDirOf(name, env, vaultRoot)
  if (!dir) return { ok: false, error: 'AGENT_NAME_INVALID' }
  try {
    fs.mkdirSync(dir, { recursive: true })
    const want = name + '.db'
    let cur = ''
    try { cur = fs.readFileSync(path.join(dir, '.memory-eternal-dbname'), 'utf8').trim() } catch { cur = '' }
    if (cur !== want) writeDbNameMark(dir, want)
    // 落地一个空库：登记后「空间存在」这件事必须是可枚举的（面板列空间、备份、doctor 都靠它），
    // 否则会出现“登记了但没人知道这个空间在哪”的空壳目录。
    try { getDb(dir) } catch { /* 库打不开不阻断登记，写入时会再报 */ }
    return { ok: true, dir, db: path.join(dir, want) }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

/** 这个绝对路径是不是私有空间目录（旧版 /vaults 与 guardPath 要把它挡住）。 */
export function isSpacesPath(abs, env = process.env, vaultRoot = '') {
  try {
    const root = path.resolve(spacesRoot(env, vaultRoot))
    const p = path.resolve(String(abs || ''))
    const rel = path.relative(root, p)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  } catch { return false }
}

/** 空间目录里有没有真正的库文件（列空间要据此过滤，避免列出空壳目录）。 */
export function spaceHasDb(dir) {
  try {
    const name = dbFileIn(dir)
    return fs.existsSync(path.join(dir, name))
  } catch { return false }
}

const AGENTS_DDL = [
  'CREATE TABLE IF NOT EXISTS agents (',
  '  name TEXT PRIMARY KEY,',
  '  space_dir TEXT NOT NULL,',
  '  key_hash TEXT NOT NULL,',
  '  grants TEXT DEFAULT \'{}\',',
  '  created_at TEXT DEFAULT (datetime(\'now\')),',
  '  revoked_at TEXT,',
  '  last_seen_at TEXT',
  ')',
].join('\n')

function agentsTable(db) {
  // 表由 lib/db.js 的 initTables 建（幂等）；这里再兜底一次，
  // 防止有人手工删表后整个 API 500。
  try { db.exec(AGENTS_DDL) } catch { /* 打不开库时交给上层报错 */ }
}

function rowOut(r) {
  if (!r) return null
  let grants = {}
  try { grants = JSON.parse(r.grants || '{}') || {} } catch { grants = {} }
  return {
    name: r.name,
    spaceDir: r.space_dir,
    grants: {
      publicWrite: grants.publicWrite === true,
      privateAutoApprove: grants.privateAutoApprove === true,
    },
    createdAt: r.created_at,
    revokedAt: r.revoked_at || '',
    lastSeenAt: r.last_seen_at || '',
  }
}

/** 已登记宿主列表（含已撤销的，UI 要能看到并重新发 key）。 */
export function listAgents(publicRoot) {
  const db = getDb(publicRoot)
  agentsTable(db)
  const rows = db.prepare('SELECT name, space_dir, key_hash, grants, created_at, revoked_at, last_seen_at FROM agents ORDER BY created_at').all()
  return rows.map(rowOut)
}

function hashKey(key, salt) {
  return crypto.createHash('sha256').update(String(salt) + '|' + String(key)).digest('hex')
}

/**
 * 登记一个宿主，返回**一次性明文 key**（库里只存盐 + 哈希）。
 * @returns {{ok:true,name,key,spaceDir,grants}|{ok:false,code?:string,error:string}}
 */
export function createAgent(publicRoot, { name, grants = {}, env = process.env } = {}) {
  const safe = String(name || '').trim()
  if (!isValidAgentName(safe)) return { ok: false, code: 'AGENT_NAME_INVALID', error: '宿主名不合法' }
  const db = getDb(publicRoot)
  agentsTable(db)
  const exists = db.prepare('SELECT name, revoked_at FROM agents WHERE name = ?').get(safe)
  if (exists && !exists.revoked_at) return { ok: false, code: 'AGENT_EXISTS', error: '宿主已登记' }
  const dir = ensureSpaceDir(safe, env)
  if (!dir.ok) return { ok: false, code: 'AGENT_NAME_INVALID', error: dir.error }
  const key = 'mek_' + safe + '_' + crypto.randomBytes(24).toString('hex')
  const salt = crypto.randomBytes(12).toString('hex')
  const stored = 'sha256$' + salt + '$' + hashKey(key, salt)
  const g = JSON.stringify({
    publicWrite: grants.publicWrite === true,
    privateAutoApprove: grants.privateAutoApprove === true,
  })
  if (exists) {
    db.prepare('UPDATE agents SET key_hash = ?, grants = ?, space_dir = ?, revoked_at = NULL WHERE name = ?').run(stored, g, dir.dir, safe)
  } else {
    db.prepare('INSERT INTO agents (name, space_dir, key_hash, grants) VALUES (?,?,?,?)').run(safe, dir.dir, stored, g)
  }
  const row = db.prepare('SELECT * FROM agents WHERE name = ?').get(safe)
  return { ok: true, ...rowOut(row), key }
}

/** 撤销：立即失效（key 校验时 revoked_at 非空即拒），空间数据保留。 */
export function revokeAgent(publicRoot, name) {
  const db = getDb(publicRoot)
  agentsTable(db)
  const r = db.prepare("UPDATE agents SET revoked_at = datetime('now') WHERE name = ? AND revoked_at IS NULL").run(String(name || ''))
  if (!r || r.changes === 0) return { ok: false, code: 'AGENT_NOT_FOUND' }
  return { ok: true }
}

/** 改授权（publicWrite / privateAutoApprove）。 */
export function updateAgentGrants(publicRoot, name, grants = {}) {
  const db = getDb(publicRoot)
  agentsTable(db)
  const row = db.prepare('SELECT grants FROM agents WHERE name = ?').get(String(name || ''))
  if (!row) return { ok: false, code: 'AGENT_NOT_FOUND' }
  let cur = {}
  try { cur = JSON.parse(row.grants || '{}') || {} } catch { cur = {} }
  const next = {
    publicWrite: grants.publicWrite === undefined ? cur.publicWrite === true : grants.publicWrite === true,
    privateAutoApprove: grants.privateAutoApprove === undefined ? cur.privateAutoApprove === true : grants.privateAutoApprove === true,
  }
  db.prepare('UPDATE agents SET grants = ? WHERE name = ?').run(JSON.stringify(next), String(name))
  return { ok: true, grants: next }
}

/**
 * 校验 key → 宿主行。
 * key 形态 mek_<宿主名>_<48 位 hex>：从右侧取定长 secret 解析，宿主名允许含点/下划线/连字符。
 * @returns {{ok:true,agent:object}|{ok:false,code:'KEY_REVOKED'|'NOT_REGISTERED'}}
 */
export function verifyAgentKey(publicRoot, key) {
  const raw = String(key || '').trim()
  const body = raw.replace(/^Bearer\s+/i, '')
  const m = /^mek_(.+)_([0-9a-f]{48})$/.exec(body)
  if (!m) return { ok: false, code: 'NOT_REGISTERED' }
  const name = m[1]
  const secret = m[2]
  if (!isValidAgentName(name)) return { ok: false, code: 'NOT_REGISTERED' }
  let row = null
  try {
    const db = getDb(publicRoot)
    agentsTable(db)
    row = db.prepare('SELECT name, space_dir, key_hash, grants, revoked_at FROM agents WHERE name = ?').get(name)
  } catch { return { ok: false, code: 'NOT_REGISTERED' } }
  if (!row) return { ok: false, code: 'NOT_REGISTERED' }
  if (row.revoked_at) return { ok: false, code: 'KEY_REVOKED' }
  const parts = String(row.key_hash || '').split('$')
  if (parts.length !== 3 || parts[0] !== 'sha256') return { ok: false, code: 'NOT_REGISTERED' }
  const want = Buffer.from(hashKey('mek_' + name + '_' + secret, parts[1]), 'hex')
  let got
  try { got = Buffer.from(parts[2], 'hex') } catch { return { ok: false, code: 'NOT_REGISTERED' } }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { ok: false, code: 'NOT_REGISTERED' }
  return { ok: true, agent: rowOut(row) }
}

/** 记录一次成功认证（面板据此显示「上次握手」）。失败不阻断请求。 */
export function touchAgent(publicRoot, name) {
  try {
    const db = getDb(publicRoot)
    // 60 秒内不重复写：每个请求都 UPDATE 会把库写热（宿主高频轮询时很可观）
    db.prepare("UPDATE agents SET last_seen_at = datetime('now') WHERE name = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now','-60 seconds'))").run(String(name || ''))
  } catch { /* 旁路 */ }
}

/**
 * 某宿主私有空间的实际状态：目录里有库 → exists=true；
 * 没有 → 仍返回目录（首次写入时建库），让调用方决定读的时候是否跳过。
 */
export function agentSpaceRoot(name, env = process.env, vaultRoot = '') {
  const dir = spaceDirOf(name, env, vaultRoot)
  if (!dir) return { root: '', exists: false }
  let exists = false
  try { exists = spaceHasDb(dir) } catch { exists = false }
  return { root: dir, exists }
}

/** 拉回来但本机没有对应空间的卡，统一落这个空间（不是默认库 —— 默认库会被当成自己的记忆）。 */
export const INCOMING_SPACE = 'incoming'

/**
 * 拉取路由（P1 后半）：一张从云端拉回来的卡应该落到哪个库。
 *
 * 规则：
 *   · 事件里没有 space（老数据/老客户端）→ 用调用方的当前库，行为不变；
 *   · space 本机已存在（有库文件）→ 落到该空间；
 *   · space 本机不存在（这台设备没登记过这个宿主）→ 落到 `incoming` 空间并建出来，
 *     **绝不落默认库**：否则别人的卡会混进「我自己的记忆」，召回里根本分不清来源。
 *
 * 纯函数式返回，副作用只有「必要时建 incoming 目录」。
 * @returns {{root:string, space:string, fallback:boolean, created:boolean}}
 */
export function resolveSpaceRootForPull(root, spaceName, env = process.env) {
  const want = String(spaceName || '').trim()
  if (!want) return { root, space: '', fallback: false, created: false }
  // 主库空间（memory-eternal）就是调用方的当前库：那是我自己的卡，落原地。
  if (want === PRIMARY_SPACE) return { root, space: PRIMARY_SPACE, fallback: false, created: false }
  const hit = agentSpaceRoot(want, env)
  if (hit.root && hit.exists) return { root: hit.root, space: want, fallback: false, created: false }
  const inc = spaceDirOf(INCOMING_SPACE, env)
  if (!inc) return { root, space: '', fallback: true, created: false }
  let created = false
  try {
    if (!spaceHasDb(inc)) { ensureSpaceDir(INCOMING_SPACE, env); created = true }
  } catch { /* 建不出来就用当前库兜底，但 fallback 标记为 true，日志里看得见 */ }
  return { root: inc, space: INCOMING_SPACE, fallback: true, created }
}

/**
 * 确保某个宿主空间存在（v2：每个宿主一个库）。
 *
 * 用于**系统宿主**（如 DSH 自己）：进程内自动沉淀不再写主库，而是写它自己的空间。
 * 这类宿主不需要人拿着 key 调 API —— 所以登记时发一把随机 key 并丢弃（等于“不可远程使用”），
 * 只为了让空间出现在 /api/spaces 与共识清单里。
 */
export function ensureHostSpace(publicRoot, name, env = process.env) {
  const dir = spaceDirOf(name, env)
  if (!dir) return { ok: false, root: '', error: 'AGENT_NAME_INVALID' }
  try {
    const reg = listAgents(publicRoot).find((a) => a.name === name && !a.revokedAt)
    if (!reg) createAgent(publicRoot, { name, grants: { publicWrite: false, privateAutoApprove: false } })
  } catch { /* 已存在 / 并发登记：继续用目录 */ }
  try { ensureSpaceDir(name, env) } catch { /* 目录建失败交给后续写入报错 */ }
  return { ok: true, root: dir }
}

/** 这个库目录下有没有空间目录（云端列表/备份要用它决定扫不扫）。 */
export function vaultHasSpaces(vaultRoot) {
  try {
    const root = spacesRoot(process.env, vaultRoot)
    return !!root && fs.existsSync(root) && fs.readdirSync(root).length > 0
  } catch { return false }
}

/**
 * 从磁盘列出某个库下的空间（名字 = 目录名，且目录里真有库文件）。
 *
 * 为什么要它：空间有两种登记来源 —— 本机 agents 表、云端 tenant_spaces + 目录。
 * 聚合读取（/cards?space=all、召回 all）若只看 agents 表，云端登记的空间一个都发现不了，
 * 表现就是「空间里有卡，但 all 搜不到」（实测 hits=0）。
 */
export function listSpaceDirs(vaultRoot = '', env = process.env) {
  const root = spacesRoot(env, vaultRoot)
  let ents = []
  try { ents = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const e of ents) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue
    if (!isValidAgentName(e.name)) continue
    const dir = path.join(root, e.name)
    if (spaceHasDb(dir)) out.push(e.name)
  }
  return out.sort()
}
