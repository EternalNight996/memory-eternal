// 发布说明编码守卫（issue #82：v0.61.22–v0.62.2 的 GitHub Release 正文中文乱码）
//
// 事故根因：正文在 Windows 上被当 GBK 读了一遍再发出去（典型是 PowerShell 5.1 的
// Get-Content 把无 BOM 的 UTF-8 文件按 ANSI/GBK 解码，再把乱码字符串交给 gh release edit）。
// 本地 docs/release-notes/*.md 本身是干净的，坏的是「读文件 → 传正文」这一步。
// 这里统一做三件事：
//   1. 只按字节用 UTF-8 读说明文件；
//   2. 上传前拦截疑似乱码（U+FFFD 或 UTF-8→GBK 典型残渣）；
//   3. 上传后从 GitHub 回读 body 与源文件逐字比对，不一致就记为发布问题。

import fs from 'node:fs'
import path from 'node:path'

// UTF-8 中文被按 GBK/CP936 解码后最常见的残渣字 + 替换符 U+FFFD。
// 正常中文技术文档几乎不会连续出现这些字，命中 ≥3 或出现 U+FFFD 即判乱码。
export const MOJIBAKE_SIGNS = /[\uFFFD锛銆鍙鐨涓鏄鍒鐢璇鎴鏂淇绛鎵杩浜寮€鍏鍦鍚闂鐐鏈绠澶缁鎻妯锟鈥]/gu

export function mojibakeHits(text) {
  const list = String(text || '').match(MOJIBAKE_SIGNS) || []
  return { total: list.length, replacement: list.filter((c) => c === '\uFFFD').length }
}

export function isMojibake(text) {
  const { total, replacement } = mojibakeHits(text)
  return replacement > 0 || total >= 3
}

export function assertNotesClean(notes, source = '发布说明') {
  if (isMojibake(notes)) {
    const { total, replacement } = mojibakeHits(notes)
    throw new Error(
      `${source} 疑似乱码（命中 ${total} 处，替换符 ${replacement} 处）：` +
      'UTF-8 正文被按 GBK 解码了。请直接用 UTF-8 文件（--notes-file，脚本按 UTF-8 字节读取），' +
      '不要在 Windows PowerShell 里用 Get-Content / 管道把正文转成字符串再传给 gh。',
    )
  }
}

export function readNotesFile(root, file) {
  const p = path.resolve(root, file)
  const notes = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
  assertNotesClean(notes, p)
  return notes
}

/** 该版本若在仓库里留有整篇发版说明（docs/release-notes/release-notes-<version>.md），优先用它。 */
export function findReleaseNotesFile(root, version) {
  const p = path.join(root, 'docs', 'release-notes', `release-notes-${version}.md`)
  return fs.existsSync(p) ? p : ''
}

export function normalizeBody(text) {
  return String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
}

export function bodiesMatch(expected, actual) {
  return normalizeBody(expected) === normalizeBody(actual)
}
