// 界面语言（issue #73）：语言判定优先级 / 渲染层英文补丁 / 切换控件的契约。
//
// 这一层最容易出的错不是「翻错」，而是**翻到不该翻的地方**（用户记忆卡正文、代码块）
// 或**切回中文还留着英文**（还原不干净）。所以下面把边界一条条钉死。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  LANG_KEY, LANG_EVENT, readLang, readLangChoice, readLangFromUrl, writeLang, clearLangChoice, systemLang,
} from '../src/client/i18n-lang.js'
import { buildCnEn, translateText } from '../src/client/i18n-overlay.js'
import { CN_EN_EXTRA } from '../src/client/i18n-cn-en.js'
import { LangSwitch } from '../src/client/lang-switch.js'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

// 字典在 src/client/index.tsx 里（17000+ 行单文件），Node 不能直接 import .tsx，
// 所以这里按源码切片 + vm 求值取对象字面量。顺带保证「字典仍然是一个可解析的对象字面量」。
const here = path.dirname(fileURLToPath(import.meta.url))
const CLIENT_SRC = readFileSync(path.resolve(here, '../src/client/index.tsx'), 'utf8')

function sliceObjectLiteral(src, startMarker) {
  const at = src.indexOf(startMarker)
  assert.ok(at >= 0, '找不到字典起点: ' + startMarker)
  const begin = src.indexOf('{', at)
  let depth = 0
  let quote = null
  for (let i = begin; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') { i++; continue }
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(begin, i + 1) }
  }
  throw new Error('对象字面量没有闭合: ' + startMarker)
}

const ZH = vm.runInNewContext('(' + sliceObjectLiteral(CLIENT_SRC, 'export const ZH = {') + ')')
const EN = vm.runInNewContext('(' + sliceObjectLiteral(CLIENT_SRC, 'export const EN = {') + ')')

// ---- 测试用的最小 localStorage / location 替身 ---------------------------------
function fakeBrowser({ search = '', stored = null, navLang = 'zh-CN' } = {}) {
  const store = new Map()
  if (stored !== null) store.set(LANG_KEY, stored)
  const state = { search }
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
    clear: () => store.clear(),
  }
  globalThis.location = {
    get search() { return state.search },
    href: 'http://127.0.0.1:7999/' + state.search,
  }
  globalThis.history = { state: null, replaceState(_s, _t, url) { state.search = String(url).includes('?') ? String(url).slice(String(url).indexOf('?')) : '' } }
  const events = []
  globalThis.window = { dispatchEvent: (e) => { events.push(e); return true }, addEventListener() {}, removeEventListener() {}, location: globalThis.location }
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail } }
  Object.defineProperty(globalThis, 'navigator', { value: { language: navLang }, configurable: true, writable: true })
  return { store, state, events }
}

// ---- 1. 优先级：URL > 手动选择 > 系统 -----------------------------------------
test('语言优先级：URL ?lang= 压过 localStorage，localStorage 压过系统语言', () => {
  fakeBrowser({ search: '?lang=en', stored: 'zh', navLang: 'zh-CN' })
  assert.equal(readLangFromUrl(), 'en')
  assert.equal(readLang(), 'en', 'URL 显式值必须最优先（宿主 iframe 首屏靠它）')

  fakeBrowser({ search: '', stored: 'en', navLang: 'zh-CN' })
  assert.equal(readLang(), 'en', '手动选过的值压过系统语言')

  fakeBrowser({ search: '', stored: null, navLang: 'en-US' })
  assert.equal(readLangChoice(), '', '没选过就是空串（= 跟随系统）')
  assert.equal(readLang(), 'en')

  fakeBrowser({ search: '', stored: null, navLang: 'zh-Hans-CN' })
  assert.equal(readLang(), 'zh')
})

test('非法 ?lang= 不当成选择，交回下一级兜底', () => {
  fakeBrowser({ search: '?lang=fr', stored: 'en', navLang: 'zh-CN' })
  assert.equal(readLangFromUrl(), '')
  assert.equal(readLang(), 'en')
})

// ---- 2. 写入 / 清除 -----------------------------------------------------------
test('writeLang 同时写 localStorage、改 URL（replaceState）、广播事件', () => {
  const b = fakeBrowser({ search: '', stored: null, navLang: 'zh-CN' })
  const applied = writeLang('en')
  assert.equal(applied, 'en')
  assert.equal(b.store.get(LANG_KEY), 'en')
  assert.match(b.state.search, /lang=en/)
  assert.equal(b.events.length, 1)
  assert.equal(b.events[0].type, LANG_EVENT)
  assert.equal(b.events[0].detail, 'en')
})

test('clearLangChoice 回到跟随系统', () => {
  const b = fakeBrowser({ search: '?lang=en', stored: 'en', navLang: 'zh-CN' })
  const applied = clearLangChoice()
  assert.equal(applied, 'zh')
  assert.equal(b.store.has(LANG_KEY), false)
  assert.equal(b.state.search.includes('lang='), false)
})

// ---- 3. 反查字典 --------------------------------------------------------------
test('buildCnEn 用 ZH 的值反查 EN 的值（这是覆盖率的大头）', () => {
  const map = buildCnEn({ save: '保存', cancel: '取消', en: 'English' }, { save: 'Save', cancel: 'Cancel', en: 'English' })
  assert.equal(map.get('保存'), 'Save')
  assert.equal(map.get('取消'), 'Cancel')
  assert.equal(map.has('English'), false, '值相同的键不算翻译（避免把英文再映射一遍）')
})

test('额外表优先于字典反查（人工措辞压过自动反查）', () => {
  const map = buildCnEn({ save: '保存' }, { save: 'Save' }, { 保存: 'Save changes' })
  assert.equal(map.get('保存'), 'Save changes')
})

test('真实字典：反查出来的映射条数足够覆盖主体界面（回归护栏）', () => {
  const map = buildCnEn(ZH, EN, CN_EN_EXTRA)
  assert.ok(map.size > 1400, '反查映射不应少于 1400 条，实际 ' + map.size)
  for (const [cn, en] of map) {
    assert.ok(cn && en && cn !== en, '坏映射：' + cn + ' → ' + en)
  }
})

// ---- 4. 文本替换的边界 --------------------------------------------------------
test('translateText：整段精确匹配，保留首尾空白', () => {
  const map = new Map([['保存', 'Save']])
  assert.equal(translateText('保存', map), 'Save')
  assert.equal(translateText(' 保存 ', map), ' Save ')
  assert.equal(translateText('保存中…', map), null, '半匹配绝不替换 —— 否则会出现「Save中…」')
  assert.equal(translateText('Save', map), null, '英文不再过一遍')
  assert.equal(translateText('', map), null)
  assert.equal(translateText(null, map), null)
})

test('拼接碎片也能翻：React 把拼接项渲染成独立文本节点', () => {
  const map = buildCnEn(ZH, EN, CN_EN_EXTRA)
  assert.equal(translateText('：', map), ': ')
  assert.equal(translateText(' 条', map), ' items')
})

// ---- 5. 控件契约 --------------------------------------------------------------
test('LangSwitch 渲染两个语言按钮，当前语言 aria-pressed=true', () => {
  const en = renderToStaticMarkup(React.createElement(LangSwitch, { lang: 'en', onSwitch: () => {} }))
  assert.match(en, /data-ui-lang="zh"/)
  assert.match(en, /data-ui-lang="en"/)
  assert.match(en, /aria-pressed="true"[^>]*data-ui-lang="en"|data-ui-lang="en"[^>]*aria-pressed="true"/)
  const zh = renderToStaticMarkup(React.createElement(LangSwitch, { lang: 'zh', onSwitch: () => {} }))
  assert.match(zh, /data-ui-lang="zh"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-ui-lang="zh"/)
  assert.match(zh, /中文/)
  assert.match(en, /English/)
})

test('LangSwitch 的按钮文案本身两种语言下都写死（切语言时不至于变成方块）', () => {
  for (const lang of ['zh', 'en']) {
    const html = renderToStaticMarkup(React.createElement(LangSwitch, { lang, onSwitch: () => {} }))
    assert.match(html, /中文/)
    assert.match(html, /English/)
  }
})

test('LangSwitch 自带 data-i18n="off"：不许被渲染层补丁翻译（否则「中文」会变成 Chinese，用户切不回来）', () => {
  const html = renderToStaticMarkup(React.createElement(LangSwitch, { lang: 'en', onSwitch: () => {} }))
  assert.match(html, /data-i18n="off"/)
})

// ---- 7. 接线（防「组件写好了但没人挂上去」） ---------------------------------
test('入口把 onSwitchLang 一路接到顶栏，两套模板都挂上了 LangSwitch', () => {
  const web = readFileSync(path.resolve(here, '../src/web/index.jsx'), 'utf8')
  assert.match(web, /onSwitchLang=\{switchLang\}/, 'web 入口没把 switchLang 传给模板')
  assert.match(web, /writeLang\(next\)/, '切换必须经 writeLang 落盘，否则刷新就丢')

  const classic = readFileSync(path.resolve(here, '../src/client/index.tsx'), 'utf8')
  assert.match(classic, /onSwitchLang/, '经典版没有 onSwitchLang 接线')
  assert.match(classic, /<LangSwitch lang=\{lang\} onSwitch=\{onSwitchLang\}/, '经典版顶栏没挂 LangSwitch')

  const minimal = readFileSync(path.resolve(here, '../src/client/minimal.tsx'), 'utf8')
  assert.match(minimal, /onSwitchLang = null/, '极简版没有 onSwitchLang 形参')
  assert.match(minimal, /<LangSwitch lang=\{lang\} onSwitch=\{onSwitchLang\}/, '极简版顶栏没挂 LangSwitch')
  assert.match(minimal, /__ME_i18nAddDict/, '极简版没把自己的 MX_TEXT 登记给渲染层补丁')
})

test('ZH / EN 键集一一对应（漏一个英文界面就会露出中文键名）', () => {
  const zhKeys = Object.keys(ZH).sort()
  const enKeys = Object.keys(EN).sort()
  const missingEn = zhKeys.filter((k) => !(k in EN))
  const extraEn = enKeys.filter((k) => !(k in ZH))
  assert.deepEqual(missingEn, [], 'EN 缺键: ' + missingEn.join(', '))
  assert.deepEqual(extraEn, [], 'EN 多键: ' + extraEn.join(', '))
})
