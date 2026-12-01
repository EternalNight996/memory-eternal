#!/usr/bin/env node
// 记忆核心 · Claude Code SessionEnd/PreCompact hook（Windows 友好，纯 node）。
//
// Claude Code 在会话结束/压缩前触发，stdin 传入 JSON：
//   { session_id, transcript_path, hook_event_name, cwd, ... }
// 本脚本解析 transcript JSONL，提取最近若干轮 user/assistant 文本，蒸馏入库。
// 由 lib/setup.js 自动注册到 ~/.claude/settings.json 的 hooks.SessionEnd。
//
// 特性：静默失败（hook 崩溃不能影响 Claude Code）；幂等（重复跑同一段只追加）;
//       **hook 本体秒退**（#71，与 capture.mjs 同一套 detached 交接，见 hook-core.mjs）。
//
// 说明：新装用户由 setup 注册的是 capture.mjs（通用版，codex/cursor 共用）；
// 本文件是早期注册路径的兼容入口，跑的是同一套纪律与同一条沉淀管线。

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanupStalePayloads, isWorker, readStdin, spawnDetached, takePayload } from './hook-core.mjs'

const SELF = fileURLToPath(import.meta.url)

/** 真正的沉淀：解析 payload → 抽对话 → 入库。父进程与 worker 共用这一段。 */
async function captureFrom(raw) {
  let input = {}
  try { input = JSON.parse(raw || '{}') } catch { /* 静默 */ }

  const transcriptPath = input.transcript_path
  if (!transcriptPath) return
  let lines
  try { lines = (await fs.readFile(transcriptPath, 'utf8')).split('\n').filter(Boolean) } catch { return }

  // 提取尾部对话文本（user 与 assistant 的 message.content 文本部分）
  const texts = []
  for (const line of lines.slice(-400)) {
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    const msg = rec?.message
    if (!msg || !msg.role) continue
    const content = msg.content
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      text = content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
    }
    if (text && text.trim().length > 4) texts.push(`${msg.role}: ${text.trim()}`)
  }
  const conversation = texts.slice(-30).join('\n\n')
  if (conversation.trim().length < 120) return

  const { runStandaloneCapture, defaultVaultDir } = await import('../lib/capture-run.js')
  await runStandaloneCapture(defaultVaultDir(), conversation, {
    source: `claude-code:${input.session_id || path.basename(transcriptPath)}`,
  })
}

async function main() {
  if (isWorker()) {
    await captureFrom(await takePayload())
    return
  }
  const raw = await readStdin()
  void cleanupStalePayloads()
  if (!(await spawnDetached(SELF, [], raw))) await captureFrom(raw)
}

await main().catch(() => { /* hook 静默失败 */ })
process.exit(0)
