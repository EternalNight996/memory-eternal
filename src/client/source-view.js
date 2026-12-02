// 卡片来源（host / bot / person / session / scope / visibility …）的解析与过滤。
//
// 为什么要有这一层（对接背景）：
//   Chatbot 要的字段（机器人、平台、机器人账号、发送者、会话、群聊/私聊、可见性、群号、回复对象、
//   memtype、core）在**不同后端版本里来源不同**：
//     · 主干（0.55.x / 0.57.x）：cards 表没有来源列，来源只能写在 tags 里；
//     · 分支 wip/source-governance：额外回一个结构化 `card.source` 对象，并支持服务端过滤。
//   所以这里做「有 source 就用 source，没有就从 tags 按前缀解析」——**同一份 UI 在两个后端都能跑**，
//   这就是所谓的「通用型兼容」：不绑定任何一个版本的返回结构。
//
// 标签前缀口径以 docs/SOURCE-TAGS.md（wip/source-governance 分支）为准：
//   platform: / host_id: / bot: / host:bot: / host:（旧） / agent: / person: / from:
//   session: / scope: / visibility: / group: / reply_to: / memtype:
// 注意 host 有两种含义：`host_id:` 是部署实例，`host:bot:` / `bot:` / `host:` 都是机器人。

/** 解析结果里允许出现的键（顺序也是详情里展示的顺序）。 */
export const SOURCE_KEYS = [
  'hostId', 'bot', 'botName', 'platform', 'agent', 'person', 'nick',
  'session', 'scope', 'visibility', 'group', 'replyTo', 'memtype',
]

// 只过滤「给 agent 用的机器键」（knowledge-type:xxx / skill-type:xxx）。
// 注意 `知识类型:决策` / `技能类型:侦察` 是**给人看的**类型标签，必须保留（经典版同口径）。
const TYPE_KEY_PREFIXES = ['knowledge-type:', 'skill-type:']

/** 标签前缀 → [字段, 值]；`host:` 单写是旧口径（按 bot 处理）。 */
function tagToField(tag) {
  const s = String(tag || '')
  const i = s.indexOf(':')
  if (i <= 0) return null
  const key = s.slice(0, i).toLowerCase()
  const rest = s.slice(i + 1)
  if (!rest) return null
  if (key === 'host_id') return ['hostId', rest]
  if (key === 'host') {
    // host:bot:x → bot=x；host:x（旧）→ bot=x + legacyHost
    if (rest.toLowerCase().startsWith('bot:')) return ['bot', rest.slice(4)]
    return ['bot', rest]
  }
  if (key === 'bot') return ['bot', rest]
  // 机器人**展示名**（卡片上要显示「小梦」这种名字，而不是 bot_xxx 的截断串）。
  // 约定：`bot_name:小梦`（或结构化 source.botName）；没有就只在列表里省掉这一段。
  if (key === 'bot_name' || key === 'botname') return ['botName', rest]
  if (key === 'platform') return ['platform', rest]
  if (key === 'agent') return ['agent', rest]
  if (key === 'person') return ['person', rest]
  if (key === 'from') return ['nick', rest]
  if (key === 'session') return ['session', rest]
  if (key === 'scope') return ['scope', rest.toLowerCase()]
  if (key === 'visibility') return ['visibility', rest.toLowerCase()]
  if (key === 'group') return ['group', rest]
  if (key === 'reply_to' || key === 'replyto') return ['replyTo', rest]
  if (key === 'memtype') return ['memtype', rest.toLowerCase()]
  return null
}

/** 这个标签是不是来源标签（用于列表里不把来源标签当普通 tag 铺出来）。 */
export function isSourceTag(tag) {
  return !!tagToField(tag)
}

/**
 * 把一张卡解析成结构化来源。
 * @param {object} card 列表项（可能带 `source` 对象，也可能只有 tags）
 * @returns {object} 只含解析出来的键；一个都没有时返回 {}
 */
export function parseSource(card) {
  const out = {}
  // 分支/云端已经回结构化 source：优先用（它是权威投影，tags 只是来源）
  const src = card && card.source && typeof card.source === 'object' ? card.source : null
  if (src) {
    for (const k of SOURCE_KEYS) {
      const v = src[k]
      if (v === undefined || v === null || v === '') continue
      out[k] = String(v)
    }
    // 兼容：分支可能用 hostId 之外的命名
    if (!out.bot && src.host) out.bot = String(src.host)
  }
  // tags 补齐（主干没有 source 字段时全靠这一步）
  const tags = Array.isArray(card && card.tags) ? card.tags : []
  for (const tag of tags) {
    const hit = tagToField(tag)
    if (!hit) continue
    const [k, v] = hit
    if (!out[k]) out[k] = v
  }
  // memtype：老卡可能只有一个 `kind=core`，没写 memtype
  if (!out.memtype && card && card.kind === 'core') out.memtype = 'core'
  // 场景/可见性互相补：只有 visibility:private 时也能判出私聊
  if (!out.scope && out.visibility) out.scope = out.visibility === 'private' ? 'private' : 'group'
  if (!out.visibility && out.scope) out.visibility = out.scope === 'private' ? 'private' : 'public'
  return out
}

/** 有没有任何来源数据（用来决定「来源行」要不要占位）。 */
export function hasSource(src) {
  return !!src && Object.keys(src).length > 0
}

/** 列表里展示用的普通标签（把来源标签与类型机器键剔掉，避免一屏二十个 #bot:xxx）。 */
export function userTags(card) {
  const tags = Array.isArray(card && card.tags) ? card.tags : []
  return tags.filter((x) => {
    const s = String(x || '')
    if (!s) return false
    if (isSourceTag(s)) return false
    return !TYPE_KEY_PREFIXES.some((p) => s.toLowerCase().startsWith(p.toLowerCase()))
  })
}

/** 脱敏：QQ / 长 ID 中间打点（列表用；详情里看完整）。 */
export function maskId(id) {
  const s = String(id || '')
  if (s.length <= 6) return s
  if (s.length <= 10) return s.slice(0, 3) + '…' + s.slice(-2)
  return s.slice(0, 4) + '…' + s.slice(-3)
}

/**
 * 场景/可见性的展示标签。
 * @returns {{tone:'group'|'private'|'', text:string}}
 */
export function sceneLabel(src, zh = true) {
  const scope = String((src && src.scope) || '').toLowerCase()
  const vis = String((src && src.visibility) || '').toLowerCase()
  const isPrivate = scope === 'private' || vis === 'private'
  if (!scope && !vis) return { tone: '', text: '' }
  if (isPrivate) return { tone: 'private', text: zh ? '私聊' : 'private' }
  return { tone: 'group', text: zh ? '群聊' : 'group' }
}

/** 一行来源摘要（列表卡片下面那行）。返回 ['平台 qq', '机器人 bot_1', …]，空数组=不显示。 */
export function sourceParts(src, { zh = true, mask = true } = {}) {
  if (!hasSource(src)) return []
  const M = (v) => (mask ? maskId(v) : String(v))
  const out = []
  if (src.platform) out.push(src.platform)
  if (src.bot) out.push((zh ? '机器人 ' : 'bot ') + M(src.bot))
  if (src.agent) out.push((zh ? '账号 ' : 'agent ') + M(src.agent))
  if (src.person) out.push(((src.nick ? src.nick + ' ' : '') + M(src.person)))
  if (src.session) out.push(M(src.session))
  const sc = sceneLabel(src, zh)
  if (sc.text) out.push(sc.text + (src.group ? ' ' + M(src.group) : ''))
  if (src.replyTo) out.push((zh ? '回复 ' : 'reply ') + M(src.replyTo))
  return out
}

/** 取路径末段：`qq:private:2472674814` → `2472674814`（卡片上不铺完整会话串）。 */
function lastSeg(v) {
  const s = String(v || '')
  if (!s) return ''
  const parts = s.split(':').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : s
}

/**
 * 卡片底部的**两行**来源信息（规范：D:\Chatbot\docs\memory-eternal-card-layout.md §6）。
 *
 * ```
 * 💬 私聊 · 散修道人 · 小梦
 * QQ 2147314156 · 会话 2472674814
 *
 * 👥 群聊 · 散修道人 · 小梦
 * QQ 2147314156 · 群 984074316
 * ```
 *
 * 规范里的硬约束（都在这里落实，别在组件里再写一遍）：
 *   · 卡片上**不**出现原始 tag 前缀（`#host:bot_…` / `#memtype:daily`）；
 *   · 机器人只显示 `botName`（如「小梦」），**绝不**显示 `bot_xxx` 截断串；
 *   · 会话只显示末尾 id（`会话 2472674814`），不显示完整 `qq:private:…`；
 *   · QQ 用机器人账号（agent，去掉 `qq:` 前缀），与需求文档的示例一致。
 *
 * @returns {{has:boolean, tone:'private'|'group'|'', scopeLabel:string, person:string, bot:string,
 *            line1:string[], line2:string[], line1Text:string, line2Text:string}}
 */
export function cardSourceLines(card, { zh = true } = {}) {
  const src = parseSource(card)
  const tone = sceneLabel(src, zh).tone // '' | 'group' | 'private'
  const scopeLabel = sceneLabel(src, zh).text
  // 发送者：昵称优先，其次 person id（两者都没有就不显示这一段）
  const person = String(src.nick || src.person || '')
  // 机器人：只要展示名，不要 id（规范 §7 明确禁止 bot_…25b 这种串）
  const bot = String(src.botName || '')
  // QQ：机器人账号
  const agentQq = String(src.agent || '').replace(/^qq:/i, '').trim()
  // 会话 / 群：私聊给「会话 <id>」，群聊给「群 <gid>」
  const refLabel = tone === 'group' ? (zh ? '群' : 'group') : (zh ? '会话' : 'session')
  const refValue = tone === 'group'
    ? (String(src.group || '') || lastSeg(src.session))
    : (lastSeg(src.session) || String(src.person || ''))

  const line1 = [scopeLabel, person, bot].filter(Boolean)
  const line2 = []
  if (agentQq) line2.push((zh ? 'QQ ' : 'QQ ') + agentQq)
  if (refValue) line2.push(refLabel + ' ' + refValue)

  return {
    has: line1.length > 0 || line2.length > 0,
    tone,
    scopeLabel,
    person,
    bot,
    line1,
    line2,
    line1Text: line1.join(' · '),
    line2Text: line2.join(' · '),
  }
}

/* ------------------------------------------------------------------ *
 * 筛选
 * ------------------------------------------------------------------ */

/** 空筛选的规范形态：只用这几个键，值必须是字符串（空串=不筛）。 */
export const EMPTY_FILTERS = { bot: '', person: '', session: '', scene: '', memtype: '' }

/** 有没有生效中的来源筛选。 */
export function hasFilters(f = EMPTY_FILTERS) {
  return !!(f && (f.bot || f.person || f.session || f.scene || f.memtype))
}

/**
 * 单张卡是否满足筛选（客户端兜底用）。
 * scene=group 时：scope 或 visibility 为 private 的一律排除；scene=private 时只留 private。
 */
export function cardMatches(card, f = EMPTY_FILTERS) {
  if (!hasFilters(f)) return true
  const src = parseSource(card)
  if (f.bot && String(src.bot || '') !== String(f.bot)) return false
  if (f.person && String(src.person || '') !== String(f.person)) return false
  if (f.session && String(src.session || '') !== String(f.session)) return false
  if (f.memtype && String(src.memtype || '') !== String(f.memtype)) return false
  if (f.scene) {
    const isPrivate = String(src.scope || '') === 'private' || String(src.visibility || '') === 'private'
    if (f.scene === 'group' && isPrivate) return false
    if (f.scene === 'private' && !isPrivate) return false
  }
  return true
}

/** 批量兜底过滤。 */
export function filterCards(cards, f = EMPTY_FILTERS) {
  if (!hasFilters(f)) return cards
  return (Array.isArray(cards) ? cards : []).filter((c) => cardMatches(c, f))
}

/**
 * 把筛选映射成服务端查询参数（分支支持；主干会忽略未知参数，所以调用方还要配合 filterCards 兜底）。
 * 注意：`scene` 在 /api/search 里叫 scope，在 /api/cards 里 scope 表示标签精确过滤 → 统一用 scene
 * 语义通过 `scope=` 只在 search 上成立，因此这里默认只给 cards 用（cards 用 visibility/scene 都有歧义），
 * 场景过滤一律由客户端兜底（数据量小、语义明确）。
 */
export function filterToQuery(f = EMPTY_FILTERS) {
  const q = {}
  if (f.bot) q.bot = f.bot
  if (f.person) q.person = f.person
  if (f.session) q.session = f.session
  if (f.memtype) q.memtype = f.memtype
  return q
}

/** 从当前已加载的卡片里汇总可选值（筛选面板的下拉项，按出现次数排序）。 */
export function collectFacets(cards) {
  const acc = { bot: new Map(), person: new Map(), session: new Map(), memtype: new Map() }
  for (const c of Array.isArray(cards) ? cards : []) {
    const s = parseSource(c)
    for (const k of Object.keys(acc)) {
      const v = s[k]
      if (!v) continue
      acc[k].set(v, (acc[k].get(v) || 0) + 1)
    }
  }
  const out = {}
  for (const [k, m] of Object.entries(acc)) {
    out[k] = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n }))
  }
  return out
}
