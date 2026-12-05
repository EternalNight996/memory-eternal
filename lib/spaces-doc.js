// 空间清单 + 共识声明（v2 联邦）
//
// 业主口径：注册了库的宿主要写进「声明共识 md」，其他宿主交互时知道有这个空间、会去访问。
// 唯一真源 = 注册表 + 各库实际计数；SPACES.md 只是**自动生成的镜像**（给人/CLI 看），不手改。
import fs from 'node:fs'
import path from 'node:path'
import { getDb, dbFileIn } from './db.js'
import { listAgents, agentSpaceRoot, spacesRoot, PRIMARY_SPACE, PUBLIC_SPACE } from './agent-registry.js'

function countsOf(root) {
  try {
    const db = getDb(root)
    const cards = db.prepare("SELECT COUNT(*) n FROM cards WHERE status = 'approved'").get().n
    const pub = db.prepare("SELECT COUNT(*) n FROM cards WHERE status = 'approved' AND (CASE WHEN kind = 'project' THEN 'private' ELSE COALESCE(NULLIF(visibility,''),'public') END) = 'public'").get().n
    const priv = db.prepare("SELECT COUNT(*) n FROM cards WHERE status = 'approved' AND (CASE WHEN kind = 'project' THEN 'private' ELSE COALESCE(NULLIF(visibility,''),'public') END) = 'private'").get().n
    const pending = db.prepare("SELECT COUNT(*) n FROM quarantine WHERE status = 'pending'").get().n
    return { cards: Number(cards) || 0, public: Number(pub) || 0, private: Number(priv) || 0, pending: Number(pending) || 0 }
  } catch { return { cards: 0, public: 0, private: 0, pending: 0, missing: true } }
}

/**
 * 所有空间：主库（memory-eternal）+ 每个已登记且未撤销的宿主。
 * @returns {Array<{name,root,db,system,public,private,cards,pending,mtime,exists}>}
 */
export function listSpaces(publicRoot, env = process.env) {
  const out = []
  const add = (name, root, system) => {
    const db = path.join(root, dbFileIn(root))
    let exists = false
    try { exists = fs.existsSync(db) } catch { exists = false }
    let mtime = 0
    try { mtime = fs.statSync(db).mtimeMs } catch { /* 没有库 */ }
    out.push({ name, root, db, system: !!system, exists, mtime, label: system ? '主库' : '宿主', ...countsOf(root) })
  }
  add(PRIMARY_SPACE, publicRoot, true)
  for (const a of listAgents(publicRoot)) {
    if (a.revokedAt) continue
    const d = agentSpaceRoot(a.name, env)
    if (!d.root) continue
    if (!d.exists) { out.push({ name: a.name, root: d.root, db: '', system: false, exists: false, mtime: 0, label: '宿主', cards: 0, public: 0, private: 0, pending: 0 }); continue }
    add(a.name, d.root, false)
  }
  return out
}

/** 共识声明 markdown（同一份内容也写到 space/RESUME？不：写到 spacesRoot/SPACES.md）。 */
export function consensusMarkdown(spaces) {
  const rows = spaces.map((s) => '| ' + s.name + ' | `' + (s.db || '(未创建)') + '` | ' + s.label + ' | ' + s.public + ' | ' + s.private + ' | ' + s.pending + ' | ' + (s.exists ? '是' : '否') + ' |').join('\n')
  return [
    '# 记忆空间共识（自动生成，勿手改）',
    '',
    '> 真源是 memory-eternal 的注册表；本文件只是镜像，供宿主/CLI 发现彼此。生成时间：' + new Date().toISOString(),
    '',
    '## 已注册空间',
    '',
    '| 空间 | 库文件 | 角色 | 公共卡 | 私有卡 | 待审 | 库存在 |',
    '|---|---|---|---|---|---|---|',
    rows,
    '',
    '## 存储标准（宿主必须遵守）',
    '',
    '1. **只能写自己的空间**：`space` 缺省 = 自己；不能写别人的库。',
    '2. **可见性**：`kind=project` 永远 `private`；其它 kind 缺省 `public`，可用 `visibility` 显式覆盖为 private。',
    '3. **公共卡要人工批准**：`status=approved` 且 `visibility=public` 才会出现在「公共（全部）」视图。',
    '4. **跨空间读取只走 API**，不要直接打开别人的 `.db`（SQLite 单写者 + 身份校验都在服务端）。',
    '5. 卡片 frontmatter 必填：`title` / `kind` / `tags` / `created`；建议带 `submittedBy`。',
    '',
    '## 怎么访问',
    '',
    '```http',
    'GET /api/spaces                   # 空间清单（本文件的 JSON 版）',
    'GET /api/spaces/consensus         # 本文件内容',
    'GET /api/cards?space=public       # 所有空间的公共卡（不含 private）',
    'GET /api/cards?space=<空间名>      # 只看某个空间（含其 private）',
    '```',
    '',
  ].join('\n')
}

export function consensusPath(env = process.env) {
  return path.join(spacesRoot(env), 'SPACES.md')
}

/** 生成并落盘 SPACES.md（失败不阻断 API：文件只是镜像）。 */
export function writeConsensus(publicRoot, env = process.env) {
  const spaces = listSpaces(publicRoot, env)
  const md = consensusMarkdown(spaces)
  const file = consensusPath(env)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, md, 'utf8')
  } catch { /* 镜像写失败不影响主流程 */ }
  return { ok: true, file, spaces, markdown: md }
}
