// 极简版「来源字段」解析层的测试（纯函数，不依赖 React / 浏览器）。
//
// 这层是 Chatbot §3「每条记忆必须展示的字段」的**通用兼容底座**：
//   主干只有 tags、分支多一个结构化 source —— 两种返回都要解析出同一份字段，
//   否则同一个 UI 在两条分支上表现不一致（这正是「接口全 200、数据在串号」的典型形态）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseSource, hasSource, isSourceTag, userTags, maskId, sceneLabel,
  sourceParts, cardMatches, filterCards, collectFacets, EMPTY_FILTERS,
} from '../src/client/source-view.js'

test('tags 前缀解析：host_id / bot / host:bot / host 旧口径', () => {
  assert.deepEqual(
    parseSource({ tags: ['host_id:inst-1', 'bot:b1', 'platform:qq'] }),
    { hostId: 'inst-1', bot: 'b1', platform: 'qq' },
  )
  // host:bot:x 与 host:x（旧）都落到 bot
  assert.equal(parseSource({ tags: ['host:bot:b2'] }).bot, 'b2')
  assert.equal(parseSource({ tags: ['host:b3'] }).bot, 'b3')
  // 两者并存时先出现的优先（同一字段不覆盖）
  assert.equal(parseSource({ tags: ['bot:first', 'host:bot:second'] }).bot, 'first')
})

test('tags 前缀解析：人 / 会话 / 场景 / 可见性 / 群 / 回复 / memtype', () => {
  const s = parseSource({
    tags: ['person:2472674814', 'from:小明', 'session:qq:group:984074316',
      'scope:group', 'group:984074316', 'reply_to:10001', 'memtype:daily', 'agent:qq:999'],
  })
  assert.equal(s.person, '2472674814')
  assert.equal(s.nick, '小明')
  assert.equal(s.session, 'qq:group:984074316')
  assert.equal(s.scope, 'group')
  assert.equal(s.visibility, 'public', 'scope=group 时可见性补成 public')
  assert.equal(s.group, '984074316')
  assert.equal(s.replyTo, '10001')
  assert.equal(s.memtype, 'daily')
  assert.equal(s.agent, 'qq:999')
})

test('结构化 source 优先于 tags（分支/云端返回形态）', () => {
  const s = parseSource({
    tags: ['bot:from_tags'],
    source: { bot: 'from_source', person: '42', scope: 'private', visibility: 'private' },
  })
  assert.equal(s.bot, 'from_source')
  assert.equal(s.person, '42')
  assert.equal(s.scope, 'private')
})

test('kind=core 且无 memtype 时，memtype 兜底为 core', () => {
  assert.equal(parseSource({ kind: 'core', tags: [] }).memtype, 'core')
})

test('没有来源信息时返回空对象（UI 据此不占位）', () => {
  const s = parseSource({ tags: ['知识类型:根因分析', 'knowledge-type:root-cause', '普通标签'] })
  assert.deepEqual(s, {})
  assert.equal(hasSource(s), false)
})

test('来源标签判定 + 用户标签过滤（不把 bot:/person: 铺成 #标签）', () => {
  assert.equal(isSourceTag('person:42'), true)
  assert.equal(isSourceTag('知识类型:根因分析'), false)
  const tags = userTags({ tags: ['person:42', 'bot:b1', 'knowledge-type:x', '知识类型:决策', '业务标签'] })
  assert.deepEqual(tags, ['知识类型:决策', '业务标签'])
})

test('脱敏：短号原样、中号留头尾、长会话打点', () => {
  assert.equal(maskId('12345'), '12345')
  assert.equal(maskId('2472674814'), '247…14')
  assert.equal(maskId('qq:group:984074316').startsWith('qq:g'), true)
  assert.equal(maskId('qq:group:984074316').includes('…'), true)
})

test('私聊/群聊标识', () => {
  assert.equal(sceneLabel({ scope: 'group' }, true).text, '群聊')
  assert.equal(sceneLabel({ visibility: 'private' }, true).text, '私聊')
  assert.equal(sceneLabel({}, true).text, '')
})

test('来源摘要行：有数据才有内容，QQ 默认脱敏', () => {
  const parts = sourceParts({ platform: 'qq', bot: 'b1', person: '2472674814', session: 'qq:group:984074316', scope: 'group', group: '984074316' })
  assert.equal(parts[0], 'qq')
  assert.ok(parts.some((x) => x.startsWith('机器人')))
  assert.ok(parts.some((x) => x.includes('…')), '默认脱敏')
  assert.deepEqual(sourceParts({}), [])
})

test('筛选判定：bot / person / session / memtype / scene', () => {
  const card = { kind: 'content', tags: ['bot:b1', 'person:p1', 'session:s1', 'memtype:daily', 'scope:group'] }
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, bot: 'b1' }), true)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, bot: 'b2' }), false)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, person: 'p1' }), true)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, session: 's1' }), true)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, memtype: 'daily' }), true)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, scene: 'group' }), true)
  assert.equal(cardMatches(card, { ...EMPTY_FILTERS, scene: 'private' }), false)
  // §7：私聊记忆不能出现在群聊上下文
  const priv = { tags: ['visibility:private', 'person:p2'] }
  assert.equal(cardMatches(priv, { ...EMPTY_FILTERS, scene: 'group' }), false)
  assert.equal(cardMatches(priv, { ...EMPTY_FILTERS, scene: 'private' }), true)
})

test('批量过滤与空筛选直通', () => {
  const cards = [{ tags: ['bot:a'] }, { tags: ['bot:b'] }, { tags: [] }]
  assert.equal(filterCards(cards, EMPTY_FILTERS).length, 3, '空筛选不改变结果')
  assert.equal(filterCards(cards, { ...EMPTY_FILTERS, bot: 'a' }).length, 1)
})

test('筛选面板候选值：按出现次数排序', () => {
  const facets = collectFacets([
    { tags: ['bot:a'] }, { tags: ['bot:a'] }, { tags: ['bot:b', 'person:p'] },
  ])
  assert.deepEqual(facets.bot, [{ value: 'a', n: 2 }, { value: 'b', n: 1 }])
  assert.deepEqual(facets.person, [{ value: 'p', n: 1 }])
})
