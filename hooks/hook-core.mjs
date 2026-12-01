// 记忆核心 · hook 公共内核：只有两条纪律，但两条都踩过坑（#71）。
//
// ① 读 stdin 的兜底计时器 **必须 unref + clearTimeout**：
//    Promise 早就 resolve 了，未 unref 的待触发 timer 仍会把 Node 事件循环钉住，
//    进程干完活还要空转满兜底时长才退出（实测 2.05s，其中真实工作只有 5–10ms）。
//    SessionEnd 的宿主宽限约 1.5s，于是每次会话结束都打印 "Hook cancelled" ——
//    活干完了才被杀，纯噪音，还让用户误判成「沉淀失败」。
//
// ② 会话结束类 hook **必须把真活交给 detached 子进程**：
//    配了 LLM 蒸馏后单次沉淀最长 AbortSignal.timeout(45000)。留在 hook 本体里
//    迟早会被宿主 teardown 腰斩 —— 那时不是空转被杀，而是真在干活时被杀，该会话
//    沉淀直接丢。做法：父进程把 stdin 原样落成临时文件 → spawn(detached,
//    stdio:'ignore') → 立刻 exit 0；子进程在独立进程组里继续跑，宿主清理自身
//    进程组时连带不到它。
//
// 注意：PreToolUse（secret-guard）**不能**走 detached —— 它必须在工具执行前
// 把 deny 决策写到 stdout，只能就地读完 stdin 后同步作答（这里只共用 ①）。

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 父子进程的握手变量：值为 payload 临时文件路径。 */
export const PAYLOAD_ENV = 'MEMORY_CAPTURE_PAYLOAD'

const PAYLOAD_PREFIX = 'memory-eternal-hook-'
const STALE_MS = 6 * 3600 * 1000

/**
 * 读 stdin（UTF-8 文本）。
 *
 * @param {{timeoutMs?: number}} [opts] 兜底时长，默认 2000ms
 * @returns {Promise<string>} 读到的全部内容（超时则返回已读到的部分，绝不 reject）
 */
export function readStdin({ timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    let buf = ''
    let done = false
    let timer = null
    const finish = () => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer) // 别让计时器留到事件循环尾部
      resolve(buf)
    }
    try {
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', (c) => { buf += c })
      process.stdin.on('end', finish)
      process.stdin.on('error', finish)
    } catch { finish() }
    timer = setTimeout(finish, Math.max(50, Number(timeoutMs) || 2000)) // hook 不能挂住宿主
    if (timer && typeof timer.unref === 'function') timer.unref()      // 也不许把进程钉住
  })
}

/** 当前进程是不是被 spawn 出来的 worker（payload 走临时文件，不读 stdin）。 */
export function isWorker() {
  return Boolean(process.env[PAYLOAD_ENV])
}

/** worker 侧取 payload：读文件后**先删**（里面有会话元数据，不该长期留在 tmp）。 */
export async function takePayload() {
  const file = process.env[PAYLOAD_ENV]
  if (!file) return ''
  let raw = ''
  try { raw = await fs.readFile(file, 'utf8') } catch { /* 读不到就当空 payload */ }
  try { await fs.unlink(file) } catch { /* 已删/无权限都无妨 */ }
  return raw
}

/** 顺手清理上次异常退出留下的 payload（只看自己前缀、且够旧的）。失败静默。 */
export async function cleanupStalePayloads(now = Date.now()) {
  try {
    const dir = os.tmpdir()
    for (const name of await fs.readdir(dir)) {
      if (!name.startsWith(PAYLOAD_PREFIX)) continue
      const file = path.join(dir, name)
      try {
        const st = await fs.stat(file)
        if (now - st.mtimeMs > STALE_MS) await fs.unlink(file)
      } catch { /* 单个文件失败不影响其它 */ }
    }
  } catch { /* 整个清理失败也无妨 */ }
}

/**
 * 把活交给 detached 子进程。
 *
 * @param {string} script 自身脚本绝对路径（worker 复用同一个入口）
 * @param {string[]} args 透传参数（如 agent 名）
 * @param {string} payload hook stdin 原文
 * @param {NodeJS.ProcessEnv} [env] 子进程环境，默认继承
 * @returns {Promise<boolean>} true=已交接成功；false=起不来，调用方应就地兜底
 */
export async function spawnDetached(script, args = [], payload = '', env = process.env) {
  const rand = Math.random().toString(36).slice(2, 8)
  const tmp = path.join(os.tmpdir(), `${PAYLOAD_PREFIX}${process.pid}-${Date.now()}-${rand}.json`)
  try {
    // 0600：payload 里有会话元数据（transcript 路径 / 可能的最后一条消息），别给同机其他用户看
    await fs.writeFile(tmp, payload || '{}', { encoding: 'utf8', mode: 0o600 })
    const child = spawn(process.execPath, [script, ...args], {
      detached: true,                 // 独立进程组：宿主清理自己的进程组时连带不到
      stdio: 'ignore',                // 不占宿主管道，也就不会因 EPIPE 被拽回来
      windowsHide: true,
      env: { ...env, [PAYLOAD_ENV]: tmp },
    })
    if (!child.pid) throw new Error('spawn 没有返回 pid')
    child.unref()                     // 父进程不必等它
    return true
  } catch {
    try { await fs.unlink(tmp) } catch { /* 清不掉就算了 */ }
    return false
  }
}
