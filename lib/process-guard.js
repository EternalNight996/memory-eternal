// 进程级兜底：任何漏 await 的 Promise 拒绝都不许把宿主带走。
//
// 真实事故（2026-12-01，issue #72 ③）：lib/db.js 里 renameWithRetry 漏了 await，
// Windows 上改名撞 EBUSY → unhandledRejection → DSH 整个进程 fatal，用户编辑器直接没了。
//
// 取舍：插件是**后台旁路**（记忆库），它自己的 bug 不该关掉用户的界面。
// 所以这里只记录、不退出；同一错误只打一次，避免重试循环刷屏。
//
// 边界：只兜 unhandledRejection。同步的 uncaughtException 之后进程状态不可信，
// 仍然交给宿主处理（不在这里吞）。
let installed = false
const seen = new Set()

/**
 * 安装兜底（幂等；插件与独立实例都调，只装一次）。
 * @param {string} [tag] 日志前缀，便于分辨是谁的拒绝
 * @returns {boolean} 这次是否真的装上了
 */
export function installRejectionGuard(tag = 'memory-eternal') {
  if (installed) return false
  if (typeof process === 'undefined' || typeof process.on !== 'function') return false
  installed = true
  process.on('unhandledRejection', (reason) => {
    try {
      const detail = String((reason && (reason.stack || reason.message)) || reason).slice(0, 500)
      const key = detail.slice(0, 120)
      if (seen.has(key)) return
      seen.add(key)
      console.error('[' + tag + '] 未处理的 Promise 拒绝（已兜住，进程继续）：' + detail)
    } catch { /* 连日志都失败就算了，绝不能在这里再抛 */ }
  })
  return true
}

/** 测试用：清掉已装标记（同一个进程里重装）。 */
export function __resetRejectionGuard() {
  installed = false
  seen.clear()
}
