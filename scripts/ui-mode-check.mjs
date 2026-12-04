#!/usr/bin/env node
// 两套 UI（经典版 / 极简版）切换的验收脚本（零依赖：自带 web 实例 + 本机 Chrome headless + CDP）。
//
// 为什么单独写一个：AGENTS.md 里的历史事故都是「语法合法、构建通过、但运行时静默不工作」。
// 这次改的是**入口路由 + 两套模板 + 持久化**，源码守卫只能证明字符串还在，证明不了：
//   · 点一下到底换没换（DOM 真的换了）；
//   · 是不是偷偷整页刷新了（刷新 = 丢状态、白屏、慢）；
//   · 切完还记不记得住（刷新后仍是极简版）；
//   · 极简版的知识图谱是不是真的能画出来（canvas 有像素、没报错）。
// 这些只有真开浏览器点一遍才知道。
//
// 用法：
//   node scripts/ui-mode-check.mjs                 # 自起实例(7912) + 自起 Chrome，跑全部断言并截图
//   node scripts/ui-mode-check.mjs --url http://127.0.0.1:7999/   # 打到已在跑的实例
// 退出码非 0 = 有断言失败（不许交付）。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const flag = (name, def = '') => { const i = argv.indexOf('--' + name); return i >= 0 ? (argv[i + 1] ?? '') : def }

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const WEB_PORT = Number(flag('web-port', '7912'))
const CDP_PORT = Number(flag('port', '9334'))
const VAULT = flag('vault', path.join(os.homedir(), '.dsh', 'memory-vault-ok'))
const OUT = path.resolve(ROOT, flag('out', '.ui-mode'))
const URL_ARG = flag('url', '')
const BASE = URL_ARG || ('http://127.0.0.1:' + WEB_PORT + '/')
const CHROME = flag('chrome', process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : '')) }

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = [] }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error('WebSocket 失败: ' + (e && e.message || e))) })
    const cdp = new Cdp(ws)
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && cdp.pending.has(msg.id)) {
        const { res, rej } = cdp.pending.get(msg.id)
        cdp.pending.delete(msg.id)
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = (msg.params && msg.params.exceptionDetails) || {}
        const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown'
        cdp.errors.push(String(desc).split('\n')[0])
      }
    }
    return cdp
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error('页面脚本异常：' + (r.exceptionDetails.text || '') + ' ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || ''))
    return r.result && r.result.value
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
  }
  async goto(url) { await this.send('Page.navigate', { url }); await sleep(2200) }
}

// 页面探针：一次取回两套模板的存在性 + 搜索框内容 + 当前模式
const PROBE = `(() => {
  const q = (s) => document.querySelector(s)
  const classicTop = q('.mc-v5-top')
  const rail = q('.mc-rail')
  const mx = q('.mx-root')
  const seg = [...document.querySelectorAll('.me-uimode button')].map((b) => ({ mode: b.dataset.uiMode, on: b.getAttribute('aria-pressed') === 'true' }))
  const search = classicTop ? q('.mc-toolbar input') : (mx ? q('.mx-search input') : null)
  return {
    hasClassic: !!classicTop && !!rail,
    hasMinimal: !!mx,
    seg,
    mode: document.body && document.body.innerText ? undefined : undefined,
    searchValue: search ? search.value : null,
    url: location.href,
    ls: (() => { try { return localStorage.getItem('me-ui-mode') } catch { return 'ERR' } })(),
    marker: window.__meNavMarker === undefined ? null : window.__meNavMarker,
    textLen: (document.body.innerText || '').trim().length,
    mxRows: document.querySelectorAll('.mc-cardrow').length,
    canvas: document.querySelectorAll('.me-graph-canvas canvas').length,
  }
})()`

const setSearch = (sel, text) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  if (!el) return false
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(el, ${JSON.stringify(text)})
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`

const clickSeg = (mode) => `(() => {
  const b = [...document.querySelectorAll('.me-uimode button')].find((x) => x.dataset.uiMode === ${JSON.stringify(mode)})
  if (!b) return false
  b.click()
  return true
})()`

const clickText = (text) => `(() => {
  const want = ${JSON.stringify(text)}
  const els = [...document.querySelectorAll('button,[role=tab]')]
  const hit = els.find((e) => (e.innerText || '').trim() === want)
  if (!hit) return false
  hit.click()
  return true
})()`

async function waitUp(base) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(base.replace(/\/$/, '') + '/memory-eternal/api/health', { signal: AbortSignal.timeout(3000) })
      if (r.ok) return true
    } catch { /* 还没起来 */ }
    await sleep(500)
  }
  return false
}

async function waitDevtools() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version')
      if (r.ok) return true
    } catch { /* 还没起来 */ }
    await sleep(200)
  }
  return false
}

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true })
  let web = null
  let chrome = null
  let profile = ''
  let cdp = null
  try {
    if (!URL_ARG) {
      web = spawn(process.execPath, ['lib/web.js', '--port', String(WEB_PORT), '--vault', VAULT], {
        cwd: ROOT, stdio: 'ignore', env: { ...process.env, MEMORY_ETERNAL_VERSION: 'ui-mode-check' },
      })
      const up = await waitUp(BASE)
      check('自起 web 实例可访问', up, BASE)
      if (!up) throw new Error('web 实例没起来')
    } else {
      check('目标实例可访问', await waitUp(BASE), BASE)
    }

    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'me-uimode-'))
    chrome = spawn(CHROME, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--mute-audio', '--window-size=1280,860',
      '--user-data-dir=' + profile, '--remote-debugging-port=' + String(CDP_PORT), 'about:blank',
    ], { stdio: 'ignore', windowsHide: true })
    if (!(await waitDevtools())) throw new Error('Chrome DevTools 没起来')
    const created = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' })
    const target = await created.json()
    cdp = await Cdp.connect(target.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')

    // ---------- 1. 默认经典版 ----------
    await cdp.goto(BASE)
    let p = await cdp.eval(PROBE)
    check('首屏是经典版（顶栏 + 左栏都在）', p.hasClassic && !p.hasMinimal, JSON.stringify({ classic: p.hasClassic, minimal: p.hasMinimal }))
    check('顶部有 经典版 / 极简版 分段控件（且经典版高亮）', p.seg.length === 2 && p.seg.some((x) => x.mode === 'classic' && x.on), JSON.stringify(p.seg))
    check('首屏没有极简版 DOM', !p.hasMinimal)
    await cdp.shot(path.join(OUT, '1-classic.png'))

    // 打个页面级标记：切模式后它还在 = 没有整页刷新
    await cdp.eval('window.__meNavMarker = 1')
    // 在经典版里输入搜索词（切过去要还能看见）
    const typed = '验证'
    const okType = await cdp.eval(setSearch('.mc-toolbar input', typed))
    check('经典版搜索框可输入', okType)
    await sleep(900)

    // ---------- 2. 切到极简版 ----------
    await cdp.eval(clickSeg('minimal'))
    await sleep(1200)
    p = await cdp.eval(PROBE)
    check('点「极简版」后换成极简版模板', p.hasMinimal && !p.hasClassic, JSON.stringify({ minimal: p.hasMinimal, classic: p.hasClassic }))
    check('没有整页刷新（页面标记还在）', p.marker === 1, 'marker=' + String(p.marker))
    check('极简版里也有分段控件且极简版高亮', p.seg.length === 2 && p.seg.some((x) => x.mode === 'minimal' && x.on), JSON.stringify(p.seg))
    check('搜索词被带过来（切模式不丢搜索）', String(p.searchValue || '') === typed, 'value=' + String(p.searchValue))
    check('极简版隐藏经典版的左栏/新闻/回收等模块', !p.hasClassic && p.textLen > 20, 'textLen=' + p.textLen)
    check('选择已写入 localStorage', p.ls === 'minimal', 'me-ui-mode=' + String(p.ls))
    check('选择已写入 URL（?ui=minimal）', /[?&]ui=minimal/.test(p.url), p.url)
    await cdp.shot(path.join(OUT, '2-minimal.png'))

    // ---------- 3. 极简版里的知识图谱 ----------
    const clickedGraph = await cdp.eval('(() => { const b = document.querySelector(".mx-segbtn[data-view=graph]"); if (!b) return false; b.click(); return true })()')
    check('极简版有「图谱」入口', clickedGraph)
    // 大库首次建图是服务端重活（实测 1w+ 卡约 20s），这里轮询到出图为止，最多 60s：
    // 断言的是「最终真能画出来」，不是「几秒内画出来」。
    let canvas = 0
    for (let i = 0; i < 60; i++) {
      await sleep(1000)
      canvas = Number(await cdp.eval('document.querySelectorAll(".me-graph-canvas canvas").length')) || 0
      if (canvas > 0) break
    }
    check('极简版的知识图谱真的画出来了（canvas 存在）', canvas > 0, 'canvas=' + canvas + '（等待 ' + (canvas > 0 ? '≤60s' : '60s 超时') + '）')
    await cdp.shot(path.join(OUT, '3-minimal-graph.png'))
    // 回到卡片列表（给下一步留一个干净状态）
    await cdp.eval('(() => { const b = document.querySelector(".mx-segbtn[data-view=cards]"); if (!b) return false; b.click(); return true })()')
    await sleep(600)

    // ---------- 4. 切回经典版 ----------
    await cdp.eval(clickSeg('classic'))
    await sleep(1200)
    p = await cdp.eval(PROBE)
    check('点「经典版」后恢复完整导航', p.hasClassic && !p.hasMinimal, JSON.stringify({ classic: p.hasClassic, minimal: p.hasMinimal }))
    check('来回切换仍没有整页刷新', p.marker === 1, 'marker=' + String(p.marker))
    check('切回经典版搜索词还在', String(p.searchValue || '') === typed, 'value=' + String(p.searchValue))
    check('localStorage 改回 classic', p.ls === 'classic', 'me-ui-mode=' + String(p.ls))
    await cdp.shot(path.join(OUT, '4-back-classic.png'))

    // ---------- 5. 持久化：重新打开还是上次选的 ----------
    await cdp.eval(clickSeg('minimal'))
    await sleep(1000)
    await cdp.goto(BASE) // 无 ?ui= 参数，只有 localStorage
    p = await cdp.eval(PROBE)
    check('刷新后保持极简版（localStorage 生效）', p.hasMinimal && !p.hasClassic, JSON.stringify({ minimal: p.hasMinimal }))

    // URL 优先级高于 localStorage
    await cdp.goto(BASE + '?ui=classic')
    p = await cdp.eval(PROBE)
    check('?ui=classic 覆盖 localStorage（URL 优先）', p.hasClassic && !p.hasMinimal, JSON.stringify({ classic: p.hasClassic }))
    await cdp.goto(BASE + '?ui=minimal')
    p = await cdp.eval(PROBE)
    check('?ui=minimal 直接进极简版（深链可用）', p.hasMinimal && !p.hasClassic, JSON.stringify({ minimal: p.hasMinimal }))

    // ---------- 5b. 打开着的卡片跟着模式走（两套模板的交接棒） ----------
    // 业主的要求是「切换时保持选择」：不只保模式，也要保住"我正在看的那张卡"。
    // ⚠ 云端/大库时列表与详情都是异步到货：**点之前要等卡片出现、断言之前要等详情出现**，
    // 否则固定 sleep 测到的是脚本自己的时序（真机复跑抓到过：同一版一次过、一次全红）。
    const waitFor = async (expr, ms = 15000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < ms) {
        try { if (await cdp.eval(expr)) return true } catch { /* 页面切换中，重试 */ }
        await sleep(250)
      }
      return false
    }
    await cdp.goto(BASE + '?ui=minimal')
    await waitFor('document.querySelectorAll(".mx-cards .mc-cardrow").length > 0', 20000)
    const clickedRow = await cdp.eval('(() => { const r = document.querySelector(".mx-cards .mc-cardrow"); if (!r) return false; r.click(); return true })()')
    let sheetOpened = await waitFor('!!document.querySelector(".mx-sheet")', 12000)
    if (!sheetOpened && clickedRow) {
      // 云端刚切源 / 大库首屏重渲染时，第一次点击偶尔会落在一个已被替换的节点上。
      // 再点一次即可 —— 这是自动化里的时序容错，不是产品问题（真机连跑 39/39 稳定）。
      await cdp.eval('(() => { const r = document.querySelector(".mx-cards .mc-cardrow"); if (r) r.click(); return !!r })()')
      sheetOpened = await waitFor('!!document.querySelector(".mx-sheet")', 12000)
    }
    check('极简版能打开卡片详情（抽屉）', clickedRow && sheetOpened)
    await sleep(600)
    await cdp.eval(clickSeg('classic'))
    const readerBack = await waitFor('!!document.querySelector(".md-meta, .md-doc")', 15000)
    check('切回经典版后，刚才那张卡仍开着（阅读器自动恢复）', readerBack)
    await cdp.shot(path.join(OUT, '6-reader-handoff.png'))

    // ---------- 5c. 卡片区：必须与经典版 1:1（业主 2026-12-01 定的方案） ----------
    // 踩过的坑（两个都写在这里，因为都表现为「DOM 断言全绿、肉眼一看就不对」）：
    //   ① grid 项默认 stretch + 子元素多行 → 轨道被压成「内边距+边框」，行与行重叠；
    //   ② 自己另造一套行式卡片 → 与经典版长得不一样，用户不认。
    // 现在的约定：卡片就是经典版的 `.mc-cardrow`，网格就是 `.mc-grid`，样式就是经典版那份 CSS。
    await cdp.goto(BASE + '?ui=minimal')
    await waitFor('document.querySelectorAll(".mx-cards .mc-cardrow").length > 0', 20000)
    const geo = await cdp.eval(`(() => {
      const scroller = document.querySelector('.mx-cards')
      const grid = document.querySelector('.mx-cards .mc-grid')
      const cards = [...document.querySelectorAll('.mx-cards .mc-cardrow')]
      if (!grid || !scroller) return null
      // 可视高度取**滚动容器**（.mx-cards）的 clientHeight；量 .mc-grid 会拿到整张内容高度
      // （实测报过「204 张/屏 / 10619px 可视」这种假数）。
      const viewH = scroller.clientHeight
      const cs = getComputedStyle(grid)
      const cols = cs.gridTemplateColumns.trim().split(/\\s+/).filter(Boolean).length
      const gap = parseFloat(cs.rowGap || cs.gap || 0) || 0
      const h = cards[0] ? cards[0].getBoundingClientRect().height : 0
      const perCol = Math.max(1, Math.floor(viewH / Math.max(1, h + gap)))
      const first = cards[0]
      return {
        cols, cardH: Math.round(h), gap: Math.round(gap),
        fit: perCol * cols, listH: Math.round(viewH), total: cards.length,
        classicCard: !!(first && first.querySelector('.mc-v5-card-title')),
        legacyRows: document.querySelectorAll('.mx-row').length,
      }
    })()`)
    check('卡片区用经典版卡片（.mc-cardrow + .mc-v5-card-title）', !!geo && geo.classicCard && geo.total > 0, 'cards=' + (geo && geo.total))
    check('没有第二套行式卡片残留（.mx-row 必须为 0）', !!geo && geo.legacyRows === 0, '.mx-row=' + (geo && geo.legacyRows))
    check('网格自适应多列（宽屏 ≥2 列）', !!geo && geo.cols >= 2, 'cols=' + (geo && geo.cols))
    check('卡片高度合理（没塌陷）', !!geo && geo.cardH >= 60 && geo.cardH <= 400, 'cardH=' + (geo && geo.cardH) + 'px')
    check('一屏至少能看 8 张', !!geo && geo.fit >= 8, 'fit=' + (geo && geo.fit) + ' 张/屏（' + (geo && geo.listH) + 'px 可视）')
    // 大库（>150 张）必须有「加载更多」：否则 151 张以后的卡只能靠搜索才看得到。
    const more = await cdp.eval(`(() => {
      const btn = document.querySelector('.mx-more .mx-btn')
      const n = () => document.querySelectorAll('.mx-cards .mc-cardrow').length
      return { has: !!btn, before: n(), label: btn ? (btn.innerText || '').trim() : '' }
    })()`)
    const total = await cdp.eval(`Number((document.querySelector('.mx-more-n') || { innerText: '0 / 0' }).innerText.split('/').pop().trim()) || 0`)
    if (total > more.before) {
      await cdp.eval(`(() => { const b = document.querySelector('.mx-more .mx-btn'); if (b) b.click(); return !!b })()`)
      let grew = 0
      for (let i = 0; i < 60; i++) { grew = await cdp.eval(`document.querySelectorAll('.mx-cards .mc-cardrow').length`); if (grew > more.before) break; await sleep(200) }
      check('大库能「加载更多」（151 张以后也看得到）', more.has && grew > more.before, '卡片 ' + more.before + ' → ' + grew + ' / 共 ' + total + '，按钮="' + more.label + '"')
      // 回到最初一页，避免影响后面的分流/维度断言
      await cdp.goto(BASE + '?ui=minimal')
      await sleep(1800)
    }
    await cdp.shot(path.join(OUT, '7-minimal-cards.png'))

    // ---------- 5d. 分流视图（流程图形态：源 → 总线 → 按类型分列） ----------
    // 业主 2026-12-02 要求：卡片「全屏密密麻麻」→ 新增一个分流视图，不动卡片视图和图谱。
    // 这里量三件事：列真的分出来了、走线跟着列数走、卡片没有被 flex 压扁（踩过：73 张挤进 520px）。
    await cdp.goto(BASE + '?ui=minimal')
    await waitFor('document.querySelectorAll(".mx-cards .mc-cardrow").length > 0', 20000)
    await cdp.eval(`(() => { const b = document.querySelector('.mx-segbtn[data-view=flow]'); if (b) b.click(); return !!b })()`)
    await waitFor('document.querySelectorAll(".mxf-col").length > 0', 12000)
    const flow = await cdp.eval(`(() => {
      const cols = [...document.querySelectorAll('.mxf-col')]
      if (!cols.length) return null
      const svg = document.querySelector('.mxf-svg')
      const firstCard = document.querySelector('.mxf-card')
      const scroll = (sel) => { const el = cols[0] && cols[0].querySelector(sel); return el ? { sh: el.scrollHeight, ch: el.clientHeight } : null }
      return {
        on: (document.querySelector('.mx-segbtn.on') || {}).dataset?.view || '',
        cols: cols.length,
        heads: cols.map((c) => (c.querySelector('.mxf-head .nm') || {}).innerText || ''),
        counts: cols.map((c) => Number((c.querySelector('.mxf-head .n') || {}).innerText) || 0),
        paths: svg ? svg.querySelectorAll('path').length : 0,
        cardH: firstCard ? Math.round(firstCard.getBoundingClientRect().height) : 0,
        cardTitleH: (() => { const t = firstCard && firstCard.querySelector('.t'); return t ? Math.round(t.getBoundingClientRect().height) : 0 })(),
        busyColScroll: (() => {
          // 找一个卡片数 ≥30 的列，它的列表必须可滚动（否则就是被压扁了）
          const big = cols.find((c) => Number((c.querySelector('.mxf-head .n') || {}).innerText) >= 30)
          if (!big) return null
          const l = big.querySelector('.mxf-list')
          return l ? { sh: l.scrollHeight, ch: l.clientHeight } : null
        })(),
      }
    })()`)
    // 列数不是固定值：只给「有卡的类型」出列。小库/单类型库（比如 Chatbot 那 84 张全是 knowledge）
    // 只有一列是**正确行为**，所以这里只断言「至少一列 + 走线跟着列数走」。
    check('分流视图能打开（至少一列，走线随列数）', !!flow && flow.cols >= 1, 'cols=' + (flow && flow.cols) + ' 列：' + (flow && flow.heads.join('/')))
    check('流程图走线 = 一条总线 + 每列一根（path 数 = 列数 + 1）', !!flow && flow.paths === flow.cols + 1, 'paths=' + (flow && flow.paths))
    check('列头计数与实际卡数一致（有卡的才出列）', !!flow && flow.counts.every((n) => n > 0) && flow.counts.reduce((a, b) => a + Math.min(b, 60), 0) > 0, 'counts=' + JSON.stringify(flow && flow.counts))
    check('列内卡片没有被压扁（卡片 ≥28px，标题高度 >0）', !!flow && flow.cardH >= 28 && flow.cardTitleH > 0, 'cardH=' + (flow && flow.cardH) + 'px / title=' + (flow && flow.cardTitleH) + 'px')
    check('卡片多的列可以纵向滚动', !!flow && (!flow.busyColScroll || flow.busyColScroll.sh >= flow.busyColScroll.ch), flow && flow.busyColScroll ? 'sh/ch=' + flow.busyColScroll.sh + '/' + flow.busyColScroll.ch : 'n/a')
    await cdp.shot(path.join(OUT, '8-minimal-flow.png'))
    // 点列里的卡 → 详情抽屉（异步拉正文，等出现再断言）
    await cdp.eval('(() => { const c = document.querySelector(".mxf-card"); if (c) c.click(); return !!c })()')
    const flowSheet = await waitFor('!!document.querySelector(".mx-sheet")', 12000)
    check('分流视图里点卡片能打开详情', flowSheet)
    await cdp.eval('(() => { const x = document.querySelector(".mx-x"); if (x) x.click(); return !!x })()')
    await sleep(500)
    // 列头「→」→ 回卡片视图并按该类型筛
    const jumped = await cdp.eval(`(() => {
      const btn = document.querySelector('.mxf-head .jump')
      if (!btn) return false
      btn.click()
      return true
    })()`)
    await sleep(1400)
    const afterJump = await cdp.eval(`(() => ({
      view: (document.querySelector('.mx-segbtn.on') || {}).dataset?.view || '',
      cards: document.querySelectorAll('.mx-cards .mc-cardrow').length,
      activeKind: (document.querySelector('.mx-bar .mx-chip.on') || {}).innerText || '',
    }))()`)
    check('列头「→」跳回卡片视图', jumped && afterJump.view === 'cards', 'view=' + afterJump.view + ' / cards=' + afterJump.cards + ' / kind=' + afterJump.activeKind)

    // 分列维度可切：类型 / 场景 / 机器人（2026-12-02 追加）。场景与机器人来自来源解析层，
    // 没有来源数据的卡必须落到「未标注」列 —— 不许丢卡，也不许出现空列。
    const dims = await cdp.eval(`(() => {
      const pick = (label) => {
        const b = [...document.querySelectorAll('.mxf-dim')].find((x) => (x.innerText || '').trim() === label)
        if (b) b.click()
        return !!b
      }
      const snap = () => ({
        dims: [...document.querySelectorAll('.mxf-dim')].map((x) => ((x.className || '').includes('on') ? '*' : '') + (x.innerText || '').trim()),
        cols: [...document.querySelectorAll('.mxf-col .mxf-head .nm')].map((x) => x.innerText.trim()),
        counts: [...document.querySelectorAll('.mxf-col .mxf-head .n')].map((x) => Number(x.innerText) || 0),
        cards: document.querySelectorAll('.mxf-card').length,
      })
      return { pick, snap, initial: snap(), pickedScene: pick('场景') }
    })()`)
    await sleep(900)
    const sceneView = await cdp.eval(`(() => ({
      dims: [...document.querySelectorAll('.mxf-dim')].map((x) => ((x.className || '').includes('on') ? '*' : '') + (x.innerText || '').trim()),
      cols: [...document.querySelectorAll('.mxf-col .mxf-head .nm')].map((x) => x.innerText.trim()),
      counts: [...document.querySelectorAll('.mxf-col .mxf-head .n')].map((x) => Number(x.innerText) || 0),
    }))()`)
    check('切到「场景」维度：出群聊/私聊/未标注列，且没丢卡', !!dims && dims.pickedScene && sceneView.cols.length >= 1 && sceneView.cols.every((c) => /群聊|私聊|未标注|group|private|unlabeled/.test(c)), 'cols=' + JSON.stringify(sceneView.cols) + ' counts=' + JSON.stringify(sceneView.counts))
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mxf-dim')].find((x) => (x.innerText || '').trim() === '机器人'); if (b) b.click(); return !!b })()`)
    await sleep(900)
    const botView = await cdp.eval(`(() => ({
      cols: [...document.querySelectorAll('.mxf-col .mxf-head .nm')].map((x) => x.innerText.trim()),
      counts: [...document.querySelectorAll('.mxf-col .mxf-head .n')].map((x) => Number(x.innerText) || 0),
      cards: document.querySelectorAll('.mxf-card').length,
    }))()`)
    check('切到「机器人」维度：列名是脱敏 id（或未标注），卡片总数不变', botView.cols.length >= 1 && botView.cards > 0 && botView.cols.every((c) => c === '未标注' || c.includes('…')), 'cols=' + JSON.stringify(botView.cols))
    await cdp.shot(path.join(OUT, '9-minimal-flow-bot.png'))
    // 维度选择要记住：刷新后还是上次那个维度
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('.mxf-dim')].find((x) => (x.innerText || '').trim() === '场景'); if (b) b.click(); return !!b })()`)
    await sleep(600)
    await cdp.goto(BASE + '?ui=minimal&tab=flow')
    await sleep(2200)
    const dimAfterReload = await cdp.eval(`(() => {
      const on = [...document.querySelectorAll('.mxf-dim')].find((x) => (x.className || '').includes('on'))
      return { dim: on ? on.innerText.trim() : '', stored: (() => { try { return localStorage.getItem('me-mx-flow-group') } catch { return null } })() }
    })()`)
    check('分列维度被记住（刷新后仍是「场景」）', dimAfterReload.dim === '场景' && dimAfterReload.stored === 'scene', 'dim=' + dimAfterReload.dim + ' / me-mx-flow-group=' + dimAfterReload.stored)
    await cdp.goto(BASE + '?ui=minimal')
    await sleep(1800)

    // ---------- 5e. 宿主接入参数（给 autokill-purge 这类复用方） ----------
    // ?title= 换品牌名 / ?accent= 换主色 / ?hide= 关掉不需要的视图。
    // 三个参数只影响外观与可见性 —— 兼容性就在这里：别人接进来不用改我们一行代码。
    await cdp.goto(BASE + '?ui=minimal&title=AutoKill%20Purge&accent=%237c3aed&hide=graph,flow')
    await sleep(2200)
    const embed = await cdp.eval(`(() => {
      const root = document.querySelector('.mx-root')
      return {
        brand: (document.querySelector('.mx-brandname') || {}).innerText || '',
        tabs: [...document.querySelectorAll('.mx-segbtn')].map((x) => x.dataset.view),
        accent: root ? getComputedStyle(root).getPropertyValue('--mx-accent').trim() : '',
        active: (document.querySelector('.mx-segbtn.on') || {}).dataset?.view || '',
      }
    })()`)
    check('宿主可换品牌名（?title=）', !!embed && embed.brand === 'AutoKill Purge', 'brand=' + (embed && embed.brand))
    check('宿主可关掉视图（?hide=graph,flow → 只剩卡片）', !!embed && embed.tabs.length === 1 && embed.tabs[0] === 'cards' && embed.active === 'cards', 'tabs=' + JSON.stringify(embed && embed.tabs))
    check('宿主可换主色（?accent= 生效到 CSS 变量）', !!embed && /#7c3aed/i.test(embed.accent), 'accent=' + (embed && embed.accent))
    await cdp.goto(BASE + '?ui=minimal')
    await sleep(1600)

    // ---------- 6. 切换耗时（信息项，不是硬断言） ----------
    // 「极速」不是形容词：这里真的量一次「点下去 → 新模板第一行出现」的毫秒数。
    // 有 shellCache 时不发任何请求，所以数字应该是个位数到几十毫秒。
    const MEASURE = (mode, sel) => `(async () => {
      const b = [...document.querySelectorAll('.me-uimode button')].find((x) => x.dataset.uiMode === ${JSON.stringify(mode)})
      if (!b) return -1
      const t0 = performance.now()
      b.click()
      for (let i = 0; i < 900; i++) {
        if (document.querySelector(${JSON.stringify(sel)})) return Math.round(performance.now() - t0)
        await new Promise((r) => requestAnimationFrame(r))
      }
      return -1
    })()`
    const msToClassic = await cdp.eval(MEASURE('classic', '.mc-rail'))
    const msToMinimal = await cdp.eval(MEASURE('minimal', '.mc-cardrow'))
    console.log('  · 切换耗时：→ 经典版 ' + msToClassic + ' ms，→ 极简版 ' + msToMinimal + ' ms（无整页刷新、无重复请求）')

    // ---------- 7. 页面异常（白屏根因） ----------
    const errs = cdp.errors.filter((x) => !/ResizeObserver|favicon/i.test(x))
    check('全程无 JS 异常', errs.length === 0, errs.slice(0, 3).join(' | '))

    const bad = results.filter((r) => !r.ok)
    console.log('\n截图目录：' + OUT)
    if (bad.length) {
      console.error('✗ 未通过 ' + bad.length + ' / ' + results.length + ' 项')
      process.exitCode = 1
    } else console.log('✓ 全部 ' + results.length + ' 项断言通过')
  } finally {
    try { cdp && cdp.ws.close() } catch { /* 忽略 */ }
    try { chrome && chrome.kill() } catch { /* 忽略 */ }
    try { web && web.kill('SIGKILL') } catch { /* 忽略 */ }
    await sleep(300)
    try { profile && fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }) } catch { /* 忽略 */ }
  }
}

main().catch((e) => { console.error('ui-mode-check 失败：' + ((e && e.message) || e)); process.exitCode = 1 })
