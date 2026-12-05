#!/usr/bin/env node
/**
 * 发布前完整门禁 —— 一条命令跑完全部检查。
 *
 * 为什么需要它：过去 20+ 次改动里有 4 个 bug 都是「语法合法、构建通过、
 * 但运行时静默失败」（少一个括号、函数嵌套、脱敏循环、空值覆盖）。
 * 这类问题静态检查抓不到，只能**真跑起来打接口**。
 *
 * 用法：
 *   node scripts/verify.mjs            # 全套
 *   node scripts/verify.mjs --quick    # 跳过测试套件，只做构建+冒烟
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const quick = process.argv.includes('--quick')
let failed = 0

function step(name, fn) {
  process.stdout.write('\n▸ ' + name + '\n')
  try {
    const r = fn()
    if (r === false) { failed++; console.log('  ✗ 失败'); return }
    if (typeof r === 'string' && r) console.log('  ' + r)
    console.log('  ✓ 通过')
  } catch (e) {
    failed++
    console.log('  ✗ ' + String((e && e.message) || e).slice(0, 300))
  }
}

function sh(cmd, args) {
  // **shell: false**：node.exe 的路径带空格（C:\Program Files\...），
  // 走 shell 会被拆成 "C:\Program"，历史踩过。
  return spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', shell: false })
}

// ── 1. 语法 ────────────────────────────────────────────────
step('语法检查（所有入口）', () => {
  // hooks 也要查：它们跑在宿主进程里，语法错了宿主只会看到「hook 失败」，#71 就是这么被忽略的
  const files = ['index.js', 'lib/api.js', 'lib/cloud-push.js', 'lib/client.js', 'web/app.js',
    'hooks/hook-core.mjs', 'hooks/capture.mjs', 'hooks/claude-session.js', 'hooks/secret-guard.mjs']
  for (const f of files) {
    if (!existsSync(path.join(ROOT, f))) throw new Error('缺文件: ' + f)
    const r = sh(process.execPath, ['--check', f])
    if (r.status !== 0) throw new Error(f + '\n' + (r.stderr || '').slice(0, 400))
  }
  return files.length + ' 个文件'
})


// ── 1b. 私有边界（公开仓不得含云端私有模块）──────────────
// 只看 **git 跟踪的文件**：本地 private/*.pem 之类的运行时密钥不入库，不算违规。
step('私有边界（公开仓不得含私有模块）', () => {
  const listed = sh('git', ['ls-files']).stdout || ''
  const files = listed.split(/\r?\n/).filter(Boolean)
  const bad = files.filter((f) => /^(lib\/(cloud-server|cloud-auth|cloud-vaults|cloud-admin-ui|cloud-cli|cloud-console|cloud-user-login|quota|oidc|entitlement|license|billing|webhook|subscription-sync|subscription-audit|orders-page|pay)|private\/|docs\/(CLOUD|PRIVATE)\.md|deploy\/)/.test(f))
  if (bad.length) throw new Error('公开仓出现私有模块（应只存在于私有仓 memory-eternal-cloud）：' + bad.slice(0, 8).join(', '))
  return '无私有模块'
})
// ── 2. 构建产物完整性（防「edit 报成功但没落盘」）────────────
step('构建产物完整性', () => {
  const app = path.join(ROOT, 'web/app.js')
  const min = path.join(ROOT, 'web/minimal.js')
  const cli = path.join(ROOT, 'lib/client.js')
  for (const [file, must] of [
    // 两套 UI 模板都必须在产物里：经典版的关键符号 + 极简版的骨架与模式存储。
    // （过去出现过 edit 报成功但 bundle 没更新，这里用字符串直查兜住。）
    // 注意：极简版已拆成独立 chunk（web/minimal.js），所以 app.js 里不该再有 MinimalLibrary、
    // 但必须有「按需加载 /minimal.js」的入口标记；极简版的符号去 minimal.js 里查。
    [app, ['LOCAL_ONLY', 'isCloudUsable', 'hasCloudCred', 'bootstrapCloudMode', 'syncConnFromServer',
      'me-ui-mode', '/minimal.js', '__MX_Minimal',
      // 宿主空间（P0）：顶部切换器 + 空间 cookie 必须真的进产物
      'me_view_space', 'spaceLabel', 'applyViewSpace',
      // P1：宿主管理区块 + 审核页「提交到公共」必须真的进产物
      'AgentsAdmin', 'auditPromote']],
    [min, ['MinimalLibrary', 'mx-root', 'mx-segbtn', 'UiModeSwitch', 'mx-cards']],
    [cli, ['LOCAL_ONLY', 'isCloudUsable', 'bootstrapCloudMode', 'me_view_space', 'spaceLabel']],
  ]) {
    if (!existsSync(file)) throw new Error('缺产物: ' + file)
    const src = readFileSync(file, 'utf8')
    const miss = must.filter((k) => !src.includes(k))
    if (miss.length) throw new Error(path.basename(file) + ' 缺少: ' + miss.join(', '))
  }
  // api.js 三个关键函数必须都在（曾丢掉 readPkgVersion 导致 /overview 500）
  const api = readFileSync(path.join(ROOT, 'lib/api.js'), 'utf8')
  for (const fn of ['readPkgVersion', 'readSchemaVersion']) {
    if (!new RegExp('function ' + fn + '\\(').test(api)) throw new Error('lib/api.js 缺 ' + fn)
  }
  return '关键标识符齐全'
})

// ── 3. 构建 ────────────────────────────────────────────────
step('构建', () => {
  const r = sh(process.execPath, ['build.mjs'])
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').slice(0, 500))
  const app = path.join(ROOT, 'web/app.js')
  const kb = Math.round(readFileSync(app).length / 1024)
  return 'web/app.js ' + kb + ' KB'
})

// ── 4. 作用域/结构校验（针对历史 bug）─────────────────────
step('关键函数作用域校验', () => {
  const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')
  const mustModuleLevel = ['saveCloudConn', 'syncCloudConnToServer', 'applyCloudConn', 'activateCloud', 'bootstrapCloudMode']
  for (const fn of mustModuleLevel) {
    // 必须在行首（模块顶层）定义
    if (!new RegExp('^function ' + fn + '\\(', 'm').test(src)) {
      throw new Error(fn + ' 不是模块级函数（可能被误嵌套进别的函数里，历史踩过）')
    }
  }
  // readPkgVersion 必须有定义（曾因丢定义导致 /overview 500）
  const apiSrc = readFileSync(path.join(ROOT, 'lib/api.js'), 'utf8')
  if (/readPkgVersion\\(\\)/.test(apiSrc) && !/function readPkgVersion/.test(apiSrc)) {
    throw new Error('lib/api.js 调用了 readPkgVersion 但没有定义')
  }
  return mustModuleLevel.length + ' 个函数均为模块级'
})

// ── 4b. 跨作用域引用（组件内引用了别的组件的 state → ReferenceError 白屏）──
// 已经踩过 5 次：cloudUsable / health / readPkgVersion / disconnectCloud / switching。
// 静态语法合法、构建通过，只有真正渲染那一个分支时才炸。
step('跨作用域引用', () => {
  const r = sh(process.execPath, ['scripts/check-scope.mjs'])
  const out = ((r.stdout || '') + (r.stderr || '')).trim()
  if (r.status !== 0) throw new Error(out.slice(-400))
  return out.split('\n').pop() || 'clean'
})

// ── 4c. 发版自审（行为断言 + 源码断言）──────────────────────
// 这一层专门守「静态检查过、构建过、测试过，但真实使用时静默丢东西」的 bug：
// 令牌守卫死锁、漏 await 杀宿主、显式标记发不出去、安装别名与包名不一致、版本清单漂移。
step('发版自审（audit-release）', () => {
  const r = sh(process.execPath, ['scripts/audit-release.mjs'])
  const out = ((r.stdout || '') + (r.stderr || '')).trim()
  if (r.status !== 0) throw new Error(out.slice(-800))
  const m = out.match(/error (\d+) \/ warn (\d+)/)
  return m ? 'error ' + m[1] + ' / warn ' + m[2] : 'ok'
})

// ── 4d. 可执行错误契约（宿主自纠的唯一强制件）──────────────
// 每个错误码必须自带 hint + example：否则宿主只知道"错了"，下一次还是错。
// 这条门禁防的是「以后新增错误码只写一句 error」的退化。
step('可执行错误契约（每个错误码都有 hint + example）', () => {
  const code = "import('./lib/agent-errors.js').then((m)=>{const bad=[];const all=Object.entries(m.FAIL_CODES);for(const [k,v] of all){if(!v.hint||!v.example)bad.push(k)};console.log(bad.length?'BAD '+bad.join(','):'ok '+all.length)}).catch((e)=>{console.log('ERR '+e.message)})"
  const r = sh(process.execPath, ['-e', code])
  const out = ((r.stdout || '') + (r.stderr || '')).trim()
  if (!/^ok \d+/.test(out)) throw new Error(out.slice(0, 400) || '拿不到错误码清单')
  return out.slice(3) + ' 个错误码'
})

// ── 5. 测试套件 ────────────────────────────────────────────
if (!quick) {
  step('测试套件', () => {
    const r = sh(process.execPath, ['scripts/run-tests.mjs'])
    const out = (r.stdout || '') + (r.stderr || '')
    const m = out.match(/pass=(\d+)\s+fail=(\d+)/)
    if (!m) throw new Error('拿不到测试结果：' + out.slice(-300))
    if (Number(m[2]) > 0) {
      // 把失败的用例名一起报出来：否则只看到「1 例失败」，还得再跑一遍 run-tests 才知道是谁，
      // 而这类偶发失败每跑一次都可能换人（2026-12-01 实测过一次「171 全绿 / 下一轮 170」）。
      const names = out.split(/\r?\n/).filter((l) => /^FAIL /.test(l)).slice(0, 5).join('; ')
      throw new Error('测试有 ' + m[2] + ' 例失败（pass=' + m[1] + '）：' + (names || '未捕获到用例名') + '；先修测试再发版')
    }
    return 'pass=' + m[1] + ' fail=' + m[2]
  })
}

// ── 6. 运行时冒烟（真起一个实例，打关键接口）────────────────
// 这一步是整个门禁的核心：语法合法、构建通过、产物齐全，
// 但运行时仍可能因为作用域/脱敏/覆盖这类问题静默失败。
// 只有真的把服务跑起来、真的打接口，才能验证。
const smoke = await (async () => {
  process.stdout.write('\n▸ 运行时冒烟（起实例打接口）\n')
  const { spawn } = await import('node:child_process')
  const PORT = 7907
  const vaultDir = path.join(os.homedir(), '.dsh', 'memory-vault')
  // 冒烟实例必须与“本机当前设置”隔离：业主可能开着免 token（那会让 401 断言变红），
  // 也可能配了别的云端/多库。这里把 anon 开关指到一个**不存在**的临时文件 = 确定性关闭。
  const anonProbe = path.join(os.tmpdir(), 'me-verify-anon-' + process.pid + '-' + Date.now() + '.json')
  const child = spawn(process.execPath, ['lib/web.js', '--port', String(PORT), '--vault', vaultDir], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, MEMORY_ETERNAL_VERSION: 'verify', MEMORY_ANON_FILE: anonProbe },
  })
  const B = 'http://127.0.0.1:' + PORT + '/memory-eternal/api'
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const get = async (p) => {
    const r = await fetch(B + p, { signal: AbortSignal.timeout(8000) })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  const getH = async (p, headers) => {
    const r = await fetch(B + p, { headers, signal: AbortSignal.timeout(8000) })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  try {
    // 等启动（最多 20 秒）
    let up = false
    for (let i = 0; i < 20; i++) {
      await wait(1000)
      try { const h = await get('/health'); if (h.status === 200) { up = true; break } } catch {}
    }
    if (!up) throw new Error('实例 20 秒内没起来')

    const errs = []
    // 1) 五个核心接口必须 200
    for (const p of ['/overview', '/health', '/vaults', '/cards?limit=1', '/stats', '/setup-status', '/cloud/queue']) {
      const r = await get(p)
      if (r.status !== 200) errs.push(p + ' -> ' + r.status)
    }
    // 2) overview 必须带 version 与 pkgVersion（曾丢定义导致 500）
    const ov = await get('/overview')
    if (!ov.body || !ov.body.version) errs.push('/overview 缺 version')
    if (!ov.body || ov.body.pkgVersion === undefined) errs.push('/overview 缺 pkgVersion')
    // 3) 三处卡片数必须一致（曾出现 0 / 10225 打架）
    const cards = await get('/cards?limit=1')
    const vaults = await get('/vaults')
    const stats = await get('/stats')
    const cur2 = ((vaults.body && vaults.body.vaults) || []).find((v) => v.isCurrent)
    const a = cards.body && cards.body.total
    const b = cur2 && cur2.cards
    const c2 = stats.body && stats.body.total
    if (!(a === b && a === c2)) errs.push('卡片数不一致: /cards=' + a + ' /vaults=' + b + ' /stats=' + c2)
    // 4) setup-status 必须是**本机路径**（不许出现 /root /opt /var）
    const ss = await get('/setup-status')
    const bad = ((ss.body && ss.body.agents) || []).filter((x) => x.mcpPath && /^\/(root|opt|var|etc)\b/.test(x.mcpPath))
    if (bad.length) errs.push('MCP 出现服务器路径: ' + bad.map((x) => x.mcpPath).join(','))
    // 5) /setup-status 必须禁止缓存（否则界面会一直显示旧数据/服务器路径）
    const ssr = await fetch(B + '/setup-status', { signal: AbortSignal.timeout(8000) })
    const cc2 = String(ssr.headers.get('cache-control') || '')
    if (!/no-store/.test(cc2)) errs.push('/setup-status 缺 Cache-Control: no-store（实际 "' + cc2 + '"）')
    // 6) 客户端必须能"从本地恢复成云端"：
    //    这条链上有三个必经环节，缺一个就会出现「切云端后一刷新又回本地」。
    const cli = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')
    const needSync = [
      [/bootstrapCloudMode\(\)/, '模块加载时的 bootstrapCloudMode'],
      [/syncConnFromServer/, '从服务端同步的 syncConnFromServer'],
      // 注意：**不再要求** sourceChanged 后 reload —— 那会造成无限刷新闪屏。
      // 数据源变化由 applyCloudConn 就地生效 + 界面提示，用户手动刷新即可。
      // 调用允许带第二参数（explicitMode 等）——别把断言写死在 commitCloudConn(next) 这个字面量上，
      // 2026-12-01 给切换补显式标记时，这条断言就因为多了一个参数误报「缺 reload」。
      [/commitCloudConn\(next(?:\s*,\s*\{[^}]*\})?\)[\s\S]{0,1800}location\.reload/, '切换成功后 reload'],
    ]
    for (const [re, what] of needSync) {
      if (!re.test(cli)) errs.push('缺「' + what + '」—— 会导致切云端后刷新回本地')
    }
    // 7) **模块加载路径不许 reload** —— 会导致无限刷新闪屏
    //    取 syncConnFromServer 函数体，里面出现 location.reload 就是死循环隐患
    {
      const m = cli.match(/function syncConnFromServer\(\)[\s\S]*?\n\}\)\(\)/)
      if (m && /location\.reload/.test(m[0])) {
        // reload 本身允许（数据源变了必须刷一次，否则主面板永远停在本机数据），
        // **但必须**带 sessionStorage 防循环标记，否则 reload → 模块重跑 → 再 reload。
        const guarded = /sessionStorage\.(getItem|setItem)\(['"]me-cloud-one-reload/.test(m[0])
        if (!guarded) {
          errs.push('syncConnFromServer 里的 location.reload 没有防循环标记（必须有 sessionStorage me-cloud-one-reload）')
        }
      }
    }
    // （已移除「跨组件作用域」自动检查：同名标识符在函数内当局部变量时误报率过高，
    //   三次尝试都没能可靠区分 state 与局部变量。这类问题改由人工 review + 冒烟测试兜。）
    // 9) /cloud/conn 的 token 不许是脱敏占位符
    const cc = await get('/cloud/conn')
    const tok = cc.body && cc.body.conn && cc.body.conn.token
    if (tok && /^\*+$/.test(String(tok))) errs.push('/cloud/conn 返回了脱敏令牌 ***')

    // 10) 同步健康（P0）：队列是只读接口；/sync/status 必须按设备报积压
    //     （只报本设备会把别的设备遗留的孤儿事件藏起来 —— 面板一片健康，实际推不出去）
    const mq = await get('/cloud/queue')
    if (mq.status !== 200) errs.push('/cloud/queue -> ' + mq.status)
    else if (!mq.body || typeof mq.body.total !== 'number' || typeof mq.body.lastError !== 'string') {
      errs.push('/cloud/queue 缺 total/lastError 字段：' + JSON.stringify(mq.body).slice(0, 120))
    }
    const sst = await get('/sync/status')
    if (sst.status !== 200) errs.push('/sync/status -> ' + sst.status)
    else if (!sst.body || sst.body.pendingAll === undefined || !Array.isArray(sst.body.devices)) {
      errs.push('/sync/status 缺 pendingAll/devices（积压按设备拆分不见了）')
    }

    // 11) 宿主空间（P0）：能力探测 / 注册表 / 无 key 写必须 401 且带可执行提示
    //     这三条合起来保证「别的宿主犯错会收到怎么改」，而不是静默写错地方。
    const h2 = await get('/health')
    const caps = (h2.body && h2.body.capabilities) || []
    if (!caps.includes('spaces') || !caps.includes('agents')) {
      errs.push('/health 缺 capabilities agents/spaces：' + JSON.stringify(caps))
    }
    const ag = await getH('/agents', { 'x-me-owner': '1' })
    if (ag.status !== 200 || !ag.body || !Array.isArray(ag.body.spaces)) {
      errs.push('/agents(owner) 不正常：' + ag.status)
    }
    const agLegacy = await getH('/agents', {})
    if (agLegacy.status !== 200) errs.push('/agents 应允许本机读取，实际 ' + agLegacy.status)
    // v2 联邦：空间清单 + 共识声明必须可用，且主库空间名列其中
    const sp = await getH('/spaces', { 'x-me-owner': '1' })
    if (sp.status !== 200 || !sp.body || !Array.isArray(sp.body.spaces)) errs.push('/spaces 不正常: ' + sp.status)
    else if (!sp.body.spaces.some((s) => s.name === 'memory-eternal' && s.system === true)) {
      errs.push('/spaces 缺主库空间 memory-eternal')
    }
    // 索引健康必须可观测（写路径索引失败会标记待对账，这里只验证字段存在）
    const hIdx = (h2.body && h2.body.index) || null
    if (!hIdx || typeof hIdx.errors !== 'number') errs.push('/health 缺 index 健康字段（errors/lastError）')
    const cons = await fetch(B + '/spaces/consensus', { signal: AbortSignal.timeout(8000) })
    const consText = await cons.text()
    if (cons.status !== 200 || !/存储标准/.test(consText)) errs.push('/spaces/consensus 内容不对: ' + cons.status)
    const badWrite = await fetch(B + '/write', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x', body: 'y' }), signal: AbortSignal.timeout(8000),
    })
    const bw = await badWrite.json().catch(() => null)
    if (badWrite.status !== 401 || !bw || bw.code !== 'NOT_REGISTERED' || !bw.hint || !bw.example) {
      errs.push('无 key 写入必须 401 NOT_REGISTERED 且带 hint/example（实际 ' + badWrite.status + ' ' + JSON.stringify(bw).slice(0, 120) + '）')
    }
    // 12) 私有 → 公共只能业主发起：本机脚本（无身份）调用必须 403 OWNER_ONLY
    const promo = await fetch(B + '/promote', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space: 'x', path: 'y' }), signal: AbortSignal.timeout(8000),
    })
    const pj = await promo.json().catch(() => null)
    if (promo.status !== 403 || !pj || pj.code !== 'OWNER_ONLY') {
      errs.push('/promote 应只允许业主（无身份 → 403 OWNER_ONLY，实际 ' + promo.status + '）')
    }

    if (errs.length) {
      failed++
      console.log('  ✗ ' + errs.length + ' 项异常：')
      errs.forEach((x) => console.log('    ' + x))
    } else {
      console.log('  ✓ 7 接口 200 / 版本字段齐 / 卡片数一致 / MCP 本机路径 / 令牌非脱敏 / 同步健康字段齐 / 宿主空间能力与 401 可执行错误')
    }
  } catch (e) {
    failed++
    console.log('  ✗ ' + String((e && e.message) || e).slice(0, 200))
  } finally {
    try { child.kill('SIGKILL') } catch {}
  }
})()
console.log('')
if (failed) {
  console.log('\x1b[31m门禁未通过：' + failed + ' 项失败\x1b[0m')
  process.exit(1)
}
console.log('\x1b[32m门禁通过\x1b[0m')