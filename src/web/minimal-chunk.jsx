// 极简版独立 chunk 入口（构建产物 = web/minimal.js）。
//
// 为什么要拆出来：极简版 96.8KB 源码（~23KB gzip）原来和经典版打进同一个 app.js，
// 结果「只用经典版」的用户每次打开都要下载+解析它。拆成独立文件后：
//   · 经典版首屏完全不加载它（见 docs/PERF.md 的体积/首屏对比）；
//   · 切到极简版时由 src/web/index.jsx 动态 <script src="/minimal.js">，本地磁盘毫秒级；
//   · lib/client.js（DSH 内嵌 bundle）仍是单文件（宿主模块加载器不支持按需取 chunk），
//     所以内嵌面板的增量和以前一样，只有独立 Web UI 享受到这份收益。
import { MinimalLibrary } from '../client/minimal.tsx'

// 约定：外壳只在 window.__MX_Minimal 存在时才切模板，避免「脚本还没跑完就渲染空组件」。
// 共享件（CardRow / GraphView / 经典 CSS / 词典 / API 基址）由 app.js 先挂到
// window.__ME_ClassicKit —— 这样 chunk 里**不会**再打一份经典版（否则 1381KB，反而更糟）。
const kit = typeof window !== 'undefined' ? window.__ME_ClassicKit || null : null

if (!kit) {
  // app.js 没先挂 kit（极老的入口 / 别的宿主硬引这个 chunk）：明确报错，外壳会退回经典版。
  window.__MX_MINIMAL_ERR = 'no-kit'
  console.warn('[memory-eternal] minimal chunk 缺少 __ME_ClassicKit：请用同版本 app.js 加载')
} else {
  function MinimalWithKit(props) {
    return <MinimalLibrary {...props} kit={kit} />
  }
  window.__MX_Minimal = MinimalWithKit
}
