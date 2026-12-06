// 一次性端到端确认：用**真 bundle** 渲染记忆页，验证
//   ① 顶栏出现 [中文 | English] 分段控件
//   ② uiLang='en' 时 t() 走 EN 字典（不是中文）
//   ③ uiLang='zh' 时回到中文
// 用法：node scripts/i18n-smoke.mjs   （先 node build.mjs）
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const require = createRequire(path.join(pkgRoot, 'package.json'))
const React = require('react')
const { renderToString } = require('react-dom/server')

let factory = null
globalThis.window = {
  __ModuleLoader__: { load: (def) => { factory = def.factory } },
  addEventListener() {}, removeEventListener() {},
  localStorage: { getItem: () => null, setItem() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
}
globalThis.document = {
  documentElement: { getAttribute: () => 'light', setAttribute() {} },
  addEventListener() {}, removeEventListener() {},
  createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
}
globalThis.location = { search: '' }
globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, cards: [], total: 0, entries: [], hits: [], nodes: [], edges: [] }) })

require(path.join(pkgRoot, 'lib', 'client.js'))
if (!factory) { console.error('lib/client.js 没注册 factory，先跑 node build.mjs'); process.exit(1) }
const mod = factory((id) => {
  if (id === 'react') return React
  if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
  return new Proxy({}, { get: () => () => null })
})

// 从源码取字典（bundle 里没有导出 ZH/EN，SSR 侧用同一份）
function sliceObjectLiteral(src, marker) {
  const at = src.indexOf(marker); const begin = src.indexOf('{', at)
  let depth = 0, quote = null
  for (let i = begin; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') { i++; continue } if (c === quote) quote = null; continue }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(begin, i + 1) }
  }
}
const clientSrc = readFileSync(path.join(pkgRoot, 'src/client/index.tsx'), 'utf8')
const ZH = vm.runInNewContext('(' + sliceObjectLiteral(clientSrc, 'export const ZH = {') + ')')
const EN = vm.runInNewContext('(' + sliceObjectLiteral(clientSrc, 'export const EN = {') + ')')

function render(lang) {
  const t = (key) => (lang === 'zh' ? ZH : EN)[key] ?? ZH[key] ?? key
  return renderToString(React.createElement(mod.MemoryLibrary, {
    t, inModal: false, onClose() {}, uiLang: lang, uiMode: 'classic',
    onSwitchUiMode: () => {}, onSwitchLang: () => {},
  }))
}

let fail = 0
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✗ ') + msg); if (!ok) fail++ }

const zhHtml = render('zh')
const enHtml = render('en')

console.log('① 顶栏语言控件')
check(zhHtml.includes('data-ui-lang="zh"') && zhHtml.includes('data-ui-lang="en"'), '经典版顶栏出现 [中文 | English]')
check(zhHtml.includes('English'), '按钮文案写死 English（切错语言也找得到路）')

console.log('② 英文模式确实用 EN 字典')
const zhNav = ZH.nav, enNav = EN.nav
check(enHtml.includes('>' + enNav + '<') || enHtml.includes(enNav), `英文渲染含 EN.nav「${enNav}」`)
check(!enHtml.includes('>' + zhNav + '<') || enNav === zhNav, `英文渲染不再出现中文 nav「${zhNav}」`)

console.log('③ 中文模式仍是中文')
check(zhHtml.includes(zhNav), `中文渲染含「${zhNav}」`)

console.log('④ 不传 onSwitchLang 时控件隐藏（宿主内嵌那一版语言由 DSH 决定）')
const noSwitcher = renderToString(React.createElement(mod.MemoryLibrary, {
  t: (k) => ZH[k] ?? k, inModal: false, onClose() {}, uiLang: 'zh', uiMode: 'classic', onSwitchUiMode: () => {},
}))
check(!noSwitcher.includes('data-ui-lang'), '没注入 onSwitchLang → 不显示语言控件')

console.log(fail === 0 ? '\n端到端冒烟通过' : `\n${fail} 项失败`)
process.exit(fail === 0 ? 0 : 1)
