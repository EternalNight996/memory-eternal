// #71：SessionEnd hook 必须「秒退」，且沉淀必须在宿主收尾之后仍然落地。
//
// 两个回归点都必须断言，少一个就会退回旧行为：
//   ① 耗时：旧实现在 stdin 读完后仍被未 unref 的兜底计时器钉住，空转到 2.05s；
//      宿主对 SessionEnd 的宽限约 1.5s，一到就杀进程 → 每次会话结束打印 "Hook cancelled"。
//   ② 落地：只把退出时间压下去还不够 —— 如果真活交给一个跟着宿主进程组一起被清的
//      子进程，就从「噪音」升级成「真丢数据」。所以要真跑一遍，等卡片落库。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { getDb, closeAllDb } from '../lib/db.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const HOOK = path.join(ROOT, 'hooks', 'capture.mjs')
const LEGACY = path.join(ROOT, 'hooks', 'claude-session.js')
const GUARD = path.join(ROOT, 'hooks', 'secret-guard.mjs')

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'me71-'))
after(async () => {
  closeAllDb()
  // Windows 上被 detached 子进程持有句柄时 unlink 会 EBUSY：等它写完再删，仍失败就不删
  // （临时目录留给系统清理，别让清理失败把一条通过的用例判成红）。
  for (let i = 0; i < 20; i++) {
    try { await fs.rm(TMP, { recursive: true, force: true }); return } catch { await new Promise((r) => setTimeout(r, 250)) }
  }
})

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 隔离环境：独立库 + 独立 DSH_HOME（否则会读到本机配置/真去连 LLM）。 */
function hookEnv(name) {
  const vault = path.join(TMP, name, 'vault')
  const home = path.join(TMP, name, 'home')
  const env = {
    ...process.env,
    MEMORY_VAULT_DIR: vault,
    DSH_HOME: home,
    MEMORY_LLM_BASE_URL: '',
    MEMORY_LLM_KEY: '',
    MEMORY_LLM_MODEL: '',
    MEMORY_DB_FILE: '',
  }
  // 别让外层环境把子进程误判成 worker 模式
  delete env.MEMORY_CAPTURE_PAYLOAD
  return { vault, home, env }
}

/** 跑一个真 hook 进程，返回退出码与耗时（毫秒）。 */
function runHook(script, args, payload, env, { endStdin = true } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now()
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { err += c })
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      try { child.stdin.destroy() } catch { /* 已关 */ }
      resolve({ code, signal, ms: Date.now() - t0, out, err })
    })
    child.stdin.on('error', () => { /* 宿主先关管道时 EPIPE 属正常 */ })
    child.stdin.write(JSON.stringify(payload))
    if (endStdin) child.stdin.end()
  })
}

/** 造一份真实形状的 transcript（JSONL，user + assistant 两条，长度足够过噪声门）。 */
async function writeTranscript(dir) {
  const file = path.join(dir, 'transcript.jsonl')
  await fs.mkdir(dir, { recursive: true })
  const lines = [
    {
      message: {
        role: 'user',
        content: '会话结束时记忆插件每次都打印 Hook cancelled，沉淀看起来也没生效，这种情况该从哪里开始定位？',
      },
    },
    {
      message: {
        role: 'assistant',
        content: [{
          type: 'text',
          text: '先量一下 hook 的实际耗时。同一份 transcript 重复跑三次都是二点零五秒，而纯工作时长只有五到十毫秒，说明这两秒几乎全是空转。'
            + '根因是读标准输入时那个兜底计时器没有解除引用，读取结束后也没有清理：Promise 早就完成了，但待触发的计时器仍把事件循环继续钉住，'
            + '进程于是干完活还要干等满兜底时长才退出。宿主的宽限只有一点五秒左右，一见超时就杀掉进程，于是每次关会话都报取消。'
            + '修法是把兜底计时器改成不钉住进程、并在读取结束时清掉，再把真正的沉淀交给独立子进程去做；'
            + '这样即使将来加上模型蒸馏要跑满四十五秒，也不会被宿主的收尾流程腰斩。',
        }],
      },
    },
  ]
  await fs.writeFile(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  return file
}

/** 轮询等到沉淀落库（卡片主库或隔离区都算），返回条数；超时返回 0。 */
async function waitCards(vault, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const db = getDb(vault)
      const n = db.prepare('SELECT (SELECT COUNT(*) FROM cards) + (SELECT COUNT(*) FROM quarantine) AS n').get().n
      if (Number(n) > 0) return Number(n)
    } catch { /* 子进程正在写，撞锁就下一轮再读 */ }
    await sleep(200)
  }
  return 0
}

test('capture.mjs：hook 本体秒退（< 1.5s），沉淀由独立子进程落库', async () => {
  const { vault, home, env } = hookEnv('capture')
  const transcript = await writeTranscript(path.join(TMP, 'capture'))
  const payload = { session_id: 'sess-71', transcript_path: transcript, hook_event_name: 'SessionEnd', cwd: ROOT }

  const r = await runHook(HOOK, ['claude-code'], payload, env)
  assert.equal(r.code, 0, 'hook 必须静默成功（stderr: ' + r.err.slice(0, 300) + '）')
  assert.ok(r.ms < 1500, `hook 本体必须秒退，实测 ${r.ms}ms（旧实现空转到 2050ms，会被宿主 1.5s 宽限杀掉）`)

  const n = await waitCards(vault)
  assert.ok(n > 0, `hook 退出后沉淀必须仍然落库（实测 20s 内 0 张卡片；home=${home}）`)

  // 署名必须是 agent 名，否则审核中心按来源筛选会失灵
  const db = getDb(vault)
  const rows = db.prepare("SELECT source FROM quarantine UNION ALL SELECT source FROM cards").all()
  assert.ok(rows.some((x) => String(x.source || '').startsWith('claude-code')), '卡片 source 必须是 claude-code')
})

test('capture.mjs：宿主不写 EOF（stdin 一直开着）也不会挂死', async () => {
  const { vault, env } = hookEnv('noeof')
  const transcript = await writeTranscript(path.join(TMP, 'noeof'))
  const payload = { session_id: 'sess-71-b', transcript_path: transcript, hook_event_name: 'SessionEnd', cwd: ROOT }

  const r = await runHook(HOOK, ['claude-code'], payload, env, { endStdin: false })
  assert.equal(r.code, 0)
  // 兜底计时器 2s 到点就 resolve，随后立刻交接退出；旧实现此时还要再被钉住 2s
  assert.ok(r.ms < 4000, `无 EOF 时也必须在兜底时长后退出，实测 ${r.ms}ms`)
  // 兜底路径同样不能丢数据（这条路径下 payload 是超时得到的，仍是完整 JSON）
  assert.ok((await waitCards(vault)) > 0, '无 EOF 路径下沉淀也必须落库')
})

test('三个 hook 入口不再自己攥着未 unref 的兜底计时器（纪律回归）', async () => {
  for (const file of [HOOK, LEGACY, GUARD]) {
    const src = await fs.readFile(file, 'utf8')
    assert.ok(src.includes("from './hook-core.mjs'"), `${path.basename(file)} 必须复用 hook-core 的 readStdin`)
    assert.ok(!/setTimeout\s*\(/.test(src), `${path.basename(file)} 不许再手写 setTimeout（#71 的根因就在这里）`)
  }
  const core = await fs.readFile(path.join(ROOT, 'hooks', 'hook-core.mjs'), 'utf8')
  assert.match(core, /\.unref\(\)/, 'hook-core 的兜底计时器必须 unref')
  assert.match(core, /clearTimeout\(/, 'hook-core 必须在读取结束时 clearTimeout')
  assert.match(core, /detached:\s*true/, '会话结束类 hook 必须 detached 交接')
})

test('secret-guard.mjs：没有密钥加载器时静默放行且不拖慢工具调用', async () => {
  const { env } = hookEnv('guard')
  const loader = path.join(os.homedir(), '.config', 'memory-eternal', 'secrets.py')
  const payload = { tool_name: 'Read', tool_input: { file_path: '/x/.credentials.yaml' } }

  const r = await runHook(GUARD, [], payload, env)
  assert.equal(r.code, 0)
  assert.ok(r.ms < 1000, `PreToolUse 守卫必须快进快出，实测 ${r.ms}ms`)
  if (!(await fs.stat(loader).catch(() => null))) {
    assert.equal(r.out.trim(), '', '本机没装加载器时不得输出任何决策')
  } else {
    // 装了加载器：要么放行（空输出），要么是合法的 deny 决策
    const s = r.out.trim()
    if (s) assert.equal(JSON.parse(s).hookSpecificOutput.permissionDecision, 'deny')
  }
})
