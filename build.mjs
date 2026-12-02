// 构建 client bundle：把 src/client/index.tsx 打包成 DSH 客户端加载格式
// `window.__ModuleLoader__.load({ id, factory })`，输出到 lib/client.js。
//
// 用法：pnpm build  （或 node build.mjs）
// 依赖：devDependencies 里的 esbuild（pnpm i 后可用）。

import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile, rm, stat } from 'node:fs/promises'

// 把插件版本注入客户端：面板据此显示「页面脚本版本」，并在页面脚本落后于磁盘时直接提示刷新
// （否则用户更新后看到的仍是旧页面 JS，会误以为「改了没生效」，例如配置保存无反馈）。
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
// 客户端 bundle 的自注册 id **必须等于包名**（不是仓库名）。
// client-modules 用「包名」当浏览器 boot 图里的 entry id，bundle 里注册的 id 跟它对不上就会报
// `client-modules: could not load "@mengbot/mem"`（issue #72 复现 2：旧值写死成 memory-eternal）。
const PACKAGE_ID = String(pkg.name || 'memory-eternal')
// 构建时间戳必须**可复现**：原来用 `new Date()`，于是每次 build 两个 bundle 都会变，
// 而 `scripts/release.mjs` 的「构建产物与提交一致」闸门会在 `npm test`（内部跑 build）
// 之后必然判脏 —— 发版被自己拦住。改成按 **HEAD 的提交时间**取值：同一个提交永远同一个值，
// 而它想表达的信息（"这份页面脚本是什么时候的"）反而更准确。CI 可用 ME_BUILD_AT 覆盖。
const BUILD_AT = (() => {
  const fromEnv = String(process.env.ME_BUILD_AT || '').trim()
  if (fromEnv) return fromEnv
  try {
    const t = execFileSync('git', ['log', '-1', '--format=%cI'], { encoding: 'utf8' }).trim()
    return t || 'unknown'
  } catch { return 'unknown' }
})()
// 唯一的压缩开关：两份 bundle 共用。
// 现在为 false —— 压缩会把线上堆栈变成单字母名（`Cannot access 'fe'` 无从定位），
// 体积收益（约 300KB）抵不上排查成本。想改回来只改这一处，别在下面两处各写一遍。
const MINIFY = false
const clientDefine = {
  // React / 运行时按 **production** 分支编译：不加这一条，react-dom 的 development 版
  // 会被原样打进两个 bundle（实测 web/app.js 多 888KB），面板还会带上开发期警告。
  // 这是纯 DCE（死代码消除），不重命名标识符，线上堆栈照样可读。
  'process.env.NODE_ENV': JSON.stringify('production'),
  __ME_CLIENT_VERSION__: JSON.stringify(pkg.version),
  // 构建时刻 + 是否压缩：面板与错误兜底页都显示它。
  // 用户报「还是报错」时，先看这一行就能判断他加载的是不是旧包。
  // 注意：这个值必须跟着 MINIFY 走，硬编码会导致标记骗人（踩过）。
  __ME_BUILD_AT__: JSON.stringify(BUILD_AT),
  __ME_BUILD_MIN__: JSON.stringify(MINIFY),
}

// 共享运行时一律 external：由 DSH 的 __ModuleLoader__ 在运行时 require 注入，
// 绝不能打进 bundle（否则会复制 React/Cordis 运行时身份）。
// 只列 dsh ≥0.1.7 客户端真的提供、且是「平台基线」的模块名（PLATFORM_MODULES：
// React / Cordis / 静态 UI 库）。旧版曾把 @deepseek-ai/dsh-client-runtime、
// dsh-client-schema-form 等当作 external —— 这两个包在 0.1.7 已被移除，留着只会
// 让 build 产出一个运行时必然 require 失败的包。
const externals = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  '@deepseek-ai/cordis',
]

const tmp = 'lib/client.tmp.js'

await build({
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  outfile: tmp,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: externals,
  jsx: 'automatic',
  loader: { '.png': 'dataurl', '.jpg': 'dataurl' },
  // 不压缩（原因见上面 MINIFY 常量的注释）。这份是本地文件，体积不敏感。
  minify: MINIFY,
  // 保留函数名：即使以后想改回压缩，也能减少内联导致的变量作用域混淆
  keepNames: true,
  define: clientDefine,
  logLevel: 'info',
})

const body = await readFile(tmp, 'utf8')
await rm(tmp, { force: true })

const wrapped = [
  'window.__ModuleLoader__.load({',
  `  id: ${JSON.stringify(PACKAGE_ID)},`,
  '  factory: (require) => {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  body,
  '    return module.exports;',
  '  },',
  '});',
  '',
].join('\n')

await writeFile('lib/client.js', wrapped)
console.log(`[memory-eternal] client bundle written to lib/client.js (${wrapped.length} chars)`)

// -- Web bundle（独立 Web UI，react/react-dom 打入，供 lib/web.js 静态服务）------
// 与 DSH 内嵌 bundle 的差异：不 external react（独立页无 ModuleLoader 注入），
// IIFE 直接挂载到 #root；入口 src/web/index.jsx 复用 MemoryLibrary。
await build({
  entryPoints: ['src/web/index.jsx'],
  bundle: true,
  outfile: 'web/app.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.png': 'dataurl', '.jpg': 'dataurl' },
  // 不压缩：与 DSH 内嵌 bundle 保持一致。
  // 压缩唯一的收益是体积（1.5MB → 1.2MB），但代价是**线上堆栈全是单字母名** ——
  // 像 `Cannot access 'fe' before initialization` 这种报错，没有可读标识符根本无从定位。
  // 排查成本远高于那 300KB。
  minify: MINIFY,
  keepNames: true,
  define: clientDefine,
  logLevel: 'info',
})
const webStats = await stat('web/app.js')
console.log(`[memory-eternal] web bundle written to web/app.js (${Math.round(webStats.size / 1024)} KB)`)

// -- 极简版独立 chunk（web/minimal.js）--------------------------------------
// 为什么单独构建：极简版源码约 96.8KB，原来被静态 import 进 app.js，导致**只用经典版的用户**
// 也要下载+解析它（实测首屏 +13ms、传输 +18.5KB gzip，见 docs/PERF.md）。
// 拆出后：经典版首屏不含极简版代码；切到极简版时由 app.js 动态加载这个文件。
await build({
  entryPoints: ['src/web/minimal-chunk.jsx'],
  bundle: true,
  outfile: 'web/minimal.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.png': 'dataurl', '.jpg': 'dataurl' },
  minify: MINIFY,
  keepNames: true,
  define: clientDefine,
  logLevel: 'info',
  // react / jsx-runtime 走代理：直接复用 app.js 已加载的 React（省 ~130KB）
  plugins: [{
    name: 'react-from-window',
    setup(b) {
      const map = { react: 'react-global', 'react/jsx-runtime': 'jsx-runtime-global' }
      b.onResolve({ filter: /^react(\/jsx-runtime)?$/ }, (a) => (
        map[a.path] ? { path: new URL('src/web/' + map[a.path] + '.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), namespace: 'me-flat' } : null
      ))
      b.onLoad({ filter: /.*/, namespace: 'me-flat' }, async (a) => ({ contents: await readFile(a.path, 'utf8'), loader: 'js' }))
    },
  }],
})
const minStats = await stat('web/minimal.js')
console.log(`[memory-eternal] minimal chunk written to web/minimal.js (${Math.round(minStats.size / 1024)} KB)`)
