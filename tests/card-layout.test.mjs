// 卡片底部「两行来源」的验收（规范：D:\Chatbot\docs\memory-eternal-card-layout.md §6 / §7）
//
// 五条测试用的就是需求方给的两组真实数据：
//   私聊：💬 私聊 · 散修道人 · 小梦 / QQ 2147314156 · 会话 2472674814
//   群聊：👥 群聊 · 散修道人 · 小梦 / QQ 2147314156 · 群 984074316
//
// 为什么单独测这一层：卡片上「显示什么、不显示什么」是硬约束（不许出现 #host:bot_…
// 与完整会话串），靠肉眼看容易漏；这层是纯函数，测得住。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardSourceLines } from '../src/client/source-view.js'

// 私聊卡：机器人展示名走 `bot_name:`，发送者昵称走 `from:`，机器人账号走 `agent:`
const PRIVATE_CARD = {
  kind: 'content',
  tags: [
    'host:bot_34aed26ad25b', 'bot:bot_34aed26ad25b', 'bot_name:小梦',
    'platform:qq', 'agent:qq:2147314156',
    'person:2472674814', 'from:散修道人',
    'session:qq:private:2472674814', 'scope:private', 'visibility:private',
    'memtype:daily',
  ],
}

// 群聊卡：同一机器人 / 同一个人，只是会话与场景换成群
const GROUP_CARD = {
  kind: 'content',
  tags: [
    'host:bot_34aed26ad25b', 'bot:bot_34aed26ad25b', 'bot_name:小梦',
    'platform:qq', 'agent:qq:2147314156',
    'person:2472674814', 'from:散修道人',
    'session:qq:group:984074316', 'scope:group', 'visibility:public',
    'group:984074316', 'memtype:daily',
  ],
}

test('私聊卡：两行 = 「私聊 · 散修道人 · 小梦」/「QQ 2147314156 · 会话 2472674814」', () => {
  const r = cardSourceLines(PRIVATE_CARD, { zh: true })
  assert.equal(r.tone, 'private')
  assert.deepEqual(r.line1, ['私聊', '散修道人', '小梦'])
  assert.deepEqual(r.line2, ['QQ 2147314156', '会话 2472674814'])
  assert.equal(r.line1Text, '私聊 · 散修道人 · 小梦')
  assert.equal(r.line2Text, 'QQ 2147314156 · 会话 2472674814')
})

test('群聊卡：两行 = 「群聊 · 散修道人 · 小梦」/「QQ 2147314156 · 群 984074316」', () => {
  const r = cardSourceLines(GROUP_CARD, { zh: true })
  assert.equal(r.tone, 'group')
  assert.deepEqual(r.line1, ['群聊', '散修道人', '小梦'])
  assert.deepEqual(r.line2, ['QQ 2147314156', '群 984074316'])
  assert.equal(r.line1Text, '群聊 · 散修道人 · 小梦')
  assert.equal(r.line2Text, 'QQ 2147314156 · 群 984074316')
})

test('卡片上不出现原始 tag 前缀 / 完整会话串 / bot_ 截断串（规范 §7）', () => {
  for (const card of [PRIVATE_CARD, GROUP_CARD]) {
    const r = cardSourceLines(card, { zh: true })
    const text = [r.line1Text, r.line2Text].join(' ')
    assert.ok(!/#/.test(text), '不应出现 # 开头的原始标签')
    assert.ok(!/host:bot|memtype:|visibility:|#/.test(text), '不应出现机器 tag 前缀')
    assert.ok(!/bot_34aed26ad25b|bot_…|bot_\.\.\./.test(text), '不应出现机器人 id/截断串')
    assert.ok(!/qq:(private|group):/.test(text), '不应出现完整会话串')
    assert.ok(!/scope:|from:/.test(text), '不应出现 scope/from 前缀')
    // 会话只保留末尾 id
    assert.ok(/2472674814|984074316/.test(text), '会话/群只保留末尾 id')
  }
})

test('缺昵称 / 缺机器人展示名时优雅降级（不猜、不露 id）', () => {
  // 只有 person（无 from 昵称）、只有 bot id（无 bot_name）、短会话
  const r = cardSourceLines({
    kind: 'content',
    tags: ['person:10086', 'bot:bot_a1b2c3', 'agent:qq:2147314156', 'session:qq:private:10086', 'visibility:private'],
  }, { zh: true })
  assert.deepEqual(r.line1, ['私聊', '10086'], '没有昵称就用 person id 兜底；bot 没有展示名就不显示')
  assert.deepEqual(r.line2, ['QQ 2147314156', '会话 10086'])
  assert.ok(!/bot_a1b2c3/.test(r.line1Text + r.line2Text), 'bot id 不许出现在卡片上')
})

test('完全没有来源信息时不渲染来源块（老库观感与经典版一致）', () => {
  const r = cardSourceLines({ kind: 'knowledge', tags: ['知识类型:决策', '业务标签'] }, { zh: true })
  assert.equal(r.has, false)
  assert.deepEqual(r.line1, [])
  assert.deepEqual(r.line2, [])
})
