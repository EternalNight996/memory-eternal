// 自动沉淀解析容错（2026-12-30 现场）：模型输出字符串里带非法反斜杠转义
//   → JSON.parse 报 `Bad escaped character in JSON at position N` → UNPARSEABLE_OUTPUT → 内容丢失。
// 这组测试锁住 repairInvalidEscapes 与 parseCaptureJsonDetailed 的组合候选都能兜住。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { repairInvalidEscapes, parseCaptureJsonDetailed, parseCaptureJson, repairJsonControlChars, repairUnescapedQuotes } from '../lib/capture.js'

// String.raw：保留单反斜杠原样（模拟模型真实输出：C:\Users、\d+、\'、\u12ZZ）
const BAD = String.raw`{"save": true, "title": "路径与正则修复验证", "kind": "knowledge", "tags": ["capture","json"], "body": "1. Windows 路径 C:\Users\demo\Temp 不能解析。\n2. 正则 \d+ 与 \'单引号\' 示例。\n3. 坏 unicode: \u12ZZ 结束。"}`

test('现场复现：非法反斜杠转义让 JSON.parse 失败（Bad escaped character）', () => {
  let err = null
  try { JSON.parse(BAD) } catch (e) { err = e }
  assert.ok(err, '原始输出应当无法直接 JSON.parse')
  assert.match(String(err.message), /Bad escaped character|Bad Unicode escape/i)
})

test('repairInvalidEscapes：非法转义的反斜杠变字面量，合法转义（\\n / \\uXXXX / \\" / \\\\）保持不变', () => {
  const fixed = repairInvalidEscapes(BAD)
  assert.equal(fixed.repaired, true)
  const parsed = JSON.parse(fixed.text)
  assert.equal(parsed.save, true)
  assert.equal(parsed.title, '路径与正则修复验证')
  assert.ok(parsed.body.includes('C:\\Users\\demo\\Temp'), 'Windows 路径要原样保留反斜杠：' + parsed.body)
  assert.ok(parsed.body.includes('\\d+'), '正则 \\d+ 要原样保留：' + parsed.body)
  assert.ok(parsed.body.includes("\\'单引号\\'"), "非法 \\' 要还原成字面反斜杠+引号：" + parsed.body)
  assert.ok(parsed.body.includes('\\u12ZZ'), '坏 unicode 转义按字面保留：' + parsed.body)
  assert.ok(parsed.body.includes('\n2. 正则'), '合法的 \\n 仍然是换行')

  // 合法转义完全不动（幂等）
  const ok = String.raw`{"a":"line1\nline2 \u4e2d\u6587 \"q\" \\ end"}`
  const r = repairInvalidEscapes(ok)
  assert.equal(r.repaired, false)
  assert.equal(r.text, ok)
  assert.equal(JSON.parse(ok).a, 'line1\nline2 中文 "q" \\ end')
})

test('parseCaptureJsonDetailed：走修复候选后真正解析出卡片（不再 UNPARSEABLE_OUTPUT）', () => {
  const out = parseCaptureJsonDetailed(BAD)
  assert.equal(out.parsed, true, '应当解析成功：' + out.error)
  assert.equal(out.repaired, true)
  assert.ok(out.card, '卡片体检应当通过')
  assert.equal(out.card.title, '路径与正则修复验证')
  assert.equal(out.card.kind, 'knowledge')
  assert.ok(out.card.body.includes('C:\\Users\\demo\\Temp'))
  // 兼容旧签名
  assert.ok(parseCaptureJson(BAD))
})

test('组合病症：非法转义 + 字符串内裸换行 + 裸引号叠加时也能解析', () => {
  // 模型输出：body 里同时有真实换行、非法 \d、裸引号 "npm test"
  const messy = '{"save": true, "title": "组合病症修复验证", "kind": "knowledge", "body": "第一行 正则 \\d+ 测试。\n运行 "npm test" 时通过。路径 C:\\Users\\demo 结束。"}'
  // 先确认单独修复都不够
  let direct = null
  try { JSON.parse(messy) } catch (e) { direct = e }
  assert.ok(direct, '原始输出应无法直接解析')
  const out = parseCaptureJsonDetailed(messy)
  assert.equal(out.parsed, true, '组合候选应能解析：' + out.error)
  assert.ok(out.card, '卡片体检应通过')
  assert.ok(out.card.body.includes('\\d+'))
  assert.ok(out.card.body.includes('C:\\Users\\demo'))
  assert.ok(out.card.body.includes('npm test'))
})

test('三档修复各自幂等，不会把合法 JSON 改坏', () => {
  const good = String.raw`{"save":true,"title":"正常卡片标题","kind":"knowledge","body":"正文足够长的一段内容，包含 \\n 与 \\u4e2d 和 \"引号\"。结尾 C:\\\\Users 双反斜杠。"}`
  for (const fn of [repairJsonControlChars, repairInvalidEscapes, repairUnescapedQuotes]) {
    const r = fn(good)
    assert.equal(r.repaired, false, fn.name + ' 不应改合法 JSON')
    assert.equal(r.text, good)
  }
  assert.equal(parseCaptureJsonDetailed(good).repaired, false, '合法 JSON 不应被标成 repaired')
})
