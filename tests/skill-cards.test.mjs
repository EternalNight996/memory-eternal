// 技能卡（kind=skill）：
// - 从「实际技能」生成，不是 agent 对话沉淀；
// - 录入后强制 pending（审核中心可见），批准后才进主库；
// - 同一技能幂等更新：待审卡原地刷新，已批准卡内容变化时新开一张「技能更新」待审卡。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeCard, listCards, setCardStatus, setCardKind, readCard } from '../lib/vault.js'
import { setAuditConfig } from '../lib/db.js'
import { syncSkillCards, parseSkillFile, buildSkillCardBody, collectSkillFiles, skillBodyKey, skillCardChange } from '../lib/skill-cards.js'
import { parseCaptureJson, AGENT_CARD_KINDS, agentCardKind } from '../lib/capture.js'
import { createApi, API_PREFIX } from '../lib/api.js'
import { callTool } from '../lib/mcp.js'

const makeRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-'))

function fakeRegistry(content = 'Use the alpha skill carefully.', version = '') {
  const summaries = [{ name: 'alpha', description: 'Alpha skill', version, source: 'user-dsh', provider: 'filesystem', path: '/skills/alpha/SKILL.md', invocation: { modelInvocable: true, userInvocable: true } }]
  return {
    list: async () => summaries,
    get: async (name) => ({ ...summaries[0], name, content }),
  }
}

test('skill 卡默认待审且落在 10-Skills；业主显式豁免 skill 才免审', async () => {
  const root = makeRoot()
  setAuditConfig(root, { auditMode: 'all', auditExemptAgents: [], auditExemptKinds: [] })
  const r = await writeCard(root, { kind: 'skill', title: 'alpha', body: '技能正文：这是一段足够长的技能说明。', source: 'skill:alpha', submittedBy: 'skill-sync' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.status, 'pending', '技能卡默认必须待审')
  assert.equal(r.store, 'quarantine')
  assert.match(r.path, /^10-Skills\//, '技能卡目录应为 10-Skills: ' + r.path)
  setAuditConfig(root, { auditMode: 'all', auditExemptAgents: [], auditExemptKinds: ['skill'] })
  const r2 = await writeCard(root, { kind: 'skill', title: 'beta', body: '技能正文：另一段足够长的技能说明。', source: 'skill:beta', submittedBy: 'skill-sync' })
  assert.equal(r2.status, 'approved')
  assert.equal(r2.store, 'cards')
})

test('agent 自动沉淀不能产出 skill：模型输出 kind=skill 会被收敛成 knowledge', () => {
  assert.ok(!AGENT_CARD_KINDS.includes('skill'), 'AGENT_CARD_KINDS 不能包含 skill')
  assert.equal(agentCardKind('skill'), 'knowledge')
  const card = parseCaptureJson(JSON.stringify({
    save: true,
    title: '技能沉淀测试',
    kind: 'skill',
    tags: ['x'],
    body: '这是一段足够长的正文，用来验证 agent 不能把内容写成技能卡。',
  }))
  assert.ok(card, '解析应成功')
  assert.equal(card.kind, 'knowledge', 'skill 必须被改写为 knowledge')
})

test('从技能注册表生成待审技能卡；再次同步幂等不重复', async () => {
  const root = makeRoot()
  const first = await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  assert.equal(first.ok, true)
  assert.equal(first.source, 'registry')
  assert.equal(first.total, 1)
  assert.equal(first.created, 1)

  let cards = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].title, 'alpha')
  assert.equal(cards[0].status, 'pending')
  assert.match(cards[0].path, /^10-Skills\/alpha\.md$/)

  const second = await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  assert.equal(second.created, 0)
  assert.equal(second.unchanged, 1)
  cards = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(cards.length, 1, '重复同步不能新增待审卡')
})

test('技能正文变化：待审卡原地刷新，不新增第二张', async () => {
  const root = makeRoot()
  await syncSkillCards(root, { skills: fakeRegistry('第一版技能正文。'), includeFilesystem: false })
  const second = await syncSkillCards(root, { skills: fakeRegistry('第二版技能正文，内容已经更新。'), includeFilesystem: false })
  assert.equal(second.updated, 1, JSON.stringify(second))
  assert.equal(second.created, 0)
  const cards = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(cards.length, 1)
  const text = JSON.stringify(cards[0])
  assert.match(text, /第二版技能正文/)
})

test('已批准技能内容变化：生成待审修改，旧卡继续可用，批准后覆盖原卡', async () => {
  const root = makeRoot()
  await syncSkillCards(root, { skills: fakeRegistry('第一版技能正文。', '1.0.0'), includeFilesystem: false })
  const [base] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, base.path, 'approved')

  const second = await syncSkillCards(root, { skills: fakeRegistry('第二版技能正文，内容已经更新。', '1.1.0'), includeFilesystem: false })
  assert.equal(second.pendingUpdates, 1, JSON.stringify(second))
  assert.equal(second.updates.length, 1)
  assert.equal(second.updates[0].fromVersion, '1.0.0')
  assert.equal(second.updates[0].toVersion, '1.1.0')
  const pending = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(pending.length, 1)
  assert.match(pending[0].path, /^99-Revisions\//, '更新必须是 revision，批准后覆盖原卡')
  const pendingText = await readCard(root, pending[0].path, { allowUnapproved: true })
  assert.match(pendingText.text, /第二版技能正文/)
  const approved = await listCards(root, { status: ['approved'], kind: 'skill' })
  assert.equal(approved.length, 1, '旧卡必须继续可用')
  assert.equal(approved[0].path, base.path)

  // 审核通过后覆盖原卡：仍然只有一张技能卡，版本与正文都是新的。
  await setCardStatus(root, pending[0].path, 'approved')
  const after = await listCards(root, { status: ['approved'], kind: 'skill' })
  assert.equal(after.length, 1, '批准更新后不能留下重复技能卡')
  assert.equal(after[0].path, base.path)
  const afterText = await readCard(root, base.path)
  assert.match(afterText.text, /版本：1\.1\.0/)
  assert.match(afterText.text, /第二版技能正文/)

  const third = await syncSkillCards(root, { skills: fakeRegistry('第二版技能正文，内容已经更新。', '1.1.0'), includeFilesystem: false })
  assert.equal(third.unchanged, 1, JSON.stringify(third))
  assert.equal(third.updates.length, 0, '相同版本/内容不得反复生成待审更新')
})

test('已驳回的技能不会被同步复活', async () => {
  const root = makeRoot()
  await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  const [base] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, base.path, 'rejected')
  const second = await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  assert.equal(second.created, 0)
  assert.equal(second.skipped, 1, JSON.stringify(second))
  const pending = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(pending.length, 0)
})

test('注册表与磁盘技能合并：不会因为全局层只有少数技能就漏掉用户/项目技能', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-merge-home-'))
  const skillDir = path.join(home, '.agents', 'skills', 'disk-only')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: disk-only\ndescription: Disk only skill\n---\n\n# Disk only\n\nBody.\n', 'utf8')
  const root = makeRoot()
  const noHome = path.join(home, 'no-such-home')
  const env = {
    ...process.env,
    DSH_HOME: path.join(home, '.dsh'),
    DSH_AGENTS_HOME: path.join(home, '.agents'),
    CLAUDE_CONFIG_DIR: path.join(noHome, '.claude'),
    CODEX_HOME: path.join(noHome, '.codex'),
    CURSOR_HOME: path.join(noHome, '.cursor'),
    GEMINI_HOME: path.join(noHome, '.gemini'),
    XDG_CONFIG_HOME: path.join(noHome, '.config'),
    MEMORY_SKILL_DIRS: '',
    DSH_BUNDLED_SKILL_DIR: '',
  }
  const out = await syncSkillCards(root, { skills: fakeRegistry(), env, cwd: home, packageRoot: '' })
  assert.equal(out.source, 'registry+filesystem')
  assert.equal(out.total, 2, JSON.stringify(out))
  const cards = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.deepEqual(cards.map((c) => c.title).sort(), ['alpha', 'disk-only'])
})

test('没有宿主技能服务时走文件系统兜底（DSH_HOME/skills）', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-home-'))
  const skillDir = path.join(home, 'skills', 'beta')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: beta\ndescription: Beta skill from disk\n---\n\n# Beta\n\nDisk skill body.\n', 'utf8')
  const root = makeRoot()
  // 隔离所有 agent 家目录：否则会扫到开发机真实的 ~/.agents / ~/.claude / ~/.codex 技能。
  const noHome = path.join(home, 'no-such-home')
  const env = {
    ...process.env,
    DSH_HOME: home,
    DSH_AGENTS_HOME: path.join(noHome, '.agents'),
    CLAUDE_CONFIG_DIR: path.join(noHome, '.claude'),
    CODEX_HOME: path.join(noHome, '.codex'),
    CURSOR_HOME: path.join(noHome, '.cursor'),
    GEMINI_HOME: path.join(noHome, '.gemini'),
    XDG_CONFIG_HOME: path.join(noHome, '.config'),
    MEMORY_SKILL_DIRS: '',
    DSH_BUNDLED_SKILL_DIR: '',
  }
  const out = await syncSkillCards(root, { env, cwd: home, packageRoot: '' })
  assert.equal(out.source, 'filesystem')
  assert.equal(out.created, 1, JSON.stringify(out))
  const cards = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].title, 'beta')
})

test('文件扫描覆盖 Codex / Claude / Cursor / DSH / .agents 的项目级与用户级目录', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-roots-home-'))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-roots-proj-'))
  fs.mkdirSync(path.join(project, '.git'), { recursive: true })
  const skill = (root, name) => {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + name + ' desc\n---\n\n# ' + name + '\n\nbody\n', 'utf8')
  }
  skill(path.join(home, '.dsh', 'skills'), 'from-dsh')
  skill(path.join(home, '.agents', 'skills'), 'from-agents')
  skill(path.join(home, '.cursor', 'skills'), 'from-cursor')
  skill(path.join(home, '.claude', 'skills'), 'from-claude')
  skill(path.join(home, '.codex', 'skills'), 'from-codex')
  skill(path.join(home, '.codex', 'skills', '.system'), 'internal-system')
  skill(path.join(project, '.dsh', 'skills'), 'proj-dsh')
  skill(path.join(project, '.agents', 'skills'), 'proj-agents')
  skill(path.join(project, '.cursor', 'skills'), 'proj-cursor')
  skill(path.join(project, '.claude', 'skills'), 'proj-claude')
  skill(path.join(project, '.codex', 'skills'), 'proj-codex')
  // 子目录里运行也要能向上找到项目根
  const sub = path.join(project, 'packages', 'app')
  fs.mkdirSync(sub, { recursive: true })
  const env = {
    ...process.env,
    DSH_HOME: path.join(home, '.dsh'),
    DSH_AGENTS_HOME: path.join(home, '.agents'),
    CURSOR_HOME: path.join(home, '.cursor'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'),
    GEMINI_HOME: path.join(home, '.gemini'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    MEMORY_SKILL_DIRS: '',
    DSH_BUNDLED_SKILL_DIR: '',
  }
  const found = collectSkillFiles({ env, cwd: sub, packageRoot: '' })
  const names = new Set(found.map((s) => s.name))
  for (const n of ['from-dsh', 'from-agents', 'from-cursor', 'from-claude', 'from-codex', 'proj-dsh', 'proj-agents', 'proj-cursor', 'proj-claude', 'proj-codex']) {
    assert.ok(names.has(n), '缺少技能 ' + n + '，实际：' + [...names].join(','))
  }
  assert.ok(!names.has('internal-system'), '内部 .system 技能不应被当作用户技能')
})

test('SKILL.md frontmatter 解析：多行 description 与 whenToUse', () => {
  const p = parseSkillFile('---\nname: gamma\ndescription: >\n  line one\n  line two\nversion: 2.1.0\nwhenToUse: whenever\n---\n\nbody', 'fallback')
  assert.equal(p.name, 'gamma')
  assert.match(p.description, /line one line two/)
  assert.equal(p.whenToUse, 'whenever')
  assert.equal(p.version, '2.1.0')
  const built = buildSkillCardBody({ name: 'gamma', description: p.description, version: p.version, content: p.content })
  assert.match(built.body, /## 技能说明/)
  assert.match(built.body, /版本：2\.1\.0/)
  assert.match(built.body, /whenever|line one/)
})

test('同名技能多版本同时安装：选择 semver 最高的一份', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-versions-'))
  const rootA = path.join(home, 'custom-a')
  const rootB = path.join(home, 'custom-b')
  const write = (root, version, body) => {
    const dir = path.join(root, 'dup')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: dup\ndescription: Duplicate skill\nversion: ' + version + '\n---\n\n' + body + '\n', 'utf8')
  }
  write(rootA, '1.9.0', 'old body')
  write(rootB, '2.0.0', 'new body')
  const noHome = path.join(home, 'no-such-home')
  const env = {
    ...process.env,
    DSH_HOME: path.join(home, '.dsh'),
    DSH_AGENTS_HOME: path.join(noHome, '.agents'),
    CLAUDE_CONFIG_DIR: path.join(noHome, '.claude'),
    CODEX_HOME: path.join(noHome, '.codex'),
    CURSOR_HOME: path.join(noHome, '.cursor'),
    GEMINI_HOME: path.join(noHome, '.gemini'),
    XDG_CONFIG_HOME: path.join(noHome, '.config'),
    MEMORY_SKILL_DIRS: rootA + path.delimiter + rootB,
    DSH_BUNDLED_SKILL_DIR: '',
  }
  const found = collectSkillFiles({ env, cwd: home, packageRoot: '' })
  const dup = found.filter((s) => s.name === 'dup')
  assert.equal(dup.length, 1, '同名多版本应只保留一份')
  assert.equal(dup[0].version, '2.0.0', '应保留最高版本')
  assert.match(dup[0].content, /new body/)
})

test('技能卡英文模板：固定英文元数据，正文原样保留', () => {
  const built = buildSkillCardBody({ name: 'gamma', description: 'Gamma skill', version: '1.2.3', source: 'plugin', content: 'Use gamma.' }, { language: 'en' })
  assert.match(built.body, /## Skill info/)
  assert.match(built.body, /## Skill content/)
  assert.match(built.body, /- Version: 1\.2\.3/)
  assert.match(built.body, /Use gamma\./)
  assert.doesNotMatch(built.body, /技能信息|技能说明|版本：/)
})

test('UI：技能类型在筛选 / 新建卡 / 统计 / 图谱里都有入口', () => {
  const src = fs.readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
  assert.match(src, /const KIND_IDS = \[[^\]]*'skill'[^\]]*\]/, '类型筛选必须包含 skill')
  assert.match(src, /const FORM_KINDS = KIND_IDS\.filter/, '新建卡/统计应复用一个类型列表')
  assert.match(src, /skill: 'kindSkill'/, 'KIND_LABELS 必须包含 skill')
  assert.match(src, /skill: '#8B5CF6'/, 'KIND_COLORS 必须包含 skill')
  assert.match(src, /skill: '🧩'/, 'KIND_EMOJI 必须包含 skill')
  assert.match(src, /const kinds = FORM_KINDS/, '统计页类型分布必须包含 skill')
  assert.match(src, /\{FORM_KINDS\.map\(/, '新建卡类型下拉必须包含 skill')
  assert.match(src, /kindSkill: '技能'/, '中文词条必须包含「技能」')
  assert.match(src, /kindSkill: 'Skills'/, '英文词条必须包含 Skills')
})

test('UI：知识星图识别技能类型（颜色 / 形状 / 筛选 / 图例）', () => {
  const src = fs.readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
  const kg = src.slice(src.indexOf('const KG = {'), src.indexOf('function warnGraphDrawError'))
  // 只约束「skill 有自己的图配色」，不锁死具体色值 —— 0.26 起星图配色按 v5 皮肤重挑，
  // 把 #8B5CF6 写死会让纯视觉调整变成测试回归（颜色不是行为契约）。
  assert.match(kg, /skill:'#[0-9A-Fa-f]{6}'/, '星图配色必须包含 skill')
  assert.match(kg, /skill:'hexagon'/, '星图节点形状必须包含 skill')
  assert.match(src, /Object\.keys\(KIND_COLORS\)\.map/, '星图类型筛选必须来自统一颜色表（含 skill）')
  assert.match(src, /Object\.keys\(KG\.colors\)\.filter/, '星图图例必须来自统一配色表（含 skill）')
})

test('API：POST /skills/sync 调用注入的同步器并返回统计；GET 拒绝', async () => {
  const root = makeRoot()
  let called = 0
  const api = createApi({
    vaultDir: () => root,
    getSettings: () => ({}),
    syncSkills: async (opts) => {
      called++
      return { ok: true, source: 'registry', total: 2, created: 1, updated: 0, pendingUpdates: 1, unchanged: 0, skipped: 0, removed: 0, errors: [], force: !!opts.force }
    },
  })
  const call = async (method) => {
    const out = { status: 0, body: '' }
    const res = {
      req: { headers: {} },
      writeHead(s) { out.status = s },
      end(b) { out.body = String(b || '') },
      setHeader() {}, on() {}, once() {}, emit() {},
    }
    await api({ url: API_PREFIX + '/skills/sync?force=1', method, headers: {} }, res)
    return out
  }
  const post = await call('POST')
  assert.equal(post.status, 200, post.body)
  const body = JSON.parse(post.body)
  assert.equal(body.ok, true)
  assert.equal(body.created, 1)
  assert.equal(body.force, true, 'force 查询参数要透传')
  assert.equal(called, 1)
  const get = await call('GET')
  assert.equal(get.status, 405, '同步是写操作，GET 必须拒绝')
})

test('memory_recall 命中技能卡时标注技能，并提示用 skill 工具加载', async () => {
  const root = makeRoot()
  await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  const [card] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, card.path, 'approved')
  // 隔离 DSH_HOME：callTool 的数据源由 resolveDataSource() 决定 —— 本机面板一旦切到云端模式，
  // 它会去读云端，这里「召回本机临时库」的断言就依赖用户当前环境（实测：云端模式下必红）。
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = makeRoot()
  let out
  try {
    out = await callTool('memory_recall', { query: 'alpha' }, root)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
  const text = out.content[0].text
  assert.match(text, /技能卡/, '召回结果要标注这是技能卡')
  assert.match(text, /skill 工具加载同名技能/, '要告诉 Agent 用 skill 工具加载，而不是直接执行卡内正文')
})

test('宿主 systemPrompt 写入技能卡与 skill 工具的联动提示', () => {
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(src, /技能卡（kind=skill）记录本机实际可用的技能/, 'systemPrompt 要说明技能卡是什么')
  assert.match(src, /用 skill 工具加载同名技能/, 'systemPrompt 要给出加载方式')
})

test('技能卡可在批准后重新归类（setCardKind 支持 skill）', async () => {
  const root = makeRoot()
  await syncSkillCards(root, { skills: fakeRegistry(), includeFilesystem: false })
  const [base] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, base.path, 'approved')
  await setCardKind(root, base.path, 'knowledge')
  const [card] = await listCards(root, { status: ['approved'], kind: 'knowledge' })
  assert.equal(card.path, base.path)
})

// issue #66：dsh-skills-manager 把 SKILL.md 在 opencode / dsh / cc-switch 之间搬来搬去，
// 旧同步把「技能文件路径」当成内容，每搬一次就生成一批「技能版本/内容有更新」的待审副本。
test('同内容只换目录（技能管理器搬迁）：不生成待审更新，只原地跟随路径', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-move-'))
  const root = path.join(home, 'vault')
  const roots = [path.join(home, 'opencode', 'skills'), path.join(home, 'cc-switch', 'skills')]
  const noHome = path.join(home, 'none')
  const env = {
    ...process.env,
    DSH_HOME: noHome,
    DSH_AGENTS_HOME: path.join(noHome, 'agents'),
    CLAUDE_CONFIG_DIR: path.join(noHome, 'claude'),
    CODEX_HOME: path.join(noHome, 'codex'),
    CURSOR_HOME: path.join(noHome, 'cursor'),
    GEMINI_HOME: path.join(noHome, 'gemini'),
    XDG_CONFIG_HOME: path.join(noHome, 'config'),
    MEMORY_SKILL_DIRS: roots.join(path.delimiter),
  }
  const skillMd = '---\nname: move-me\ndescription: Move me skill\nversion: 1.0.0\n---\n\n# move-me\n\nSame body.\n'
  const dirA = path.join(roots[0], 'move-me')
  fs.mkdirSync(dirA, { recursive: true })
  fs.writeFileSync(path.join(dirA, 'SKILL.md'), skillMd, 'utf8')

  const first = await syncSkillCards(root, { env, cwd: home })
  assert.equal(first.created, 1, JSON.stringify(first))
  const [base] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, base.path, 'approved')

  // 搬迁：内容一字未改，只有目录变了
  const dirB = path.join(roots[1], 'move-me')
  fs.mkdirSync(dirB, { recursive: true })
  fs.copyFileSync(path.join(dirA, 'SKILL.md'), path.join(dirB, 'SKILL.md'))
  fs.rmSync(dirA, { recursive: true, force: true })

  const moved = await syncSkillCards(root, { env, cwd: home })
  assert.equal(moved.pendingUpdates, 0, '换目录不能生成待审更新：' + JSON.stringify(moved))
  assert.equal(moved.updated, 0, JSON.stringify(moved))
  assert.equal(moved.updates.length, 0, JSON.stringify(moved.updates))
  assert.equal(moved.refreshed, 1, '路径变化应原地跟随：' + JSON.stringify(moved))
  const pending = await listCards(root, { status: ['pending'], kind: 'skill' })
  assert.equal(pending.length, 0, '审核队列里不能多出「修改」副本')
  const after = await readCard(root, base.path)
  assert.match(after.text, /cc-switch/, '卡里的技能文件路径应刷新到新位置')
  assert.doesNotMatch(after.text, /opencode/, '不应保留旧路径')
})

test('注册表与磁盘扫描的来源/提供方/路径不同，不算内容更新', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-skill-regfs-'))
  const root = path.join(home, 'vault')
  const work = path.join(home, 'work')
  fs.mkdirSync(work, { recursive: true })
  const skillDir = path.join(home, '.dsh', 'skills', 'alpha')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\nversion: 1.0.0\n---\n\nDo alpha.\n', 'utf8')
  const noHome = path.join(home, 'none')
  const env = {
    ...process.env,
    DSH_HOME: path.join(home, '.dsh'),
    DSH_AGENTS_HOME: path.join(noHome, 'agents'),
    CLAUDE_CONFIG_DIR: path.join(noHome, 'claude'),
    CODEX_HOME: path.join(noHome, 'codex'),
    CURSOR_HOME: path.join(noHome, 'cursor'),
    GEMINI_HOME: path.join(noHome, 'gemini'),
    XDG_CONFIG_HOME: path.join(noHome, 'config'),
    MEMORY_SKILL_DIRS: '',
  }
  const registry = {
    list: async () => [{ name: 'alpha', description: 'Alpha skill', version: '1.0.0', source: 'user-dsh', provider: 'filesystem', path: '/skills/alpha/SKILL.md', invocation: { modelInvocable: true, userInvocable: true } }],
    get: async (name) => ({ name, content: 'Do alpha.' }),
  }
  const first = await syncSkillCards(root, { env, cwd: work, skills: registry, includeFilesystem: false })
  assert.equal(first.created, 1, JSON.stringify(first))
  const [base] = await listCards(root, { status: ['pending'], kind: 'skill' })
  await setCardStatus(root, base.path, 'approved')

  // 独立 web 面板（没有注册表）走磁盘扫描：provider / path 与注册表不同，内容相同
  const second = await syncSkillCards(root, { env, cwd: work })
  assert.equal(second.pendingUpdates, 0, '不能因为扫描入口不同就生成待审修改：' + JSON.stringify(second))
  assert.equal(second.updates.length, 0, JSON.stringify(second.updates))
  assert.equal(second.refreshed, 1, JSON.stringify(second))
})

test('变更摘要：换路径不算变更，版本/正文变化能区分（skillCardChange）', () => {
  const meta = (file, ver = '1.0.0', content = 'Do alpha.') => [
    '# alpha', '', 'Alpha skill', '', '## 技能信息', '',
    '- 名称：alpha', '- 类型：其它', '- 来源：user-dsh', '- 版本：' + ver,
    '- 提供方：filesystem', '- 技能文件：' + file, '- 模型可调用：是', '- 用户可调用：是', '',
    '## 技能说明', '', content,
  ].join('\n')

  const same = skillCardChange(meta('C:/a/skills/alpha/SKILL.md'), meta('C:/b/skills/alpha/SKILL.md'))
  assert.equal(same.versionChanged, false)
  assert.equal(same.contentChanged, false)
  assert.equal(same.added, 0)
  assert.equal(same.removed, 0)

  const changed = skillCardChange(meta('C:/a/skills/alpha/SKILL.md'), meta('C:/b/skills/alpha/SKILL.md', '1.1.0', 'Do alpha better.'))
  assert.equal(changed.versionChanged, true)
  assert.equal(changed.contentChanged, true)
  assert.ok(changed.added >= 1, JSON.stringify(changed))
  assert.ok(changed.removed >= 1, JSON.stringify(changed))
  assert.ok(changed.sampleNew || changed.sampleOld, JSON.stringify(changed))
  assert.equal(skillBodyKey(meta('C:/a/x')).includes('技能文件'), false, '比较键里不应残留技能文件路径')
})
