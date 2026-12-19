// 记忆核心 · 独立进程沉淀管线（MCP / CLI / hooks 共用）。
//
// 复刻 index.js runCapture 的判定链（预筛→配额→LLM 蒸馏→新建/追加→词法兜底），
// 但 LLM 来源是 lib/llm-openai.js 的 OpenAI 兼容适配器而非 DSH llm 服务。
// 未配置 LLM 时降级：跳过蒸馏，直接把原文写成一张卡（kind/tool 或调用方指定），
// 保证「无 LLM 环境也能沉淀，只是不压缩」。

import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { captureCard, captureUpdate, pickNeighbors, summarizeTurnDetailed, routeCandidates, stripRuntimeNoise, hasUsableContent, deriveTitle, isUsableTitle, agentCardKind, preferenceLines } from './capture.js'
import { resolveVaultDir, defaultVaultRoot } from './vault-resolve.js'
import { createLlmFromEnv } from './llm-openai.js'
import { recordLedger } from './ledger.js'
import { resolveCardPath } from './vault.js'

/**
 * 解析当前 vault 目录。
 *
 * 优先级必须与宿主 index.js 的 vaultDir() **完全一致**：
 *   MEMORY_VAULT_DIR → activeVault 命中 vaultProfiles → vaultDir → 默认 ~/.dsh/memory-vault。
 * 旧实现只认 MEMORY_VAULT_DIR / 默认路径，于是用户在宿主里切库后，CLI / MCP / hooks /
 * 独立 web / sweep 仍然写默认库 —— 同一台机器上记忆被劈成两份（dsh-memory-eternal#5）。
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} 绝对路径
 */
export function defaultVaultDir(env = process.env) {
  if (env.MEMORY_VAULT_DIR && env.MEMORY_VAULT_DIR.trim()) return path.resolve(env.MEMORY_VAULT_DIR.trim())
  try {
    const cfg = readConfig(env) || {}
    // 与宿主共用同一套解析（含 match.workspace 的按项目选库）
    return resolveVaultDir({
      env,
      profiles: cfg.vaultProfiles,
      activeVault: cfg.activeVault,
      configured: cfg.vaultDir,
    }).root
  } catch { /* 读不到共享配置就回落默认库 */ }
  return defaultVaultRoot(env)
}

// 读取 DSH 设置的完整配置（写入的共享文件），使独立 web / MCP hook 捕获与 DSH 设置同步。
const CONFIG_FILE = 'memory-eternal-config.json'
export function configFilePath(env = process.env) {
  return path.join(env.DSH_HOME || path.join(os.homedir(), '.dsh'), CONFIG_FILE)
}
function readConfig(env = process.env) {
  try {
    return JSON.parse(fs.readFileSync(configFilePath(env), 'utf8'))
  } catch { return null }
}
function splitList(x) { return (Array.isArray(x) ? x : String(x || '').split(',')).map((s) => String(s).trim()).filter(Boolean) }

/**
 * 沉淀一段对话文本到 vault。
 * @returns {Promise<{ok:boolean, action:'created'|'appended'|'skipped'|'failed', path?:string, reason?:string, degraded?:boolean}>}
 */
export async function runStandaloneCapture(vaultRoot, text, { source = '', llm, env = process.env, minChars = 120 } = {}) {
  // 入料噪声闸门（P0）：先剥运行时注入（环境快照 / team 广播 / teammate 原文 / 工具说明），
  // 再判断是否还有真实内容。此处是 MCP memory_capture / CLI / hooks 的共同入口。
  const clean = stripRuntimeNoise(text)
  if (clean.length < minChars) return { ok: false, action: 'skipped', reason: 'text too short' }
  if (!hasUsableContent(clean)) return { ok: false, action: 'skipped', reason: 'text is runtime noise' }
  const title = deriveTitle(clean)
  if (!isUsableTitle(title)) return { ok: false, action: 'skipped', reason: 'cannot derive a usable title' }

  // 记忆账本：独立进程（MCP / CLI / hooks）的沉淀也要记账 —— 否则「哪个入口花了 token」永远说不清。
  const t0 = Date.now()
  let llmCalls = 0
  let routeUsed = null
  let outChars = 0
  const finish = (res) => {
    try {
      recordLedger(vaultRoot, {
        kind: 'capture',
        charsIn: clean.length,
        chars: outChars,
        llmCalls,
        provider: routeUsed ? routeUsed.provider : '',
        model: routeUsed ? routeUsed.model : '',
        ms: Date.now() - t0,
        ok: !!(res && res.ok === true),
        note: res && res.action ? res.action : '',
      })
    } catch { /* 账本失败不影响沉淀 */ }
    return res
  }

  // 自动审核：共享配置文件(DSH)优先，其次 env，默认 all（独立进程无 DSH settings）
  // 注：`shared` 原先在回调里局部读取，第 80 行的路由兜底却引用了外层同名变量 → ReferenceError
  // 被下面的 try/catch 静默吞掉，导致 captureProvider/captureModel 在本进程从不生效。这里提到函数级。
  const shared = readConfig(env)
  const resolveAuditStatus = (kind, sub) => {
    const mode = shared?.auditMode || env.MEMORY_AUDIT_MODE || 'all'
    const agents = shared?.auditExemptAgents ? splitList(shared.auditExemptAgents) : splitList(env.MEMORY_AUDIT_EXEMPT_AGENTS || '')
    const kinds = shared?.auditExemptKinds ? splitList(shared.auditExemptKinds) : splitList(env.MEMORY_AUDIT_EXEMPT_KINDS || '')
    if (mode === 'none') return 'approved'
    if (agents.includes('__all__') || agents.includes(sub)) return 'approved'
    if (kinds.includes('__all__') || kinds.includes(kind)) return 'approved'
    return 'pending'
  }

  const llmClient = llm ?? createLlmFromEnv(env)
  // 与宿主同样的候选路由：显式配置优先，其余按注册顺序兜底（别写死 providers[0]，见 issue #3）
  const routes = llmClient ? await routeCandidates(llmClient, { provider: shared?.captureProvider, model: shared?.captureModel }) : []
  const route = routes[0] ?? null
  const attempted = Boolean(llmClient && route) // 是否真的尝试过蒸馏（决定兜底卡是否强制进审核）

  // 有 LLM：蒸馏判定链（与 DSH 侧一致）
  if (llmClient && route) {
    try {
      routeUsed = route
      const neighbors = await pickNeighbors(vaultRoot, { title: '', body: clean.slice(0, 400) }, 8)
      llmCalls++
      const detailed = await summarizeTurnDetailed(llmClient, route, clean, { existing: neighbors, signal: AbortSignal.timeout(45000) })
      const result = detailed.card
      if (result) outChars = JSON.stringify(result).length
      // 独立进程也必须把真实失败暴露出来（走 stderr），别再静默降级成「无输出」
      if (detailed.failure) {
        process.stderr.write(`[memory-eternal] 蒸馏失败（${route.provider}/${route.model}）：${detailed.failure.code} ${detailed.failure.message}\n`)
      }
      // issue #64（宿主已修，独立进程漏了）：append_to 的结果**没有 save 字段**。
      // 旧写法 `result.save === true` 会让「追加到已有卡」永远进不来，静默落到下面的原文卡兜底 ——
      // 表面不报错，实际每次都多建一张重复卡。先判 append_to，再判 save。
      if (result && (result.append_to || result.save === true)) {
        if (result.append_to) {
          // 与宿主 index.js 同一病灶：模型给的 append_to 可能只是标题派生的裸 slug
          // （无 kind 根目录、无 .md）。先归一再追加；确实不存在时降级新建，绝不把整轮沉淀抛成失败。
          const appendTarget = resolveCardPath(vaultRoot, result.append_to) || result.append_to
          try {
            await captureUpdate(vaultRoot, appendTarget, result.update, { threshold: 0.62 })
            return finish({ ok: true, action: 'appended', path: appendTarget })
          } catch (err) {
            if (!String((err && err.message) || '').startsWith('卡片不存在')) throw err
            process.stderr.write(`[memory-eternal] 追加目标不存在（${result.append_to}）→ 改为新建卡片，内容不丢弃\n`)
            const fbBody = String(result.update || '').trim()
            result.body = fbBody
            result.title = result.title || deriveTitle(fbBody)
            result.kind = result.kind || agentCardKind('knowledge')
          }
        }
        // 独立进程同样不许把模型输出写成 skill：kind 收敛到 agent 可沉淀范围（skill → knowledge）。
        const kind = agentCardKind(result.kind)
        const card = { kind, title: result.title, tags: result.tags, body: result.body, source, status: resolveAuditStatus(kind, source || 'agent'), submittedBy: source || 'agent', severity: 'info', reason: 'AI 自动沉淀（蒸馏卡）' }
        const prefs = preferenceLines(clean)
        if (prefs.length) {
          card.body = String(card.body || '') + '\n\n偏好摘要：\n- ' + prefs.join('\n- ')
          card.tags = [...(Array.isArray(card.tags) ? card.tags : []), 'preference']
        }
        const out = await captureCard(vaultRoot, card, { threshold: 0.62 })
        if (out.ok) return finish({ ok: true, action: 'created', path: out.path ?? out.rel })
        if (out.duplicate) {
          await captureUpdate(vaultRoot, out.duplicate.path, `${result.title}：${result.body.slice(0, 400)}`, { threshold: 0.62 })
          return finish({ ok: true, action: 'appended', path: out.duplicate.path })
        }
        return finish({ ok: false, action: 'failed', reason: String(out.reason || 'write failed') })
      }
      if (result && result.save === false) return finish({ ok: true, action: 'skipped', reason: 'model judged not durable' })
    } catch (error) {
      // LLM 失败 → 落入降级路径，不能让一次网络抖动丢掉沉淀
    }
  }

  // 降级：无 LLM（或 LLM 调用失败）→ 原文卡（kind 默认 content，dedup 开）
  // 标题用 deriveTitle 派生（不再 slice 硬切）；正文用剥离噪声后的 clean。
  outChars = clean.length
  const out = await captureCard(vaultRoot, {
    kind: 'content',
    title,
    tags: attempted ? ['raw', 'distill-failed', ...(preferenceLines(clean).length ? ['preference'] : [])] : ['raw', ...(preferenceLines(clean).length ? ['preference'] : [])],
    body: clean,
    source: source || 'manual',
    // 蒸馏失败 → 一律进审核（不受 auditMode 豁免）；只是没开蒸馏 → 按原审核策略
    status: attempted ? 'pending' : resolveAuditStatus('content', source || 'agent'),
    submittedBy: source || 'agent',
    severity: 'info',
    reason: attempted ? 'AI 自动沉淀（蒸馏失败 → 原文卡兜底）' : 'AI 自动沉淀（原文卡）',
  }, { threshold: 0.62 })
  if (out.ok) return finish({ ok: true, action: 'created', path: out.path ?? out.rel, degraded: true })
  if (out.duplicate) {
    await captureUpdate(vaultRoot, out.duplicate.path, clean.slice(0, 400), { threshold: 0.62 })
    return finish({ ok: true, action: 'appended', path: out.duplicate.path, degraded: true })
  }
  return finish({ ok: false, action: 'failed', reason: String(out.reason || 'write failed') })
}
