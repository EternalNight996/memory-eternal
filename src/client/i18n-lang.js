// 界面语言（UI language）的读写与优先级 —— 与 ui-mode.js 同构。
//
// 优先级（从高到低）：
//   1. URL `?lang=zh|en` —— 宿主内嵌 iframe 由 client 壳把 DSH 系统语言定格进地址（首屏即正确）
//   2. localStorage `me-ui-lang` —— 用户在顶栏「中 / EN」分段控件里**手动选过**的值
//   3. navigator.language —— 独立浏览器访问的兜底
//
// 为什么把「手动选择」与「跟随系统」分开存：
// 用户手动点过 English 之后，DSH 系统语言再变化**不应该**把他改回中文；
// 反之没手动选过时，DSH 推送的语言要能实时跟随（issue #73 之前的行为）。
// 因此 localStorage 里存的是「选择」，空串表示「没选过 = 跟随系统」。

export const LANG_KEY = 'me-ui-lang'
export const LANG_EVENT = 'me-ui-lang'
export const LANGS = ['zh', 'en']

const isLang = (v) => v === 'zh' || v === 'en'

/** 浏览器/系统语言兜底：中文系一律 zh，其余 en。 */
export function systemLang() {
  try {
    const n = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase()
    return n.startsWith('zh') ? 'zh' : 'en'
  } catch { return 'zh' }
}

/** URL 里的 ?lang= 取值（非法/缺省返回空串，交给下一级兜底）。 */
export function readLangFromUrl(search) {
  try {
    const s = search === undefined ? (typeof location !== 'undefined' ? location.search : '') : String(search || '')
    const v = new URLSearchParams(s).get('lang')
    return isLang(v) ? v : ''
  } catch { return '' }
}

/** 用户手动选择过的语言（没选过返回空串）。URL 里的显式值也算一次显式选择。 */
export function readLangChoice() {
  const fromUrl = readLangFromUrl()
  if (fromUrl) return fromUrl
  try {
    const v = localStorage.getItem(LANG_KEY)
    return isLang(v) ? v : ''
  } catch { return '' }
}

/** 当前生效语言（永远返回 zh / en 之一）。 */
export function readLang() {
  const choice = readLangChoice()
  return choice || systemLang()
}

/**
 * 记住用户的显式选择：写 localStorage + 就地改 URL（replaceState，不刷新页面）。
 * 返回最终生效的语言。
 */
export function writeLang(lang) {
  const next = isLang(lang) ? lang : systemLang()
  try { localStorage.setItem(LANG_KEY, next) } catch { /* 隐私模式忽略 */ }
  try {
    const url = new URL(location.href)
    if (url.searchParams.get('lang') !== next) {
      url.searchParams.set('lang', next)
      history.replaceState(history.state, '', url.toString())
    }
  } catch { /* 非浏览器环境忽略 */ }
  try { window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: next })) } catch { /* 忽略 */ }
  return next
}

/** 清掉手动选择，回到「跟随系统」。 */
export function clearLangChoice() {
  try { localStorage.removeItem(LANG_KEY) } catch { /* 忽略 */ }
  try {
    const url = new URL(location.href)
    if (url.searchParams.has('lang')) {
      url.searchParams.delete('lang')
      history.replaceState(history.state, '', url.toString())
    }
  } catch { /* 忽略 */ }
  const next = systemLang()
  try { window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: next })) } catch { /* 忽略 */ }
  return next
}
