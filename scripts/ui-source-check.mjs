#!/usr/bin/env node
// 极简版「来源字段」验收：用**临时库**造带来源标签的卡，真开 Chrome 点一遍。
//
// 为什么单独一个脚本：主干（0.55/0.57）的 cards 表没有来源列，来源只能写在 tags 里；
// 分支 wip/source-governance 才回结构化 source 并支持服务端过滤。极简版承诺「通用兼容」，
// 就必须在**主干形态**下也能：显示来源行、按机器人/人/会话/场景筛、详情看完整来源、回填有明确反馈。
// 这些只有造数据真跑才验得出来，源码守卫证明不了。
//
// 用法：node scripts/ui-source-check.mjs
// 退出码非 0 = 有断言失败。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeCard } from '../lib/vault.js'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const WEB_PORT = 7936
const CDP_PORT = 9369
const OUT = path.join(ROOT, '.ui-mode-source')
const CHROME = process.env.ME_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const clip = (v, n = 160) => { const s = String(v === undefined || v === null ? '' : v); return s.length > n ? s.slice(0, n) + '…' : s }
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: clip(detail) }); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + clip(detail) : '')) }

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = [] }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error('WebSocket 失败: ' + (e && e.message || e))) })
    const cdp = new Cdp(ws)
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && cdp.pending.has(m.id)) {
        const { res, rej } = cdp.pending.get(m.id); cdp.pending.delete(m.id)
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = (m.params && m.params.exceptionDetails) || {}
        cdp.errors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown').split('\n')[0])
      }
    }
    return cdp
  }
  send(method, params = {}) { const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })) }) }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error('页面脚本异常：' + (r.exceptionDetails.text || '') + ' ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || ''))
    return r.result && r.result.value
  }
  async shot(file) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')) }
  async goto(url) { await this.send('Page.navigate', { url }); await sleep(2200) }
}

const seedVault = async (dir) => {
  const mk = (title, tags) => writeCard(dir, {
    kind: 'knowledge', title, tags,
    body: '# ' + title + '\n\n正文足够长，用于通过最小长度校验；内容是测试用的，不重要。',
    status: 'pending', submittedBy: 'test',
  }, { dedup: false })
  // b1 群聊 / b1 私聊 / b2 群聊 —— 用来验证「按机器人筛」「私聊不进群聊」
  await mk('来源卡·群聊·b1', ['bot:b1', 'platform:qq', 'agent:qq:10001', 'person:2472674814', 'from:小明',
    'session:qq:group:984074316', 'scope:group', 'visibility:public', 'group:984074316', 'memtype:daily'])
  await mk('来源卡·私聊·b1', ['bot:b1', 'platform:qq', 'agent:qq:10001', 'person:2472674814', 'from:小明',
    'session:qq:private:2472674814', 'scope:private', 'visibility:private', 'memtype:daily'])
  await mk('来源卡·群聊·b2', ['bot:b2', 'platform:qq', 'agent:qq:10002', 'person:10000000001', 'from:小红',
    'session:qq:group:123456789', 'scope:group', 'visibility:public', 'group:123456789', 'memtype:knowledge'])
}

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'me-src-vault-'))
  // 关键：用**独立 DSH_HOME** 起实例。云端连接配置落在 $DSH_HOME 下，
  // 不隔离的话本机会带着「已连云端」的状态启动，页面把请求全代理到云端 —— 测试就跑到别人的库上了
  // （第一次跑就是这么翻车的：卡片全是真实库里的，来源自然一个都没有）。
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-src-home-'))
  let web = null
  let chrome = null
  let profile = ''
  let cdp = null
  try {
    await seedVault(vault)
    check('临时库已造出 3 张带来源标签的卡', fs.existsSync(path.join(vault, 'memory-eternal.db')))

    web = spawn(process.execPath, ['lib/web.js', '--port', String(WEB_PORT), '--vault', vault], {
      cwd: ROOT, stdio: 'ignore', env: { ...process.env, DSH_HOME: home, MEMORY_ETERNAL_VERSION: 'ui-source-check' },
    })
    let up = false
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch('http://127.0.0.1:' + WEB_PORT + '/memory-eternal/api/health'); if (r.ok) { up = true; break } } catch { /* wait */ }
      await sleep(500)
    }
    check('临时实例可访问（主干形态：/cards 无 source 字段）', up)
    if (!up) throw new Error('实例没起来')

    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'me-src-'))
    chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
      '--window-size=1280,860', '--user-data-dir=' + profile, '--remote-debugging-port=' + String(CDP_PORT), 'about:blank'],
    { stdio: 'ignore', windowsHide: true })
    let dev = false
    for (let i = 0; i < 100; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version'); if (r.ok) { dev = true; break } } catch { /* wait */ } await sleep(200) }
    check('Chrome 起得来', dev)
    if (!dev) throw new Error('Chrome DevTools 没起来')
    const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' })).json()
    cdp = await Cdp.connect(t.webSocketDebuggerUrl)
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable')

    await cdp.goto('http://127.0.0.1:' + WEB_PORT + '/?ui=minimal')
    await sleep(2500)

    // 1. 卡片来源行（列表）
    const rows = await cdp.eval(`(() => {
      const cards = [...document.querySelectorAll('.mx-cards .mc-cardrow')]
      const srcs = [...document.querySelectorAll('.mx-cards .mx-src')]
      return {
        cards: cards.length,
        srcLines: srcs.map((s) => s.innerText.replace(/\\s+/g, ' ').trim()),
        scenes: [...document.querySelectorAll('.mx-src-scene')].map((s) => s.className + ':' + s.innerText.trim()),
      }
    })()`)
    check('列表卡片仍是经典版 CardRow', rows.cards >= 3, 'cards=' + rows.cards)
    check('每张有来源的卡下面都有来源行', rows.srcLines.length >= 3, 'srcLines=' + rows.srcLines.length)
    check('来源行带群聊/私聊标识', rows.scenes.some((x) => x.includes('群聊')) && rows.scenes.some((x) => x.includes('私聊')), JSON.stringify(rows.scenes.slice(0, 3)))
    check('列表里 QQ 已脱敏（出现 …）', rows.srcLines.some((x) => x.includes('…')), rows.srcLines[0] || '')

    // 2. 来源筛选面板：候选值从已加载卡片解析出来
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mx-chip')].find((x) => (x.innerText || '').trim().startsWith('来源')); if (b) b.click(); return !!b })()`)
    await sleep(900)
    const panel = await cdp.eval(`(() => {
      const bar = document.querySelector('.mx-srcbar')
      if (!bar) return null
      return {
        labels: [...bar.querySelectorAll('.lbl')].map((x) => x.innerText.trim()),
        chips: [...bar.querySelectorAll('.mx-chip')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim()),
        note: (bar.querySelector('.mx-src-note') || {}).innerText || '',
      }
    })()`)
    check('来源筛选面板打开', !!panel)
    check('面板含 机器人 / 发送者 / 会话 / 场景 四组', !!panel && ['机器人', '发送者', '会话', '场景'].every((x) => panel.labels.includes(x)), JSON.stringify(panel && panel.labels))
    check('候选值来自卡片解析（b1 / b2 可见）', !!panel && panel.chips.some((x) => x.includes('b1')) && panel.chips.some((x) => x.includes('b2')), JSON.stringify(panel && panel.chips.slice(0, 8)))
    await cdp.shot(path.join(OUT, '1-source-panel.png'))

    // 3. 按机器人筛（主干不支持服务端过滤 → 必须本地兜底生效）
    const picked = await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.mx-srcbar .mx-chip')].find((x) => (x.innerText || '').includes('b2'))
      if (!btn) return false
      btn.click()
      return true
    })()`)
    await sleep(1400)
    const afterFilter = await cdp.eval(`(() => ({
      cards: [...document.querySelectorAll('.mx-cards .mc-cardrow')].map((c) => (c.querySelector('.mc-v5-card-title') || {}).innerText || ''),
      note: (document.querySelector('.mx-src-note') || {}).innerText || '',
      srcChip: [...document.querySelectorAll('.mx-chip')].filter((x) => (x.innerText || '').startsWith('来源')).map((x) => x.innerText.trim()),
    }))()`)
    check('按机器人 b2 筛后只剩 b2 的卡', afterFilter.cards.length === 1 && afterFilter.cards[0].includes('b2'), JSON.stringify(afterFilter.cards))
    check('本地兜底有明确提示（后端未支持服务端过滤）', /本地过滤|local/i.test(afterFilter.note), afterFilter.note)
    check('「来源」按钮显示生效条件数', afterFilter.srcChip.some((x) => /来源\s*·\s*1/.test(x)), JSON.stringify(afterFilter.srcChip))

    // 4. 场景=群聊：私聊卡必须被排除（§7 隔离）
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mx-srcbar .mx-chip')].find((x) => (x.innerText || '').trim() === '群聊'); if (b) b.click(); return !!b })()`)
    await sleep(1200)
    const groupOnly = await cdp.eval(`(() => [...document.querySelectorAll('.mx-cards .mc-cardrow')].map((c) => (c.querySelector('.mc-v5-card-title') || {}).innerText || ''))()`)
    check('切到「群聊」后私聊卡被排除', !groupOnly.some((t) => t.includes('私聊')), JSON.stringify(groupOnly))

    // 5. 详情里的来源块（完整值，不脱敏）
    await cdp.eval(`(() => { const c = document.querySelector('.mx-cards .mc-cardrow'); if (c) c.click(); return !!c })()`)
    await sleep(1600)
    const detail = await cdp.eval(`(() => {
      const box = document.querySelector('.mx-md-src')
      if (!box) return null
      return {
        rows: [...box.querySelectorAll('.mx-md-src-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
      }
    })()`)
    check('详情里有「来源」块', !!detail)
    check('来源块含 机器人/发送者/会话/场景/可见性', !!detail && ['机器人', '发送者', '会话', '场景', '可见性'].every((k) => detail.rows.some((r) => r.startsWith(k))), JSON.stringify(detail && detail.rows))
    check('详情显示完整会话（不脱敏）', !!detail && detail.rows.some((r) => /qq:group:\d+/.test(r)), JSON.stringify(detail && detail.rows.slice(0, 4)))
    await cdp.shot(path.join(OUT, '2-source-detail.png'))

    // 6. 回填按钮：主干没有 /cards/retag → 必须明确提示，不许静默
    await cdp.eval(`(() => { const x = document.querySelector('.mx-x'); if (x) x.click(); return !!x })()`)
    await sleep(600)
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mx-btn')].find((x) => (x.innerText || '').includes('回填')); if (b) b.click(); return !!b })()`)
    await sleep(1800)
    const toast = await cdp.eval(`(() => { const t = document.querySelector('.mx-toast'); return t ? t.innerText.replace(/\\s+/g, ' ').trim() : '' })()`)
    check('回填在主干上给出明确提示（不静默失败）', /不支持|retag/i.test(toast), toast)

    // 7. 分流视图的两个「来源维度」：场景 / 机器人（有来源数据时列要真的分开）
    // 先回到干净状态：前面的用例把来源筛选留在了「b2 + 群聊」，不分流的话只会剩一列 ——
    // 那是正确行为，但会让这里的断言失去意义（分列必须建立在「没筛」的全集上）。
    await cdp.goto('http://127.0.0.1:' + WEB_PORT + '/?ui=minimal')
    await sleep(1800)
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mx-segbtn')].find((x) => (x.innerText || '').trim() === '分流'); if (b) b.click(); return !!b })()`)
    await sleep(1200)
    const pickDim = async (label) => {
      await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mxf-dim')].find((x) => (x.innerText || '').trim() === ${JSON.stringify(label)}); if (b) b.click(); return !!b })()`)
      await sleep(900)
      return cdp.eval(`(() => ({
        cols: [...document.querySelectorAll('.mxf-col .mxf-head .nm')].map((x) => x.innerText.trim()),
        counts: [...document.querySelectorAll('.mxf-col .mxf-head .n')].map((x) => Number(x.innerText) || 0),
        cards: document.querySelectorAll('.mxf-card').length,
      }))()`)
    }
    const sceneCols = await pickDim('场景')
    check('分流按「场景」分列：群聊 2 张 / 私聊 1 张', sceneCols.cols.length === 2 && sceneCols.counts.includes(2) && sceneCols.counts.includes(1), 'cols=' + JSON.stringify(sceneCols.cols) + ' counts=' + JSON.stringify(sceneCols.counts))
    const botCols = await pickDim('机器人')
    // 短 id（b1/b2）按设计原样显示；长 id 才脱敏。列名取值的断言接受两种形态。
    const botNames = botCols.cols.slice().sort().join(',')
    check('分流按「机器人」分列：b1 + b2 两列、共 3 张', botCols.cols.length === 2 && botCols.cards === 3 && botNames === 'b1,b2', 'cols=' + JSON.stringify(botCols.cols) + ' cards=' + botCols.cards)
    await cdp.shot(path.join(OUT, '3-flow-bot.png'))
    // 列头 → 回到卡片视图并按该列条件筛（机器人列）
    const jumpOk = await cdp.eval(`(() => { const b = document.querySelector('.mxf-head .jump'); if (b) b.click(); return !!b })()`)
    await sleep(1500)
    const afterJump = await cdp.eval(`(() => ({
      view: (document.querySelector('.mx-segbtn.on') || {}).innerText || '',
      cards: [...document.querySelectorAll('.mx-cards .mc-cardrow')].length,
      srcChip: [...document.querySelectorAll('.mx-chip')].filter((x) => (x.innerText || '').startsWith('来源')).map((x) => x.innerText.trim()),
    }))()`)
    check('分流列头「→」把维度条件带回卡片视图', jumpOk && afterJump.view === '卡片' && afterJump.cards === 2 && afterJump.srcChip.some((x) => /来源\s*·\s*1/.test(x)), JSON.stringify(afterJump))

    const errs = cdp.errors.filter((x) => !/ResizeObserver|favicon/i.test(x))
    check('全程无 JS 异常', errs.length === 0, errs.slice(0, 3).join(' | '))

    const bad = results.filter((r) => !r.ok)
    console.log('\n截图目录：' + OUT)
    if (bad.length) { console.error('✗ 未通过 ' + bad.length + ' / ' + results.length + ' 项'); process.exitCode = 1 }
    else console.log('✓ 全部 ' + results.length + ' 项断言通过')
  } finally {
    try { cdp && cdp.ws.close() } catch { /* 忽略 */ }
    try { chrome && chrome.kill() } catch { /* 忽略 */ }
    try { web && web.kill('SIGKILL') } catch { /* 忽略 */ }
    await sleep(300)
    try { profile && fs.rmSync(profile, { recursive: true, force: true }) } catch { /* 忽略 */ }
    try { fs.rmSync(vault, { recursive: true, force: true }) } catch { /* 忽略 */ }
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

main().catch((e) => { console.error('ui-source-check 失败：' + ((e && e.message) || e)); process.exitCode = 1 })
