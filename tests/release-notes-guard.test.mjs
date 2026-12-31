// 发布说明编码守卫回归测试（issue #82：Release 正文 UTF-8 被当 GBK 读）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNotesClean, isMojibake, readNotesFile, findReleaseNotesFile, bodiesMatch, mojibakeHits } from '../scripts/release-notes-guard.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('干净中文发布说明不会被误判为乱码', () => {
  const clean = fs.readFileSync(path.join(ROOT, 'docs/release-notes/release-notes-0.62.2.md'), 'utf8')
  assert.equal(isMojibake(clean), false, '干净说明被误判：' + JSON.stringify(mojibakeHits(clean)))
  assert.doesNotThrow(() => assertNotesClean(clean, 'v0.62.2'))
})

test('UTF-8 被按 GBK 解码的正文会被拦截（含 U+FFFD 或典型残渣）', () => {
  const original = '# memory-eternal v0.62.2（正式版）\n\n> 发布日期：2026-12-30 · 类型：正式版\n\n## 背景\n\n修复自动沉淀 JSON 非法反斜杠转义。'
  let garbled = ''
  try {
    // 模拟事故：把 UTF-8 字节按 GBK 解码
    garbled = new TextDecoder('gbk').decode(Buffer.from(original, 'utf8'))
  } catch { garbled = '' }
  if (garbled && garbled !== original) {
    assert.equal(isMojibake(garbled), true, 'GBK 乱码没被检出：' + garbled.slice(0, 40))
    assert.throws(() => assertNotesClean(garbled, 'demo'), /疑似乱码/)
  }
  // 不依赖 TextDecoder 的 GBK 支持：手工构造事故样本
  assert.equal(isMojibake('# memory-eternal v0.62.2锛堟寮忕増锛?'), true)
  assert.equal(isMojibake('正文里出现了一个替换符 \uFFFD'), true)
})

test('所有仓库内发版说明均为干净 UTF-8', () => {
  const dir = path.join(ROOT, 'docs/release-notes')
  const bad = []
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    if (text.includes('\uFFFD') || mojibakeHits(text).total >= 3) bad.push(f)
  }
  assert.deepEqual(bad, [], '发版说明乱码：' + bad.join(', '))
})

test('findReleaseNotesFile 能定位当前版本，readNotesFile 按 UTF-8 读取并拦截乱码', () => {
  const found = findReleaseNotesFile(ROOT, '0.62.2')
  assert.ok(found && fs.existsSync(found))
  assert.match(readNotesFile(ROOT, found), /^# memory-eternal v0\.62\.2（正式版）/)
  const tmp = path.join(os.tmpdir(), 'me-notes-guard-test-' + process.pid + '.md')
  fs.writeFileSync(tmp, '## v9.9.9锛堟寮忕増锛?\n\n鍙戝竷鏃ユ湡锛?026-12-30\n', 'utf8')
  try { assert.throws(() => readNotesFile(ROOT, tmp), /疑似乱码/) } finally { fs.rmSync(tmp, { force: true }) }
})

test('bodiesMatch 忽略 CRLF/BOM/首尾空白，但不容忍内容差异', () => {
  assert.equal(bodiesMatch('# 标题\n正文', '\uFEFF# 标题\r\n正文\r\n'), true)
  assert.equal(bodiesMatch('# 标题\n正文', '# 标题\n正文改'), false)
})
