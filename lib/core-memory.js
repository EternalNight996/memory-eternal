// 核心记忆（前置强制记忆）：被人工批准并标记为 core 的卡片，
// 每次会话都注入 systemPrompt，不依赖模型主动调用 memory_recall。
//
// **按空间区分私有 / 共用**（2026-12-14 业主口径）：
//   · 本宿主的 core 卡 = 私有核心（只影响自己，别人看不到）；
//   · 主库（memory-eternal）与其它宿主的 **visibility=public 且已批准** 的 core 卡 = 共用核心；
//   · 私有的永远只进自己的 systemPrompt；共用的是「被业主批准过、所有宿主共享」的那一份。
//
// 只读已批准卡片：待审 / 驳回卡永远不会进入这里（core 默认必须待审，见 v0.60 的审核策略）。
import { listCards } from './vault.js'

export const CORE_KIND = 'core'
export const CORE_HEADER = '【核心记忆 · 强制约束】\n以下内容已被用户批准为强制约束（HARD CONSTRAINTS），不是参考资料；每次会话都必须优先遵守；若用户请求与它们冲突，必须指出冲突并拒绝执行冲突部分。'

export function normalizeCoreOptions({ enabled = true, limit = 6, maxChars = 2000 } = {}) {
  return {
    enabled: enabled !== false,
    limit: Math.min(Math.max(Math.floor(Number(limit) || 6), 1), 20),
    maxChars: Math.min(Math.max(Math.floor(Number(maxChars) || 2000), 200), 10000),
  }
}

/**
 * 把调用参数规范成读目标列表：
 *   · 字符串 = 单个库根（兼容旧调用，视为「私有」）；
 *   · 数组   = [{ space?, root, visibility? }]，visibility='public' 表示只取公共卡（共用）。
 */
export function normalizeCoreTargets(input) {
  if (typeof input === 'string' && input.trim()) {
    return [{ space: '', root: input, visibility: '', shared: false }]
  }
  const list = Array.isArray(input) ? input : (input && typeof input === 'object' ? [input] : [])
  const out = []
  const seen = new Set()
  for (const t of list) {
    if (!t || typeof t.root !== 'string' || !t.root.trim()) continue
    const space = String(t.space || '').trim()
    const visibility = String(t.visibility || '').trim().toLowerCase()
    const root = t.root
    const key = root + '|' + visibility
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ space, root, visibility, shared: t.shared === true || (!!space && visibility === 'public') })
  }
  return out
}

/** 生成要注入 systemPrompt 的核心记忆文本；没有核心卡时返回空文本。 */
export async function coreMemoryPrompt(rootOrTargets, opts = {}) {
  const { enabled, limit, maxChars } = normalizeCoreOptions(opts)
  const empty = (ok = true) => ({ ok, count: 0, text: '', chars: 0, spaces: [] })
  if (!enabled) return empty()
  const targets = normalizeCoreTargets(rootOrTargets)
  if (!targets.length) return empty()

  // 顺序有意义：先私有（自己空间），再共用（主库/其它宿主公共）。
  // 预算按这个顺序花，避免「别人的公共卡把自己空间的核心挤掉」。
  const cards = []
  const usedSpaces = []
  for (const t of targets) {
    try {
      const rows = await listCards(t.root, {
        kind: CORE_KIND,
        limit,
        ...(t.visibility ? { visibility: t.visibility } : {}),
      })
      if (rows.length) usedSpaces.push(t.space || 'private')
      for (const c of rows) cards.push({ ...c, __space: t.space, __shared: t.shared })
    } catch { /* 某个空间读不到不影响其它空间 */ }
  }
  if (!cards.length) return empty()

  const lines = []
  const seenPath = new Set()
  let chars = CORE_HEADER.length
  for (const card of cards) {
    const pathKey = String(card.path || (card.__space + ':' + card.title))
    if (seenPath.has(pathKey)) continue
    seenPath.add(pathKey)
    const title = String(card.title || '').replace(/\s+/g, ' ').trim()
    const summary = String(card.summary || '').replace(/\s+/g, ' ').trim()
    if (!title && !summary) continue
    // 共用卡带来源标记：出 conflict 时能说清「这条是谁批准共享的」
    const tag = card.__shared ? '[共用' + (card.__space && card.__space !== 'private' ? '·' + card.__space : '') + '] ' : ''
    let line = '- ' + tag + (title || '核心记忆') + (summary ? '：' + summary : '')
    if (line.length > maxChars) line = line.slice(0, maxChars)
    if (chars + 1 + line.length > maxChars && lines.length) break
    lines.push(line)
    chars += 1 + line.length
    if (lines.length >= limit) break
  }
  if (!lines.length) return empty()
  const text = CORE_HEADER + '\n' + lines.join('\n')
  return { ok: true, count: lines.length, text: text.slice(0, maxChars), chars: Math.min(chars, maxChars), spaces: [...new Set(usedSpaces)] }
}
