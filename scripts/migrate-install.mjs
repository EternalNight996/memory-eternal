#!/usr/bin/env node
/**
 * 把某个 DSH profile 从「别名安装」迁到「规范安装（@mengbot/mem）」。
 *
 * 为什么需要它（issue #72 的后续）：
 *   DSH 认定一个客户端插件靠**三段一致** ——
 *     ① profile 里 Loader 行的名字（= 依赖键 / dsh.profile.bundles 里的那个字符串）
 *     ② 包 package.json 的 name
 *     ③ 客户端 bundle 里 window.__ModuleLoader__.load({ id }) 的 id
 *   DSH 的 client-modules 用「包名」当浏览器 boot 图的 entry id，并用
 *   `nearestPackage(moduleUrl, expectedPackageName)` 要求 manifest name === 行名。
 *   0.55.x 之前包名就叫 memory-eternal，别名安装天然一致；
 *   0.56.0 起 npm 发布名改成 @mengbot/mem，老 profile（`"memory-eternal": "file:x.tgz"`
 *   或 `"memory-eternal": "npm:@mengbot/mem@0.55.21"`）就和包名对不上 →
 *   客户端 bundle 不发布 → 面板图标消失 / 插件不激活。
 *
 * 这个脚本做的是「把 ① 迁到 ②③ 这一边」，也就是规范形态：@mengbot/mem。
 *
 * 用法：
 *   node scripts/migrate-install.mjs --profile desktop --tgz <包.tgz>            # 只检查（默认 dry-run）
 *   node scripts/migrate-install.mjs --profile desktop --tgz <包.tgz> --apply    # 真改
 *   node scripts/migrate-install.mjs --profile web --tgz <包.tgz> --apply       # 其它 profile 同理
 *   node scripts/migrate-install.mjs --profile desktop --from-alias=memory-eternal --tgz <包.tgz>
 *
 * 改动范围（全部有备份，见输出里的备份目录）：
 *   · 依赖键 memory-eternal → @mengbot/mem（指向新 tgz）
 *   · dsh.profile.bundles 里同名条目 → @mengbot/mem
 *   · node_modules/@mengbot/mem 解包新包；旧目录整体挪到备份目录（不删）
 *
 * 改完必须**重启 DSH**：profile 的 bundles 名单是启动时读的，热切换不会重新解析依赖键。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
const flag = (n) => args.includes(`--${n}`)
const opt = (n, d = '') => {
  const hit = args.find((a) => a.startsWith(`--${n}=`))
  return hit ? hit.slice(n.length + 3) : d
}
const DRY = !flag('apply')
const PROFILE = opt('profile', 'desktop')
const ALIAS = opt('from-alias', 'memory-eternal')
const TGZ = opt('tgz', '')
const PKG = '@mengbot/mem'

const home = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh')
const profDir = path.join(home, 'profiles', PROFILE)
const pkgPath = path.join(profDir, 'package.json')

const say = (s) => console.log(s)
const die = (s) => { console.error('migrate-install: ' + s); process.exit(2) }

if (!fs.existsSync(pkgPath)) die(`找不到 profile：${pkgPath}`)
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const deps = pkg.dependencies || {}
const bundles = Array.isArray(pkg.dsh && pkg.dsh.profile && pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []

say(`profile: ${profDir}`)
say(`  依赖键 ${ALIAS}: ${deps[ALIAS] || '(无)'}`)
say(`  依赖键 ${PKG}: ${deps[PKG] || '(无)'}`)
say(`  bundles: ${JSON.stringify(bundles)}`)

if (deps[PKG] && !deps[ALIAS]) {
  say('已经是规范形态（@mengbot/mem），无需迁移。')
  process.exit(0)
}
if (!deps[ALIAS] && !deps[PKG]) die(`依赖里既没有 ${ALIAS} 也没有 ${PKG}，这个 profile 没装这个插件`)
if (!TGZ) die('缺少 --tgz=<包.tgz>；用 `node scripts/release-test.mjs` 或 `npm pack` 产出的包')
if (!fs.existsSync(path.resolve(TGZ))) die(`tgz 不存在：${TGZ}`)

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 18)
const bakDir = path.join(home, 'backups', `profile-${PROFILE}-${stamp}`)
const destDir = path.join(profDir, 'node_modules', '@mengbot', 'mem')
const oldDir = path.join(profDir, 'node_modules', ALIAS)

say('')
say(`将执行（${DRY ? 'dry-run，未改动' : '真改'}）：`)
say(`  1. 备份 package.json / pnpm-lock.yaml / cordis.patch.yml → ${bakDir}`)
say(`  2. 旧目录 ${oldDir} → ${path.join(bakDir, ALIAS + '.bak')}`)
say(`  3. 解包 ${path.resolve(TGZ)} → ${destDir}`)
say(`  4. 依赖键 ${ALIAS} → ${PKG}（保留原 spec，改指新 tgz）`)
say(`  5. bundles 里 ${ALIAS} → ${PKG}`)
say('  6. 完成后校验 resolve(' + PKG + ') 与三段一致；随后需要重启 DSH')
if (DRY) { say(''); say('dry-run 结束。确认无误后加 --apply 执行。'); process.exit(0) }

fs.mkdirSync(bakDir, { recursive: true })
for (const f of ['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml']) {
  const src = path.join(profDir, f)
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(bakDir, f))
}
if (fs.existsSync(destDir)) fs.renameSync(destDir, path.join(bakDir, PKG.replace(/[\\/]/g, '_') + '.bak'))
if (fs.existsSync(oldDir)) fs.renameSync(oldDir, path.join(bakDir, ALIAS + '.bak'))
fs.mkdirSync(destDir, { recursive: true })
execFileSync('tar', ['-xzf', path.resolve(TGZ), '-C', destDir, '--strip-components=1'], { stdio: 'inherit' })

// 字符串级替换：整文件 JSON.stringify 会把用户 profile 重排成 2 空格，diff 噪音大
const absTgz = path.resolve(TGZ).replace(/\\/g, '/')
let raw = fs.readFileSync(pkgPath, 'utf8')
const depRe = new RegExp('"' + ALIAS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '":\\s*"[^"]*"')
if (!depRe.test(raw)) die('依赖键替换失败：没匹配到原始依赖行')
raw = raw.replace(depRe, `"${PKG}": "file:${absTgz}"`)
raw = raw.split('"' + ALIAS + '"').join('"' + PKG + '"')
fs.writeFileSync(pkgPath, raw, 'utf8')
const after = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
if (!after.dependencies[PKG]) die('写入后依赖里没有 ' + PKG)
if (after.dependencies[ALIAS]) die('写入后旧依赖键还在：' + ALIAS)

// 校验：resolve + nearestPackage + bundle id
const { createRequire } = await import('node:module')
const req = createRequire(pkgPath)
let entry
try { entry = req.resolve(PKG) } catch (e) { die(`resolve(${PKG}) 失败：${e.code}；检查 tgz 是否完整`) }
let dir = path.dirname(entry), manifest = null
while (true) {
  const cand = path.join(dir, 'package.json')
  if (fs.existsSync(cand)) {
    try { const j = JSON.parse(fs.readFileSync(cand, 'utf8')); if (j.name === PKG) { manifest = j; break } } catch { /* 继续往上 */ }
  }
  const parent = path.dirname(dir)
  if (parent === dir) break
  dir = parent
}
if (!manifest) die(`nearestPackage 找不到 name=${PKG} 的 manifest —— 客户端 bundle 仍然不会被发布`)
const bundle = fs.readFileSync(path.join(destDir, 'lib', 'client.js'), 'utf8').slice(0, 400)
const id = (/id:\s*"([^"]+)"/.exec(bundle) || [])[1]
const patchName = (/^\s*name:\s*(.+)$/m.exec(fs.readFileSync(path.join(destDir, 'cordis.patch.yml'), 'utf8')) || [])[1]
say('')
say('校验：')
say(`  resolve(${PKG})           → ${entry}`)
say(`  manifest                 → name=${manifest.name} version=${manifest.version}`)
say(`  bundle 注册 id           → ${id}`)
say(`  cordis.patch.yml name    → ${String(patchName || '').trim()}`)
const ok = manifest.name === PKG && id === PKG && String(patchName || '').replace(/^'|'$/g, '').trim() === PKG
say(`  三段一致                 → ${ok ? '是 ✅' : '否 ❌'}`)
say('')
say('备份目录：' + bakDir)
say('回滚：把备份目录里的 package.json / pnpm-lock.yaml / cordis.patch.yml 拷回 profile，')
say('      再把 <备份>\\' + ALIAS + '.bak 挪回 node_modules/' + ALIAS + '，删掉 node_modules/@mengbot。')
say('现在重启 DSH 使其重新解析 profile 的 bundles 名单。')
if (!ok) process.exit(3)
