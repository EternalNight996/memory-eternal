// 界面模式（经典版 / 极简版）+ 两套 UI 模板之间的「交接棒」。
//
// 业主需求（D:\Chatbot\docs\memory-eternal-personal-minimal-ui.md + 口头）：
//  1. 当前 UI = 经典版；另外做一套**彻底独立**的极简版模板；
//  2. 顶部栏 LOGO 旁分段控件切换，点一下立刻换，不刷新页面、不动数据；
//  3. 切换后要保持选择：URL(?ui=) > localStorage(me-ui-mode) > 默认值；
//  4. 极简版**保留知识图谱**（这条与文档里「极简版隐藏星图」冲突，以业主口头为准）；
//  5. 极速：切换时不许重新拉数据、不许白屏 —— 靠这个模块的内存缓存兜住。
//
// 本模块**不引入 React**，只放纯数据与小工具：两套模板各自 import，
// 于是 `uiState` 就是它们之间唯一的交接棒（谁挂载谁先读，交互时谁写）。

/** localStorage 键（业主指定：me-ui-mode = minimal | classic）。 */
export const UI_MODE_KEY = 'me-ui-mode'
/** 切换后广播的窗口事件名（同页多份 UI / 调试面板可订阅）。 */
export const UI_MODE_EVENT = 'me-ui-mode'
/** 两套模板的 id：与 UI 文案、URL 参数取值一一对应。 */
export const UI_MODES = ['classic', 'minimal']
/**
 * 默认模式。
 *
 * 取 classic（业主原话「当前UI为经典版」）：老用户升级后看到的还是原来那一套，
 * 不会一觉醒来发现整个界面不见了。
 * 如果以后要让「Chatbot 内嵌默认极简版」，只改这一处即可。
 */
export const UI_MODE_DEFAULT = 'classic'

const isMode = (v) => v === 'classic' || v === 'minimal'

/** 从 ?ui= 取值（非浏览器环境 / 非法值一律返回空串，交给下一级兜底）。 */
export function readUiModeFromUrl(search) {
  try {
    const s = search === undefined ? (typeof location !== 'undefined' ? location.search : '') : String(search || '')
    const v = new URLSearchParams(s).get('ui')
    return isMode(v) ? v : ''
  } catch { return '' }
}

/**
 * 当前模式。优先级：URL > localStorage > 默认。
 * 每次都现算（不做模块级快照）：同一页面被 iframe 换参数重开、或用户手改地址栏都能跟上。
 */
export function readUiMode() {
  const fromUrl = readUiModeFromUrl()
  if (fromUrl) return fromUrl
  try {
    const v = localStorage.getItem(UI_MODE_KEY)
    if (isMode(v)) return v
  } catch { /* 隐私模式 / 无 storage */ }
  return UI_MODE_DEFAULT
}

/**
 * 记住选择：写 localStorage + 就地改 URL（replaceState，不新增历史条目、不刷新页面）。
 * 返回最终生效的模式（非法值回落默认）。
 */
export function writeUiMode(mode) {
  const next = isMode(mode) ? mode : UI_MODE_DEFAULT
  try { localStorage.setItem(UI_MODE_KEY, next) } catch { /* 隐私模式忽略 */ }
  try {
    const url = new URL(location.href)
    if (url.searchParams.get('ui') !== next) {
      url.searchParams.set('ui', next)
      history.replaceState(history.state, '', url.toString())
    }
  } catch { /* 非浏览器环境忽略 */ }
  try { window.dispatchEvent(new CustomEvent(UI_MODE_EVENT, { detail: next })) } catch { /* 忽略 */ }
  return next
}

/**
 * 跨模式共享的界面状态（内存，一次性会话内有效）。
 *
 * 为什么放模块级而不是 URL：切模式是**不刷新**的，URL 里塞搜索词会污染分享链接；
 * 而「切过去还看得见刚才搜的东西」是业主明确要的连续感。
 */
export const uiState = {
  mode: '',
  view: 'cards',   // 经典版当前页（cards/graph/news/…）；极简版只认 cards/graph
  query: '',
  kind: 'all',
  tag: '',
  cardPath: null,  // 当前打开的卡片（两套模板互相恢复阅读器）
}

/** 合并写入（只覆盖传入的键，避免把别的字段抹成 undefined）。 */
export function patchUiState(patch) {
  if (!patch || typeof patch !== 'object') return uiState
  for (const k of Object.keys(patch)) {
    if (patch[k] !== undefined) uiState[k] = patch[k]
  }
  return uiState
}

/* ------------------------------------------------------------------ *
 * 首屏数据缓存：切模式不重新拉数据（「极速」的实现点）
 * ------------------------------------------------------------------ */

let shellCache = null

/**
 * 写入缓存。**没有 overview 就不写** —— 否则刚挂载、还没拉到数据的模板
 * 会用一份空壳把另一套模板已经拉好的真数据覆盖掉（切回去就变成空列表）。
 */
export function putShellCache(next) {
  if (!next || !next.overview) return shellCache
  shellCache = {
    overview: next.overview,
    cards: Array.isArray(next.cards) ? next.cards : [],
    total: Number(next.total) || 0,
    at: Date.now(),
  }
  return shellCache
}

/** 读缓存（默认 90 秒内算新鲜；过期返回 null，模板照常自己拉）。 */
export function readShellCache(maxAgeMs = 90000) {
  if (!shellCache) return null
  if (maxAgeMs > 0 && Date.now() - shellCache.at > maxAgeMs) return null
  return shellCache
}

/** 主动作废（写操作 / 换库后调用）。 */
export function dropShellCache() {
  shellCache = null
}
