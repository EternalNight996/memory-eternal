// i18n 覆盖率体检（issue #73）。
//
// 回答一个问题：**英文界面下，还会漏出多少中文？**
//
// 做法：
//   1. 从 src/client/index.tsx 里取出 ZH / EN 两个字典（源码切片 + vm 求值）；
//   2. 建「中文原句 → 英文」反查表（与运行时 i18n-overlay.js 同一套规则）；
//   3. 把客户端源码里「写死在 JSX 表达式中的中文字面量」全捞出来，逐条比对反查表；
//   4. 打印未命中的清单 —— 那份清单就是下一步要补进 i18n-cn-en.js 的东西。
//
// 用法：
//   node scripts/i18n-gap.mjs            # 打印汇总 + 未命中 TOP 40
//   node scripts/i18n-gap.mjs --full     # 打印全部未命中
//   node scripts/i18n-gap.mjs --write    # 写 docs/I18N-GAP.txt（便于对照着补）
//
// 注意：这里的「未命中」不等于「英文界面一定露中文」——
// 拼接碎片在 React 里是独立文本节点，运行时能被逐段替换；本脚本按字面量粒度统计，
// 属于保守估计（宁多勿少）。

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const args = new Set(process.argv.slice(2))

const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

function sliceObjectLiteral(src, startMarker) {
  const at = src.indexOf(startMarker)
  if (at < 0) throw new Error('找不到字典起点: ' + startMarker)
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

const clientSrc = readFileSync(path.join(root, 'src/client/index.tsx'), 'utf8')
const ZH = vm.runInNewContext('(' + sliceObjectLiteral(clientSrc, 'export const ZH = {') + ')')
const EN = vm.runInNewContext('(' + sliceObjectLiteral(clientSrc, 'export const EN = {') + ')')

// 额外表：直接读源码里的对象字面量（避免 import 时把 .js 也拖进来）
const extraSrc = readFileSync(path.join(root, 'src/client/i18n-cn-en.js'), 'utf8')
const EXTRA = vm.runInNewContext('(' + sliceObjectLiteral(extraSrc, 'export const CN_EN_EXTRA = {') + ')')

// 极简版自己那套 MX_TEXT（独立 chunk 在运行时自登记，这里按源码同样算进覆盖率）
const minimalSrc = readFileSync(path.join(root, 'src/client/minimal.tsx'), 'utf8')
const MX_TEXT = vm.runInNewContext('(' + sliceObjectLiteral(minimalSrc, 'const MX_TEXT = {') + ')')

const rev = new Map()
for (const [k, v] of Object.entries(EXTRA)) if (typeof v === 'string' && v && v !== k) rev.set(k, v)
const addPairs = (ZH, EN) => {
  for (const k of Object.keys(ZH)) {
    const z = ZH[k], e = EN[k]
    if (typeof z === 'string' && typeof e === 'string' && z && e && z !== e && CJK.test(z) && !rev.has(z)) rev.set(z, e)
  }
}
addPairs(ZH, EN)
addPairs(MX_TEXT.zh || {}, MX_TEXT.en || {})

/** 捞出源码里所有含中文的短字符串字面量（跳过注释与长串/CSS）。 */
function collectLiterals(src) {
  const out = []
  let i = 0
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  let masked = ''
  while (i < src.length) {
    const c = src[i], c2 = src[i + 1]
    if (c === '/' && c2 === '/') { const e = src.indexOf('\n', i); const j = e === -1 ? src.length : e; masked += blank(src.slice(i, j)); i = j; continue }
    if (c === '/' && c2 === '*') { const e = src.indexOf('*/', i + 2); const j = e === -1 ? src.length : e + 2; masked += blank(src.slice(i, j)); i = j; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; let j = i + 1
      while (j < src.length) { if (src[j] === '\\') { j += 2; continue } if (src[j] === q) { j++; break } j++ }
      const body = src.slice(i + 1, j - 1)
      // 源码里的字面量是**未求值**的（`\n` 是两个字符），这里按 JS 转义还原，
      // 否则跟 CN_EN_EXTRA 里已经求值过的键对不上，会假报「未命中」。
      const text = body
        .replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r')
        .replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\')
      if (CJK.test(text) && text.length <= 200 && !/(\bpx\b|:hover|\{|\})/.test(text)) {
        const line = masked.split('\n').length
        out.push({ text, line })
      }
      masked += blank(src.slice(i, j)); i = j; continue
    }
    masked += c; i++
  }
  return out
}

/** 捞出 JSX 文本节点里的中文（`>中文<` 形态）—— 渲染层补丁同样能命中，必须算进覆盖率。 */
function collectJsxText(src) {
  const out = []
  const lines = src.split(/\r?\n/)
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(/>([^<>{}\n]*[\u3400-\u9fff][^<>{}\n]*)</g)) {
      const s = m[1].trim()
      if (s) out.push({ text: s, line: i + 1 })
    }
  })
  return out
}

const files = ['src/client/index.tsx', 'src/client/minimal.tsx', 'src/web/index.jsx']
const literals = []
for (const f of files) {
  const src = readFileSync(path.join(root, f), 'utf8')
  for (const l of collectLiterals(src)) literals.push({ ...l, file: f })
  for (const l of collectJsxText(src)) literals.push({ ...l, file: f, jsxText: true })
}

const freq = new Map()
for (const l of literals) freq.set(l.text, (freq.get(l.text) || 0) + 1)
const uniq = [...freq.keys()]
const miss = uniq.filter((s) => !rev.has(s)).sort((a, b) => freq.get(b) - freq.get(a))

const lines = []
lines.push('# i18n 覆盖率体检 · issue #73')
lines.push('')
lines.push(`- 字典键：ZH=${Object.keys(ZH).length} / EN=${Object.keys(EN).length}`)
lines.push(`- 额外表：${Object.keys(EXTRA).length} 条`)
lines.push(`- 「中文原句 → 英文」可用映射：${rev.size} 条`)
lines.push(`- 源码里写死的中文串：${literals.length} 处 / ${uniq.length} 个唯一值`)
lines.push(`- 反查命中：${uniq.length - miss.length} 个（${Math.round((1 - miss.length / uniq.length) * 1000) / 10}%）`)
lines.push(`- 未命中：${miss.length} 个 —— 补到 src/client/i18n-cn-en.js`)
lines.push('')
lines.push('## 未命中清单（按出现次数倒序）')
lines.push('')
lines.push('| 次数 | 中文原句 | 首见位置 |')
lines.push('| --- | --- | --- |')
const firstSeen = new Map()
for (const l of literals) if (!firstSeen.has(l.text)) firstSeen.set(l.text, `${l.file}:${l.line}`)
const show = args.has('--full') ? miss : miss.slice(0, 40)
for (const s of show) lines.push(`| ${freq.get(s)} | ${s.replace(/\|/g, '\\|').replace(/\n/g, '\\n')} | ${firstSeen.get(s)} |`)
if (!args.has('--full') && miss.length > 40) lines.push(`| … | 还有 ${miss.length - 40} 个，用 --full 看全量 | |`)
lines.push('')

const text = lines.join('\n')
if (args.has('--write')) {
  writeFileSync(path.join(root, 'docs/I18N-GAP.md'), text, 'utf8')
  console.log('已写入 docs/I18N-GAP.md')
}
console.log(text.split('\n').slice(0, 12).join('\n'))
console.log(`\n未命中 ${miss.length} 个（--full 看全量，--write 落盘到 docs/I18N-GAP.md）`)
