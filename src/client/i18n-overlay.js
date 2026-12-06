// 界面文案的「渲染层英文补丁」—— issue #73 的兜底手段。
//
// ## 为什么需要这一层
// 面板里还有约 1.6k 处中文是直接写在 JSX 表达式里的（`{busy ? '保存中…' : '保存'}`），
// 它们不经过 t()。要把这 1.6k 处逐个改成 t('key') 是一笔巨大的改动，而且**危险**：
// 同一批中文字面量里混着逻辑值（`kind === '记忆'`、localStorage 键、SQL 参数、CSS 类名），
// 一旦被翻译，英文界面下就会静默地判错分支。
//
// 所以这里**只在渲染层动手**：把已经渲染到 DOM 上的文本节点、以及 title / aria-label /
// placeholder / alt 四类属性，按「中文原句 → 英文」做精确替换。逻辑层一个字都不碰。
//
// ## 覆盖来源
// 1. 反查现有字典：ZH 的值 → EN 的值（约 1.45k 条，零翻译成本）
// 2. CN_EN_EXTRA：反查不到的那部分（拼接碎片、错误前缀、引导页文案）
//
// ## 明确不翻译的地方
// `[data-i18n="off"]` 子树、`pre` / `code` / `textarea` / `input` / `select` / `option`、
// 可编辑区 —— 那些是**用户内容**（记忆卡正文、Markdown、代码），翻译它们等于篡改数据。
//
// ## 与 React 的关系
// React 重渲染会把文本节点写回中文 → MutationObserver 会再翻一次。我们自己写回的值
// 不会命中字典（英文不是中文键），所以不会自激。切回中文时按记录的原始值还原。

const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

/** 不翻译的子树 / 元素。 */
const SKIP_SELECTOR = '[data-i18n="off"],pre,code,kbd,samp,textarea,input,select,option,script,style,[contenteditable="true"],[contenteditable=""]'

/** 会翻译的属性白名单。 */
const ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'aria-description']

/**
 * 由 ZH / EN 字典 + 额外表构建「中文原句 → 英文」映射。
 * @param {Record<string,string>} ZH
 * @param {Record<string,string>} EN
 * @param {Record<string,string>} [extra]
 * @returns {Map<string,string>}
 */
export function buildCnEn(ZH, EN, extra) {
  const map = new Map()
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) {
      const v = extra[k]
      if (typeof k === 'string' && typeof v === 'string' && k && v && k !== v) map.set(k, v)
    }
  }
  if (ZH && EN) {
    for (const k of Object.keys(ZH)) {
      const z = ZH[k]
      const e = EN[k]
      if (typeof z !== 'string' || typeof e !== 'string') continue
      if (!z || !e || z === e) continue
      if (!CJK.test(z)) continue
      if (!map.has(z)) map.set(z, e)
    }
  }
  return map
}

/**
 * 把另一份字典（ZH/EN 键值对）追加进映射 —— 极简版自己那套 MX_TEXT 就走这条。
 * 已存在的键不覆盖（先来先得，人工表优先）。
 * @param {Map<string,string>} map
 * @param {Record<string,string>} ZH
 * @param {Record<string,string>} EN
 */
export function addDicts(map, ZH, EN) {
  if (!map || !ZH || !EN) return map
  for (const k of Object.keys(ZH)) {
    const z = ZH[k]
    const e = EN[k]
    if (typeof z !== 'string' || typeof e !== 'string') continue
    if (!z || !e || z === e) continue
    if (!CJK.test(z)) continue
    if (!map.has(z)) map.set(z, e)
  }
  return map
}

/**
 * 把一段文本按映射翻译。整段精确匹配优先；不匹配时**仅在整段无其他中文**的前提下
 * 算作失败（避免把「共 3 条」错拆成半英半中）。
 * @returns {string|null} 翻译结果；不需要/不能翻译时返回 null
 */
export function translateText(raw, map) {
  if (typeof raw !== 'string' || !raw) return null
  if (!CJK.test(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const hit = map.get(trimmed)
  if (typeof hit !== 'string' || !hit || hit === trimmed) return null
  // 保留原来的首尾空白（布局与间距靠它）
  const lead = raw.slice(0, raw.indexOf(trimmed))
  const tail = raw.slice(raw.indexOf(trimmed) + trimmed.length)
  return lead + hit + tail
}

/**
 * 装上渲染层翻译。
 * @param {{root?:Element,map:Map<string,string>,lang:()=>string,attributes?:boolean}} opts
 * @returns {{refresh:()=>void, destroy:()=>void, stats:()=>{nodes:number,attrs:number}}}
 */
export function installTranslator(opts) {
  const root = opts.root || (typeof document !== 'undefined' ? document.body : null)
  const map = opts.map
  const getLang = opts.lang || (() => 'zh')
  const doAttrs = opts.attributes !== false
  if (!root || typeof MutationObserver === 'undefined') {
    return { refresh() {}, destroy() {}, stats: () => ({ nodes: 0, attrs: 0 }) }
  }

  /** @type {Map<Node,{original:string,applied:string}>} */
  const nodes = new Map()
  /** @type {Map<Element,Map<string,{original:string,applied:string}>>} */
  const attrs = new Map()
  let destroyed = false
  let scheduled = false

  const skip = (el) => {
    if (!el || el === root) return false
    try { return !!el.closest(SKIP_SELECTOR) } catch { return false }
  }

  const visitText = (node) => {
    if (destroyed || getLang() === 'zh') return
    const parent = node.parentElement
    if (!parent || skip(parent)) return
    const raw = node.nodeValue
    const out = translateText(raw, map)
    if (out === null) return
    if (raw === out) return
    node.nodeValue = out
    nodes.set(node, { original: raw, applied: out })
  }

  const visitAttrs = (el) => {
    if (destroyed || getLang() === 'zh' || !doAttrs) return
    if (skip(el)) return
    for (const name of ATTRS) {
      const raw = el.getAttribute && el.getAttribute(name)
      if (!raw) continue
      const out = translateText(raw, map)
      if (out === null || out === raw) continue
      el.setAttribute(name, out)
      let rec = attrs.get(el)
      if (!rec) { rec = new Map(); attrs.set(el, rec) }
      if (!rec.has(name)) rec.set(name, { original: raw, applied: out })
    }
  }

  const visitTree = (node) => {
    if (destroyed || !node) return
    if (node.nodeType === 3) { visitText(node); return }
    if (node.nodeType !== 1) return
    if (skip(node)) return
    visitAttrs(node)
    const walker = document.createTreeWalker(node, 4 /* SHOW_TEXT */, {
      acceptNode(n) {
        const p = n.parentElement
        if (p && skip(p)) return 2 /* REJECT */
        return 1 /* ACCEPT */
      },
    })
    let n = walker.nextNode()
    while (n) { visitText(n); n = walker.nextNode() }
    if (doAttrs) {
      let el = node
      const all = node.querySelectorAll ? node.querySelectorAll('*') : []
      for (let i = 0; i < all.length; i++) visitAttrs(all[i])
      if (el) visitAttrs(el)
    }
  }

  const restore = () => {
    for (const [node, rec] of nodes) {
      try { if (node.isConnected && node.nodeValue === rec.applied) node.nodeValue = rec.original } catch { /* 忽略 */ }
    }
    nodes.clear()
    for (const [el, rec] of attrs) {
      for (const [name, r] of rec) {
        try { if (el.isConnected && el.getAttribute(name) === r.applied) el.setAttribute(name, r.original) } catch { /* 忽略 */ }
      }
    }
    attrs.clear()
  }

  const run = () => {
    scheduled = false
    if (destroyed) return
    if (getLang() === 'zh') { restore(); return }
    visitTree(root)
  }

  const schedule = () => {
    if (scheduled || destroyed) return
    scheduled = true
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else setTimeout(run, 16)
  }

  const observer = new MutationObserver((muts) => {
    if (destroyed) return
    if (getLang() === 'zh') return
    for (const m of muts) {
      if (m.type === 'characterData') { if (m.target.nodeType === 3) visitText(m.target) }
      else if (m.type === 'attributes') { if (m.target.nodeType === 1) visitAttrs(m.target) }
      else {
        for (const n of m.addedNodes || []) visitTree(n)
      }
    }
  })

  try {
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: doAttrs, attributeFilter: ATTRS })
  } catch { /* 老环境不支持 attributeFilter 组合时忽略 */ }

  // 首屏：observer 装好后立刻全量扫一遍（挂载早于本函数的节点否则会被漏掉）
  schedule()

  return {
    refresh: schedule,
    destroy() {
      destroyed = true
      try { observer.disconnect() } catch { /* 忽略 */ }
      restore()
    },
    stats: () => ({ nodes: nodes.size, attrs: attrs.size }),
  }
}
