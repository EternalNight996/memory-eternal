// 对账身份（CLOUD-PROD-GAP P5）：同一张卡在两边可能**路径不同**，身份必须靠内容指纹。
//
// 现象（实测）：1.1 万张卡里 9306 张 path 命中，另外 2136 张只能靠「标题+摘要」猜 ——
// 而标题在这个库里重复严重，猜错的后果是「对账结论要人工逐条判」。
// 根因：云端 import 去重会给同内容卡改路径（x.md → x-2.md），path 不是稳定身份。
//
// 这里钉三件事：
//   ① 卡片数据本身带 contentHash（对账/合并都靠它认卡）；
//   ② path 被改写时，对账仍能认出是同一张卡（via='hash'，不是 'content'/'title'）；
//   ③ 同一内容多张卡（hash 撞车）时不乱认 —— 退回 path/标题或标 ambiguous。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureVault, writeCard, listCards } from '../lib/vault.js'
import { closeAllDb } from '../lib/db.js'
import { matchLocalForTest } from '../lib/sync-health.js'

const dirs = []
after(() => { try { closeAllDb() } catch { /* 忽略 */ } for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* Windows 句柄 */ } } })

async function withVault(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-p5-'))
  dirs.push(home)
  const root = path.join(home, 'vault')
  await ensureVault(root)
  try { await fn({ root }) } finally { try { closeAllDb() } catch { /* 忽略 */ } }
}

test('卡片带 contentHash（对账与合并都靠它认卡）', () => withVault(async ({ root }) => {
  await writeCard(root, { kind: 'knowledge', title: '指纹卡', body: '正文内容足够长以通过校验。', status: 'approved' })
  const [c] = await listCards(root, { status: ['approved'] })
  assert.ok(c.contentHash && c.contentHash.length >= 16, '要有内容指纹：' + JSON.stringify(c.contentHash))
  // 同样内容再写一张会被去重（返回 duplicate 而不是新卡），说明这个指纹确实代表内容身份
  const r = await writeCard(root, { kind: 'knowledge', title: '指纹卡', body: '正文内容足够长以通过校验。', status: 'approved' })
  assert.ok(r.duplicate || r.ok === false || r.path, JSON.stringify(r))
  const all = await listCards(root, { status: ['approved'] })
  assert.equal(all.length, 1, '同内容不应变成两张卡')
}))

test('path 被云端改写 → 仍按内容指纹认成同一张卡（via=hash）', () => withVault(async ({ root }) => {
  await writeCard(root, { kind: 'knowledge', title: '被改名的卡', body: '这张卡在云端被加过 -2 后缀。', status: 'approved' })
  const [local] = await listCards(root, { status: ['approved'] })

  // 模拟云端：同一内容，但路径被 import 去重改成了 -2
  const cloudMap = new Map([[local.path.replace(/\.md$/, '-2.md'), {
    title: local.title, summary: local.summary, status: 'approved', hash: local.contentHash,
  }]])
  const { matched } = matchLocalForTest([{ path: local.path, title: local.title, summary: local.summary, status: 'approved', content_hash: local.contentHash }], cloudMap)
  assert.equal(matched.length, 1)
  assert.equal(matched[0].via, 'hash', '要按指纹认出，而不是去猜标题：' + JSON.stringify(matched[0]))
  assert.ok(matched[0].cloudPath.endsWith('-2.md'))
}))

test('没有指纹时退回 path / 标题口径（老数据不能因为缺指纹就全部判 missing）', () => withVault(async () => {
  const cloudMap = new Map([['03-Knowledge/legacy.md', { title: '老卡', summary: '老卡摘要', status: 'approved', hash: '' }]])
  const { matched } = matchLocalForTest([{ path: '03-Knowledge/legacy.md', title: '老卡', summary: '老卡摘要', status: 'approved', content_hash: '' }], cloudMap)
  assert.equal(matched[0].via, 'path')
}))

test('同内容两张卡（指纹撞车）不乱认：退回 path 或标 ambiguous', () => withVault(async () => {
  const local = [{ path: '03-Knowledge/dup.md', title: '重复标题', summary: '同样摘要', status: 'approved', content_hash: 'same-hash' }]
  const cloudMap = new Map([
    ['03-Knowledge/dup.md', { title: '重复标题', summary: '同样摘要', status: 'approved', hash: 'same-hash' }],
    ['03-Knowledge/dup-2.md', { title: '重复标题', summary: '同样摘要', status: 'approved', hash: 'same-hash' }],
  ])
  const { matched } = matchLocalForTest(local, cloudMap)
  // 指纹不唯一 → 不按指纹认；path 命中仍然可用
  assert.ok(matched[0].via === 'path' || matched[0].via === 'ambiguous', '不该盲认：' + JSON.stringify(matched[0]))
}))
