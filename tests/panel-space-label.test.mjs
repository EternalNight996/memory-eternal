// 面板空间下拉：归一化 + 状态化标签的守卫用例。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')

test('空间清单要同时认本机与云端两种形状（否则云端全是 undefined）', () => {
  const i = src.indexOf('空间清单')
  assert.ok(i > 0, '要有清单映射段')
  const body = src.slice(i, i + 900)
  assert.match(body, /String\(s\.space \|\| s\.name \|\| ''\)/, '名字要兼容 space / name')
  assert.match(body, /cloud: s\.state \? String\(s\.state\) : ''/, '要带上云端状态')
  assert.match(body, /expiresInDays/, '要带上保留天数')
})

test('下拉标签：云端条目显示状态，不再显示「0公/0私」', () => {
  const i = src.indexOf("{s.space + (s.system ? t('spacePrimaryTag')")
  assert.ok(i > 0, '要有 label 表达式')
  const body = src.slice(i, i + 700)
  assert.match(body, /s\.cloud/, '要按云端状态分支')
  assert.match(body, /cloudSpaceActiveShort/, '激活状态要有文案')
  assert.match(body, /cloudSpaceInactiveShort/, '注销状态要有保留天数文案')
  assert.match(body, /spacePublicShort/, '本机仍显示 公/私 计数')
})

test('新增的 i18n key 中英各一份', () => {
  for (const k of ['cloudSpaceActiveShort', 'cloudSpaceInactiveShort', 'spacePublicShort', 'spacePrivateShort', 'spaceEmptyShort']) {
    const n = (src.match(new RegExp(k + ':', 'g')) || []).length
    assert.ok(n >= 2, k + ' 应该在中英两处各有一条，实际 ' + n)
  }
})
