// 宿主内嵌面板的极简版回归：模拟 DSH 的 `/memory-eternal/api/ui/app` 入口，
// 断言 app.js 会把 chunk 请求发到 **同目录** 的 minimal.js（而不是打到宿主源 404）。
//
// 为什么单独写：这个 bug 只在「内嵌面板」路径出现（独立 Web 的 /minimal.js 是对的），
// ui-mode-check 跑的是独立 Web，永远抓不到。
//
// 用法：node scripts/ui-embed-check.mjs [--port 7962] [--cdp 9420] [--out .ui-embed]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d }
const PORT = Number(arg('port', 7962))
const CDP = Number(arg('cdp', 9420))
const OUT = path.resolve(arg('out', '.ui-embed'))
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms))
fs.mkdirSync(OUT, { recursive: true })

let passed = 0
const fails = []
const check = (name, ok, detail = '') => {
  if (ok) { passed++; console.log('  ✓ ' + name + (detail ? ' — ' + detail : '')) } else { fails.push(name); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}

// ---- 1. 模拟宿主内嵌入口（页面在 /memory-eternal/api/ui/，API 在 /memory-eternal/api/） ----
const WEB = path.join(ROOT, 'web')
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  const p = decodeURIComponent(u.pathname)
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body) }
  try {
    if (p === '/memory-eternal/api/ui/app' || p === '/memory-eternal/api/ui/config') return send(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(WEB, 'index.html')))
    if (p === '/memory-eternal/api/ui/app.js') return send(200, 'application/javascript; charset=utf-8', fs.readFileSync(path.join(WEB, 'app.js')))
    if (p === '/memory-eternal/api/ui/minimal.js') return send(200, 'application/javascript; charset=utf-8', fs.readFileSync(path.join(WEB, 'minimal.js')))
    // API 一律回最小可用 JSON（本检查只看「能不能把极简版挂起来」，不看数据）
    if (p.startsWith('/memory-eternal/api/')) {
      if (p.endsWith('/overview')) return send(200, 'application/json', JSON.stringify({ ok: true, version: '0.0.0-test', pkgVersion: '0.0.0-test', total: 0 }))
      if (p.endsWith('/cards')) return send(200, 'application/json', JSON.stringify({ ok: true, cards: [], total: 0 }))
      return send(200, 'application/json', JSON.stringify({ ok: true }))
    }
    // 其它静态资源（图标等）
    const f = path.join(WEB, p.replace(/^\/(memory-eternal\/api\/ui\/)?/, ''))
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return send(200, 'application/octet-stream', fs.readFileSync(f))
    return send(404, 'text/plain', 'not found')
  } catch (e) { return send(500, 'text/plain', String(e && e.message)) }
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'me-embed-'))
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run',
  '--window-size=1280,900', '--user-data-dir=' + profile, '--remote-debugging-port=' + String(CDP), 'about:blank'], { stdio: 'ignore', windowsHide: true })
let ws = null
try {
  for (let i = 0; i < 100; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break } catch { /* wait */ } await SLEEP(200) }
  const t = await (await fetch('http://127.0.0.1:' + CDP + '/json/new?' + encodeURIComponent(`http://127.0.0.1:${PORT}/memory-eternal/api/ui/app?ui=minimal`), { method: 'PUT' })).json()
  ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pend = new Map()
  const errs = []
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result) }
    else if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails || {}; errs.push(String((d.exception && d.exception.description) || d.text).split('\n')[0]) }
  }
  const send = (method, params = {}) => { const i = ++id; return new Promise((res, rej) => { pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })) }) }
  const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('eval failed'); return r.result && r.result.value }
  await send('Page.enable'); await send('Runtime.enable')

  // 2. 等到极简版挂起来（或超时）
  let mounted = false
  for (let i = 0; i < 120; i++) { if (await ev(`!!document.querySelector('.mx-root')`)) { mounted = true; break } await SLEEP(150) }
  const info = await ev(`(() => {
    const res = performance.getEntriesByType('resource').filter((r) => /minimal\\.js/.test(r.name)).map((r) => r.name)
    return {
      mounted: !!document.querySelector('.mx-root'),
      chunkReqs: res,
      err: (document.querySelector('.mx-root') ? '' : (document.body.innerText || '').slice(0, 120)),
    }
  })()`)

  check('内嵌面板（/memory-eternal/api/ui/）能挂起极简版', mounted, mounted ? 'main=.mx-root' : 'body=' + JSON.stringify(info.err))
  check('chunk 请求落在 ui 目录下（不是宿主源 /minimal.js）', info.chunkReqs.length > 0 && info.chunkReqs.every((u) => u.includes('/memory-eternal/api/ui/minimal.js')), JSON.stringify(info.chunkReqs))
  check('没有「极简版没能加载」错误页', !/极简版没能加载/.test(String(info.err)), 'err=' + JSON.stringify(info.err))
  check('全程无 JS 异常', errs.length === 0, errs.slice(0, 2).join(' | '))

  const shot = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(OUT, 'embed-minimal.png'), Buffer.from(shot.data, 'base64'))
} finally {
  try { ws && ws.close() } catch { /* 忽略 */ }
  try { chrome.kill() } catch { /* 忽略 */ }
  try { server.close() } catch { /* 忽略 */ }
  await SLEEP(300)
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

console.log('\n' + (fails.length ? '✗ 未通过 ' + fails.length + ' / ' + (passed + fails.length) + ' 项：' + fails.join(' / ') : '✓ 全部 ' + passed + ' 项通过'))
process.exitCode = fails.length ? 1 : 0
