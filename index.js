// 记忆核心（host 侧）：自动沉淀 + 自动召回 + 知识库 JSON API。
//
// 职责：
// 1. 注册 `memory-eternal` 设置命名空间（enabled / autoCapture / autoRecall /
//    vaultDir / dedupThreshold / captureMinChars / captureCooldownMs）。
// 2. 监听 `agent/turn-stopping`：每轮对话结束自动把「值得长期复用的内容」
//    压缩成知识卡写入本地 Markdown Vault（去重守卫：相似卡拒绝新建、改为
//    追加更新记录）。零人工干预。
// 3. 注入 systemPrompt 分段：告知 Agent 它有一块记忆核心、可随时
//    memory_recall 召回历史上下文；并注册 `memory_recall` 工具。
// 4. 注册 `/api/*` JSON 路由：供客户端设置页渲染统计 / 卡片 /
//    知识图谱 / 检索。
//
// 存储全部落在本地 Markdown Vault（默认 $DSH_HOME/memory-vault），不依赖
// 外部数据库；卡是普通 .md 文件，可手动编辑、可 git 管理。

import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
const __filename = fileURLToPath(import.meta.url)
const PACKAGE_ROOT = path.resolve(path.dirname(__filename))
// 插件版本号（供「记忆配置」页面展示）
const versionRef = (() => { try { const p = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')); return p.version } catch { return '' } })()
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { workingPrompt, readWorking, writeWorking, clearWorking, archiveStaleWorking } from './lib/working-memory.js'
import { ensureVault, search, readCard as readVaultCard, parseCard } from './lib/vault.js'
import { migrateFromMarkdown, setAuditConfig, backupDb, lastBackupAt } from './lib/db.js'
import { evaluateStall, MAX_STAMPS } from './lib/stall.js'
import { resolveVaultDir, currentWorkspace } from './lib/vault-resolve.js'
import { readActiveVault, writeActiveVault } from './lib/vault-pref.js'
import { shouldPushToCloud, pushCardToCloud, enqueueFailedPush, flushQueue, readCloudConn } from './lib/cloud-push.js'
// 进程级兜底：漏 await 的 Promise 拒绝只记录、不杀宿主（issue #72 ③ 的真实事故）
import { installRejectionGuard } from './lib/process-guard.js'
installRejectionGuard('memory-eternal')
// 自动沉淀写哪里：云端模式下默认**只写云端**（不再往本地库插，见 lib/capture-target.js）
import { resolveCaptureTarget, CLOUD_WRITE_MODES } from './lib/capture-target.js'
import { ensureHostSpace, listAgents, agentSpaceRoot } from './lib/agent-registry.js'
import { createHub } from './lib/sse.js'
import { summarizeTurn, summarizeTurnDetailed, routeCandidates, sessionRouteFrom, extractLastTurn, sliceNewEvents, sessionEvents, sessionEventApi, createCaptureHealth, resolveRoute, captureCard, captureUpdate, pickNeighbors, hasUsableContent, deriveTitle, looksTruncated, maxTokenLadder, guessRawKind, preferenceLines, DEFAULT_CAPTURE_MAX_TOKENS, MAX_CAPTURE_MAX_TOKENS } from './lib/capture.js'
import { markCloudSynced, resolveCardPath } from './lib/vault.js'
import { logActivity, localIPv4 } from './lib/db.js'
import { createApi, json, encodeBody, crossOriginError, emptyNumericFields } from './lib/api.js'
import { appendCaptureLog, readCaptureLog, rotateCaptureLog } from './lib/capture-log.js'
import { recordLedger } from './lib/ledger.js'
import { missingWebAssets, missingAssetsReason } from './lib/web-assets.js'
import { writeHostMarker, clearHostMarker } from './lib/host-heartbeat.js'
import { nodeBinary, childEnv } from './lib/node-bin.js'

export const name = 'memory-eternal'
export const inject = ['systemPrompt', 'settings']

// 所有字段都要能被「记忆配置」页写回：dsh ≥0.1.7 的设置服务只把 schema.meta.volatile
// 为真的字段投影成可编辑表单，保存走 settings.update(条目 id, patch) —— 非 volatile
// 字段会被拒写。volatile 变更不重挂插件，而是把新值提交进 apply 收到的活引用（见 bindSettings）。
//
// 为什么不直接链式写 .volatile()：schemastery ≥3.18.4 才有这个方法，而插件在宿主里解析到的
// 是 profile 层的 schemastery（本机实测仍是 3.18.1）。链式调用会在 import 期抛
// "TypeError: ...volatile is not a function"，把整个插件打挂；这里统一在构造后打标记，
// 新旧版本行为一致（.volatile() 本身就等价于 .extra('volatile', true)，只写 meta）。
export const Config = z.object({
  // 注意：patch 里**不要写 config.enabled** —— DSH 会在插件条目上再维护一个 enabled 开关，
  // 两者同名时会把对象塞进这里，导致 `$.enabled expected boolean but got [object Object]`、插件被整体拒绝。
  // 这里保留字段（默认 true），由用户在设置页/DSH 开关控制。
  enabled: z.boolean().default(true),
  autoCapture: z.boolean().default(true),
  autoRecall: z.boolean().default(true),
  // 核心记忆：人工批准的核心卡，每次会话强制注入 systemPrompt（不依赖 autoRecall / 工具调用）
  coreMemoryEnabled: z.boolean().default(true),
  coreMemoryLimit: z.number().min(1).max(20).default(6),
  coreMemoryMaxChars: z.number().min(200).max(10000).default(2000),
  // 会话工作区（草稿本）：按会话隔离的 Markdown 文件，不写 SQLite、不进 FTS、不参与召回。
  // 默认开：只有写入过才有内容，空文档不注入、不占位。
  workingMemoryEnabled: z.boolean().default(true),
  // 关注摘要推送：开启后按间隔抓取「新闻关注」，有新内容时注入 systemPrompt，
  // 让 Agent 在下一轮主动告诉用户。**默认关闭** —— 这是会打扰人的功能，必须用户显式开启。
  newsDigestEnabled: z.boolean().default(false),
  newsDigestIntervalMinutes: z.number().min(30).max(10080).default(720),
  newsDigestMaxItems: z.number().min(1).max(10).default(5),
  // 技能卡（kind=skill）：从「本机实际安装/可用的技能」生成卡，强制待审。
  // 不由 agent 对话沉淀（见 lib/capture.js AGENT_CARD_KINDS 不含 skill）；
  // 默认开：宿主启动 / 技能安装变化时后台同步，新技能自动进审核中心。
  skillCardsAutoSync: z.boolean().default(true),
  // 技能卡生成语言：auto/zh 用中文模板，en 强制英文模板（技能正文原样保留）
  skillCardLanguage: z.union([z.const('auto'), z.const('zh'), z.const('en')]).default('auto'),
  // 自动沉淀输出语言：auto=跟随对话；zh/en=强制中文/英文，避免同一内容中英双版
  captureLanguage: z.union([z.const('auto'), z.const('zh'), z.const('en')]).default('auto'),
  // 记忆界面整体布局大小：compact / normal / large（只影响 UI，不影响召回）
  uiScale: z.union([z.const('compact'), z.const('normal'), z.const('large')]).default('normal'),
  // 主题皮肤：一键切换整个记忆界面（含设置页）。新增皮肤时在这里登记 id，并在 src/client 的 CSS 里加 [data-skin="id"] 块。
  theme: z.union([z.const('default'), z.const('pop'), z.const('light'), z.const('resident'), z.const('spider')]).default('default'),
  // 自动沉淀的写入目标（仅云端模式生效）：cloud = 只写云端（默认，本地库不再增长）；both = 本地也留一份（老行为）
  cloudWriteMode: z.union(CLOUD_WRITE_MODES.map((m) => z.const(m))).default('cloud'),
  // 作为 DSH 插件时默认把 MCP 挂到 DSH 自己（其它宿主仍需手动）。
  // 关掉：mcpAutoMount=false 或环境变量 MEMORY_MCP_AUTOMOUNT=0。
  mcpAutoMount: z.boolean().default(true),
  // 库文件名（动态改过就会写在这里；空 = 用 memory-eternal.db 或 vault 内的 .dbname 记录）
  dbFile: z.string().default(''),
  vaultDir: z.string().default(''),
  dedupThreshold: z.number().min(0).max(1).default(0.62),
  captureMinChars: z.number().default(120),
  captureCooldownMs: z.number().default(60 * 1000),
  maxCardsPerDay: z.number().default(1000),
  // 成本控制（v0.6.2）：让用户精控 LLM token / 蒸馏调用 / 召回注入量
  // 蒸馏：true=LLM 压缩成知识卡；false=只存原文卡，零 LLM 消耗（最大省钱）
  distillEnabled: z.boolean().default(true),
  // 语义去重：true=把已有卡索引喂 LLM 决定「新建 vs 追加」；false=纯词法去重（省一次蒸馏前的 LLM 调用）
  dedupByLLM: z.boolean().default(true),
  // 蒸馏用的 provider / model（留空 = 按注册顺序自动挑，见 routeCandidates）
  // 多 provider 环境下务必显式指定，否则可能撞上没配 key 的官方 provider（issue #3）
  captureProvider: z.string().default(''),
  captureModel: z.string().default(''),
  // issue #42 需求 2：「跟随当前会话」——宿主蒸馏优先用**这一轮会话**的 provider/model；
  // 后台 / 无会话任务（CLI、watchdog、hooks）拿不到会话上下文，回退到上面的显式配置。
  captureFollowSession: z.boolean().default(true),
  // issue #42 需求 3：「仅试首选」——只尝试第一个候选、失败即停，不轮换兜底
  //（避免「先打官方 → 白烧一次调用 → 再轮换」）。
  captureFirstOnly: z.boolean().default(false),
  // 蒸馏单次输出上限（token），越高越准越贵
  // 默认值 900 → 2000（issue #18）：prompt 要求 300-800 字正文，900 会让超长会话常态化撞上限，
  // 输出被截断后旧代码还会把它误报成「解析失败」，最终落一张 raw 噪声卡。
  captureMaxTokens: z.number().min(100).max(4000).default(DEFAULT_CAPTURE_MAX_TOKENS),
  // issue #48：蒸馏单次超时（毫秒）。本地 30B 模型冷启动要 40–60s，45s 必超时；
  // 默认仍 45s（云端模型够用），本地推理用户可调到 120000+。超时后宿主会自动加时重试一次。
  captureTimeoutMs: z.number().min(5000).max(600000).default(60000),
  // 召回相关性阈值（minScore），越高召回越少越精越省
  recallMinScore: z.number().min(0).max(50).default(2),
  // 注入体积可配置（召回）
  recallLimit: z.number().min(1).max(20).default(5),
  recallSummaryLen: z.number().min(40).max(400).default(130),
  recallIncludeBody: z.boolean().default(false),
  // 凭证取用提示（默认空 = 不注入）：写进来的一整句会被追加到每个会话的 systemPrompt 段，
  // 用来让 agent「需要 API key / token 时先想到去查记忆里的目录卡」。
  // 为什么做成配置而不是写死：默认值必须对**所有**用户安全 —— 插件本身不假定任何本机
  // 密钥布局（也不该在公开包里硬编码某台机器的路径）；有需要的用户填一句自己的约定即可。
  // 参考句式：需要 API key/token 时先查记忆目录卡（memory_recall「密钥 目录」），
  //          再按卡片给的本机命令取用；禁止直接读凭据文件、禁止把值打印或写进卡片/代码。
  secretHint: z.string().default(''),
  // 多 Vault / 多 Profile：命名分库，当前激活一个
  vaultProfiles: z.array(z.object({ name: z.string(), path: z.string() })).default([]),
  activeVault: z.string().default(''),
  // 语义召回（可选 embedding provider，默认空=零依赖 bigram + LLM 判定兜底）
  recallEmbedding: z.string().default(''),
  // 会话级 token 预算（字符），供 harness 触发压缩/轮换；记忆侧提供估算与阈值
  sessionBudgetChars: z.number().default(80000),
  // 多宿主：激活时自动把 MCP 挂载到本机已装的 Claude Code/Codex/Cursor（幂等，
  // MEMORY_ETERNAL_SKIP_AUTO=1 可完全禁用）。**默认 false**——不碰外部配置，需要时显式开启。
  autoMcpSetup: z.boolean().default(false),
  autoWeb: z.boolean().default(true),
  // web server 保活模式：
  //   init    = DSH 激活时拉起一次（默认；最低开销，DSH 死后 web 仍活但无人看守）
  //   interval= DSH 进程内 setInterval 周期探活+自动拉起（额外 0 内存；DSH 死则停保活）
  //   manual  = 完全不自动拉起；只在 `dsh-memory open` 时 ensure-alive（最保守）
  autoWebMode: z.union([z.const('init'), z.const('interval'), z.const('manual')]).default('init'),
  webPort: z.number().min(1).max(65535).default(7999),
  webCheckIntervalMs: z.number().min(1000).max(600000).default(5000),
  webMaxRestart: z.number().min(1).max(1000).default(10),
  // 是否 spawn 独立 watchdog 进程（与 DSH 解耦，7×24 保活；额外 ~47 MB 常驻）
  // **v0.6.0 起默认 true**——DSH 进程内 setInterval 在 DSH 退出后失效；
  // 常驻 web 场景需要独立 watchdog；代价是 ~47 MB 额外常驻内存。
  watchdogAutoSpawn: z.boolean().default(true),
  // 版本漂移自愈（默认开）：常驻 web（7999）比 DSH 活得久 —— 升级 npm 包只换磁盘文件，
  // 端口上那个进程仍跑着启动时加载的旧代码，而「同端口已有活着的 watchdog 就让位」的策略
  // 让重启 DSH 永远换不掉它（issue #19/#23）。开启后，激活时若发现**端口上真正服务的版本
  // ≠ 本机磁盘版本**，就用新代码重启常驻实例（delegate → restart），而不是继续委派给旧实例。
  // 关掉只是不自动做，面板上的「重启常驻实例」按钮与 dsh-memory restart 始终可用。
  autoRestartOnDrift: z.boolean().default(true),
  // 回收站保留天数：软删卡超过此天数自动永久删除（默认 30）
  recycleRetentionDays: z.number().min(1).max(3650).default(30),
  // ── 容灾：自动备份 / 保留期 / 库损坏时自动还原（全部默认开启，缺省即可用） ──
  // backupEnabled：总开关。关掉 = 定时器不备份（手动点「立即备份」仍然可用）。
  backupEnabled: z.boolean().default(true),
  // backupIntervalHours：定期备份周期（小时，最小 1）。判定依据是「上次成功备份时间」，
  // 持久化在 <vault>/backups/.last-backup.json —— 进程重启不会把周期清零。
  backupIntervalHours: z.number().min(1).max(8760).default(24),
  // backupKeepDays：备份保留天数（按备份文件名里的日期算；同日去重后一天最多一份）
  backupKeepDays: z.number().min(1).max(3650).default(30),
  // backupAutoRestore：探测到库**结构性损坏**时，用最新一份可用备份自动重建
  backupAutoRestore: z.boolean().default(true),
  // 自动审核配置
  //   auditMode: 'all'=全部要审(默认) | 'none'=全部免审直接入库
  //   auditExemptAgents: 免审的智能体名列表（如 codex / claude-code / 本地 DSH）
  //   auditExemptKinds: 免审的知识类型列表（如 tool / mistake）
  // 命中任一免审条件 → 新卡直接 approved 入库，否则进 pending 待审
  auditMode: z.union([z.const('all'), z.const('none')]).default('all'),
  auditExemptAgents: z.array(z.string()).default([]),
  auditExemptKinds: z.array(z.string()).default([]),
})

/**
 * 把对象 schema 的每个字段标成 volatile（等价于逐字段 .volatile()，但不依赖该方法存在）。
 * 注意 schemastery 的 Schema 是**可调用对象**（typeof === 'function'），别用 typeof 过滤。
 */
function markAllVolatile(schema) {
  for (const field of Object.values(schema?.dict ?? {})) {
    if (field === null || field === undefined) continue
    field.meta = { ...(field.meta ?? {}), volatile: true }
  }
  return schema
}

// 不标 volatile：在 DSH 0.2.x 下，带 volatile 的字段会被解析成「活引用」，
// 若宿主/插件再对它做一次 schema 解析，会报 `$.enabled expected boolean but got [object Object]`，
// 整个插件被拒绝激活（实测踩过）。所以这里保持普通 schema、保证插件能装能跑。
//
// 代价：DSH 的 settings.update 只接受 volatile 字段（dsh-settings 会抛 "has no volatile fields"），
// 于是「设置页保存」会失败。修复放在 bindSettings.update 里做兜底：
//   宿主拒绝 → 把 patch 写进 ~/.dsh/memory-eternal-config-overrides.json（原子写）+ 本地 overlay，
//   进程内立即可见；下次启动 bindSettings 读回该文件叠加（不依赖宿主写 YAML）。
// 宿主哪天能写非 volatile 字段时，这条兜底会自动退出（写成功后清掉对应 override）。
// markAllVolatile(Config)  ← 不启用（原因见上）；保留这行也作为 config-coverage 测试的切片终点。

/**
 * 「现在该不该跑一次自动备份」的纯判定。
 *
 * 为什么单独抽出来并导出：定时器本体跑在 DSH 宿主进程里（`apply()` 内部），单测起不来；
 * 而这段判定恰恰是最容易写错、也最容易被后来者改坏的部分 ——
 *   · backupEnabled=false 必须**真的**一点活都不干（不能"顺便检查一下"）；
 *   · 周期依据必须是**持久化的上次成功时间**（进程内变量一重启就归零）；
 *   · 数字字段要能吃「空串 / 非法值」并按默认值走，不能算出 NaN 把定时器卡死。
 *
 * @param {object} cfg 插件配置（可缺省/为空对象 → 全默认）
 * @param {number} [now] 当前时间（毫秒，便于测试注入）
 * @param {number} [lastAt] 上次**成功**备份的时间（毫秒，0 = 从来没成功过）
 * @returns {{due:boolean, reason:'disabled'|'never-backed-up'|'not-due'|'due', intervalHours:number,
 *   keepDays:number, maxKeep:number, lastAt:number, nextAt:number}}
 */
/**
 * 下一次备份的时间点：**落在备份时间窗内**（默认每天 03:00），而不是「上次 + 周期」。
 * 面板显示「下次备份 10:57」是错的 —— 那个时刻窗口外根本不会动手。
 * @param {{lastAt?:number, intervalHours?:number, windowStart?:number}} p
 * @param {number} now
 * @returns {number} 时间戳
 */
export { nextBackupAt } from './lib/backup-window.js'

export function backupDue(cfg = {}, now = Date.now(), lastAt = 0) {
  const hours = Math.max(1, Math.min(Math.floor(Number(cfg.backupIntervalHours) || 24), 24 * 365))
  const keepDays = Math.max(1, Math.min(Math.floor(Number(cfg.backupKeepDays) || 30), 3650))
  const last = Number(lastAt) > 0 ? Number(lastAt) : 0
  // 备份窗口：**默认每天 03:00–03:59 之间备一次**。
  // 为什么要有窗口而不是「距上次 24h 就备」：那样会在白天任意时刻备（用户正在写卡时 IO 抖动），
  // 而凌晨三点库是静的，备份快、也不会和交互抢磁盘。窗口外即使到期也不动手，等明早窗口。
  const winStart = Math.max(0, Math.min(23, Math.floor(Number(cfg.backupWindowStart ?? 3))))
  const inWindow = new Date(now).getHours() === winStart
  // maxKeep=0：不限份数（同日去重已保证一天最多一份，30 天保留期自然收敛到 ≤30 份）
  const info = { intervalHours: hours, keepDays, maxKeep: 0, lastAt: last, windowStart: winStart, inWindow, nextAt: last ? last + hours * 3600000 : now }
  if (cfg.backupEnabled === false) return { due: false, reason: 'disabled', ...info }
  if (!last) {
    // 从来没有成功备份过：窗口内立刻备；窗口外也补一次（新装用户不该等到明天凌晨才有第一份）
    return { due: true, reason: inWindow ? 'never-backed-up' : 'never-backed-up-catchup', ...info }
  }
  // 欠账补跑：窗口只在每天 03:00 那一小时，而机器半夜常常关机/睡眠 ——
  // 一旦成功备份过一份，「窗口外不备」就等于**永远不再备份**。
  // 实测本机 2026-10-24 之后 41 天空档（用户每天在写卡，却没有一份新备份）。
  // 逾期超过 2 个周期就不再等窗口：一份过期 40 天的备份 ≈ 没有备份，
  // 备份的时效性远比「避开白天那点 IO 抖动」重要。
  const overdueMs = hours * 3600000 * 2
  if (now - last > overdueMs) return { due: true, reason: 'overdue-catchup', ...info }
  // 口径：**每天在窗口内备一次**（不是「距上次满 24 小时」）。
  // 用户要的是「03:00–04:00 之间备份一次即可」—— 昨天 10:57 备过，今天 03:05 也该备一份，
  // 不能因为只隔了 16 小时就跳过一天。
  const sameDay = new Date(last).toDateString() === new Date(now).toDateString()
  if (hours <= 24) {
    if (sameDay) return { due: false, reason: 'already-today', ...info }
    if (!inWindow) return { due: false, reason: 'outside-window', ...info }
    return { due: true, reason: 'due', ...info }
  }
  // 周期大于一天（如 72h）：既要满足最小间隔，也要落在窗口内
  if (now - last < hours * 3600000) return { due: false, reason: 'not-due', ...info }
  if (!inWindow) return { due: false, reason: 'outside-window', ...info }
  return { due: true, reason: 'due', ...info }
}

/**
 * 取「会话自己的工作区」（issue #15 问题 1）。
 *
 * 宿主进程的 cwd 是**启动 dsh 时的目录**，拿它去 match.workspace 永远不命中 ——
 * 于是按项目隔离的记忆库在宿主侧实际不可用。DSH 把会话目录放在 session.header.cwd，
 * 这里把它取出来交给 resolveVaultDir。
 *
 * 优先级：MEMORY_WORKSPACE（显式覆盖 / 宿主 spawn 子进程时传入）> 会话 cwd > undefined
 * （undefined 时 resolveVaultDir 会回落进程 cwd，与 CLI / MCP / hooks 的既有行为一致）。
 *
 * @param {{session?:{header?:{cwd?:string}}}} [agent]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|undefined}
 */
export function sessionWorkspaceOf(agent, env = process.env) {
  const explicit = String((env && env.MEMORY_WORKSPACE) || '').trim()
  if (explicit) return explicit
  const cwd = agent && agent.session && agent.session.header && agent.session.header.cwd
  return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined
}

/**
 * 汇总一次蒸馏的全部候选失败（issue #18 根因 2）。
 *
 * 旧实现的 failure 每轮被下一个候选覆盖，最终上报的偏偏是**最后一个兜底候选**的错误
 * （例如一堆网关的 UNSUPPORTED_REASONING_EFFORT），把真正有信息量的主因埋掉。
 * 这里始终以第一个候选（通常是显式配置的那个）为主因，其余按错误码计数附在后面。
 *
 * @param {{code:string,message:string,provider?:string,model?:string}} primary 主失败（第一个候选）
 * @param {Array<object>} [all] 全部候选的失败
 * @returns {string}
 */
export function describeDistillFailure(primary, all = []) {
  const head = `${primary.code} ${primary.message}`
  const rest = Array.isArray(all) ? all.slice(1) : []
  if (!rest.length) return head
  const counts = new Map()
  for (const f of rest) {
    const key = String((f && f.code) || '未知')
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const summary = [...counts.entries()].map(([code, n]) => (n > 1 ? `${code}×${n}` : code)).join('、')
  return `${head}（另有 ${rest.length} 个兜底候选失败：${summary}）`
}

/** 蒸馏失败里属于「凭证/鉴权」的判定（issue #59：AUTH 失败时只报“蒸馏失败”，用户不知道要换 Key）。 */
export function isAuthFailure(failure) {
  const text = `${(failure && failure.code) || ''} ${(failure && failure.message) || ''}`
  return /AUTH|401|403|invalid[ _-]?(api[ _-]?key|token)|unauthori[sz]ed|authentication/i.test(text)
}

/** 把蒸馏失败翻成用户能直接照做的提示：凭证类失败给出续命路径，其余保持原样。 */
export function humanizeDistillFailure(failure) {
  const base = `蒸馏失败（${failure && failure.provider ? failure.provider + '：' : ''}${(failure && failure.code) || ''} ${(failure && failure.message) || ''}`
  if (!isAuthFailure(failure)) return base
  return base +
    ' —— 这是凭证/鉴权失败：请在「设置→记忆→高级」更新该 provider 的 API Key，' +
    '或改用其它蒸馏模型，或关闭「蒸馏知识卡」只存原文卡（内容不会丢）'
}

// ⚠ 必须用**独立命名空间**：DSH 宿主自己也占用 /api，
// 插件再用 /api 会撞路由，安装后宿主启动即崩（实测：装了 0.49.26 就起不来）。
// 云端服务的 /api 是**另一台服务器**上的路径，与本地插件无关。
const API_PREFIX = '/memory-eternal/api'

// DSH 宿主自动沉淀卡的署名：用可读名而非 agent 会话 id，便于在智能体筛选中归组。
const DSH_AGENT = 'deepseek-harness'

// 设置读写兼容层（跨 dsh 版本）：
//   dsh ≤0.1.5：ctx.settings 是"设置命名空间注册表"，register(ns, Config, { base })
//               返回带 get()/watch()/update() 的句柄；配置存在 settings.yaml。
//   dsh ≥0.1.7：ctx.settings 只剩表单服务（describe/update/replace/mutate/configure），
//               没有 register。Config 由 cordis / loader 按 schema 校验后作为**活引用**
//               传进 apply()；volatile 字段变更由 loader 原地提交到该引用并发
//               'loader/volatile-update'；写回走 settings.update(条目 id, patch, revision)。
// 旧版行为原样保留，新版做等价映射，业务代码继续只依赖 get/watch/update 三个方法。
function settingsEntryId(ctx) {
  // settings.describe() 以 **Loader 条目的 options.id** 作 ns（见 dsh-settings 实现：
  // `ns: entry.options.id`），所以这里必须取 options.id，而不是带父级前缀的 Entry.id。
  const entry = ctx?.fiber?.entry ?? ctx?.[Symbol.for('cordis.entry')]
  return entry?.options?.id || 'memory-eternal'
}

// schemastery ≥3.18.4 会把 Config 里标了 volatile 的字段解析成 cosmokit 的「活引用」
// （形如 { get(): snapshot }，品牌是全局注册的 Symbol.for('cosmokit.volatile.write')），
// 而 ≤3.18.1 完全忽略 volatile、直接给普通值 —— 同一份 Config 在两种宿主上形状不同：
//   • 官方桌面版 profile 解析到 schemastery 3.18.4 → cfg.vaultDir 是引用对象，
//     旧代码 cfg.vaultDir.trim() 当场抛 "trim is not a function"，插件整体挂不上；
//   • 早期 web profile 解析到 3.18.1 → 普通值，碰巧能跑（所以一开始没暴露）。
// 官方插件的写法是每次取用都 .get()（如 dsh-agent-default-model 的 this.config.model.get()）。
// 业务代码要的是普通值，这里统一深解引用：既拿到快照，又因为每次读都重新解，
// loader 原地提交的 volatile 热更新依然立刻可见。JSON.stringify 也因此不再写出 {}。
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

function isVolatileRef(value) {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/** 深拷贝一份「普通值」配置：volatile 引用解引用，数组 / 对象递归展开。 */
function plainConfig(value, depth = 0) {
  if (depth > 8) return value
  if (isVolatileRef(value)) return plainConfig(value.get(), depth + 1)
  if (Array.isArray(value)) return value.map((item) => plainConfig(item, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = plainConfig(item, depth + 1)
    return out
  }
  return value
}

// 无 Loader 挂载、apply 又没拿到 config 时，用标准 schema 校验空对象取默认值。
function schemaDefaults(schema) {
  try {
    const std = schema?.['~standard']
    if (std && typeof std.validate === 'function') {
      const result = std.validate({})
      if (result && !result.issues) return plainConfig(result.value)
    }
  } catch { /* 拿不到默认值就用空对象 */ }
  return {}
}

const OVERRIDES_FILE = 'memory-eternal-config-overrides.json'
/** 兜底配置文件路径：宿主拒绝写非 volatile 字段时，用户保存的值落在这里。 */
function overridesFilePath(env = process.env) {
  const home = String((env && env.DSH_HOME) || '').trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, OVERRIDES_FILE)
}
function readOverridesFile(env = process.env) {
  try { const j = JSON.parse(readFileSync(overridesFilePath(env), "utf8")); return (j && typeof j === "object" && !Array.isArray(j)) ? j : {} } catch { return {} }
}
async function writeOverridesFile(obj, env = process.env) {
  try {
    const file = overridesFilePath(env)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = file + ".tmp-" + process.pid
    await fs.writeFile(tmp, JSON.stringify(obj, null, 2))
    await fs.rename(tmp, file)
    return true
  } catch { return false }
}

export function bindSettings(ctx, schema, config) {
  const service = typeof ctx.get === 'function' ? ctx.get('settings') : ctx.settings
  if (service && typeof service.register === 'function') {
    return service.register('memory-eternal', schema, { base: config ?? {} })
  }
  const fallback = schemaDefaults(schema)
  const read = () => (config === undefined || config === null ? fallback : plainConfig(config))
  const entryId = settingsEntryId(ctx)
  // dsh ≥0.1.7 的表单页策略：本插件自带「记忆」设置页（client 侧注册 settings.section），
  // 声明 auto:false，免得宿主再按 schema 自动生成一张重复的表单页。
  if (service && typeof service.configure === 'function') {
    ctx.effect(() => {
      try { return service.configure({ auto: false }, ctx.fiber) } catch { return () => {} }
    }, 'memory-eternal: settings presentation')
  }
  // 宿主「volatile 回流」可能滞后甚至不回流（issue #12：改了保存不上）。两步兜底：
  //   ① 写成功后把 patch 叠加在本地视图上 → 面板重新加载立刻是新值；
  //   ② 等宿主快照追上（值相等）后自动摘除，避免长期掩盖宿主的真实状态。
  const overrides = readOverridesFile()
  const persisted = new Set(Object.keys(overrides))
  const overlay = { ...overrides }
  if (persisted.size) {
    try { console.error('[memory-eternal] 已加载 ' + persisted.size + ' 项兜底配置（宿主未开放 volatile 写）：' + overridesFilePath()) } catch { /* 忽略 */ }
  }
  const snapshotWithoutOverlay = () => (config === undefined || config === null ? fallback : plainConfig(config))
  const pruneOverlay = (snapshot) => {
    for (const key of Object.keys(overlay)) {
      if (snapshot && snapshot[key] !== undefined && JSON.stringify(snapshot[key]) === JSON.stringify(overlay[key])) delete overlay[key]
    }
  }
  const readMerged = () => {
    const base = snapshotWithoutOverlay()
    pruneOverlay(base)
    return Object.keys(overlay).length ? { ...base, ...overlay } : base
  }
  return {
    get: readMerged,
    watch(listener) {
      const handler = () => { try { listener(readMerged()) } catch { /* 监听器异常不影响宿主 */ } }
      ctx.on('loader/volatile-update', handler)
      return () => { try { ctx.off('loader/volatile-update', handler) } catch { /* 已卸载 */ } }
    },
    /**
     * 写配置。
     * 宿主 write() 用「describe 返回的 revision 必须完全一致」做乐观并发（dsh-settings
     * SettingsConflictError），而面板持有的 revision 可能已经过期（上一次写入、宿主重建配置等）。
     * 这里遇到冲突就取一次最新 revision 重试一次，而不是把 409 直接抛给用户。
     * @returns {Promise<{revision:number, retried:boolean}>}
     */
    async update(patch, expectedRevision) {
      if (!service || typeof service.update !== 'function') throw new Error('当前 DSH 版本不支持写配置')
      const call = (rev) => service.update(entryId, patch, rev)
      // 宿主只接受 volatile 字段时（dsh-settings: "has no volatile fields"）：
      // 写插件兜底文件 + 本地 overlay，保存立即生效且跨重启保留。
      // 宿主拒绝写配置的几类报错：非 volatile 字段 / 激活上下文守卫 / HTTP 浏览器门禁。
      // 它们都意味着「这条写路径不通」，但不是「保存失败」——统一走兜底（overlay + overrides 文件），
      // 由业务侧读合并值、下次启动读回，效果等价。
      const isVolatileRefusal = (e) => /has no volatile fields|is not volatile|unavailable from a plugin activation|HMR transactions cannot be nested|browser access is disabled/i.test(String((e && e.message) || e))
      const persistFallback = async () => {
        for (const k of Object.keys(patch)) persisted.add(k)
        Object.assign(overlay, patch)
        const dump = () => Object.fromEntries([...persisted].map((k) => [k, overlay[k] !== undefined ? overlay[k] : (readMerged()[k] ?? null)]))
        await writeOverridesFile(dump(), process.env)
        return { revision: used, retried, fallback: true }
      }
      let retried = false
      let used = expectedRevision
      try {
        await call(expectedRevision)
      } catch (error) {
        if (isVolatileRefusal(error)) return await persistFallback()
        const msg = String((error && error.message) || error)
        if (!/revision|changed since|conflict/i.test(msg)) throw error
        let fresh
        try {
          const list = typeof service.describe === 'function' ? service.describe() : []
          fresh = (list.find((d) => d && d.ns === entryId) || {}).revision
        } catch { fresh = undefined }
        if (fresh === undefined) throw error
        used = fresh
        retried = true
        try { await call(fresh) } catch (error2) {
          if (isVolatileRefusal(error2)) return await persistFallback()
          throw error2
        }
      }
      // 宿主写成功 = 已落 YAML：摘掉同名兜底键，避免以后掩盖宿主的真实配置。
      Object.assign(overlay, patch)
      let changed = false
      for (const k of Object.keys(patch)) if (persisted.delete(k)) changed = true
      if (changed) {
        const dump = () => Object.fromEntries([...persisted].map((k) => [k, overlay[k] !== undefined ? overlay[k] : (readMerged()[k] ?? null)]))
        await writeOverridesFile(dump(), process.env)
      }
      return { revision: used, retried }
    },
  }
}

export function apply(ctx, config) {
  const settings = bindSettings(ctx, Config, config)
  // SSE：配置变更即时推送到所有已打开的页面（DSH 内嵌页 + 独立 Web 页），不必手动刷新
  const hub = createHub()
  ctx.effect(() => () => hub.close(), 'memory-eternal: sse hub')

  // ── P2 多端同步循环 ───────────────────────────────────────────────
  // 只在「云端模式且连接 active」时运行：本地模式不往云端推，避免把本地库复制成云端副本。
  // 每 30 秒：先推本机 outbox → 再按 cursor 拉增量并应用（字段级 HLC，幂等）。
  ctx.effect(() => {
    let timer = null
    let boot = null
    let running = false
    const syncOnce = async () => {
      if (running) return
      running = true
      try {
        const conn = readCloudConn()
        if (!conn || conn.mode !== 'cloud' || !conn.active || !conn.token || !conn.url) return
        const device = String(conn.deviceId || process.env.MEMORY_ETERNAL_DEVICE || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'local'
        // 设备归属对齐（P0）：宿主进程写卡/改状态时 recordSyncEvent 用 deviceId() 落库，
        // 而 deviceId() 默认是 'local'；同步循环推的却是**浏览器设备 id** 的 outbox。
        // 两边不一致 = 宿主写下的事件永远推不出去（面板 pending 恒 0，实际库里一直躺着未发送记录）。
        // 云端模式下把进程设备对齐成浏览器设备，之后的事件才会落到本设备名下、被下一轮推出。
        // 只影响同步域（HLC 后缀 / 事件归属），不动路径、不动数据。
        if (device && device !== 'local' && process.env.MEMORY_ETERNAL_DEVICE !== device) {
          process.env.MEMORY_ETERNAL_DEVICE = device
          try { console.error('[memory-eternal] 同步设备对齐为 ' + device) } catch { /* 忽略 */ }
        }
        const root = vaultDir()
        const mod = await import('./lib/sync.js')
        // 云端调用统一走 cloud-http：超时 + 指数退避重试 + 幂等键（CLOUD-PROD-GAP P2/P3）。
        // 以前这里是裸 fetch：没超时、没重试，一次抖动就抛出去，整轮同步作废。
        const { requestJson } = await import('./lib/cloud-http.js')
        // 拉取路由（P1）：从云端拉回来的卡按事件里的 space 落库，而不是一律进当前库。
        // 本机没有那个空间（没登记过这台宿主）就落 incoming —— 绝不混进「我自己的记忆」。
        const { resolveSpaceRootForPull } = await import('./lib/agent-registry.js')
        const applyRouted = (item) => {
          const sp = String((item && item.patch && item.patch.space) || '')
          const hit = resolveSpaceRootForPull(root, sp, process.env)
          return mod.applyEvent(hit.root, item)
        }
        const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + conn.token, 'X-Device-Id': device }
        for (let round = 0; round < 5; round++) {
          const pend = mod.pendingEvents(root, device, 200)
          if (!pend.length) break
          const events = pend.map((e) => ({ uid: e.uid, op: e.op, patch: e.patch, hlc: e.hlc, field_hlc: e.field_hlc, device: e.device, device_seq: e.device_seq }))
          // 幂等键按「本批首个/末个事件 id」算：同一批即使响应丢失后重放，服务端也只应用一次
          const batchKey = 'syncpush-' + pend[0].id + '-' + pend[pend.length - 1].id
          const r = await requestJson({ url: conn.url + '/api/sync/push', method: 'POST', headers: auth, body: { events }, retrySafe: true, idempotencyKey: batchKey })
          const d = r.json || {}
          if (!r.ok || !d.ok) throw new Error('push ' + (r.error || 'HTTP ' + r.status))
          mod.markEventsSynced(root, pend.map((e) => e.id), d.server_seq)
          if (pend.length < 200) break
        }
        const since0 = mod.readCursor(root, device)
        // 全新空设备：先拉云端全量快照（历史卡没有事件，只 pull 会得到空库）
        if (since0 === 0 && mod.vaultCardCount(root) === 0) {
          let snapCursor = ''
          for (let round = 0; round < 100; round++) {
            const sr = await requestJson({ url: conn.url + '/api/sync/snapshot?limit=500&since=' + encodeURIComponent(snapCursor), headers: { Authorization: 'Bearer ' + conn.token, 'X-Device-Id': device }, retrySafe: true })
            const sd = sr.json || {}
            if (!sr.ok || !sd.ok) throw new Error('snapshot ' + (sr.error || 'HTTP ' + sr.status))
            for (const item of (sd.items || [])) { try { applyRouted(item) } catch { /* 单条失败不阻断 */ } }
            snapCursor = String(sd.nextCursor || '')
            if (!sd.hasMore) break
          }
        }
        let since = since0
        for (let round = 0; round < 10; round++) {
          const r = await requestJson({ url: conn.url + '/api/sync/pull?since=' + since + '&limit=500', headers: { Authorization: 'Bearer ' + conn.token, 'X-Device-Id': device }, retrySafe: true })
          const d = r.json || {}
          if (!r.ok || !d.ok) throw new Error('pull ' + (r.error || 'HTTP ' + r.status))
          const evs = Array.isArray(d.events) ? d.events : []
          for (const ev of evs) { try { applyRouted(ev) } catch { /* 单条失败不阻断整轮 */ } }
          if (Number(d.nextSince) > since) { since = Number(d.nextSince); mod.writeCursor(root, device, since) }
          if (!d.hasMore || !evs.length) break
        }
        // 只有本轮 pull 没有推进时才做 digest 对齐（避免每 30s 都算全库摘要）
        if (since === since0) {
        // 对齐上报：digest 不一致则补一次全量快照，然后完成任务
        try {
          const hello = async (dg) => requestJson({ url: conn.url + '/api/sync/hello', method: 'POST', headers: auth, body: { device, cursor: since, digest: dg, pending: mod.pendingEvents(root, device, 1).length }, retrySafe: true }).then((x) => x.json)
          const h1 = await hello(mod.digestOf(root).digest)
          if (h1 && h1.ok && h1.mismatch) {
            let snapCursor = ''
            for (let round = 0; round < 200; round++) {
              const sr = await requestJson({ url: conn.url + '/api/sync/snapshot?limit=500&since=' + encodeURIComponent(snapCursor), headers: { Authorization: 'Bearer ' + conn.token, 'X-Device-Id': device }, retrySafe: true })
              const sd = sr.json || {}
              if (!sr.ok || !sd.ok) break
              for (const item of (sd.items || [])) { try { applyRouted(item) } catch { /* 忽略 */ } }
              snapCursor = String(sd.nextCursor || '')
              if (!sd.hasMore) break
            }
            if (h1.task && h1.task.id) await requestJson({ url: conn.url + '/api/sync/task/done', method: 'POST', headers: auth, body: { id: h1.task.id, ok: true }, retrySafe: true })
            await hello(mod.digestOf(root).digest)
          }
        } catch { /* 对齐失败不影响主同步 */ }
        }
      } catch (e) {
        try { console.error('[memory-eternal] 同步循环失败：' + String((e && e.message) || e)) } catch { /* 忽略 */ }
      } finally { running = false }
    }
    timer = setInterval(() => { void syncOnce() }, 30000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    // 延迟首跑：apply() 里 vaultDir 等 const 还在初始化，立即调用会踩 TDZ
    boot = setTimeout(() => { void syncOnce() }, 1500)
    if (boot && typeof boot.unref === 'function') boot.unref()
    return () => { if (timer) clearInterval(timer); if (boot) clearTimeout(boot) }
  }, 'memory-eternal: p2 sync loop')

  // 事件日志 GC：每 6 小时清一次「已确认且超过 30 天」的事件；未同步事件永远保留。
  ctx.effect(() => {
    let boot = null
    let timer = null
    const run = async () => {
      try {
        const { compactEvents } = await import('./lib/sync.js')
        const out = compactEvents(vaultDir(), { keepDays: 30 })
        if (out && out.removed) console.error('[memory-eternal] 事件 GC 清理 ' + out.removed + ' 条')
      } catch { /* GC 失败不影响主流程 */ }
    }
    boot = setTimeout(() => { void run() }, 60000)
    if (boot && typeof boot.unref === 'function') boot.unref()
    timer = setInterval(() => { void run() }, 6 * 3600 * 1000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => { if (boot) clearTimeout(boot); if (timer) clearInterval(timer) }
  }, 'memory-eternal: sync gc')

  // Agent MCP：作为 **DSH 插件**时默认挂到 DSH 自己（幂等；关掉见 mcpAutoMount / MEMORY_MCP_AUTOMOUNT）。
  // 其它宿主（Claude Code / Codex / Cursor / Windsurf）不自动写 —— 那是用户自己另开的宿主，
  // 一个仓库里被多个 agent 读到不同库，才是真正会串味的场景（手动入口：设置 → 🧪 实验性 → 🔌）。
  void (async () => {
    try {
      if ((settings.get() ?? {}).mcpAutoMount === false) return
      const { ensureDefaultMount } = await import('./lib/mcp-mount.js')
      const r = ensureDefaultMount({ packageRoot: PACKAGE_ROOT, vault: vaultDir() })
      if (r && r.ok && !r.skipped) {
        try { logCapture('system', 'created', '已把 Agent MCP 默认挂到 DSH（' + (r.target && r.target.vault ? r.target.vault : '默认库') + '）', { title: 'MCP 默认挂载（DSH）' }) } catch { /* 日志旁路 */ }
      }
    } catch (e) {
      try { console.error('[memory-eternal] 默认挂载 MCP 失败（不影响记忆功能）：' + String((e && e.message) || e)) } catch { /* 忽略 */ }
    }
  })()


  // 首次激活：自动从 .md 文件迁移到 SQLite（幂等，已有数据则跳过）
  // vault 解析与所有独立进程共用同一套优先级（见 lib/vault-resolve.js）：
  // MEMORY_VAULT_DIR → activeVault → vaultProfiles[].match.workspace → vaultDir → 默认库。
  //
  // issue #15：宿主进程的 cwd 是「启动 dsh 时的目录」，不是会话的工作区，
  // 所以 match.workspace 在宿主侧永远不命中（配置能写、代码也有，就是取不到工作区）。
  // DSH 把会话目录放在 session.header.cwd —— 每条会话路径把它显式传下来即可，
  // CLI / MCP / hooks 仍然按各自 cwd 解析（那条路径本来就正确）。
  const sessionWorkspace = (agent) => sessionWorkspaceOf(agent, process.env)
  const vaultDir = (workspace) => resolveVaultDir({
    profiles: (settings.get() ?? {}).vaultProfiles,
    activeVault: (settings.get() ?? {}).activeVault,
    configured: (settings.get() ?? {}).vaultDir,
  prefRoot: readActiveVault(),
    workspace,
  }).root
  const vaultInfo = (workspace) => resolveVaultDir({
    profiles: (settings.get() ?? {}).vaultProfiles,
    activeVault: (settings.get() ?? {}).activeVault,
    configured: (settings.get() ?? {}).vaultDir,
  prefRoot: readActiveVault(),
    workspace,
  })

  // 自动迁移：从 .md 文件导入 SQLite（幂等，DB 有数据则跳过）
  try { migrateFromMarkdown(vaultDir()).catch(() => {}) } catch {}
  // 同步审核配置到 SQLite config 表（enforceAudit 从此表读取规则）
  // 审核配置要写进**会话实际使用的那个库**（#15 的按项目库）：enforceAudit 在 DB 层读的是
  // 本库的 config 表，只同步激活库会让 profile 库退回「调用方传入的 fallback」。
  const syncAudit = (root) => {
    try {
      const cfg = settings.get() ?? {}
      setAuditConfig(root || vaultDir(), { auditMode: cfg.auditMode, auditExemptAgents: cfg.auditExemptAgents, auditExemptKinds: cfg.auditExemptKinds })
    } catch {}
  }
  syncAudit()
  // 注意：watch 的回调会被传入「合并后的配置对象」，而 syncAudit 现在接受的是**库路径** ——
  // 必须包一层，否则热更新时会把配置对象当成路径传进 setAuditConfig（静默失败）。
  settings.watch(() => syncAudit())

  // 技能卡同步：唯一入口。宿主有 ctx.skills 时以技能注册表为准（真正的「实际技能」，
  // 含 bundled / project / user / plugin 全来源），没有该服务时由 lib/skill-cards.js
  // 回落到文件系统扫描（独立 web / TUI 宿主）。生成结果一律 pending，由审核中心把关。
  let skillSyncPromise = null
  const syncSkillsNow = async (opts = {}) => {
    const cfg = settings.get() ?? {}
    if (cfg.enabled === false) return { ok: false, error: '记忆核心已禁用' }
    if (opts.auto === true && cfg.skillCardsAutoSync === false) {
      return { ok: true, skipped: true, reason: '自动同步已关闭', source: 'none', total: 0, created: 0, updated: 0, pendingUpdates: 0, refreshed: 0, unchanged: 0, skippedCount: 0, removed: 0, errors: [] }
    }
    // 同一时刻只跑一次：启动自动同步与用户点「同步技能」撞在一起时，不能各自写一遍。
    if (skillSyncPromise) return skillSyncPromise
    skillSyncPromise = (async () => {
      try {
        const { syncSkillCards } = await import('./lib/skill-cards.js')
        return await syncSkillCards(vaultDir(), {
          skills: ctx.get('skills') || undefined,
          cwd: currentWorkspace() || process.cwd(),
          env: process.env,
          packageRoot: PACKAGE_ROOT,
          force: opts.force === true,
          language: cfg.skillCardLanguage || 'auto',
        })
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) }
      } finally {
        skillSyncPromise = null
      }
    })()
    return skillSyncPromise
  }
  // 自动同步：技能服务就绪后跑一次；之后技能安装/卸载（skills/change）防抖 2.5s 再同步。
  // ctx.inject 保证服务晚到也能挂上；没有 skills 服务的宿主安静跳过，不影响插件主流程。
  ctx.inject(['skills'], (child) => {
    // 测试/极简宿主里的 inject 可能不校验服务是否存在（直接回调）—— 没有 skills 就安静跳过。
    const skillService = typeof child.get === 'function' ? child.get('skills') : (child.skills || null)
    if (!skillService) return
    let timer = null
    let alive = true
    const schedule = () => {
      if (!alive) return
      if ((settings.get() ?? {}).skillCardsAutoSync === false) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; syncSkillsNow({ auto: true }).catch(() => {}) }, 2500)
      if (timer && typeof timer.unref === 'function') timer.unref()
    }
    const off = typeof ctx.on === 'function' ? ctx.on('skills/change', schedule) : null
    const cleanup = () => {
      alive = false
      if (timer) clearTimeout(timer)
      if (typeof off === 'function') off()
    }
    // 真 cordis 的子上下文有 effect；假 ctx 只有顶层 effect（测试里用它兜底）。
    if (typeof child.effect === 'function') child.effect(() => cleanup, 'memory-eternal: skill cards')
    else ctx.effect(() => cleanup, 'memory-eternal: skill cards')
    schedule()
  })
  // 独立 Web 页保存的配置：它写「待应用」文件，这边应用后删除（DSH 没运行时下次启动生效）
  // 待应用配置的最近一次失败（#16）：以前这里 catch {} 吞掉一切 —— 独立 Web 端显示
  // 「已保存」，而 settings.update 的报错、乃至重试耗尽后「改动被放弃」都无人可见。
  // 现在：报错进 stderr + 自动沉淀日志，并做去重节流（同一错误 5 分钟内只记一次，
  // 否则 5 秒一轮的轮询会把日志刷爆）。
  let lastDrainError = ''
  let lastDrainErrorAt = 0
  // 被本宿主 schema 过滤掉的键（升级期新独立页 + 旧宿主），随 drain 结果回报给独立端
  let lastDrainIgnored = []
  // ---- 方案 A：把「应用 pending」搬进宿主允许的上下文（2026-10-08 实测）---------------------------------
  // 同一个 settings.update：从插件**回调**里调必然被 activation 守卫拒（HMR transactions cannot be
  // nested，一个字节都不提交）；从插件**HTTP 请求处理器**里调则真的提交（实测 revision 4→6）。
  // 所以宿主把「自己的监听端口 + 一次性令牌」写进心跳，独立端保存后就地叫醒宿主：
  // POST /api/drain-pending（见下面的路由 + lib/config-sync.js 的 triggerHostDrain）。
  const hostDrainToken = randomBytes(16).toString('hex')
  let hostDrainPort = 0
  const beatHostMarker = () => {
    // 心跳失败不影响主流程：字段缺省时独立端会回落到「等宿主自己 drain」（旧行为）
    try { writeHostMarker(process.env, { version: versionRef, port: hostDrainPort, token: hostDrainToken }) } catch { /* 心跳失败无妨 */ }
  }
  const reportDrainError = (error) => {
    const dropped = !!(error && error.dropped)
    const msg = String((error && error.message) || error || '未知错误')
    const now = Date.now()
    if (msg === lastDrainError && now - lastDrainErrorAt < 5 * 60 * 1000) return
    lastDrainError = msg
    lastDrainErrorAt = now
    const why = dropped
      ? '独立 Web 端的配置改动连续失败已放弃（文件保留以便排查）：' + msg
      : '独立 Web 端的配置改动应用失败，将重试：' + msg
    try { console.error('[memory-eternal] ' + why) } catch { /* 日志失败无妨 */ }
    // 用专用动作而不是 'fail'：logCapture 里 `action==='fail'` 会把**自动沉淀健康状态**翻红，
    // 于是「配置同步失败」会被念成「自动沉淀异常」（本会话实测：宿主重启前一直挂着这条假警报）。
    // 配置同步是另一个子系统：照样写进日志/诊断信息，但不冒充沉淀管线坏了。
    try { logCapture('system', dropped ? 'config-fail' : 'config-warn', why) } catch { /* 日志失败无妨 */ }
  }
  // issue #21：dsh-tui 一类宿主的能力守卫会在 settings.update **内部**的 describe() 上抛
  // 「root.events.emit is unavailable from a plugin activation」（守卫只区分「第三方插件 vs
  // host 内部代码」，识别不出「官方服务在插件调用链里执行的合法动作」，上游已开 issue）。
  // 关键点：抛错 ≠ 没写进去 —— 只认有没有抛错，会把其实已经生效的改动重试 5 次后标成
  // dropped，日志里还报失败。applyPatchVerified 在抛错后回读确认（带守卫的宿主上这是
  // 唯一能自证的信号），判据与实现都在 lib/config-sync.js 里（有单测）。
  //
  // 注意：把 drain 推迟到 activation 之后**解决不了**这个问题 —— 上游 dsh-tui 用
  // AsyncLocalStorage.run(token) 包住每次插件回调，并 patch 了 Fiber._execute，定时器 /
  // fs.watch 的每一次回调都带着 activation token（见 ccch1mneyyy/dsh-TUI#1348 的定位）。
  const applyPendingPatch = async (patch) => {
    const { applyPatchVerified, filterKnownKeys } = await import('./lib/config-sync.js')
    // 只把**本宿主 schema 里存在的键**交给 settings.update。独立 Web 端（新版）提交的是整张表单，
    // 升级期它可能带上旧宿主还不认识的键（本会话实测：新独立页提交含 secretHint 的整包 → 旧宿主
    // 按白名单丢掉 secretHint → 回读校验必然对不上 → 连续失败 5 次标 dropped，用户还会看到
    // 「HMR transactions cannot be nested」这种与配置内容无关的报错）。过滤后：旧宿主只应用它认识的
    // 那部分，不认识的记一行日志等宿主升级后再生效。
    const { known: filtered, ignored } = filterKnownKeys(patch, Object.keys(Config.dict || {}))
    lastDrainIgnored = ignored
    if (ignored.length) {
      try { console.error('[memory-eternal] 待应用配置里有本宿主不认识的键（宿主升级后生效）：' + ignored.join(',')) } catch { /* 日志失败无妨 */ }
    }
    if (!Object.keys(filtered).length) return { applied: true, repaired: false, ignored }
    const out = await applyPatchVerified(filtered, {
      apply: (p) => settings.update(p, undefined),
      read: () => settings.get() ?? {},
      onRepaired: (error) => {
        try {
          console.error('[memory-eternal] settings.update 抛错但回读确认改动已生效（宿主守卫误报），按成功处理：' + String((error && error.message) || error))
        } catch { /* 日志失败无妨 */ }
      },
    })
    return { ...out, ignored }
  }
  /**
   * 应用一次 pending，并把结果**返回**给调用方（不再只是写日志）。
   * 返回结构同时服务两条路：5 秒轮询 / fs.watch（忽略返回值）与 drain 路由（要如实回报给独立端）。
   * @returns {Promise<{applied:string[], ignored:string[], error:string, dropped:boolean}>}
   */
  const drainPending = async () => {
    lastDrainIgnored = []
    try {
      const { drainPendingConfig } = await import('./lib/config-sync.js')
      const applied = await drainPendingConfig(process.env, applyPendingPatch)
      if (applied) {
        lastDrainError = ''
        syncConfigFile()
        syncAudit()
        try { console.error('[memory-eternal] 已应用独立 Web 端的配置改动: ' + Object.keys(applied).join(',')) } catch { /* 日志失败无妨 */ }
        return { applied: Object.keys(applied), ignored: lastDrainIgnored, error: '', dropped: false }
      }
      return { applied: [], ignored: lastDrainIgnored, error: '', dropped: false }
    } catch (error) {
      // 失败时保留文件由 config-sync.js 负责；这里只保证「失败可见」
      reportDrainError(error)
      return { applied: [], ignored: lastDrainIgnored, error: String((error && error.message) || error), dropped: Boolean(error && error.dropped) }
    }
  }
  drainPending()
  // 5 秒轮询只是兜底；真正让它「准即时」的是下面这个文件监听（毫秒级）
  const pendingTimer = setInterval(drainPending, 5000)
  ctx.effect(() => () => clearInterval(pendingTimer), 'memory-eternal: pending config sync')
  ctx.effect(() => {
    let stop = () => {}
    // 动态 import 是异步的：若宿主在它 resolve 之前就 dispose（测试里的假 ctx 会立刻 dispose），
    // 后到的监听器就再也没人清理 —— 会一直挂住事件循环。用一个 disposed 标记堵住这个窗口。
    let disposed = false
    import('./lib/config-sync.js').then(({ watchPendingConfig }) => {
      if (disposed) return
      stop = watchPendingConfig(process.env, () => {
        drainPending().then(() => hub.broadcast('config', { at: Date.now(), source: 'pending' })).catch(() => {})
      })
    }).catch(() => {})
    return () => { disposed = true; try { stop() } catch { /* 已停止 */ } }
  }, 'memory-eternal: pending config watch')

  // 宿主心跳（issue #21）：告诉独立 Web 端「本机有 DSH 宿主在跑」，这样它就不会绕过宿主
  // 直接写共享配置（绕过会与宿主的 volatile 配置分叉）。心跳必须定期刷新：进程被硬杀时
  // 没有机会删文件，独立端靠「新鲜度 + pid 存活」两个条件判定，所以宁可多刷几次。
  ctx.effect(() => {
    const beat = () => beatHostMarker()
    beat()
    // unref：心跳只是「我在跑」的旁证，不该成为阻止进程退出的最后一根钉子
    // （测试里以假 ctx 跑 apply() 时会因此挂住不退，实测过一次）。
    const timer = setInterval(beat, 15000)
    if (typeof timer.unref === 'function') timer.unref()
    return () => { clearInterval(timer); try { clearHostMarker(process.env) } catch { /* 清理失败无妨 */ } }
  }, 'memory-eternal: host heartbeat')

  // 所有 profile 目录（当前激活 + 其余命名的），供跨库聚合。
  const vaultRoots = (workspace) => {
    const cfg = settings.get() ?? {}
    const active = vaultDir(workspace)
    const roots = [{ name: '', root: active }]
    const seen = new Set([active])
    const profiles = Array.isArray(cfg.vaultProfiles) ? cfg.vaultProfiles : []
    for (const p of profiles) {
      if (!p || !p.path || !p.path.trim()) continue
      const r = path.resolve(p.path.trim())
      if (seen.has(r)) continue
      seen.add(r)
      roots.push({ name: p.name || r, root: r })
    }
    return roots
  }
  // 把完整配置写入共享文件，使独立 web / MCP hook 捕获与 DSH 设置同步（不同步修复）。
  //
  // 2026-10-07：这里原来是 `catch { /* 静默 */ }` —— 正是本项目一直在消灭的静默吞错。它写不进去
  // 的后果很隐蔽：独立页 / hooks / MCP 读的都是这个文件，于是表现为「配置改了但他们看不到」
  // （实测到过一次：共享文件的 mtime 停在激活前，而宿主里的值已经变了）。现在失败一律可见。
  let lastSyncError = ''
  const reportSyncFailure = (reason) => {
    const why = String(reason || '')
    if (!why || why === lastSyncError) return   // 同一原因只报一次，避免 5 秒轮询刷屏
    lastSyncError = why
    // 必须延迟一拍：本函数可能在 apply() 的**同步**阶段被调用，而 logCapture 定义在更后面
    // （const 的 TDZ 会直接抛 ReferenceError）。setImmediate 之后整个 apply() 已执行完毕。
    const emit = () => {
      try { console.error('[memory-eternal] 共享配置文件同步失败（独立页 / hooks / MCP 读到的是旧值）：' + why) } catch { /* 无妨 */ }
      try { logCapture('system', 'warn', '共享配置文件同步失败（独立页 / hooks / MCP 会读到旧值）：' + why) } catch { /* 无妨 */ }
    }
    if (typeof setImmediate === 'function') setImmediate(emit)
    else setTimeout(emit, 0)
  }
  const syncConfigFile = async () => {
    try {
      const cfg = settings.get() ?? {}
      const { configFilePath } = await import('./lib/capture-run.js')
      const { writeFileAtomicSync } = await import('./lib/config-sync.js')
      // 原子写（tmp + rename，见 lib/config-sync.js 里 writeFileAtomicSync 的说明）：
      // 这个文件是跨进程共享的读源，非原子写会让独立 web / MCP 读到半截内容并静默回落成默认值。
      writeFileAtomicSync(configFilePath(process.env), JSON.stringify(cfg, null, 2))
      lastSyncError = ''
    } catch (error) {
      reportSyncFailure(error && error.message ? error.message : error)
    }
  }
  syncConfigFile()
  // agent/turn-stopping 是 serial 事件：不在监听器里 await LLM（会拖慢收尾），
  // 同步抓取增量事件快照后，把真正的捕获调度到后台队列执行。
  const pending = new Map() // sessionId -> merged events array
  let captureQueue = Promise.resolve()

  // -- 自动沉淀日志：最近 200 条「监听/判定/写入」事件（内存环形缓冲，不落盘）。
  // 自动沉淀是后台静默管线，出错或空转时页面上完全看不出来；这里留一条可读的
  // 运行轨迹，供「用量/今日」页的「自动沉淀日志」面板直接排查。
  const captureLog = []
  const CAPTURE_LOG_MAX = 200
  // 健康状态：fail → 亮红（systemPrompt 段 + 页面横幅都会提示）；真写卡成功 → 复原。
  const health = createCaptureHealth()
  let refreshPrompt = null // 由 systemPrompt effect 赋值；健康状态翻转时重渲染提示段
  const touchPrompt = () => {
    if (typeof refreshPrompt !== 'function') return
    try { refreshPrompt(settings.get()) } catch { /* 提示段刷新失败不影响沉淀 */ }
  }
  let logWrites = 0                // 累计写入行数（每 100 行裁剪一次日志文件）
  let lastActivityAt = Date.now() // 最近一次「管线有活口」的时间（见下：listen/读事件/写卡都算）
  let stallAlerted = false        // 停滞告警只在状态翻转时报一次，不刷屏
  const logCapture = (sessionId, action, reason, extra = {}) => {
    const entry = { time: Date.now(), sessionId: String(sessionId || 'unknown').slice(0, 40), action, reason, ...extra }
    captureLog.push(entry)
    if (captureLog.length > CAPTURE_LOG_MAX) captureLog.splice(0, captureLog.length - CAPTURE_LOG_MAX)
    // 落盘：独立 Web 页 + 宿主重启后都还能看到这段历史（失败静默，不影响沉淀）
    appendCaptureLog(entry, process.env).catch(() => {})
    if (++logWrites % 100 === 0) rotateCaptureLog(process.env).catch(() => {})
    if (action === 'fail') { health.fail(reason); touchPrompt() }
    else if (action === 'created' || action === 'appended') { health.succeed(); touchPrompt() }
    // 只要监听器还在拿到轮次（listen 行）就说明管线活着 —— 停滞告警自动撤销。
    if (action !== 'fail') {
      lastActivityAt = Date.now()
      if (stallAlerted && health.snapshot().ok === false) { stallAlerted = false; health.succeed(); touchPrompt() }
    }
  }
  const preview = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  // -- 日志必须回答「操作了哪张卡」：只有一句「模型判定属于已有卡」等于没有信息。
  // 只存标题 / 内容摘要，绝不落正文全文（单条 entry 的体积上限由 lib/capture-log.js 负责）。
  const shortTitle = (s, n = 48) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim()
    if (!t) return ''
    return t.length > n ? t.slice(0, n - 1) + '…' : t
  }
  // 写卡结果的形状不统一（写卡结果 / 卡片对象 / 去重命中），这里尽力取标题。
  const cardTitleOf = (x) => shortTitle(x?.title || x?.card?.title || x?.duplicate?.title || '')
  // 追加 / 去重命中时，操作对象是**已经存在的那张卡**：按路径反查它的标题。
  // 读不到（卡刚被删 / 库不可用）就返回空串，由调用方退回草稿标题或正文摘要。
  const titleAtPath = async (root, rel) => {
    try {
      const got = await readVaultCard(root, String(rel || ''), { allowUnapproved: true })
      return shortTitle(parseCard(got.text).meta.title)
    } catch { return '' }
  }
  // 单次沉淀送进 LLM 的对话上限（字符）：够覆盖一轮长对话，又不会把整段历史塞进去。
  const CAPTURE_TEXT_MAX = 20000
  // 启动留痕：面板里看不到这条 = host 半边没加载（而不是「没东西可沉淀」）。
  {
    const c = settings.get() ?? {}
    // 先把上次进程的历史读回面板（重启不丢记录），再写下本次 boot 行
    readCaptureLog(CAPTURE_LOG_MAX, process.env).then((old) => {
      for (const e of old.reverse()) captureLog.unshift(e)
      if (captureLog.length > CAPTURE_LOG_MAX) captureLog.splice(0, captureLog.length - CAPTURE_LOG_MAX)
    }).catch(() => {})
    logCapture('system', 'boot', `记忆核心 v${versionRef || '?'} 已加载：自动沉淀 ${c.enabled !== false && c.autoCapture !== false ? '开' : '关'} · 库 ${vaultDir()}`)
    // 安装完整性自检（issue #14）：插件市场装出来的副本可能缺 web/ 静态资源，那时侧边栏
    // 「记忆」弹窗只会是一页 ENOENT JSON。启动就写进自动沉淀日志/健康态，别等用户点开才发现。
    {
      const missing = missingWebAssets(PACKAGE_ROOT)
      if (missing.length) {
        logCapture('system', missing.includes('app.js') ? 'fail' : 'warn', missingAssetsReason(missing, PACKAGE_ROOT))
      }
    }
  }
  const lastCaptureAt = new Map() // sessionId -> 上次实际发起蒸馏的时间戳
  // 「跟随当前会话」读不到路由时的告警：每进程只提示一次（否则每轮都刷一条）
  let followSessionWarned = false

  const scheduleCapture = (agent, events) => {
    const cfg = settings.get() ?? {}
    const sessionId = agent?.session?.id ?? agent?.id ?? 'unknown'
    if (cfg.enabled === false || cfg.autoCapture === false) return
    if (!Array.isArray(events) || events.length === 0) {
      logCapture(sessionId, 'listen', '读不到会话事件：agent.session 无 events/snapshotEvents（DSH 版本不匹配）')
      return
    }
    const existing = pending.get(sessionId)
    // 连续轮次合并：把新事件接到待处理队列尾，一次 LLM 调用处理。
    if (existing) {
      existing.events.push(...events)
      return
    }
    const job = { events }
    pending.set(sessionId, job)
    captureQueue = captureQueue.then(() => runCapture(agent, job))
  }

  // 日配额：滚动 24h 内的「实际写卡」计数。只在真的写卡/追加后记一笔——
  // 之前是「每发起一次判定就记一笔」，模型回 {save:false} 也照样扣配额，
  // 40 次低价值判定就能把配额耗光、之后 24h 全部静默不再沉淀。
  const lastDayStamps = []
  const countWrite = () => { lastDayStamps.push(Date.now()) }
  const quotaUsed = () => {
    const dayStart = Date.now() - 86400000
    while (lastDayStamps.length && lastDayStamps[0] < dayStart) lastDayStamps.shift()
    return lastDayStamps.length
  }
  const underDailyQuota = (max) => quotaUsed() < (max ?? 1000)

  // 自动审核：根据配置决定新卡 status（免审→approved，否则 pending）
  const resolveAuditStatus = (cfg, kind, submittedBy) => {
    // 核心记忆必须人工审核：自动沉淀/手动写入都先待审，避免一次误判污染每个会话。
    if (kind === 'core') return 'pending'
    if (cfg.auditMode === 'none') return 'approved'
    const agents = Array.isArray(cfg.auditExemptAgents) ? cfg.auditExemptAgents : []
    const kinds = Array.isArray(cfg.auditExemptKinds) ? cfg.auditExemptKinds : []
    if (agents.includes('__all__') || agents.includes(submittedBy)) return 'approved'
    if (kinds.includes('__all__') || kinds.includes(kind)) return 'approved'
    return 'pending'
  }

  /**
   * captureCard 的包装：本地写完再**异步**推一份到云端。
   *
   * 为什么本地永远写：本地库是账本 —— 云端不可达/断网时数据不能丢，
   * 而且 capture 由 agent 自动触发，不能因为网络问题拖慢甚至打断会话。
   * 云端模式时再推一份，让「切云端后沉淀也进云端」成立。
   *
   * 推送是旁路：不 await、失败只记日志。重复推送是安全的 ——
   * 云端 /import/chunk 按 contentHash 去重，同一张卡再推只会 skipped。
   */
  const captureCardThenPush = async (root, card, opts) => {
    // 云端模式（默认）：**不再写本地库**，直接推云端；失败进补推队列（队列存整卡，恢复后补推，不丢数据）。
    // 为什么改：原来"本地永远写 + 云端是副本"会让本地库在云端模式下持续长出碎片卡
    // （真实现场：云端 9656 张、本地 46 张），用户看到就是"切了云端它还在往本地插"。
    // 想保留本地账本就配 cloudWriteMode='both'（老行为）。
    const _target = resolveCaptureTarget({ conn: readCloudConn(), cfg: settings.get() || {} })
    if (_target === 'cloud') {
      const _t = shortTitle(card.title)
      // 错误尽量带上底层 code（undici 的 fetch failed 只给一句 "fetch failed"，
      // 真正的 SELF_SIGNED_CERT_IN_CHAIN / ENOTFOUND 在 e.cause 里）——
      // 否则日志里只有「写卡失败：未知原因」，排查全靠猜。
      const _errText = (e) => {
        if (!e) return 'unknown'
        if (typeof e === 'string') return e
        const code = (e.cause && (e.cause.code || e.cause.errno)) || e.code || ''
        return String(code ? code + ' ' + (e.message || '') : (e.message || e)).slice(0, 160) || 'unknown'
      }
      const r = await pushCardToCloud(card).catch((e) => ({ ok: false, error: _errText(e) }))
      if (r && r.ok) {
        logCapture('system', 'created', '已写入云端' + (r.skipped ? '（云端已有同内容，跳过）' : '') + '「' + _t + '」', { title: _t })
        return { ok: true, cloud: true, skipped: !!r.skipped }
      }
      // 云端不通 → **回退写本地**。理由（2026-11-17 现场）：
      //   · 用户已经切本地模式，但 Node 侧那份 conn 记录没落盘 → 仍按云端写 → 云端自签证书握手失败；
      //   · 旧实现「不写本地 + 只入队」会让卡悬空、健康度翻红、每回合弹一条「自动沉淀异常」；
      //   · 卡丢了比同步晚到严重得多，所以宁可本地先落一张（进审核队列），队列留着等云端恢复补推。
      const _reason = _errText(r && r.error)
      const q = enqueueFailedPush(card, _reason)
      try {
        const fb = await captureCard(root, card, opts)
        const fbOut = fb && typeof fb === 'object' ? { ...fb, title: card.title } : fb
        if (fbOut && (fbOut.ok || fbOut.duplicate)) {
          logCapture('system', 'warn',
            '云端写入失败（' + _reason + '）→ 已回退写本地' + (q && q.ok ? '，并留在补推队列' : '') + '「' + _t + '」',
            { title: _t, path: fbOut.path || (fbOut.duplicate && fbOut.duplicate.path) || '' })
          return fbOut
        }
        const localWhy = (fbOut && (fbOut.reason || fbOut.error)) || '未知原因'
        logCapture('system', 'fail', '写卡失败：云端 ' + _reason + '；本地 ' + localWhy, { title: _t })
        return { ok: false, cloud: true, error: _reason, reason: '云端 ' + _reason + '；本地 ' + localWhy }
      } catch (e) {
        logCapture('system', 'fail', '写卡失败：本地回退抛错 ' + _errText(e), { title: _t })
        return { ok: false, cloud: true, error: _reason, reason: '本地回退抛错：' + _errText(e) }
      }
    }
    const written = await captureCard(root, card, opts)
    // 日志要能说清「操作了哪张卡」：把草稿标题挂到写卡结果上，
    // 调用方（写卡 / 去重 / 失败兜底）不必各自再记一遍标题。
    const out = written && typeof written === 'object' ? { ...written, title: card.title } : written
    // 操作日志：只记**标题**不记正文（正文动辄几十 KB，日志存正文纯浪费）。
    // 写失败绝不抛 —— 日志是旁路，不能影响读写卡。
    try {
      const _who = String(card.source || 'unknown')
      if (out && out.ok) {
        logActivity(root, { ip: localIPv4(), agent: _who, action: 'capture', title: card.title, target: out.path || out.rel || '', kind: out.kind || card.kind || '', card_key: out.uid || '', session: String((opts && opts.session) || ''), detail: { store: out.store || '', status: out.status || '', rel: out.path || out.rel || '', uid: out.uid || '', source: card.source || '' } })
      } else if (out && out.duplicate) {
        logActivity(root, { ip: localIPv4(), agent: _who, action: 'dedup', title: card.title, target: out.duplicate.path || '', kind: out.duplicate.kind || card.kind || '', card_key: out.duplicate.uid || '', session: String((opts && opts.session) || ''), ok: true, detail: { duplicate_path: out.duplicate.path || '', duplicate_uid: out.duplicate.uid || '', source: card.source || '' } })
      }
    } catch { /* 忽略 */ }
    if (out && out.ok && shouldPushToCloud()) {
      pushCardToCloud({ title: card.title, kind: card.kind, body: card.body, source: card.source, space: out.space || '', visibility: out.visibility || card.visibility || '' })
        .then((r) => {
          if (r && r.ok) {
            // skipped 也算同步完成：云端已有同内容，标记后前端就不该再灰着
            try { markCloudSynced(root, out.path || out.rel) } catch { /* 标记失败不影响数据 */ }
            logCapture('system', 'created', '已同步到云端' + (r.skipped ? '（云端已有，跳过）' : ''), { title: shortTitle(card.title), path: out.path || out.rel || '' })
            // 推送成功时顺带消费队列积压（渐进式，不集中爆发）
            flushQueue().then((f) => {
              if (f && f.sent > 0) logCapture('system', 'created', '补推队列：又同步了 ' + f.sent + ' 张到云端', { title: `云端补推队列（${f.sent} 张）` })
            }).catch(() => { /* 忽略 */ })
          } else if (r && r.error && r.error !== 'not-cloud') {
            // 失败入队：等云端恢复后由 flushQueue 补推（本地已保存，不会丢）
            const q = enqueueFailedPush({ title: card.title, kind: card.kind, body: card.body, source: card.source }, r.error)
            logCapture('system', 'warn', '云端同步失败（本地已保存' + (q && q.ok ? '，已进补推队列' : '') + '）：' + r.error)
          }
        })
        .catch(() => { /* 旁路失败不影响任何事 */ })
    }
    return out
  }

  const runCapture = async (agent, job) => {
    const sessionId = agent?.session?.id ?? agent?.id ?? 'unknown'
    const events = Array.isArray(job?.events) ? job.events : []
    try {
      const cfg = settings.get() ?? {}
      if (cfg.enabled === false || cfg.autoCapture === false) return
      // 本会话实际使用的库（#15）：会话工作区命中 vaultProfiles[].match.workspace 时写进对应项目库。
      // v2：否则写进 **DSH 自己的空间**（dsh.db），不再往主库插 —— 主库（memory-eternal）是业主的库。
      const sessionRoot = vaultDir(sessionWorkspace(agent))
      const dshSpace = ensureHostSpace(vaultDir(), 'dsh')
      const root = sessionRoot === vaultDir() && dshSpace.ok ? dshSpace.root : sessionRoot
      if (root !== vaultDir()) syncAudit(root)
      const llm = ctx.get('llm')
      // 水位从 0 开始的那一轮（重启后同一会话的第一轮）会把整段历史切进来——
      // 只取尾部，避免一次超大 LLM 调用（超上下文/超时）。
      const raw = extractLastTurn(events)
      const text = raw.length > CAPTURE_TEXT_MAX ? raw.slice(-CAPTURE_TEXT_MAX) : raw
      logCapture(sessionId, 'listen', `会话事件 ${events.length} 条 → 有效对话 ${text.length} 字${raw.length > text.length ? '（超长已截尾）' : ''}`, { preview: preview(text) })
      // 噪声闸门（P0）：extractLastTurn 已剥掉运行时注入（环境快照 / team 广播 / 工具说明），
      // 这里再判一次「剥完还有没有真实内容」——只有注入残留的轮次不进 LLM、不写卡。
      if (!hasUsableContent(text)) {
        logCapture(sessionId, 'skip', `有效内容不足：剥离运行时注入后只剩 ${text.trim().length} 字（多为环境快照 / 广播 / 工具说明）`, { preview: preview(text) })
        return
      }
      if (text.length < (cfg.captureMinChars ?? 120)) {
        logCapture(sessionId, 'skip', `内容太短：${text.length} < ${cfg.captureMinChars ?? 120} 字（调小「捕获最小长度」可放宽）`, { preview: preview(text) })
        return
      }
      // 会话冷却：同一会话频繁收尾时避免每轮都烧一次 LLM。
      const cooldown = Number(cfg.captureCooldownMs ?? 60000) || 0
      const lastAt = lastCaptureAt.get(sessionId) ?? 0
      if (cooldown > 0 && Date.now() - lastAt < cooldown) {
        logCapture(sessionId, 'skip', `冷却中：距上次沉淀 ${Math.round((Date.now() - lastAt) / 1000)}s < ${Math.round(cooldown / 1000)}s`, { preview: preview(text) })
        return
      }
      // 日配额：防止一次大扫荡烧光 token（只统计真正写卡/追加的次数）。
      if (!underDailyQuota(cfg.maxCardsPerDay)) {
        logCapture(sessionId, 'skip', `日配额已满（24h 已写 ${quotaUsed()} 张 / 上限 ${cfg.maxCardsPerDay ?? 1000}）`, { preview: preview(text) })
        return
      }
      lastCaptureAt.set(sessionId, Date.now())
      // 成本控制：distillEnabled=false 时不调 LLM，直接存原文卡（零蒸馏成本）
      const source = DSH_AGENT
      if (cfg.distillEnabled === false || !llm) {
        const rawTitle = deriveTitle(text)
        const rawKind = guessRawKind({ title: rawTitle, body: text })
        const rawCardTitle = rawTitle.length >= 6 && !looksTruncated(rawTitle) ? rawTitle : '对话原文记录'
        const out = await captureCardThenPush(root, {
          kind: rawKind,
          title: rawCardTitle,
          tags: ['raw'],
          body: text,
          source,
          status: resolveAuditStatus(cfg, rawKind, source || 'unknown'),
          submittedBy: source || 'unknown',
          severity: 'info',
          reason: 'AI 自动沉淀（原文卡）',
        }, { threshold: cfg.dedupThreshold })
        const rawT = cardTitleOf(out) || shortTitle(preview(text))
        if (out.ok) {
          countWrite()
          logCapture(sessionId, 'created', `原文卡「${rawT}」（蒸馏已关闭）`, { path: out.path ?? out.rel, kind: rawKind, title: rawT, preview: preview(text) })
        } else if (out.duplicate) {
          countWrite()
          // 追加的目标是**已存在的那张卡**：标题按路径反查，读不到就退回草稿标题
          const dupT = (await titleAtPath(root, out.duplicate.path)) || rawT
          logCapture(sessionId, 'appended', `追加更新「${dupT}」（与已有卡重复）`, { path: out.duplicate.path, kind: rawKind, title: dupT, preview: preview(text) })
        } else logCapture(sessionId, 'fail', `写卡失败：${out.reason || out.error || '未知原因'}`, { title: rawT, preview: preview(text) })
        return
      }
      // 候选路由：显式配置优先，其余按注册顺序兜底（多 provider 下 providers[0] 可能是没配 key 的官方 provider → issue #3）。
      // issue #42 ②：跟随当前会话（best-effort）。DSH 不保证会话对象暴露 route，读不到就回退显式配置，
      // 并把「嗅探到哪一步」记进日志 —— 以后要补适配时有据可查，而不是靠猜。
      let routeOpts = { provider: cfg.captureProvider, model: cfg.captureModel, firstOnly: cfg.captureFirstOnly === true }
      if (cfg.captureFollowSession === true) {
        try {
          const sr = await sessionRouteFrom(agent)
          if (sr && sr.provider) {
            routeOpts = { ...routeOpts, provider: sr.provider, model: sr.model || '' }
            logCapture(sessionId, 'boot', `蒸馏路由跟随当前会话：${sr.provider}${sr.model ? '/' + sr.model : ''}（来源 ${sr.from}）`)
          } else if (!followSessionWarned) {
            followSessionWarned = true
            logCapture(sessionId, 'warn', '「跟随当前会话」已开启，但这一轮的会话对象里读不到 provider/model（DSH 未暴露）→ 本次回退到显式配置；若长期如此请反馈，我按实际字段补适配')
          }
        } catch { /* 探测失败一律回退配置 */ }
      }
      let routes = await routeCandidates(llm, routeOpts)
      // issue #47：近期「不守 JSON」的模型排到后面（不删除，全部命中过则原顺序兜底）
      try {
        const st = await import('./lib/model-strikes.js')
        const strikes = st.recentModelStrikes(process.env)
        if (Object.keys(strikes).length) {
          const before = routes.map((r) => r.provider + '/' + r.model).join(' → ')
          routes = st.rankRoutesByStrikes(routes, strikes)
          const after = routes.map((r) => r.provider + '/' + r.model).join(' → ')
          if (after !== before) logCapture(sessionId, 'boot', `蒸馏候选已调整（近期不守 JSON 的模型排后）：${before} → ${after}`)
        }
      } catch { /* 记录读不到就按原顺序 */ }
      if (!routes.length) { logCapture(sessionId, 'fail', '取不到模型路由（llm.listProviders 为空）'); return }
      // 语义去重近邻：把已有卡片索引喂给模型，让模型决定新建 vs 追加。
      // 成本控制：dedupByLLM=false 时跳过喂 LLM 的近邻采样（纯词法去重兜底）。
      const draft = { title: '', body: text.slice(0, 400) }
      const neighbors = cfg.dedupByLLM === false ? [] : await pickNeighbors(root, draft, 8)
      let route = routes[0]
      let result = null
      let failure = null          // 主失败 = **第一个**候选的失败（通常是显式配置的那个，信息量最大）
      const failures = []         // 全部候选的失败，用于汇总上报（#18 根因 2）
      const maxTokens = Number(cfg.captureMaxTokens) || DEFAULT_CAPTURE_MAX_TOKENS
      const captureT0 = Date.now()
      let llmCalls = 0
      for (let i = 0; i < routes.length; i++) {
        route = routes[i]
        // issue #48：超时不再硬编码 45s（本地 30B 冷启动 40–60s 必超时），且超时后**同候选**用更长超时重试一次。
        const baseTimeout = Math.max(5000, Number(cfg.captureTimeoutMs) || 60000)
        const isTimeoutFailure = (x) => /ABORTED|TIMEOUT|ETIMEDOUT|aborted/i.test(String((x && (x.code + ' ' + x.message)) || ''))
        // issue #51：把真实会话 id 透传给 LLM（opencode-go 网关靠它注入 x-opencode-session，
        // 缺了首跳固定 400 MissingSessionID）。同一会话的蒸馏请求也因此能被网关按会话归并。
        const attempt = (budget, ms) => { llmCalls++; return summarizeTurnDetailed(llm, route, text, { signal: AbortSignal.timeout(ms), existing: neighbors, maxTokens: budget, sessionId, language: cfg.captureLanguage || 'auto' }) }
        let detailed = await attempt(maxTokens, baseTimeout)
        if (detailed.failure && isTimeoutFailure(detailed.failure)) {
          const longer = Math.min(Math.max(Math.round(baseTimeout * 2.5), baseTimeout + 30000), 180000)
          logCapture(sessionId, 'listen', `蒸馏超时（${route.provider}/${route.model}）：可能是模型冷启动 → 以 ${Math.round(longer / 1000)}s 超时重试同一候选`)
          detailed = await attempt(maxTokens, longer)
        }
        // #18 建议 3 + #24：撞输出上限不是「模型坏了」，把上限一路翻倍到 schema 上限。
        // 旧实现只翻倍**一次**：1200 → 2400 仍不够就照样退成原文卡，尽管 4000 本来装得下
        // （issue #24 里 9 次失败中有一半正是被这一限制吃掉的）。
        // #48：JSON 被截断（TRUNCATED_OUTPUT）与 MAX_TOKENS 同类处理 —— 靠加倍预算而不是换模型
        const truncLike = (x) => Boolean(x && (x.code === 'MAX_TOKENS' || x.code === 'TRUNCATED_OUTPUT'))
        let prevBudget = maxTokens
        for (const bigger of maxTokenLadder(maxTokens)) {
          if (!truncLike(detailed.failure)) break
          logCapture(sessionId, 'listen', `输出撞到上限（${detailed.failure.code}，maxTokens=${prevBudget}）→ 以 ${bigger} 重试同一候选（${route.provider}/${route.model}）`)
          detailed = await attempt(bigger, baseTimeout)
          prevBudget = bigger

        }
        if (detailed.card !== undefined) { result = detailed.card; failure = null; break }
        if (detailed.failure) {
          const f = { ...detailed.failure, provider: route.provider, model: route.model }
          // 「模型回了散文」要记住：下次选路把它排到最后，别每轮都先白烧一次（issue #47）
          if (f.code === 'MODEL_NOT_JSON') {
            try { const st = await import('./lib/model-strikes.js'); st.recordModelStrike(process.env, route, f.code) } catch { /* 记不下来不影响主流程 */ }
          }
          failures.push(f)
          // 只保留第一个：旧实现每轮覆盖，最终上报的是**最后一个兜底候选**的错误，
          // 真正有信息量的主因被彻底丢弃（#18 根因 2）。
          if (!failure) failure = f
          const more = i < routes.length - 1
          logCapture(sessionId, 'fail', `蒸馏调用失败（${route.provider}/${route.model}）：${f.code} ${f.message}${more ? ' → 换下一个 provider 重试' : ''}`)
          if (more) continue
        }
        break // skip（太短 / 不值得保存）或没有更多候选
      }
      // 账本：记下这次沉淀的真实开销（输入字符 / LLM 调用次数 / 输出字符），失败也记（便于看失败率与白烧次数）
      try {
        recordLedger(root, {
          kind: 'capture',
          session: sessionId,
          charsIn: String(text || '').length,
          chars: result ? JSON.stringify(result).length : 0,
          llmCalls,
          provider: route.provider,
          model: route.model,
          ms: Date.now() - captureT0,
          ok: !!result,
          note: failure ? failure.code : '',
        })
      } catch { /* 账本失败不影响沉淀主流程 */ }
      // 真失败要亮红并进提示段：此前只有笼统的「蒸馏无输出」，真实原因（如缺凭证）完全不可见。
      if (failure) { health.fail(humanizeDistillFailure(failure)); touchPrompt() }
      // 主因 + 兜底候选失败汇总：卡片 reason 与 created 日志都用这个，避免把排查者引向错误方向。
      const why = failure ? describeDistillFailure(failure, failures) : '无可用产出'
      if (!result) {
        // 蒸馏失败不能让内容白丢：退成原文卡（与「关闭蒸馏」同一条降级路径）。
        const rawTitle = deriveTitle(text)
        const rawKind = guessRawKind({ title: rawTitle, body: text })
        const rawCardTitle = rawTitle.length >= 6 && !looksTruncated(rawTitle) ? rawTitle : '对话原文记录'
        const raw = await captureCardThenPush(root, {
          kind: rawKind,
          title: rawCardTitle,
          // 蒸馏失败产出的原文卡与被批准的噪声卡是审核中心的主要污染源（#15 评论）：
          // 打上独立 tag，便于按 tag 过滤 / 批量处理，不再和正常卡混作一团。
          tags: ['raw', 'distill-failed'],
          body: text,
          source,
          // 蒸馏失败必须进审核：即使全局 auditMode=none，失败兜底的原文卡也不能直接入库
          status: 'pending',
          submittedBy: source,
          severity: 'info',
          reason: `AI 自动沉淀（蒸馏无输出 → 原文卡兜底；主因：${why}）`,
        }, { threshold: cfg.dedupThreshold })
        const rawT = cardTitleOf(raw) || shortTitle(preview(text))
        if (raw.ok) {
          countWrite()
          logCapture(sessionId, 'created', `蒸馏失败（${why}）→ 原文卡「${rawT}」兜底`, { path: raw.path ?? raw.rel, kind: rawKind, model: route.model, title: rawT, preview: preview(text) })
        } else if (raw.duplicate) {
          countWrite()
          const dupT = (await titleAtPath(root, raw.duplicate.path)) || rawT
          logCapture(sessionId, 'appended', `追加更新「${dupT}」（蒸馏无输出 + 与已有卡重复）`, { path: raw.duplicate.path, model: route.model, title: dupT, preview: preview(text) })
        } else logCapture(sessionId, 'fail', `蒸馏无输出，且兜底原文卡也失败：${raw.reason || raw.error || '未知原因'}`, { model: route.model, preview: preview(text) })
        return
      }
      // issue #64：append_to 的结果没有 save 字段，必须先判 append_to，再判 save。
      // 反过来写会让「追加到已有卡」永远走进「模型判定不值得保存」被静默跳过。
      if (result.append_to) {
        // 模型判定属于已有卡 → 追加更新记录，不新建（boujoy 语义）。
        // 模型常把「标题派生的裸 slug」当成 path 返回（不带 kind 根目录、不带 .md），
        // 直接拿它调 appendUpdate 必然落空 → 抛「卡片不存在」→ 整轮沉淀被记成异常、内容白丢。
        // 现在先归一成库里真实的 path 再追加。
        const appendTarget = resolveCardPath(root, result.append_to) || result.append_to
        try {
          await captureUpdate(root, appendTarget, result.update, { threshold: cfg.dedupThreshold })
          countWrite()
          // 操作对象是已有卡：优先反查它的标题，读不到再用这次追加的内容开头兜底
          const appT = (await titleAtPath(root, appendTarget)) || shortTitle(result.update) || shortTitle(result.title) || shortTitle(preview(text))
          logCapture(sessionId, 'appended', `追加更新「${appT}」（模型判定属于已有卡）`, { path: appendTarget, model: route.model, title: appT, preview: preview(text) })
          return
        } catch (err) {
          // 目标卡确实不存在（被删/被合并/模型给了别的库的 path）：**不丢内容**，
          // 降级成新建卡继续走下面的流程，并把原因记成 warn 而不是 fail。
          if (!String((err && err.message) || '').startsWith('卡片不存在')) throw err
          logCapture(sessionId, 'warn', `追加目标不存在（${result.append_to}）→ 改为新建卡片，内容不丢弃`, { model: route.model, preview: preview(text) })
          const fbBody = String(result.update || '').trim()
          result.body = fbBody
          result.title = result.title || deriveTitle(fbBody)
          result.kind = result.kind || guessRawKind({ title: result.title, body: fbBody })
          result.save = true
        }
      }
      if (result.save !== true) { logCapture(sessionId, 'skip', '模型判定不值得保存', { model: route.model, preview: preview(text) }); return }
      const card = {
        kind: result.kind,
        title: result.title,
        tags: result.tags,
        body: result.body,
        source: DSH_AGENT,
        status: resolveAuditStatus(cfg, result.kind, DSH_AGENT),
        submittedBy: DSH_AGENT,
        severity: 'info',
        reason: 'AI 自动沉淀（蒸馏卡）',
      }
      // 偏好类查询（“我平时喜欢…”）在正文里往往只有一句，蒸馏可能丢掉；零成本补一段可检索摘要
      const prefs = preferenceLines(text)
      if (prefs.length) {
        card.body = String(card.body || '') + '\n\n偏好摘要：\n- ' + prefs.join('\n- ')
        card.tags = [...(Array.isArray(card.tags) ? card.tags : []), 'preference']
      }
      const out = await captureCardThenPush(root, card, { threshold: cfg.dedupThreshold })
      const newT = cardTitleOf(out) || shortTitle(card.title) || shortTitle(preview(text))
      if (out.ok) {
        countWrite()
        logCapture(sessionId, 'created', `新卡「${newT}」（${card.status === 'approved' ? '已入库' : '待审核'}）`, { path: out.path ?? out.rel, kind: card.kind, model: route.model, title: newT, preview: preview(text) })
        return
      }
      if (out.duplicate) {
        // 词法兜底：高度相似 → 追加更新记录而不是再建一张重复卡。
        await captureUpdate(root, out.duplicate.path, `${result.title}：${result.body.slice(0, 400)}`, {
          threshold: cfg.dedupThreshold,
        })
        countWrite()
        const lexT = (await titleAtPath(root, out.duplicate.path)) || shortTitle(result.title) || newT
        logCapture(sessionId, 'appended', `追加更新「${lexT}」（词法去重命中）`, { path: out.duplicate.path, model: route.model, title: lexT, preview: preview(text) })
        return
      }
      logCapture(sessionId, 'fail', `写卡失败：${out.reason || out.error || '未知原因'}`, { title: newT, preview: preview(text) })
    } catch (error) {
      logCapture(sessionId, 'fail', `异常：${error?.message || error}`)
      console.error('[memory-eternal] capture failed:', error)
    } finally {
      // 运行期间若又累积了新事件，保留队列给下一轮 run 处理，避免丢事件。
      if (pending.get(sessionId) === job) pending.delete(sessionId)
    }
  }

  const lastSeqs = new Map() // sessionId -> 已处理到的 seq 水位
  // 最近活跃会话：sessionPrompt 分段的 text 是「每次装配时求值」的函数，但装配上下文只给 scope，
  // 不一定带 sessionId。所以这里用事件钩子兜底记录一个「最近会话」，供工作区注入使用。
  let activeSession = ''
  const lastTouched = new Map() // sessionId -> 上次监听时间（用于清理，避免 Map 无界增长）
  // 轮次计数：inbox/claimed 每轮必发（不依赖 turn-stopping），两个计数器对不上
  // 就说明收尾事件没到——这是「监听器整个没被调用」这类静默死亡的兜底探测。
  let turnsStarted = 0
  let turnsStopped = 0
  // 滑动窗口用的时间戳（旧版只留累积计数，导致误报+漏报，见 lib/stall.js）
  const claimedAt = []
  const stoppedAt = []
  const stamp = (arr) => { arr.push(Date.now()); if (arr.length > MAX_STAMPS) arr.shift() }
  ctx.on('agent/inbox/claimed', () => { turnsStarted += 1; stamp(claimedAt) })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    turnsStopped += 1
    stamp(stoppedAt)
    const sessionId = agent?.session?.id ?? agent?.id ?? 'unknown'
    if (sessionId && sessionId !== 'unknown') activeSession = sessionId
    try {
      const api = sessionEventApi(agent?.session)
      const first = !lastTouched.has(sessionId)
      const all = sessionEvents(agent?.session)
      // 水位默认 -1：新会话「已处理到」的位置在第一条事件之前，seq 0 不该被跳过。
      const lastSeq = lastSeqs.get(sessionId) ?? -1
      const fresh = sliceNewEvents(all, lastSeq)
      if (all.length) lastSeqs.set(sessionId, Math.max(lastSeq, all[all.length - 1].seq ?? lastSeq))
      // 每个会话第一次收尾留一条接入记录：接口名 + 事件数 + 新增数。
      // 这样「面板一条都没有」只会意味着监听器没跑，而不是看不出所以然。
      if (first) {
        logCapture(sessionId, api ? 'listen' : 'fail', api
          ? `会话接入：事件接口 ${api}，事件 ${all.length} 条，新增 ${fresh.length} 条`
          : '会话对象没有事件接口（events/ownEvents/snapshotEvents 都不认识）——DSH 改了接口，需要适配')
      }
      lastTouched.set(sessionId, Date.now())
      if (fresh.length) scheduleCapture(agent, fresh)
      // 1 天没动静的会话水位清理掉（长跑进程里会话数会一直涨）。
      if (lastTouched.size > 200) {
        const cut = Date.now() - 86400000
        for (const [id, t] of lastTouched) {
          if (t < cut) { lastTouched.delete(id); lastSeqs.delete(id); lastCaptureAt.delete(id) }
        }
      }
    } catch (error) {
      // 监听器里抛异常等于管线静默死亡（页面只表现为「一直不写卡」）——记进日志。
      logCapture(sessionId, 'fail', `监听异常：${error?.message || error}`)
      console.error('[memory-eternal] turn-stopping listener failed:', error)
    }
  })

  // -- 2. 自动召回：systemPrompt 分段 + memory_recall 工具 -----------------
  ctx.effect(() => {
    let disposeSection = null
    const refresh = (cfg) => {
      if (disposeSection) {
        const dispose = disposeSection
        disposeSection = null
        dispose()
      }
      if (!cfg || cfg.enabled === false || cfg.autoRecall === false) return
      const text = [
        '你拥有一个本地「记忆核心」（SQLite 知识库，位于 ' + vaultDir() + '）。',
        '规则：',
        '1. 每轮对话结束后，值得长期复用的内容会被自动沉淀成知识卡，你无需询问用户、也无需手动保存。',
        '2. 当任务需要项目背景、历史决策、之前讨论过的方案或领域知识时，先调用 memory_recall 检索相关卡片，再作答。',
        '3. 若检索结果为空，就诚实说明当前记忆库没有相关内容，不要编造。',
        '4. 知识卡存储在 SQLite 数据库中（memory-eternal.db），**禁止**用文件工具直接读写 vault 目录下的任何文件。沉淀记忆必须通过 memory_recall 工具或 /api/write API。',
        '5. 若下方出现「自动沉淀异常」，必须在本次回复的第一句用中文转述该异常并提醒用户处理，不要自行猜测或尝试修复。',
        '6. 已批准的技能卡（kind=skill）记录本机实际可用的技能；需要某技能时先 memory_recall 查询「技能名/技能用途」，再用 skill 工具加载同名技能。技能卡只是索引与说明，不替代 skill 工具，也不代表技能已启用。',
        // 审核红线（主上 2026-09-12 强制要求）：只在审核真正生效时注入。
        ...((cfg.auditMode ?? 'all') === 'none' ? [] : [
          '7. **审核红线（强制）**：写卡一律停在 pending，由用户在「审核中心」审批。**禁止**调用 /api/audit/approve 或 /audit/reject 代替用户审批，也不得用任何等价方式绕过审核；用户说「记录一下 / 增加记忆」不等于允许免审入库。需要立刻可用时，写卡后明确告知用户「已进审核中心，待批准」。',
        ]),
        // 凭证取用提示（用户自己填的整句，见 Config.secretHint）：只在填了非空值时注入。
        // 为什么走 systemPrompt 而不是「往卡里写值」：密钥的**值**入库会被每次召回带进模型
        // 上下文（card.summary = 正文前 200 字，召回默认取前 130 字），而 agent 真正需要的
        // 只是「去哪取、怎么取」——这句负责**触发**，目录卡负责细节，值留在本机凭据库。
        ...((cfg.secretHint || '').trim() ? [String(cfg.secretHint).trim()] : []),
      ].join('\n')
      // 异常提示：沉淀管线坏了，靠这一句把消息送到用户面前（不依赖用户去翻页面）。
      const h = health.snapshot()
      const alert = h.ok ? '' : [
        '',
        '⚠ 自动沉淀异常（记忆核心 memory-eternal）——' + h.reason,
        '（发生时间：' + new Date(h.since).toLocaleString() + '。请在回复第一句提醒用户：自动沉淀异常 + 上述原因；'
          + '并可提示用户打开 设置→记忆→用量/今日 查看「自动沉淀日志」；若原因含 AUTH/401 等鉴权失败，请更新对应 provider 的 Key 或换模型；若明确是接口/版本不匹配，再更新 memory-eternal 插件。）',
      ].join('\n')
      disposeSection = ctx.systemPrompt.section({
        name: 'memory-eternal: auto-recall',
        order: 600,
        text: text + alert,
      })
    }
    refreshPrompt = refresh
    refresh(settings.get())
    const unwatch = settings.watch(refresh)
    return () => {
      if (refreshPrompt === refresh) refreshPrompt = null
      if (typeof unwatch === 'function') unwatch()
      if (disposeSection) disposeSection()
    }
  }, 'memory-eternal: recall section')

  // -- 2b. 核心记忆：每次会话强制注入（不依赖 autoRecall / 工具调用） ---------
  ctx.effect(() => {
    let disposeSection = null
    let timer = null
    let alive = true
    let lastText = ''
    const clearSection = () => {
      if (!disposeSection) return
      const dispose = disposeSection
      disposeSection = null
      dispose()
    }
    const refresh = async () => {
      try {
        const cfg = settings.get() ?? {}
        if (cfg.enabled === false || cfg.coreMemoryEnabled === false) { clearSection(); lastText = ''; return }
        const { coreMemoryPrompt } = await import('./lib/core-memory.js')
        // 核心记忆分「私有 / 共用」（2026-12-14 业主口径）：
        //   · 私有 = 本宿主自己的空间（dsh），读全部已批准 core 卡；
        //   · 共用 = 主库 + 其它宿主空间里 **visibility=public** 的已批准 core 卡（业主批过才共享）。
        // 以前只读 vaultDir() 一个库 → 别的宿主写的私有核心会被自己读到，而共用核心反而读不到。
        const coreTargets = []
        let ownRoot = ''
        try {
          const own = ensureHostSpace(vaultDir(), 'dsh')
          if (own.ok && own.root) { ownRoot = own.root; coreTargets.push({ space: 'dsh', root: own.root, visibility: '' }) }
        } catch { /* 没权限就只读公共 */ }
        const main = vaultDir()
        if (!ownRoot || path.resolve(main) !== path.resolve(ownRoot)) {
          coreTargets.push({ space: 'memory-eternal', root: main, visibility: 'public' })
        }
        try {
          for (const a of listAgents(vaultDir())) {
            if (a.revokedAt || a.name === 'dsh') continue
            const d = agentSpaceRoot(a.name)
            if (d.exists) coreTargets.push({ space: a.name, root: d.root, visibility: 'public' })
          }
        } catch { /* 注册表读不到：只给主库公共 */ }
        const out = await coreMemoryPrompt(coreTargets, {
          enabled: true,
          limit: cfg.coreMemoryLimit,
          maxChars: cfg.coreMemoryMaxChars,
        })
        if (!alive) return
        if (!out.text) { clearSection(); lastText = ''; return }
        if (out.text === lastText) return
        lastText = out.text
        clearSection()
        disposeSection = ctx.systemPrompt.section({
          name: 'memory-eternal: core-memory',
          order: 120,
          text: out.text,
        })
      } catch { /* 核心记忆失败不能影响普通对话 */ }
    }
    refresh()
    timer = setInterval(refresh, 5000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => {
      alive = false
      if (timer) clearInterval(timer)
      clearSection()
    }
  }, 'memory-eternal: core memory section')

  // -- 2b-2. 会话工作区：按会话注入草稿（**不是知识**，见 lib/working-memory.js）----
  // text 传函数：每次装配时求值，所以同一个进程里多个会话各自拿到自己的那份，
  // 且内容随时改写立刻生效（不需要 settings.watch 触发重建）。
  ctx.effect(() => {
    const sessionOfScope = (context) => {
      try {
        const s = context && context.scope
        if (!s) return ''
        return String(s.session?.id || s.id || s.sessionId || '')
      } catch { return '' }
    }
    const dispose = ctx.systemPrompt.section({
      name: 'memory-eternal: working',
      order: 122,
      text: (context) => {
        try {
          const cfg = settings.get() ?? {}
          if (cfg.enabled === false || cfg.workingMemoryEnabled === false) return ''
          const sid = sessionOfScope(context) || activeSession
          if (!sid) return ''
          return workingPrompt(sid)
        } catch { return '' }
      },
    })
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'memory-eternal: working section')

  // -- 2c. 关注摘要：默认关闭；开启后按间隔抓取，只把「还没送过」的那一份推一轮 ----
  // 送达方式与核心记忆一致：systemPrompt 分段。不新增宿主能力，也不往会话里插消息。
  ctx.effect(() => {
    let disposeSection = null
    let timer = null
    let alive = true
    let lastText = ''
    const clearSection = () => {
      if (!disposeSection) return
      const dispose = disposeSection
      disposeSection = null
      dispose()
    }
    const render = async () => {
      try {
        const cfg = settings.get() ?? {}
        if (cfg.enabled === false || cfg.newsDigestEnabled !== true) { clearSection(); lastText = ''; return }
        const { readDigest, digestPrompt } = await import('./lib/news-digest.js')
        const d = await readDigest(vaultDir())
        if (!alive) return
        // 没有新内容、或这一份已经被某一轮消费过 → 不注入（宁可不提，也不反复念旧闻）
        if (!d || !Array.isArray(d.items) || !d.items.length || Number(d.consumedAt) >= Number(d.generatedAt)) {
          clearSection(); lastText = ''
          return
        }
        const text = digestPrompt(d, { maxItems: Number(cfg.newsDigestMaxItems) || 5 })
        if (!text) { clearSection(); lastText = ''; return }
        if (text === lastText) return
        lastText = text
        clearSection()
        disposeSection = ctx.systemPrompt.section({ name: 'memory-eternal: news-digest', order: 130, text })
      } catch { /* 摘要失败绝不能影响正常对话 */ }
    }
    const tick = async () => {
      const cfg = settings.get() ?? {}
      if (cfg.enabled === false || cfg.newsDigestEnabled !== true) { await render(); return }
      try {
        const { readDigest, buildDigest } = await import('./lib/news-digest.js')
        const d = await readDigest(vaultDir())
        const intervalMs = Math.max(30, Number(cfg.newsDigestIntervalMinutes) || 720) * 60000
        if (!d || Date.now() - (Number(d.generatedAt) || 0) >= intervalMs) {
          await buildDigest(vaultDir(), {
            windowHours: Math.max(1, Math.round(intervalMs / 3600000)),
            maxItems: Number(cfg.newsDigestMaxItems) || 5,
          })
        }
      } catch { /* 抓取失败就等下一个周期，不打扰用户 */ }
      await render()
    }
    tick()
    timer = setInterval(tick, 60000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    // 一轮会话开始 = 这份摘要已经进过 systemPrompt，标记消费，下一轮不再重复。
    const onClaim = async () => {
      try {
        const { readDigest, consumeDigest } = await import('./lib/news-digest.js')
        const d = await readDigest(vaultDir())
        if (d && Number(d.generatedAt) > Number(d.consumedAt || 0)) await consumeDigest(vaultDir(), d.generatedAt)
      } catch { /* ignore */ }
    }
    if (typeof ctx.on === 'function') ctx.on('agent/inbox/claimed', onClaim)
    return () => {
      alive = false
      if (timer) clearInterval(timer)
      if (typeof ctx.off === 'function') { try { ctx.off('agent/inbox/claimed', onClaim) } catch { /* 已卸载 */ } }
      clearSection()
    }
  }, 'memory-eternal: news digest section')

  // toolsRegistered 只在**真的注册成功**后置真：/config 与 /diagnostics 都读它，不能把
  // 「尝试过」当成「已注册」——注册抛错时用户看到 registered 却依然没有工具，比静默更难排查（#54）。
  // toolsAttempted 只负责挡住重复尝试（晚到回调可能被重放）。
  let toolsAttempted = false
  let toolsRegistered = false
  const registerMemoryToolsNow = (tools) => {
    tools.register(defineTool({
      name: 'memory_recall',
      description:
        '从本地记忆核心（Markdown 知识库）检索相关知识卡。需要项目背景、历史决策、之前讨论过的方案、' +
        '或领域知识时调用；返回最相关的卡片摘要。也会命中已批准的技能卡：需要某技能时先查这里，再用 skill 工具加载同名技能。' +
        '用 query 描述要找的内容，支持中文整词与字符片段检索。' +
        '需要 API key / token / 令牌等**凭证**时也先查这里（查「密钥 目录」）：记忆里存的是目录' +
        '（名字、存放位置、取用命令），**值不在记忆库里**，请按卡片给的本机命令取用，不要直接读凭据文件。',
      parameters: {
        query: { type: 'string', required: true, description: '检索关键词或自然语言描述，如「数据库选型」「用户偏好」' },
        limit: { type: 'number', description: '返回卡片数上限，默认 5' },
        scope: { type: 'string', description: '可选作用域：库名（vaultProfiles 里的 name）、路径前缀，或 all 跨全部库聚合；留空 = 当前激活库' },
      },
      output: {
        schema: { type: 'string' },
        render(_a, v) { return [{ type: 'text', text: v }] },
      },
      timeoutMs: 20000,
      // 第二个参数是 ToolRunContext（含 caller agent）—— 用它取会话工作区，
      // 让「当前库」也按项目路由，而不是永远落在进程 cwd 对应的库（#15）。
      async execute(args, exec) {
        const cfg = settings.get() ?? {}
        if (!cfg.enabled) return '（记忆核心已禁用）'
        const query = String(args.query || '').trim()
        if (!query) return '（未提供检索词）'
        const workspace = sessionWorkspace(exec && exec.agent)
        const cfg2 = settings.get() ?? {}
        const defLimit = Number(cfg2.recallLimit) || 5
        const defLen = Number(cfg2.recallSummaryLen) || 130
        const includeBody = cfg2.recallIncludeBody === true
        const limit = Math.min(Math.max(Number(args.limit) || defLimit, 1), 20)
        // 作用域（#10）：留空 = 当前激活库；all = 跨库聚合；库名 = 指定 profile；路径前缀 = 命中多个库
        const scope = String(args.scope || '').trim()
        const roots = vaultRoots(workspace)
        // v2 联邦（宿主视角）：自己的空间（含私有）+ 主库与其它空间的**公共卡**。
        const fedTargets = () => {
          const out = []
          const main = vaultDir(workspace)
          try {
            const dsh = ensureHostSpace(vaultDir(), 'dsh')
            if (dsh.ok && dsh.root) out.push({ name: 'dsh', root: dsh.root })
          } catch { /* 没权限就算了，下面还有主库 */ }
          out.push({ name: 'memory-eternal', root: main, visibility: 'public' })
          try {
            for (const a of listAgents(vaultDir())) {
              if (a.revokedAt || a.name === 'dsh') continue
              const d = agentSpaceRoot(a.name)
              if (d.exists) out.push({ name: a.name, root: d.root, visibility: 'public' })
            }
          } catch { /* 注册表读不到：只给主库公共 */ }
          return out
        }
        let targets = fedTargets()
        let scoped = false
        if (scope) {
          const want = scope.toLowerCase()
          const pool = () => {
            const seen = new Set(roots.map((r) => r.root))
            return roots.concat(fedTargets().filter((t) => !seen.has(t.root)))
          }
          if (want === 'all') {
            targets = pool()
            scoped = true
          } else {
            const all = pool()
            const byName = all.filter((r) => String(r.name || '').toLowerCase() === want)
            const prefix = scope.replace(/\\/g, '/').toLowerCase()
            const byPath = all.filter((r) => r.root.replace(/\\/g, '/').toLowerCase().startsWith(prefix))
            targets = byName.length ? byName : byPath
            if (!targets.length) {
              return `未找到匹配「${scope}」的记忆库。可用：${all.map((r) => r.name || r.root).join('、')}（也可用 scope="all" 跨库检索）`
            }
            scoped = true
          }
        }
        const multi = scoped || targets.length > 1
        let hits = []
        for (const target of targets) {
          try {
            // 别人的空间只取公共卡（visibility 过滤在 SQL 里，project 卡永远 private）
            const part = await search(target.root, query, { limit, minScore: 2, visibility: target.visibility || '' })
            for (const h of part) hits.push(multi ? { ...h, vault: target.name || target.root } : h)
          } catch { /* 单个库失败不影响其它库 */ }
        }
        if (multi) hits = hits.slice(0, limit)
        if (hits.length === 0) {
          recordLedger((targets[0] && targets[0].root) || vaultDir(workspace), { kind: 'recall', results: 0, chars: 0, note: query.slice(0, 120) })
          // 无命中也记：这类日志最能说明"召回为什么没帮上忙"
          try { logActivity((targets[0] && targets[0].root) || vaultDir(workspace), { ip: localIPv4(), agent: 'memory_recall', action: 'recall-miss', title: query.slice(0, 200) }) } catch { /* 忽略 */ }
          return `记忆库中没有与「${query}」相关的内容。`
        }
        const lines = hits.map((h, i) => {
          const tags = h.tags.length ? ` [${h.tags.join(', ')}]` : ''
          const snippet = String(h.summary || '').replace(/\s+/g, ' ').trim().slice(0, defLen)
          const body = includeBody ? `\n${String(h.excerpt || '').slice(0, 800)}` : ''
          const from = h.vault ? `（库：${h.vault}）` : ''
          const skillBadge = h.kind === 'skill' ? ' · 🧩 技能卡' : ''
          const skillHint = h.kind === 'skill' ? `\n技能：${h.title}（需要时用 skill 工具加载同名技能）` : ''
          return `### ${i + 1}. ${h.title}${tags}${skillBadge}${from}\n路径：${h.path}\n${snippet}${body}${skillHint}`
        })
        const where = multi ? `（作用域 ${scope || 'all'}，共 ${targets.length} 个库）` : ''
        const out = `从记忆核心检索到 ${hits.length} 条相关卡片${where}：\n\n${lines.join('\n\n')}`
        recordLedger((targets[0] && targets[0].root) || vaultDir(workspace), { kind: 'recall', results: hits.length, chars: out.length, note: query.slice(0, 120) })
        // 操作日志：只记标题（不记正文/摘要），标题取前 3 条命中，避免长查询把日志撑大
        try {
          logActivity((targets[0] && targets[0].root) || vaultDir(workspace), {
            ip: localIPv4(), agent: 'memory_recall', action: 'recall',
            title: query.slice(0, 120) + (hits.length ? ' → ' + hits.slice(0, 3).map((h) => String(h.title || '').slice(0, 40)).join(' / ') : ''),
            target: String(hits[0] && hits[0].path || ''),
            kind: String((hits[0] && hits[0].kind) || ''),
            card_key: String((hits[0] && (hits[0].uid || hits[0].card_key)) || ''),
            ok: hits.length > 0,
            detail: { query: query.slice(0, 200), hits: hits.length, top: hits.slice(0, 5).map((h) => ({ title: String(h.title || '').slice(0, 60), path: h.path || '', kind: h.kind || '' })) },
          })
        } catch { /* 忽略 */ }
        return out
      },
    }))

    // -- 2b-3. memory_note：会话工作区（草稿本）读写 -------------------------
    // 与卡片库彻底分开：不写 SQLite、不进 FTS、不参与召回、不需要审核。
    // 要长期保留的内容必须走 memory_write（进待审队列），这里只是「当前会话的状态」。
    tools.register(defineTool({
      name: 'memory_note',
      description:
        '读写**当前会话的工作区草稿**（session workspace）：适合记录"这个任务现在做到哪一步、下一步做什么、' +
        '已经确认过的临时决策"。它按会话隔离、整篇覆盖、不进入记忆库、不需要审核、也不会被召回。' +
        '不要把它当长期记忆：跨会话要保留的内容请用 memory_write 提交待审卡。' +
        'action=replace 覆盖整篇（主用法，建议每次写完当前全貌）；append 追加；clear 清空；read 读回当前内容。',
      parameters: {
        action: { type: 'string', required: true, description: 'replace | append | clear | read' },
        text: { type: 'string', description: '正文；replace / append 时必填（≤200 行 / 24KB，超出截断）' },
      },
      output: { schema: { type: 'string' }, render(_a, v) { return [{ type: 'text', text: v }] } },
      timeoutMs: 10000,
      async execute(args, exec) {
        const cfg = settings.get() ?? {}
        if (cfg.enabled === false) return '（记忆核心已禁用）'
        if (cfg.workingMemoryEnabled === false) return '（会话工作区已在设置里关闭）'
        const sid = String(exec?.agent?.session?.id || exec?.agent?.id || activeSession || '')
        if (!sid) return '（取不到当前会话 id，工作区未写入）'
        const action = String(args.action || '').trim().toLowerCase()
        if (action === 'read') {
          const w = readWorking(process.env, sid)
          if (!w.exists || !w.text.trim()) return '（本会话工作区为空）'
          return '本会话工作区（' + w.lines + ' 行 / ' + w.bytes + ' 字节）：\n\n' + w.text
        }
        if (action === 'clear') {
          const r = clearWorking(process.env, sid)
          return r.ok ? '已清空本会话工作区。' : '（清空失败：' + r.error + '）'
        }
        if (action !== 'replace' && action !== 'append') return '（action 必须是 replace / append / clear / read）'
        const text = String(args.text == null ? '' : args.text)
        if (!text.trim()) return '（text 为空，未写入）'
        const r = writeWorking(process.env, sid, text, { mode: action })
        if (!r.ok) return '（写入失败：' + r.error + '）'
        return '已' + (action === 'replace' ? '覆盖' : '追加') + '本会话工作区：' + r.lines + ' 行 / ' + r.bytes + ' 字节'
          + (r.truncated ? '（超出上限，已截断到 ' + r.maxLines + ' 行 / ' + r.maxBytes + ' 字节）' : '')
          + '。注意：这是草稿，不会进入记忆库。'
      },
    }))
    logCapture('system', 'boot', '记忆工具已注册（memory_recall / memory_note）')
  }

  const registerMemoryTools = (tools) => {
    if (toolsAttempted || !tools || typeof tools.register !== 'function') return
    toolsAttempted = true
    try {
      registerMemoryToolsNow(tools)
      toolsRegistered = true
    } catch (error) {
      // 晚到回调里的异常不该打断宿主；失败必须留痕，别退回静默（#54）。
      logCapture('system', 'fail', '记忆工具注册失败：' + (error?.message || error))
    }
  }

  // tools 服务在部分宿主版本（如 DSH 0.1.7-rc.2）可能晚于插件 apply 挂载（#54）：
  // 先走同步快路径，若尚未就绪则通过 ctx.inject(['tools']) 在服务就绪时补注册。
  const tools = ctx.get('tools')
  if (tools !== undefined) {
    registerMemoryTools(tools)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (child) => {
      const lateTools = child.get('tools')
      if (lateTools !== undefined) registerMemoryTools(lateTools)
    })
  } else {
    logCapture('system', 'warn', '未检测到 tools 服务，memory_recall / memory_note 未注册')
  }

  // 沉淀停滞探测：只有「有轮次在跑」且「管线 15 分钟一个活口都没有」才报（真死才报）。
  // 计数器对不上是常态（子代理轮次、被取消的轮次都不发 turn-stopping），单看计数会误报刷屏。
  // 本进程开始观察的时刻：用于 stall 判据的「最短运行时长」保护（刚重启必然 0 收尾，不该报警）
  const stallBaseline = Date.now()
  const stallTimer = setInterval(() => {
    const { alert, started, stopped, windowMs } = evaluateStall({ claimedAt, stoppedAt, everStopped: turnsStopped, processStartedAt: stallBaseline })
    if (alert && !stallAlerted) {
      stallAlerted = true
      // 用 warn 不用 fail：这是「本次运行至今一次收尾都没收到」的**推断**，不该由它把沉淀健康状态
      // 翻红、更不该冒充「自动沉淀异常」去打扰用户（真故障会由写卡失败自己报红）。
      logCapture('system', 'warn', `本次运行至今没收到过任何一次「轮次收尾」事件（窗口内开始 ${started} 个、累计 ${turnsStarted} 个）——DSH 可能改了事件名或作用域，沉淀不会自动触发`)
    }
  }, 5 * 60 * 1000)
  ctx.effect(() => () => clearInterval(stallTimer), 'memory-eternal: capture stall watch')

  // 回收站清理：每 30 分钟永久删除超过保留期（默认 30 天）的软删卡。
  const purgeTimer = setInterval(() => {
    const cfg = settings.get() ?? {}
    const days = Number(cfg.recycleRetentionDays) || 30
    import('./lib/vault.js').then((v) => v.purgeExpired(vaultDir(), days)).catch(() => {})
  }, 30 * 60 * 1000)
  ctx.effect(() => () => clearInterval(purgeTimer), 'memory-eternal: recycle purge timer')

  // 会话工作区闲置归档：DSH 没有必到的「会话结束」事件，按时间兜底（24h 没动 = 当它结束）。
  // 先跑一次（启动时清掉上次残留），之后每 30 分钟一次；关闭工作区时整体跳过。
  const archiveWorkingNow = () => {
    try {
      const cfg = settings.get() ?? {}
      if (cfg.enabled === false || cfg.workingMemoryEnabled === false) return
      archiveStaleWorking(process.env)
    } catch { /* 归档失败不影响任何主流程 */ }
  }
  const workingKick = setTimeout(archiveWorkingNow, 60 * 1000)
  const workingTimer = setInterval(archiveWorkingNow, 30 * 60 * 1000)
  ctx.effect(() => () => { clearTimeout(workingKick); clearInterval(workingTimer) }, 'memory-eternal: working archive timer')

  // SQLite 定时备份（容灾）：按 backupIntervalHours 周期自动备份，按 backupKeepDays 保留。
  //
  // 三条与老实现的关键差别（老实现：每天凌晨 3 点、保留 7 份、判定依据是进程内变量）：
  //   1. **配置驱动**：backupEnabled=false 直接不备份；周期由 backupIntervalHours 决定，
  //      不再硬编码「凌晨 3 点」（那等于把备份窗口锁死在用户不看电脑的那一小时）。
  //   2. **判定依据持久化**：「上次成功备份时间」写在 <vault>/backups/.last-backup.json
  //      （见 lib/db.js 的 lastBackupAt/writeBackupState）。进程内变量一重启就归零 ——
  //      结果是每次重启都立刻补一遍备份，或者反过来一整天不再备份。
  //   3. **失败不置成功时间**：备份失败 → 不写状态文件 → 下一个 tick 继续重试。
  const runBackupTick = async () => {
    try {
      const cfg = settings.get() ?? {}
      const root = vaultDir()
      const plan = backupDue(cfg, Date.now(), lastBackupAt(root))   // 0 = 从来没有成功备份过
      if (!plan.due) return
      // 公共库 + 所有宿主空间一起备：只备公共库会让私有空间变成“存在但没人备份”的裸数据。
      const { backupAllSpaces } = await import('./lib/space-backup.js')
      const out = await backupAllSpaces(root, { keepDays: plan.keepDays, maxKeep: plan.maxKeep })
      const main = out.results.find((x) => x.space === 'public') || {}
      if (main.ok) {
        console.error(`[memory-eternal] backup done: ${main.path} (${main.cards ?? '?'} cards, kept ${main.kept ?? '?'}, pruned ${main.pruned ?? 0})`)
      } else {
        // 失败**不**更新时间：下个 tick 会继续重试（备份可能连续缺口才是真风险）
        console.error('[memory-eternal] backup failed:', main.error || 'unknown')
      }
      for (const r of out.results) {
        if (r.space === 'public') continue
        if (r.ok) console.error(`[memory-eternal] space backup done: ${r.space} (${r.cards ?? '?'} cards)`)
        else console.error(`[memory-eternal] space backup failed: ${r.space} ${r.error || 'unknown'}`)
      }
    } catch (e) { console.error('[memory-eternal] backup failed:', e?.message || e) }
  }
  const backupTimer = setInterval(runBackupTick, 10 * 60 * 1000)   // 每 10 分钟看一次「到点没有」
  // 启动后 90 秒补跑一次（覆盖「到期了但进程刚好重启」与全新安装的首份备份）；
  // 时间没到的话 runBackupTick 自己会 return，不会平白多备一份。
  const backupKick = setTimeout(runBackupTick, 90 * 1000)
  ctx.effect(() => () => { clearTimeout(backupKick); clearInterval(backupTimer) }, 'memory-eternal: backup timer')

  // -- 3. 知识库 JSON API（客户端设置页数据源） ----------------------------
  // 多宿主状态：web server 常驻地址（ensureWebServer 的结果，client 壳经
  // /web-info 读取后用 iframe 渲染 web 端 UI——DSH 渲染也走 web，单一真源）。
  let webInfo = { url: 'http://127.0.0.1:7999', port: 7999, alive: false }
  const refreshWebInfo = (info) => { if (info && info.url) webInfo = { ...info, alive: true } }
  /**
   * 实时收敛 web-info（issue #29）。
   *
   * 为什么必须实时：webInfo 过去只在「启动期 ensureWeb 成功」时写一次。自愈（restartResident）
   * 会把实例挪回**配置端口**、或收掉漂移端口上的实例 —— 记录却还指着旧端口，客户端 iframe
   * 于是打开一个没人监听的地儿（「拒绝连接 127.0.0.1」）。现在每次读 web-info 前先问一遍：
   * 配置端口 → 记录端口，谁在服务就用谁；都不通就如实标 alive:false（别再给死地址）。
   */
  let webInfoProbedAt = 0
  const reconcileWebInfo = async () => {
    const now = Date.now()
    if (now - webInfoProbedAt < 3000) return webInfo // 打开面板会连打几次，3s 内不重复探
    webInfoProbedAt = now
    try {
      const { probeWebServer } = await import('./lib/web.js')
      const cfgPort = Number((settings.get() ?? {}).webPort) || 7999
      const candidates = [cfgPort, Number(webInfo.port) || 0].filter((v, i, a) => v && a.indexOf(v) === i)
      for (const port of candidates) {
        const alive = await probeWebServer(port, 600).catch(() => null)
        if (alive) {
          if (webInfo.port !== port || !webInfo.alive) refreshWebInfo({ url: `http://127.0.0.1:${port}`, port, spawned: false })
          return webInfo
        }
      }
      webInfo = { ...webInfo, alive: false }
    } catch { /* 探测失败保持原记录，不影响面板打开 */ }
    return webInfo
  }

  // webServer 是「可能晚到」的服务：apply 执行时它常常尚未挂载，同步 ctx.get()
  // 拿不到就整段跳过、且不留任何日志 —— 表现是 /api/* 恒 404、
  // 客户端设置页永远停在「加载中…」。改用 ctx.inject() 等服务就绪后再注册：
  // 没有该服务的 profile（如 TUI）里子 fiber 保持 pending，主插件照常激活。
  // （DSH 自身的 dsh-client-modules 也是这么写的：ctx.inject(['webServer'], …)）
  const registerApiRoutes = (webServer) => {
    // webServer 是晚到服务：它一就绪就把「监听端口」记下来并立刻刷新心跳 —— 独立端靠这个端口
    // 把 drain 请求发回来（port=0 时独立端自动回落到旧的「等宿主自己 drain」行为）。
    hostDrainPort = Number(webServer.port) || 0
    beatHostMarker()
    const handleApi = createApi({
      vaultDir, vaultRoots, getSettings: settings.get,
      // 宿主形态的「热切库」：宿主里的 vaultDir() **每个请求都重算**（settings + 共享偏好），
      // 所以只要把用户的选择写下来，下一次请求就已经是新库了 —— 不需要重启进程。
      // 配置（vaultDir / activeVault）由 lib/api.js 的 persistVaultChoice 在同一请求里落盘；
      // 这里负责「先确认目标库可用」+ 写共享偏好（独立 web / CLI / MCP 也靠它对齐）。
      switchVault: async (rawTarget) => {
        const want = String(rawTarget || '').trim() ? path.resolve(String(rawTarget).trim()) : ''
        if (!want) return { ok: false, error: '路径为空' }
        const prev = path.resolve(vaultDir())
        if (want === prev) return { ok: true, hot: true, root: want, prev, isCurrent: true, message: '已经是当前库' }
        try {
          const st = await fs.stat(want)          // 注意：本文件的 fs 是 promises 版，没有 statSync
          if (!st.isDirectory()) return { ok: false, error: '不是目录：' + want }
        } catch { return { ok: false, error: '目录不存在：' + want } }
        // 目标库先开一次（建表 + 写探针）：打不开就别切，否则面板会整体落进一个坏库
        try { await ensureVault(want) } catch (e) { return { ok: false, error: '目标库打不开：' + String((e && e.message) || e) } }
        const w = writeActiveVault(want, process.env)
        if (!w || !w.ok) return { ok: false, error: (w && w.error) || '写共享偏好失败' }
        syncAudit(want)         // 审核配置按库隔离：切库后要给新库再同步一次
        return { ok: true, hot: true, root: want, prev, isCurrent: true, prefFile: w.file, message: '已切到 ' + path.basename(want) }
      },
      // 会话工作区：面板没传 session 时按「最近活跃会话」兜底
      getActiveSession: () => activeSession,
      // 矛盾扫描（#36）在宿主侧跑模型：这里给它 llm 句柄，独立 web 进程拿不到就会如实报错
      getLlm: () => ctx.get('llm'),
      // 导入还原的前置动作：**让本机别的进程放掉库句柄**。
      // 宿主这一侧持有的是常驻实例（7999 上的 web.js）——它和宿主同时开着同一个库，
      // 导入时把库文件改名留证必撞 EBUSY。停掉它，还原结束由 afterDbRestore 再拉起来。
      releaseDbHolders: async () => {
        try {
          const { stopWatchdogs } = await import('./lib/watchdog.js')
          const cfg = settings.get() ?? {}
          const port = Number(cfg.webPort) || 7999
          const r = await stopWatchdogs({ port, checkPort: true, forcePortOccupant: true })
          return {
            stopped: (r.stopped || []).length,
            webStopped: (r.webStopped || []).length,
            failed: (r.failed || []).length,
          }
        } catch (e) {
          return { stopped: 0, webStopped: 0, failed: 0, error: String((e && e.message) || e) }
        }
      },
      // 还原结束后把常驻实例拉回来（只有 releaseDbHolders 真停过才需要；没停就是空操作）。
      // 为什么不用 ensureWeb：它定义在下面 ctx.effect 的回调里（另一个作用域），这里拿不到。
      // restartResident 与「dsh-memory restart」是同一份实现：spawn 一个 detached 的
      // `watchdog.js --replace` 助手接管端口，并自检「端口上真正服务的版本 == 本机版本」。
      afterDbRestore: async () => {
        try {
          const { restartResident } = await import('./lib/watchdog.js')
          const cfg = settings.get() ?? {}
          await restartResident({
            port: Number(cfg.webPort) || 7999,
            vaultRoot: vaultDir(),
            interval: 5000,
            maxRestart: 10,
          })
        } catch { /* 起不来不改变导入结果（用户可 dsh-memory restart 手动拉起） */ }
      },
      // 技能卡同步：宿主进程能直接访问 ctx.skills（真正安装/可用的技能），独立 web 会走文件兜底
      syncSkills: (opts) => syncSkillsNow(opts),
      // 版本对齐检查用：当前 schema 的键（用来发现共享配置里的旧键残留）
      getConfigKeys: () => Object.keys(Config.dict || {}),
      // 容灾配置写入（POST /backup/config）：宿主有 settings 服务，直接走 settings.update，
      // 再把全量配置同步进共享文件（独立 web / hooks / MCP 读的是那一份）。
      // 独立 web 没有本函数 → lib/api.js 自动回落成「待应用文件 + 叫醒宿主」。
      writeConfig: async (patch) => {
        await settings.update(patch)
        syncConfigFile()
        return { applied: Object.keys(patch || {}) }
      },
      // 自动沉淀运行轨迹 + 健康状态：供「用量/今日」页排查「为什么没写卡」，异常时页面顶部亮红。
      getCaptureLog: () => captureLog.slice().reverse(),
      getCaptureHealth: () => health.snapshot(),
      getDshInfo: () => ({
        name: 'deepseek-harness',
        label: 'DeepSeek Harness（当前宿主）',
        installed: true,
        memoryRecallTool: toolsRegistered,
        autoCapture: (settings.get() ?? {}).autoCapture !== false,
        autoRecall: (settings.get() ?? {}).autoRecall !== false,
        vaultDir: vaultDir(),
        version: versionRef,
      }),
    })
    webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (req, res) => {
        try {
          const pathname = new URL(req.url, 'http://localhost').pathname
          // 跨站写入防护：宿主自己的拦截路由（/config POST、/restart-self、/mcp/action…）走在
          // handleApi 之前，必须在这里过同一道闸门，否则「没有鉴权」这个洞只在 api.js 一侧补上了。
          const crossOrigin = crossOriginError(req)
          if (crossOrigin) return json(res, 403, { ok: false, error: crossOrigin, code: 'CROSS_ORIGIN_BLOCKED' })
          if (pathname === API_PREFIX + '/web-info') {
            // 别回报启动期的缓存：它可能指着已经被收掉的实例（issue #29）
            return json(res, 200, { ok: true, ...(await reconcileWebInfo()) })
          }
          if (pathname === API_PREFIX + '/events') {
            // SSE 长连接：不 end，保持推送（EventSource 自动重连）
            hub.add(res)
            return
          }
          if (pathname === API_PREFIX + '/setup-run') {
            // 「补全 MCP」：真正执行 runSetup（写外部 agent 配置），返回每项结果，成功/失败可见
            if (req.method !== 'POST') return json(res, 405, { ok: false, error: '需 POST' })
            try {
              const { runSetup } = await import('./lib/setup.js')
              const out = await runSetup({ log: () => {}, enabled: true })
              json(res, 200, { ok: true, results: out.results })
            } catch (e) {
              json(res, 500, { ok: false, error: String(e?.message || e) })
            }
            return
          }
          if (pathname === API_PREFIX + '/mcp/action') {
            // 单智能体安装/卸载 MCP：POST {agent, action}
            if (req.method !== 'POST') return json(res, 405, { ok: false, error: '需 POST' })
            try {
              const chunks = []
              for await (const chunk of req) chunks.push(chunk)
              const raw = Buffer.concat(chunks).toString('utf8')
              const body = JSON.parse(raw || '{}')
              const agent = String(body.agent || '')
              const action = String(body.action || '')
              const { mcpAgentAction } = await import('./lib/setup.js')
              const out = await mcpAgentAction(agent, action, { log: () => {} })
              json(res, 200, out)
            } catch (e) {
              json(res, 500, { ok: false, error: String(e?.message || e) })
            }
            return
          }
          if (pathname === API_PREFIX + '/drain-pending') {
            // 独立端保存后叫醒宿主（#方案 A）：**HTTP 请求上下文**是宿主允许写配置的地方 ——
            // 实测同一个 settings.update 从回调里调必被 activation 守卫拒、从请求里调则真提交。
            // 两道闸门写在 lib/config-sync.js（有单测）：只接受本机来源 + 心跳里的一次性令牌。
            const { drainRequestError } = await import('./lib/config-sync.js')
            const deny = drainRequestError(
              { method: req.method, headers: req.headers, remoteAddress: req.socket && req.socket.remoteAddress },
              hostDrainToken,
            )
            if (deny) return json(res, deny === '需 POST' ? 405 : 403, { ok: false, error: deny })
            // 端口可能刚刚才就绪（webServer 是晚到服务）：顺手把心跳里的端口刷新到最新
            if (Number(webServer.port) !== hostDrainPort) { hostDrainPort = Number(webServer.port) || 0; beatHostMarker() }
            const drained = await drainPending()
            if (drained.applied.length) hub.broadcast('config', { at: Date.now(), source: 'drain-request', applied: drained.applied })
            // 失败也回 200：调用方要读到具体原因，而不是一个没有 body 的 500
            return json(res, 200, { ok: !drained.error, ...drained })
          }
          if (pathname === API_PREFIX + '/db-release') {
            // 导入还原的前置握手：**让宿主把自己的 SQLite 连接放掉**。
            // 为什么需要跨进程：面板挂在常驻实例（7999）上，导入时它只关得掉自己那份；
            // Windows 上只要还有一个进程开着 memory-eternal.db / -wal / -shm，
            // 「现场留证」的整文件改名就必然 EBUSY → 导入 100% 失败（实测 4 次全挂这里）。
            // 鉴权与 /drain-pending 用同一道闸门（只接受本机来源 + 心跳里的一次性令牌）。
            const { drainRequestError } = await import('./lib/config-sync.js')
            const deny = drainRequestError(
              { method: req.method, headers: req.headers, remoteAddress: req.socket && req.socket.remoteAddress },
              hostDrainToken,
            )
            if (deny) return json(res, deny === '需 POST' ? 405 : 403, { ok: false, error: deny })
            let closed = 0
            try {
              const { closeAllDb } = await import('./lib/db.js')
              closeAllDb()                       // 连接是按需重开的，放掉不会让后续请求失效
              closed = 1
            } catch (e) {
              return json(res, 500, { ok: false, error: String((e && e.message) || e) })
            }
            return json(res, 200, { ok: true, closed, pid: process.pid })
          }
          if (pathname === API_PREFIX + '/config') {
            const method = req.method || 'GET'
            if (method === 'GET') {
              const cfg = settings.get() ?? {}
              // 只暴露可安全展示/回填的字段
              const safe = {
                autoCapture: cfg.autoCapture !== false, autoRecall: cfg.autoRecall !== false, coreMemoryEnabled: cfg.coreMemoryEnabled, workingMemoryEnabled: cfg.workingMemoryEnabled, coreMemoryLimit: cfg.coreMemoryLimit, coreMemoryMaxChars: cfg.coreMemoryMaxChars, uiScale: cfg.uiScale, theme: cfg.theme, recallLimit: cfg.recallLimit, recallSummaryLen: cfg.recallSummaryLen, recallIncludeBody: cfg.recallIncludeBody, secretHint: cfg.secretHint || '',
                captureMinChars: cfg.captureMinChars ?? 120, captureCooldownMs: cfg.captureCooldownMs ?? 60000, dbFile: cfg.dbFile || '', mcpAutoMount: cfg.mcpAutoMount !== false,
                // 自动沉淀写哪里（仅云端模式生效）：cloud = 只写云端（默认）；both = 本地也留一份
                cloudWriteMode: cfg.cloudWriteMode === 'both' ? 'both' : 'cloud', dedupThreshold: cfg.dedupThreshold ?? 0.62, maxCardsPerDay: cfg.maxCardsPerDay ?? 1000,
                distillEnabled: cfg.distillEnabled !== false, dedupByLLM: cfg.dedupByLLM !== false, captureMaxTokens: cfg.captureMaxTokens, recallMinScore: cfg.recallMinScore,
                autoWeb: cfg.autoWeb !== false, autoWebMode: cfg.autoWebMode, webPort: cfg.webPort, webCheckIntervalMs: cfg.webCheckIntervalMs, webMaxRestart: cfg.webMaxRestart, watchdogAutoSpawn: cfg.watchdogAutoSpawn, autoRestartOnDrift: cfg.autoRestartOnDrift, autoMcpSetup: cfg.autoMcpSetup,
                auditMode: cfg.auditMode ?? 'all', auditExemptAgents: cfg.auditExemptAgents || [], auditExemptKinds: cfg.auditExemptKinds || [], recycleRetentionDays: cfg.recycleRetentionDays ?? 30,
                // 容灾 / 自动备份 / 自动还原（默认全开，缺省即可用）
                backupEnabled: cfg.backupEnabled !== false, backupIntervalHours: cfg.backupIntervalHours ?? 24, backupKeepDays: cfg.backupKeepDays ?? 30, backupAutoRestore: cfg.backupAutoRestore !== false,
                // 多库（#10）：配置页可直接编辑
                vaultProfiles: Array.isArray(cfg.vaultProfiles) ? cfg.vaultProfiles : [],
                activeVault: cfg.activeVault || '',
                // 配置覆盖补齐（用户要求「配置按钮全覆盖」）：这些以前只能手改配置文件
                enabled: cfg.enabled !== false,
                vaultDir: cfg.vaultDir || '',
                captureProvider: cfg.captureProvider || '',
                captureFollowSession: cfg.captureFollowSession === true,
                captureFirstOnly: cfg.captureFirstOnly === true,
                captureTimeoutMs: cfg.captureTimeoutMs ?? 60000,
                captureModel: cfg.captureModel || '',
                recallEmbedding: cfg.recallEmbedding || '',
                sessionBudgetChars: cfg.sessionBudgetChars ?? 80000,
                skillCardsAutoSync: cfg.skillCardsAutoSync !== false,
                skillCardLanguage: cfg.skillCardLanguage || 'auto',
                captureLanguage: cfg.captureLanguage || 'auto',
                // 关注摘要推送（默认关；覆盖测试要求每个 Config 字段都能被 /config 读出）
                newsDigestEnabled: cfg.newsDigestEnabled === true,
                newsDigestIntervalMinutes: cfg.newsDigestIntervalMinutes ?? 720,
                newsDigestMaxItems: cfg.newsDigestMaxItems ?? 5,
              }
              const descriptor = (ctx.get('settings') ?? {}).describe?.({ redactSecrets: true }) ?? []
              const me = descriptor.find((d) => d.ns === 'memory-eternal')
              const dshInfo = {
                name: 'deepseek-harness',
                label: 'DeepSeek Harness（当前宿主）',
                installed: true,
                memoryRecallTool: toolsRegistered,
                autoCapture: cfg.autoCapture !== false,
                autoRecall: cfg.autoRecall !== false,
                vaultDir: vaultDir(),
                vaultName: vaultInfo().name,
                vaultSource: vaultInfo().source,
                workspace: vaultInfo().workspace,
                version: versionRef,
              }
              return json(res, 200, { ok: true, config: safe, revision: me?.revision ?? 0, writable: true, readonly: false, schema: me?.schema ?? null, dsh: dshInfo, version: versionRef })
            }
            if (method === 'POST') {
              try {
              const cfgChunks = []
              for await (const chunk of req) cfgChunks.push(chunk)
              const raw = Buffer.concat(cfgChunks).toString('utf8')
              let body = {}
              try { body = JSON.parse(raw || '{}') } catch { return json(res, 400, { ok: false, error: 'JSON 解析失败' }) }
              const patch = body.patch ?? {}
              const expectedRevision = Number.isInteger(body.expectedRevision) ? body.expectedRevision : undefined
              // 仅允许写入 Config 中声明过的键（白名单，防注入）。schemastery 用 .dict 存 object schema 字段表。
              const allowed = new Set(Object.keys(Config.dict || {}))
              const clean = {}
              for (const k of Object.keys(patch)) { if (allowed.has(k)) clean[k] = patch[k] }
              if (Object.keys(clean).length === 0) return json(res, 400, { ok: false, error: '无可写入字段' })
              // 数值字段前置校验：**只对 schema 里声明为 number 的键**判「空串」—— 面板提交的是整张表单，
              // 空串本身是很多字符串字段的合法值（secretHint 的默认值就是 ''），旧实现把任何空串都当
              // 「数字没填」并用一份硬编码豁免名单兜，于是「全新安装 + 什么都不动 + 点保存」必然 400
              // 「字段不能为空：secretHint」→ 整单被拒（issue #35）。判定改读 schema，不再维护名单。
              const badNum = emptyNumericFields(clean, Config.dict)
              if (badNum.length) return json(res, 400, { ok: false, error: '字段不能为空：' + badNum.join('、'), fields: badNum })
              if (typeof settings.update === 'function') {
                try {
                  const writeResult = await settings.update(clean, expectedRevision)
                  // 把完整配置写入共享文件，让独立 web / MCP hook 与 DSH 设置同步（不同步修复）
                  syncConfigFile()
                  // 回读校验：宿主 volatile 回流可能滞后（issue #12），此时明确告知而不是假装成功
                  hub.broadcast('config', { at: Date.now(), source: 'dsh', applied: Object.keys(clean) })
                  const now = settings.get() ?? {}
                  const pending = Object.keys(clean).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(clean[k]))
                  return json(res, 200, {
                    ok: true,
                    applied: Object.keys(clean),
                    pending,
                    retried: !!(writeResult && writeResult.retried),
                    note: (writeResult && writeResult.fallback)
                      ? '已保存（宿主只接受 volatile 字段，已写入插件兜底配置并立即生效；重启 DSH 后仍生效）'
                      : pending.length
                      ? '已写入；宿主尚未回流这些值（面板已本地生效，重启 DSH 后以配置文件为准）'
                      : '已保存。autoWebMode/watchdogAutoSpawn/webPort 等需重启 DSH 生效；若已有常驻 watchdog，关闭/改参不会自动停掉它，需 dsh-memory stop / restart（#19）。版本漂移（升级后端口上仍是旧代码）由 autoRestartOnDrift 在下次激活时自动重启常驻实例，也可在「插件信息」点「重启常驻实例」立刻处理',
                  })
                } catch (e) {
                  if (e && e.code === 'SETTINGS_CONFLICT') return json(res, 409, { ok: false, error: '配置已被外部修改，请刷新后重试（revision conflict）' })
                  return json(res, 500, { ok: false, error: String(e?.message || e) })
                }
              }
              return json(res, 501, { ok: false, error: '当前环境不支持写配置' })
              } catch (e) {
                // 绝不返回空响应体：客户端拿到空 body 只能显示通用「保存失败」，无法定位（issue #12）
                try { return json(res, 400, { ok: false, error: '配置写入失败：' + String(e?.message || e) }) } catch { return }
              }
            }
            return json(res, 405, { ok: false, error: 'method not allowed' })
          }
          // DSH host 同源 UI：/memory-eternal/ui/app（记忆库整页）+ /memory-eternal/ui/config（配置页，
          // 同一份壳）+ /memory-eternal/ui/app.js（同一份 bundle）。index.html 里 `<script src="app.js">`
          // 是相对路径，所以在这三个路由下都会解析到 /memory-eternal/ui/app.js —— 天然同源。
          // 为什么记忆库页也要同源（issue #29）：iframe 过去指向「常驻实例监听的那个端口」，
          // 而自愈/漂移会让那个端口变成死地址 → 记忆页「拒绝连接」。同源后地址与端口彻底解耦。
          if (pathname.startsWith(API_PREFIX + '/ui/support/')) {
            const name = pathname.slice((API_PREFIX + '/ui/support/').length)
            if (!/^[a-z0-9-]+\.(jpg|jpeg|png)$/i.test(name)) {
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
              return res.end('not found')
            }
            try {
              const buf = await fs.readFile(path.join(PACKAGE_ROOT, 'web', 'support', name))
              res.writeHead(200, { 'Content-Type': /\.png$/i.test(name) ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=3600' })
              return res.end(buf)
            } catch (error) {
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
              return res.end('not found')
            }
          }
          if (pathname === API_PREFIX + '/ui/app' || pathname === API_PREFIX + '/ui/config' || pathname === API_PREFIX + '/ui/app.js' || pathname === API_PREFIX + '/ui/minimal.js') {
            const { readFile } = fs
            const webRoot = path.join(PACKAGE_ROOT, 'web')
            if (pathname.endsWith('app.js')) {
              const buf = await readFile(path.join(webRoot, 'app.js'))
              // client bundle 270KB，每次打开配置页都要重下 —— 支持 gzip 的客户端走压缩
              const headers = { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Accept-Encoding' }
              const { body: out, encoding } = encodeBody(res, buf)
              if (encoding) headers['Content-Encoding'] = encoding
              headers['Content-Length'] = out.length
              res.writeHead(200, headers)
              return res.end(out)
            }
            // 极简版 chunk：内嵌面板这条路也要有（app.js 按自身所在目录拼 minimal.js）。
            // 只加独立 Web 的 /minimal.js 会漏掉这里 —— 面板里切极简版就是 404。
            if (pathname.endsWith('minimal.js')) {
              let mbuf
              try {
                mbuf = await readFile(path.join(webRoot, 'minimal.js'))
              } catch (error) {
                if (!isMissingFile(error)) throw error
                mbuf = Buffer.from('window.__MX_MINIMAL_ERR = "missing";\n', 'utf8')
              }
              const mh = { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Accept-Encoding' }
              const enc = encodeBody(res, mbuf)
              if (enc.encoding) mh['Content-Encoding'] = enc.encoding
              mh['Content-Length'] = enc.body.length
              res.writeHead(200, mh)
              return res.end(enc.body)
            }
            const buf = await readFile(path.join(webRoot, 'index.html'))
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
            return res.end(buf)
          }
          await handleApi(req, res)
        } catch (error) {
          json(res, 500, { ok: false, error: String(error?.message || error) })
        }
      },
    })
  }

  // 等 webServer 就绪再注册宿主侧 API。注册成功留一条 boot 记录，
  // 便于在「设置 → 记忆 → 用量/今日」里确认路由到底挂上没有。
  ctx.inject(['webServer'], (child) => {
    const webServer = child.get('webServer')
    if (webServer === undefined) return
    registerApiRoutes(webServer)
    logCapture('system', 'boot', '记忆 API 路由已注册（/api）')
  })

  // -- 4. 多宿主常驻：MCP 挂载 + web server 保活（按设置项分层） -----------------
  // 全部后台异步、静默失败：插件激活不能被外部环境问题卡住。
  let intervalTimer = null
  let watchdogProc = null
  ctx.effect(() => {
    const cfg0 = settings.get() ?? {}
    if (cfg0.enabled === false) return () => {}

    // (0) issue #53 自动迁移：只修我们自己写过、且指向 Electron 宿主 exe 的旧条目。
    // 必须在 Electron 宿主里才有旧配置；普通 node 进程/测试不碰真实 home。
    if (process.versions.electron && process.env.MEMORY_ETERNAL_SKIP_AUTO !== '1') {
      import('./lib/setup.js')
        .then((m) => m.repairLegacySetup({ log: (msg) => console.log('[memory-eternal] ' + msg) }))
        .catch(() => {})
    }

    // (1) MCP 自动挂载：默认关闭；只有用户显式开启才动外部配置。
    if (cfg0.autoMcpSetup === true && process.env.MEMORY_ETERNAL_SKIP_AUTO !== '1') {
      import('./lib/setup.js')
        .then((m) => m.runSetup({ log: () => {} }))
        .catch(() => {})
    }

    // (2) 持久接线体检（#44）：MCP / hooks 里若写着**已不存在**的 node 路径，
    // 那台机器上的外部 agent 会静默连不上 —— 没人会天天跑 align，所以启动时只读检查一次并记日志。
    import('./lib/align.js')
      .then((m) => m.staleWiringCheck())
      .then((r) => {
        if (!r) return
        const parts = []
        if (r.missingNode && r.missingNode.length) parts.push('node 路径已不存在：' + r.missingNode.join('；'))
        if (r.stale && r.stale.length) parts.push('条目与当前不一致：' + r.stale.join('、'))
        if (parts.length) logCapture('system', 'warn', '持久接线需要重写（' + parts.join(' / ') + '）→ 执行 dsh-memory setup（或 align --fix）')
      })
      .catch(() => {})

    // (3) web server：根据 autoWeb + autoWebMode 决策
    const mode = cfg0.autoWebMode || 'init'
    const port = Number(cfg0.webPort) || 7999
    // 端口可以缓存；**vaultRoot 不行**：用户切库只改偏好文件，宿主进程不会重启。
    // 2026-12-01 实测：原来把 vaultDir() 算一次缓存进 ensureOpts，之后 ensureWeb() 一直用它，
    // 于是「旧库 vs 旧库」比对永远判一致 → 切库后仍复用在旧库实例上。必须每次现算。
    const ensureOpts = { port }
    let hostTakeoverAt = 0   // 宿主接管的防抖（issue #30 ④）
    const ensureWeb = (extra = {}) => import('./lib/web.js')
      .then((m) => m.ensureWebServer({ ...ensureOpts, vaultRoot: vaultDir(), ...extra }))
      .then((info) => { refreshWebInfo(info); return info })
      .catch((error) => console.error('[memory-eternal] web server failed:', error?.message || error))

    if (cfg0.autoWeb === true) {
      if (mode === 'manual') {
        // manual：不自动拉起；只在 dsh-memory open / WebFrame 触发 ensure
        import('./lib/web.js')
          .then((m) => m.probeWebServer(port))
          .then((alive) => { if (alive) refreshWebInfo({ url: `http://127.0.0.1:${port}`, port, spawned: false }) })
          .catch(() => {})
      } else if (mode === 'init') {
        // init：拉起一次（首次）；之后不管（用户已设了，那看门狗都不开）
        ensureWeb()
      } else if (mode === 'interval') {
        // interval：DSH 进程内 setInterval 周期保活
        const intervalMs = Number(cfg0.webCheckIntervalMs) || 5000
        const maxRestart = Number(cfg0.webMaxRestart) || 10
        let restartCount = 0
        const tick = async () => {
          if (restartCount >= maxRestart) {
            console.error(`[memory-eternal] web 已连续重启 ${maxRestart} 次，停止保活`)
            if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null }
            return
          }
          const alive = await import('./lib/web.js').then((m) => m.probeWebServer(port)).catch(() => null)
          if (!alive) {
            restartCount++
            console.error(`[memory-eternal] web 离线 → 第 ${restartCount}/${maxRestart} 次拉起`)
            await ensureWeb()
          } else {
            // 探到活则重置计数
            restartCount = 0
            // 活着也要回写记录：首轮 ensure 可能漂到过别的端口，此后没有任何校正点 → web-info 悬空（issue #29）
            refreshWebInfo({ url: `http://127.0.0.1:${port}`, port, spawned: false })
            // issue #30 ④（治本）：只探「活着」不够 —— 端口上可能是**升级前的旧实例**，而看门狗路径在
            // 锁不可写时被永久拒绝。锁可写 → 交给看门狗/漂移路径（宿主不抢）；锁不可写 → 宿主自己接管。
            try {
              const wd = await import('./lib/watchdog.js')
              const served = await wd.probeServedVersion(port)
              const cur = wd.currentPkgVersion()
              const lockOk = Boolean(wd.probeLockWritable().writable)
              const locked = wd.readWatchdogLock(process.env).watchdogs.some((w) => Number(w.port) === port && !w.endedAt && wd.isPidAlive(w.pid))
              if (locked) { try { const st = await import('./lib/resident-state.js'); st.clearHostManaged(process.env) } catch { /* 无妨 */ } }
              if (!locked && served && cur && served !== cur && !lockOk) {
                if (!hostTakeoverAt || Date.now() - hostTakeoverAt > 60000) {
                  hostTakeoverAt = Date.now()
                  logCapture('system', 'warn', `常驻实例落后（端口 ${port} 服务 v${served} ≠ 本机 v${cur}）且看门狗锁不可写 → 宿主自己接管：停掉旧实例并在同端口拉起新实例`)
                  await ensureWeb({ forceTakeover: true })
                  const after = await wd.probeServedVersion(port)
                  if (after && after === cur) {
                    try { const st = await import('./lib/resident-state.js'); st.recordHostManaged(process.env, { port, version: cur, served: after, reason: 'lock-unwritable' }) } catch { /* 无妨 */ }
                    logCapture('system', 'boot', `宿主接管完成：端口 ${port} 现在服务 v${after}（锁不可写，故由宿主保活）`)
                  } else {
                    logCapture('system', 'warn', `宿主接管后端口 ${port} 仍服务 v${after || '（无响应）'}（本机 v${cur}）`)
                  }
                }
              }
            } catch { /* 探测失败不影响保活 */ }
          }
        }
        // 立即跑一次（首启 + 间隔循环）
        ensureWeb()
        intervalTimer = setInterval(tick, intervalMs)
      }
    }

    // (3) 看门狗独立进程：默认不 spawn；开启时启动一个与 DSH 解耦的 node watchdog。
    const wdPort = Number(cfg0.webPort) || 7999
    if (cfg0.watchdogAutoSpawn === true && cfg0.autoWeb !== false) {
      import('./lib/watchdog.js')
        .then(async (m) => {
          // 先体检再决策（issue #19/#23）：同端口已有**活着的** watchdog 时不再 spawn ——
          // 旧实现每次都 spawn 一个、每次都打印 "spawned"，而新进程会在锁上让位退出，
          // 日志与实际状态完全相反。但「有实例在跑」不等于「跑的是新代码」：常驻 web 比
          // DSH 活得久，升级只换磁盘文件，所以这里问的是**端口上真正服务的版本**，
          // 漂移就用新代码重启它（autoRestartOnDrift），而不是继续委派给旧代码。
          const info = await m.inspectResident({ port: wdPort })
          const cur = m.currentPkgVersion()
          const decision = m.decideResidentAction({
            served: info.served,
            expect: cur,
            watchdogAlive: info.watchdogAlive,
            portServing: info.portServing,
            occupantIsOurs: info.occupantIsOurs,
            autoRestart: cfg0.autoRestartOnDrift !== false,
            residentStartedAt: info.residentStartedAt,
          })
          const servedLabel = info.served || '（旧版不自报版本）'

          if (decision.action === 'delegate') {
            const who = info.watchdog ? `pid=${info.watchdog.pid}` : '外部实例'
            const why = `watchdog delegated to ${who} port=${wdPort}（端口上服务 v${servedLabel}，本机 v${cur || '?'}${decision.reason === 'debounced' ? '；刚替换过，防抖窗口内不重复重启' : ''}）`
            console.error(`[memory-eternal] ${why}`)
            logCapture('system', 'boot', why)
            return
          }

          if (decision.action === 'restart') {
            // issue #30（第五轮复测的稳态）：**先看这个环境到底能不能替换**。锁目录不可写时，
            // 助手会在前置检查里正确地拒绝 —— 那就别再每次开机当成「漂移」重试一遍了：
            // 把「不可替换」记成状态、只提示出路（首次 warn，之后降级为一条已知状态）。
            let lockWritable = true
            try { lockWritable = Boolean(m.probeLockWritable().writable) } catch { lockWritable = true }
            if (!lockWritable) {
              let blocked = null
              try {
                const st = await import('./lib/resident-state.js')
                const info = m.probeLockWritable()
                const rec = st.recordReplaceBlocked(process.env, { error: info.error, lockPath: info.path, port: wdPort, version: cur, served: info.served || servedLabel })
                blocked = st.replaceBlockedInfo(process.env)
                const line = `常驻实例不可替换（环境限制）：看门狗锁目录不可写（${info.error || '未知原因'}；${info.path}）→ 端口 ${wdPort} 上会长期停在 v${servedLabel}，本机已是 v${cur || '?'}。出路：修复该目录权限后执行 dsh-memory restart --port ${wdPort}，或前台观察 dsh-memory watchdog --port ${wdPort}`
                console.error(`[memory-eternal] ${line}`)
                // 首次（或状态过期）用 warn 让用户注意到；之后每次开机只记一条 boot 级「已知状态」，
                // 不再显示成失败 —— 报告者的原话：这台机器「每次开机一条 warn，永久持续」。
                logCapture('system', rec.firstTime ? 'warn' : 'boot', line)
              } catch { /* 状态记不下来也不影响：至少不误重试 */ }
              void blocked
              return
            }
            // 环境能写 → 清掉历史状态（修好权限后不该再显示「不可替换」）
            try { const st = await import('./lib/resident-state.js'); st.clearReplaceBlocked(process.env) } catch { /* 无妨 */ }
            // 「更新运行中的程序」的唯一安全形态 = 用新代码重启那个常驻进程（不是热替换内存里的模块）
            const why = `版本漂移：端口 ${wdPort} 上服务 v${servedLabel} ≠ 本机 v${cur}（${decision.reason}）→ 用新代码重启常驻实例`
            console.error(`[memory-eternal] ${why}`)
            logCapture('system', 'warn', why)
            const out = await m.restartResident({
              port: wdPort,
              vaultRoot: vaultDir(),
              interval: Number(cfg0.webCheckIntervalMs) || 5000,
              maxRestart: Number(cfg0.webMaxRestart) || 10,
            })
            const done = out.ok
              ? `常驻实例已重启：端口 ${wdPort} 正在服务 v${out.served}（等待 ${Math.round(out.waitedMs / 1000)}s）`
              : `常驻实例重启未确认生效（${out.stage}）：${out.error || '未知原因'} —— 可再试「设置 → 记忆 → 插件信息 → 重启常驻实例」，或执行 dsh-memory restart --port ${wdPort}`
            // 自愈刚把实例挪到配置端口：立刻收敛 web-info，别再让面板指向被收掉的那个端口（issue #29）
            if (out.ok) refreshWebInfo({ url: `http://127.0.0.1:${wdPort}`, port: wdPort, spawned: false })
            console.error(`[memory-eternal] ${done}`)
            // 用 warn 不用 fail：这是**服务管理**的失败（常驻实例没起来），不是沉淀管线坏了。
            // 过去这里记 fail 会把沉淀健康状态翻红，用户看到的是「自动沉淀异常」（实测 #28 的现场）。
            logCapture('system', out.ok ? 'boot' : 'warn', done)
            return
          }

          if (decision.action === 'warn') {
            const why = `常驻实例版本漂移（端口上服务 v${servedLabel} ≠ 本机 v${cur}），但 autoRestartOnDrift 已关闭 → 不自动重启；可点面板「重启常驻实例」或执行 dsh-memory restart --port ${wdPort}`
            console.error(`[memory-eternal] ${why}`)
            logCapture('system', 'warn', why)
            return
          }

          // 端口上没有我们的服务（也没人占着）→ 照常拉起一个常驻 watchdog
          const port = wdPort
          // 用 nodeBinary() 而非 process.execPath：Electron 宿主下后者是 Electron
          // 主程序，spawn 出来不会执行 watchdog.js（见 lib/node-bin.js）。
          const bin = nodeBinary()
          const wd = spawn(
            bin,
            [path.join(PACKAGE_ROOT, 'lib', 'watchdog.js'), '--port', String(port), '--interval', String(cfg0.webCheckIntervalMs || 5000), '--max-restart', String(cfg0.webMaxRestart || 10)],
            { detached: true, stdio: 'ignore', env: childEnv({ MEMORY_VAULT_DIR: vaultDir() }), windowsHide: true },
          )
          // spawn 失败默认静默：既写 stderr，也进自动沉淀日志（面板可见）
          wd.on('error', (error) => {
            const why = `watchdog spawn 失败（${bin}）：${error?.message || error}`
            console.error(`[memory-eternal] ${why}`)
            logCapture('system', 'fail', why)
          })
          wd.unref()
          watchdogProc = wd
          console.error(`[memory-eternal] watchdog spawned pid=${wd.pid} bin=${bin} port=${port}`)
        })
        .catch((error) => {
          const why = `watchdog 模块加载失败：${error?.message || error}`
          console.error(`[memory-eternal] ${why}`)
          logCapture('system', 'fail', why)
        })
    } else if (cfg0.autoWeb !== false) {
      // 配置关掉了 watchdogAutoSpawn，但机器上可能仍有常驻实例（#19）：**故意不自动杀**
      // （多会话共用同一个 watchdog），但必须把「它还在跑」讲清楚，否则用户以为已经关了。
      import('./lib/watchdog.js')
        .then((m) => {
          const alive = m.readWatchdogLock(process.env).watchdogs.filter((w) => Number(w.port) === wdPort && m.isPidAlive(w.pid))
          if (!alive.length) return
          const why = `watchdogAutoSpawn 已关闭，但仍有常驻 watchdog pid=${alive.map((w) => w.pid).join(',')} port=${wdPort} 在运行（配置改动不会自动停掉既有实例）；如需停止请执行 dsh-memory stop --port ${wdPort}`
          console.error(`[memory-eternal] ${why}`)
          logCapture('system', 'warn', why)
        })
        .catch(() => {})
    }

    return () => {
      if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null }
      // 注意：watchdog 进程是独立的，**故意不杀**（7×24 与多会话共用同一个实例）。
      // 因此同端口下的配置变更（含关闭 watchdogAutoSpawn）不会自动停掉或替换既有实例，
      // 需要显式执行 dsh-memory stop / restart（issue #19）。
    }
  }, 'memory-eternal: multi-host ensure')

  // 首次激活时：先做一次「灾难自动还原」体检，再确保 vault 目录存在。
  //
  // 为什么体检在 ensureVault 之前：ensureVault 会打开（必要时创建）主库。如果主库已经
  // 被写坏，先 open 只会把「坏库」的状态烙进这一批连接与缓存里；而在它之前判定损坏并
  // 用备份重建，后续所有逻辑拿到的就是一份健康的库。
  // 完整的判定/还原/留证/审计逻辑在 lib/auto-restore.js（独立 web 与看门狗共用同一份）。
  ctx.effect(() => {
    const root = vaultDir()
    ;(async () => {
      try {
        const { ensureHealthy } = await import('./lib/auto-restore.js')
        const r = await ensureHealthy(root)
        if (r && r.action === 'restored') {
          const why = `记忆库损坏 → 已用备份自动还原：${r.from}（恢复 ${r.cards} 张卡；原现场留证 ${r.movedAside?.length ?? 0} 项）`
          console.error('[memory-eternal] ' + why)
          logCapture('system', 'warn', why)
        }
      } catch (error) {
        console.error('[memory-eternal] auto-restore failed:', error?.message || error)
      }
      await ensureVault(root).catch((error) => console.error('[memory-eternal] ensureVault failed:', error))
    })()
  }, 'memory-eternal: ensure vault')
}

