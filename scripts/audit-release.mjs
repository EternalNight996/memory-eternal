#!/usr/bin/env node
/**
 * 发版前自审（pre-release audit）—— 不等用户来报。
 *
 * 为什么要有它：2026-12 之前连着踩的都是「静态检查过、构建过、测试过，但真实使用时会静默丢东西」：
 *   · 令牌守卫把空时间戳当"刚更新过" → 新 token 永远写不进去，登录死循环；
 *   · renameWithRetry 漏 await → EBUSY 变成 unhandled rejection 把宿主打死；
 *   · 客户端 commitCloudConn 声明了 extra 却没用 → 显式标记永远发不出去；
 *   · 安装别名和包名对不上 → 面板图标消失。
 * 这些的共同点是：**没有异常抛到用户能看见的地方**。所以这里逐条做「行为断言 + 源码断言」，
 * 而不是再信一遍语法/构建。
 *
 * 用法：
 *   node scripts/audit-release.mjs           # 人读
 *   node scripts/audit-release.mjs --json    # 机读（给 CI）
 *   node scripts/audit-release.mjs --warn-ok # 只有 error 才非零退出（默认行为；保留参数给习惯）
 *
 * 口径：**error 必须清零才能发版**；warn 记录在案，允许带 warn 发测试版。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const AS_JSON = process.argv.includes('--json')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))
const results = []
const add = (level, id, title, detail = '') => results.push({ level, id, title, detail })
const ok = (id, title, detail = '') => add('ok', id, title, detail)
const warn = (id, title, detail = '') => add('warn', id, title, detail)
const bad = (id, title, detail = '') => add('error', id, title, detail)

const pkg = JSON.parse(read('package.json'))

// ── A. 凭据与连接：守卫不许静默丢令牌 ─────────────────────────────
async function auditCredentials() {
  // Windows 上动态 import 必须给 file:// URL（给绝对路径会 ERR_UNSUPPORTED_ESM_URL_SCHEME）
  const { readCloudConn, writeCloudConn } = await import(pathToFileURL(path.join(ROOT, 'lib/cloud-push.js')).href)
  const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'me-audit-'))
  const seed = (home, obj) => fs.writeFileSync(path.join(home, 'memory-eternal-cloud-conn.json'), JSON.stringify(obj), 'utf8')
  const base = { mode: 'cloud', url: 'https://mem.example.com', owner: 'audit', active: true, deviceId: 'devA' }
  const T_OLD = 'me_' + 'o'.repeat(24)
  const T_NEW = 'me_' + 'n'.repeat(24)
  const run = (prev, next, extra = {}) => {
    const home = mk()
    try {
      seed(home, prev)
      const env = { ...process.env, DSH_HOME: home }
      const r = writeCloudConn({ ...base, ...next, ...extra }, env)
      const after = JSON.parse(fs.readFileSync(path.join(home, 'memory-eternal-cloud-conn.json'), 'utf8'))
      return { r, after }
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  }
  const cases = [
    ['A1', '空 tokenUpdatedAt + 换新令牌 → 必须接受', run({ ...base, token: T_OLD, tokenUpdatedAt: '' }, { token: T_NEW }), (o) => o.r.keptToken === false && o.after.token === T_NEW],
    ['A2', '空 tokenUpdatedAt 写入后必须补时间戳', run({ ...base, token: T_OLD, tokenUpdatedAt: '' }, { token: T_NEW }), (o) => !!o.after.tokenUpdatedAt],
    ['A3', '2 小时前的令牌 → 未被登录标记时保留旧值（正常保护）', run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 2 * 3600e3).toISOString() }, { token: T_NEW }), (o) => o.r.keptToken === true && o.after.token === T_OLD && !!o.r.keptTokenReason],
    ['A4', '30 小时前的令牌 → 允许覆盖', run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 30 * 3600e3).toISOString() }, { token: T_NEW }), (o) => o.r.keptToken === false && o.after.token === T_NEW],
    ['A5', '非法时间戳 → 视为未知，允许覆盖', run({ ...base, token: T_OLD, tokenUpdatedAt: 'not-a-date' }, { token: T_NEW }), (o) => o.r.keptToken === false && o.after.token === T_NEW],
    ['A6', '登录标记 tokenRotated → 24h 内也能换', run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 3600e3).toISOString() }, { token: T_NEW }, { tokenRotated: true }), (o) => o.r.keptToken === false && o.after.token === T_NEW],
  ]
  for (const [id, title, out, pass] of cases) {
    try { pass(out) ? ok(id, title) : bad(id, title, '实际: keptToken=' + out.r.keptToken + ' token=' + (out.after.token === T_NEW ? 'NEW' : 'OLD')) }
    catch (e) { bad(id, title, String((e && e.message) || e)) }
  }

  // 客户端三条断链（源码断言）：extra 合并 / 标记转发 / 登录带 tokenRotated
  const cli = read('src/client/index.tsx')
  const cliChecks = [
    ['A7', 'commitCloudConn 必须合并 extra', /function commitCloudConn\(c, extra\)[\s\S]{0,900}\.\.\.\(extra \|\| \{\}\)/],
    ['A8', 'syncCloudConnToServer 必须转发 explicitMode', /function syncCloudConnToServer\(conn\)[\s\S]{0,1200}explicitMode === true/],
    ['A9', 'syncCloudConnToServer 必须转发 tokenRotated', /function syncCloudConnToServer\(conn\)[\s\S]{0,1200}tokenRotated === true/],
    ['A10', '登录成功路径必须带 tokenRotated', /function saveCloudCredentials[\s\S]{0,900}tokenRotated: true/],
  ]
  for (const [id, title, re] of cliChecks) re.test(cli) ? ok(id, title) : bad(id, title, '源码里找不到对应实现（说明这条通道被改断了）')

  // 真机连接文件（只读；不修）
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const connPath = path.join(home, 'memory-eternal-cloud-conn.json')
  if (fs.existsSync(connPath)) {
    try {
      const c = JSON.parse(fs.readFileSync(connPath, 'utf8'))
      if (/\*+/.test(String(c.token || ''))) bad('A11', '本机令牌被脱敏污染（***）', '重新登录或填真实密钥')
      else if (c.token && !Number.isFinite(Date.parse(String(c.tokenUpdatedAt || '')))) warn('A12', '本机 tokenUpdatedAt 非法/为空', '守卫已按「未知」处理，下次显式登录会自愈；如仍 401 请重新登录一次')
      else ok('A11', '本机连接文件令牌形态正常')
    } catch (e) { warn('A11', '本机连接文件读不出', String((e && e.message) || e)) }
  }
}

// ── B. 崩溃面：未处理 rejection / 漏 await ────────────────────────
function auditCrashSurface() {
  // B1 全局兜底：一个 rejected promise 就能把宿主带走（issue #72 ③ 的根因）
  for (const [id, file, label] of [
    ['B1', 'index.js', '宿主插件入口'],
    ['B2', 'lib/web.js', '独立实例入口'],
  ]) {
    const src = read(file)
    // 注意：这里必须先取 boolean 再判断。行首直接写正则字面量会被 ASI 当成「上一行除以正则」→ 语法错误
    const hasHandler = /installRejectionGuard\(/.test(src) || /process\.on\(\s*['"]unhandledRejection['"]/.test(src)
    if (hasHandler) ok(id, `${label} 注册了 unhandledRejection 兜底`)
    else bad(id, `${label} 没有 unhandledRejection 兜底`, '任何一处漏 await 都会静默杀进程；必须注册（记录 + 继续）')
  }

  // B3 漏 await 扫描：所有 `async function NAME` 的调用点都必须 await/return/赋值/void/.then。
  // 生成产物（lib/client.js / web/app.js）不扫：那是打包出来的，误报率 100%。
  const files = ['index.js', ...fs.readdirSync(path.join(ROOT, 'lib'))
    .filter((f) => f.endsWith('.js') && f !== 'client.js')
    .map((f) => 'lib/' + f)]
  const asyncByFile = new Map()
  for (const f of files) {
    const names = new Set()
    for (const m of read(f).matchAll(/(?:export )?async function ([A-Za-z_$][\w$]*)/g)) names.add(m[1])
    asyncByFile.set(f, names)
  }
  const offenders = []
  for (const f of files) {
    const lines = read(f).split(/\r?\n/)
    const asyncNames = asyncByFile.get(f) || new Set()
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim()
      if (!trimmed || /^\/\//.test(trimmed)) continue
      if (/\b(await|return|void)\b/.test(trimmed) || /=>\s*$/.test(trimmed)) continue
      if (/=\s*[A-Za-z_$][\w$]*\(/.test(trimmed)) continue
      if (/\.then\(/.test(trimmed) || /function /.test(trimmed) || /\.catch\(/.test(trimmed)) continue
      // 多行 Promise 链：语句在后续两行里 .then/.catch/await 也算接住了
      const tail = (lines[i + 1] || '') + (lines[i + 2] || '')
      if (/\.then\(|\.catch\(|\bawait\b/.test(tail)) continue
      for (const name of asyncNames) {
        if (new RegExp('^' + name.replace(/\$/g, '\\$') + '\\(').test(trimmed)) {
          offenders.push(`${f}:${i + 1}  ${trimmed.slice(0, 100)}`)
        }
      }
    }
  }
  if (offenders.some((x) => /renameWithRetry/.test(x))) bad('B3', '存在未 await 的 renameWithRetry 调用', offenders.filter((x) => /renameWithRetry/.test(x)).join(' | '))
  else if (offenders.length) warn('B3', `疑似未 await 的异步调用 ${offenders.length} 处`, offenders.slice(0, 6).join(' | '))
  else ok('B3', '未发现行首裸调用的异步函数')
}

// ── C. 安装身份（三段一致）──────────────────────────────────────
function auditInstallIdentity() {
  const patch = read('cordis.patch.yml')
  const nameMatch = /^\s*name:\s*'?([^'\r\n]+)'?/m.exec(patch)
  const patchName = nameMatch ? nameMatch[1].trim() : ''
  const idMatch = /^\s*-\s*id:\s*(\S+)/m.exec(patch)
  const patchId = idMatch ? idMatch[1].trim() : ''
  const bundleId = (/id:\s*"([^"]+)"/.exec(read('lib/client.js').slice(0, 400)) || [])[1] || ''
  patchName === pkg.name ? ok('C1', 'cordis.patch.yml name == package.json name') : bad('C1', 'patch name 与包名不一致', `${patchName} != ${pkg.name}`)
  bundleId === pkg.name ? ok('C2', '客户端 bundle 自注册 id == 包名') : bad('C2', 'bundle id 与包名不一致', `${bundleId} != ${pkg.name}`)
  patchId === 'memory-eternal' ? ok('C3', 'patch id 保持 memory-eternal（升级用户不重复插入）') : warn('C3', 'patch id 变了', `现在是 ${patchId}；老 profile 已有 memory-eternal 条目，改 id 会插两条`)
  exists('scripts/migrate-install.mjs') && /const DRY = !flag\('apply'\)/.test(read('scripts/migrate-install.mjs'))
    ? ok('C4', '别名安装迁移脚本存在且默认 dry-run')
    : bad('C4', '缺少别名→规范安装迁移脚本，或默认就会写盘', '老 profile 升级会丢图标')
}

// ── D. 数据安全 ─────────────────────────────────────────────────
function auditDataSafety() {
  const vault = read('lib/vault.js')
  // 同样避开行首正则（ASI 会把它当除号）
  const recycleDefault = /async function deleteCardInner\(root, rel, \{ permanent = false \} = \{\}\)/.test(vault)
  if (recycleDefault) ok('D1', '删除默认进回收站（不永久删）')
  else bad('D1', 'deleteCard 默认参数变了', '默认永久删会不可恢复')

  const api = read('lib/api.js')
  const resetGuarded = /confirm_mismatch/.test(api) && /backup_failed/.test(api)
  if (resetGuarded) ok('D2', '恢复出厂：确认文字 + 先备份再清空')
  else bad('D2', '恢复出厂缺确认/备份闸门', '会不可逆丢数据')

  const db = read('lib/db.js')
  if (/await renameWithRetry\(/.test(db)) ok('D3', '现场留证改名已 await（不会因 EBUSY 打死宿主）')
  else bad('D3', 'renameWithRetry 未 await', 'EBUSY 会变 unhandled rejection')

  if (/BEGIN/.test(vault)) ok('D4', '写卡路径使用事务')
  else warn('D4', 'vault.js 里没看到事务语句', '确认写卡失败不会留半张卡')

  const mig = exists('scripts/migrate-install.mjs') ? read('scripts/migrate-install.mjs') : ''
  if (/backups', `profile-/.test(mig)) ok('D5', '安装迁移先备份 profile')
  else warn('D5', '安装迁移没看到备份目录')
}

// ── E. 环境隔离 / 产物一致性 ────────────────────────────────────
function auditEnvAndArtifacts() {
  const rt = read('scripts/run-tests.mjs')
  const stripped = /delete env\.MEMORY_ETERNAL_DEVICE/.test(rt)
  if (stripped) ok('E1', '测试子进程剥离 MEMORY_ETERNAL_DEVICE（环境无关）')
  else bad('E1', '测试会继承宿主设备 id', '「默认设备=local」类断言会在宿主里偶发失败')
  const bundle = read('lib/client.js')
  if (bundle.includes(`"${pkg.version}"`)) ok('E2', `bundle 内嵌版本 == ${pkg.version}`)
  else bad('E2', 'bundle 里没有当前版本号', '改了版本忘了 build')
}

// ── F. 发布一致性 ───────────────────────────────────────────────
function auditReleaseMeta() {
  const manifests = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json',
    'cursor-extension/package.json', 'dsh-tui-plugin/package.json', 'dsh-tui-plugin/dsh-plugin.json', 'server.json']
  const drift = []
  for (const f of manifests) {
    if (!exists(f)) { drift.push(f + '(缺)'); continue }
    const j = JSON.parse(read(f))
    const v = String(j.version || (j.packages && j.packages[0] && j.packages[0].version) || '')
    if (v !== pkg.version) drift.push(`${f}=${v}`)
    if (f === 'server.json' && j.packages && j.packages[0].version !== pkg.version) drift.push(`server.json packages[0]=${j.packages[0].version}`)
  }
  drift.length ? bad('F1', '清单版本与 package.json 不一致', drift.join(', ')) : ok('F1', '7 个清单版本一致')
  read('docs/CHANGELOG.md').includes('| **v' + pkg.version + '**')
    ? ok('F2', 'CHANGELOG 含当前版本行')
    : bad('F2', 'CHANGELOG 缺当前版本行', 'v' + pkg.version)
}

// ── G. 切库（库切换必须真的生效，不能"界面说切了、进程还在旧库"）──────
function auditVaultSwitch() {
  const web = read('lib/web.js')
  const fnStart = web.indexOf('export async function ensureWebServer')
  const fn = fnStart >= 0 ? web.slice(fnStart) : ''
  const probe = fn.indexOf('const alive = await probeWebServer(p)')
  const check = fn.indexOf('isStaleVaultInstance(alive, vaultRoot)')
  const reuse = fn.indexOf('found = { url: `http://127.0.0.1:${p}`')
  if (probe > 0 && check > probe && reuse > check && /takeoverOwnWeb\(/.test(fn.slice(check, reuse))) {
    ok('G1', 'ensureWebServer 复用前校验库路径（旧库实例会被接管重起）')
  } else {
    bad('G1', 'ensureWebServer 会无条件复用端口上的旧库实例', '用户切库后重启仍回旧库（2026-12-01 实测）')
  }
  const api = read('lib/api.js')
  const switchCase = api.slice(api.indexOf("case '/vaults/switch'"), api.indexOf("case '/vaults/switch'") + 4000)
  if (/needRestart/.test(switchCase) && /isCurrent/.test(switchCase)) ok('G2', '/vaults/switch 如实回报 needRestart / isCurrent')
  else bad('G2', '/vaults/switch 不再回报 needRestart/isCurrent', '客户端会误以为切库立即生效')
  // CLI 也必须按同一套库解析优先级（偏好 > 默认），否则 open 会拿默认库去「接管」用户当前库的实例
  const cli = read('bin/dsh-memory.mjs')
  if (/resolveVaultRoot\(/.test(cli) && !/ensureWebServer\(\{\s*port,\s*vaultRoot:\s*path\.resolve\(defaultVaultDir\(\)\)/.test(cli)) {
    ok('G3', 'CLI ensureWebServer 走库解析优先级（不会拿默认库误接管）')
  } else {
    bad('G3', 'CLI 直接用默认库调 ensureWebServer', '会触发「库不一致→接管重起」，把用户当前库的实例换掉')
  }
  // H1：路径作用域不许用「root + sep」前缀比较（盘符根 D:\ 上恒不成立）
  const apiSrc = read('lib/api.js')
  if (/function isPathInside\(root, target\)/.test(apiSrc) && !/abs\.startsWith\(r \+ path\.sep\)/.test(apiSrc) && /isFsRoot\(r\)/.test(apiSrc)) {
    ok('H1', 'guardPath 用 path.relative 判作用域，且盘符根会收紧')
  } else {
    bad('H1', '路径作用域仍在用前缀比较', '库在盘符根（D:\\xxx）时切同级库会恒 403 PATH_NOT_ALLOWED')
  }
  // H2：宿主不能把 vaultRoot 缓存成常量（切库只改偏好文件，进程不重启）
  const host = read('index.js')
  if (!/ensureOpts\s*=\s*\{\s*port,\s*vaultRoot/.test(host) && /vaultRoot:\s*vaultDir\(\)/.test(host)) {
    ok('H2', '宿主每次 ensureWeb 现算 vaultRoot（切库后重启能换过来）')
  } else {
    bad('H2', '宿主把 vaultRoot 缓存进 ensureOpts', '切库后 ensureWeb 仍拿旧库去比对，永远判「一致」')
  }
}

// ── 跑 ─────────────────────────────────────────────────────────
await auditCredentials()
auditCrashSurface()
auditInstallIdentity()
auditDataSafety()
auditEnvAndArtifacts()
auditReleaseMeta()
auditVaultSwitch()

const errs = results.filter((r) => r.level === 'error')
const warns = results.filter((r) => r.level === 'warn')
if (AS_JSON) {
  console.log(JSON.stringify({ version: pkg.version, errors: errs.length, warns: warns.length, results }, null, 2))
} else {
  const icon = { ok: '✓', warn: '!', error: '✗' }
  console.log(`发版自审  v${pkg.version}  （error ${errs.length} / warn ${warns.length} / 共 ${results.length} 项）\n`)
  for (const r of results) {
    if (r.level === 'ok') continue
    console.log(`  ${icon[r.level]} ${r.id} ${r.title}`)
    if (r.detail) console.log(`      ${String(r.detail).slice(0, 300)}`)
  }
  if (!errs.length && !warns.length) console.log('  全部通过')
  else if (!errs.length) console.log('\n  只有 warn：允许发测试版，但请把这些记进 release notes。')
  else console.log('\n  error 必须清零才能发版。')
}
process.exit(errs.length ? 1 : 0)
