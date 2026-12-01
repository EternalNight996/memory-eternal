// issue #72 ③ 的回归守卫：漏 await 的 Promise 拒绝不许把进程带走。
//
// 这里真的**起一个子进程**去触发未处理拒绝，而不是只读源码：
// 上一轮的 bug 恰恰是「代码看起来在 try/catch 里」，只有真跑才暴露。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function runChild(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'me-guard-'))
  const file = path.join(dir, 'child.mjs')
  fs.writeFileSync(file, body, 'utf8')
  try {
    return execFileSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('装了兜底：未处理的 Promise 拒绝只记录，进程继续跑', () => {
  const guardUrl = new URL('../lib/process-guard.js', import.meta.url).href
  const out = runChild(`
    import { installRejectionGuard } from ${JSON.stringify(guardUrl)}
    installRejectionGuard('audit')
    Promise.reject(new Error('boom-await-missing'))
    setTimeout(() => { console.log('STILL-ALIVE'); process.exit(0) }, 60)
  `)
  assert.match(out, /STILL-ALIVE/, '进程必须还活着（exit 0 且打印 STILL-ALIVE）')
})

test('同一错误只记录一次（防重试循环刷屏）', () => {
  const guardUrl = new URL('../lib/process-guard.js', import.meta.url).href
  // stderr 里统计出现次数；用 execFileSync 拿不到 stderr，这里改成临时文件重定向
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'me-guard-'))
  const file = path.join(dir, 'child.mjs')
  const log = path.join(dir, 'out.txt')
  fs.writeFileSync(file, `
    import fs from 'node:fs'
    import { installRejectionGuard } from ${JSON.stringify(guardUrl)}
    const errs = []
    const orig = console.error
    console.error = (...a) => { errs.push(a.join(' ')); }
    installRejectionGuard('audit')
    const err = new Error('same-boom')
    Promise.reject(err); Promise.reject(err); Promise.reject(err)
    setTimeout(() => { fs.writeFileSync(${JSON.stringify(log)}, String(errs.length)); process.exit(0) }, 80)
  `, 'utf8')
  try {
    execFileSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8', timeout: 15000 })
    const n = Number(fs.readFileSync(log, 'utf8'))
    assert.equal(n, 1, '同一个错误只该打一行日志，实际 ' + n)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('幂等：重复安装不会重复注册监听', () => {
  const guardUrl = new URL('../lib/process-guard.js', import.meta.url).href
  const out = runChild(`
    import { installRejectionGuard } from ${JSON.stringify(guardUrl)}
    const a = installRejectionGuard('a')
    const b = installRejectionGuard('b')
    console.log(JSON.stringify({ a, b, listeners: process.listenerCount('unhandledRejection') }))
  `)
  const j = JSON.parse(out.trim())
  assert.equal(j.a, true, '第一次应装上')
  assert.equal(j.b, false, '第二次应是幂等 no-op')
  assert.equal(j.listeners, 1, '只允许一个监听器')
})
