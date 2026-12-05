// 临时「免 token 对接」开关
//
// 业主的真实顾虑：宿主换环境 / 迁移机器时 token 会丢，一丢就是一连串 401。
// 所以给一个**显式、可见、可关**的临时模式：
//   · 关（默认）：身份只认密钥，无 key 写入 401；
//   · 开：本机无 key 也能写 —— 带 X-Memory-Agent 头且该名字已登记 → 按该宿主写入它自己的空间；
//     没带头 → 只能写公共空间。
// 为什么不做成设置项：/config 走 schema，未登记的键会被宿主静默丢掉（本仓踩过）。
// 单独一个文件最可靠，也方便 doctor / 面板直接显示「现在是免 token 状态」。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const ANON_FILE = 'memory-eternal-anonymous.json'
let cache = { file: '', at: 0, val: null }
const CACHE_MS = 3000

export function anonPath(env = process.env) {
  // 显式路径优先：门禁/测试必须能**确定性地**关掉这个开关，
  // 否则「本机业主开着免 token」会让冒烟里的 401 断言随机变红（刚踩到）。
  const custom = String((env && env.MEMORY_ANON_FILE) || '').trim()
  if (custom) return path.resolve(custom)
  const home = String((env && env.DSH_HOME) || '').trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, ANON_FILE)
}

/** 读开关（3 秒缓存：面板一开关，下一次请求就生效，但不用每个请求都读盘）。 */
export function readAnon(env = process.env) {
  const now = Date.now()
  const file = anonPath(env)
  if (cache.val && cache.file === file && now - cache.at < CACHE_MS) return cache.val
  let val = { enabled: false, since: '', by: '' }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    val = { enabled: raw.enabled === true, since: String(raw.since || ''), by: String(raw.by || '') }
  } catch { /* 没文件 = 关闭 */ }
  cache = { file, at: now, val }
  return val
}

/** 写开关（面板 / CLI 调；写入后清缓存）。 */
export function writeAnon({ enabled, by = 'owner' } = {}, env = process.env) {
  const payload = {
    enabled: enabled === true,
    since: enabled === true ? new Date().toISOString() : '',
    by: String(by || 'owner'),
  }
  try {
    const p = anonPath(env)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8')
    cache = { file: p, at: Date.now(), val: payload }
    return { ok: true, ...payload, file: p }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

export function anonEnabled(env = process.env) {
  return readAnon(env).enabled === true
}
