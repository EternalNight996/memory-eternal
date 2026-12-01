// 安装身份守卫（issue #72）：装的是 `@mengbot/mem`，代码里却有三处按旧包名 `memory-eternal` 走，
// 结果「pnpm 装成功 → 宿主 activate 失败 → 面板启用失败并回滚」。
//
// 守住三处 + 两个连带：
//   ① cordis.patch.yml 的 name 必须是真实包名（宿主按它 import 条目）；
//   ② 客户端 bundle 自注册 id 必须等于包名（client-modules 用包名当 boot 图 entry id）；
//   ③ lib/db.js 里 renameWithRetry 必须 await（漏了会让 EBUSY 变成 unhandled rejection 打死宿主）；
//   ④ 面板/文档里的升级命令不许再教用户装旧包名；
//   ⑤ doctor 必须能找到 @mengbot/mem 的安装目录。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('cordis.patch.yml：name 必须是真实包名，id 必须保持 memory-eternal', () => {
  const src = read('cordis.patch.yml')
  assert.ok(pkg.name.includes('/'), '本包是 scoped 包（@scope/name）')
  assert.match(src, new RegExp(`name:\\s*'${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`),
    'patch 条目的 name 必须是 ' + pkg.name + '（写成旧包名会让宿主 ERR_MODULE_NOT_FOUND）')
  // id 不能跟着改：老用户 profile 里已有 id=memory-eternal 的条目，
  // 改 id 会再插一条 → 同一个包被两行 Loader 同时 import → client-modules 直接抛
  assert.match(src, /-\s*id:\s*memory-eternal\r?\n\s*name:\s*'@mengbot\/mem'/, 'id 必须保持 memory-eternal，name 换成真实包名')
  assert.doesNotMatch(src, /name:\s*memory-eternal\b/, '不许再出现旧包名作为 name')
})

test('客户端 bundle 自注册 id 必须等于包名（否则 client-modules could not load）', () => {
  const build = read('build.mjs')
  assert.match(build, /const PACKAGE_ID = String\(pkg\.name/, 'PACKAGE_ID 必须从 package.json 的 name 取，不能写死')
  assert.doesNotMatch(build, /const PACKAGE_ID = 'memory-eternal'/, '不许写死旧包名')
  const bundle = read('lib/client.js')
  const m = /window\.__ModuleLoader__\.load\(\{\s*\n\s*id:\s*("(?:[^"\\]|\\.)*")/.exec(bundle)
  assert.ok(m, 'lib/client.js 里应能找到 __ModuleLoader__.load({ id: ... })；先跑 node build.mjs')
  assert.equal(JSON.parse(m[1]), pkg.name, 'bundle 注册 id 必须是包名 ' + pkg.name)
})

test('lib/db.js：renameWithRetry 必须 await（漏了 EBUSY 会打死宿主）', () => {
  const src = read('lib/db.js')
  assert.match(src, /async function renameWithRetry/, 'renameWithRetry 应为 async')
  assert.match(src, /await renameWithRetry\(/, '调用处必须 await：否则 reject 不会被 try/catch 接住，rollback 成死代码')
  // 反例守卫：任何「行首是 renameWithRetry(」且前面没有 await 的调用都算回归
  const bad = src.split(/\r?\n/).filter((line) => /^\s*renameWithRetry\(/.test(line) && !/await/.test(line))
  assert.deepEqual(bad, [], '存在未 await 的 renameWithRetry 调用：' + bad.join(' | '))
})

test('升级/安装指引不许再教用户装旧包名', () => {
  const offenders = []
  for (const dir of ['lib']) {
    for (const f of readdirSync(path.join(root, dir))) {
      if (!f.endsWith('.js')) continue
      const text = read(path.join(dir, f))
      for (const line of text.split(/\r?\n/)) {
        if (/add\s+memory-eternal@/.test(line)) offenders.push(f + ': ' + line.trim().slice(0, 120))
      }
    }
  }
  assert.deepEqual(offenders, [], '升级命令里还在用旧包名（用户照做会装失败）：' + offenders.join(' | '))
  // 面板里应该是新包名
  assert.ok(read('lib/api.js').includes('add @mengbot/mem@latest'), 'updateCommand 应指向 @mengbot/mem@latest')
})

test('doctor 能找到 @mengbot/mem 的安装目录', () => {
  const src = read('scripts/doctor.mjs')
  assert.match(src, /'node_modules', '@mengbot', 'mem'/, 'doctor 必须找 node_modules/@mengbot/mem')
  assert.match(src, /memory-eternal/, '同时兼容老安装目录 memory-eternal')
})
