// 多空间备份：公共库 + 每个已登记宿主的私有空间
//
// 为什么单独成模块：备份必须**遍历**而不是只做当前库。私有空间一旦没人备份，
// 出事时用户会以为“都在库里”（它们确实在库里 —— 只是那个库没被备份过）。
//
// 设计取舍：
//   · 公共库先备（它最重要，失败也要先把结论拿到）；
//   · 单个空间失败不影响其它空间 —— 结果里逐条报 ok/error；
//   · 保留策略沿用公共库的 keepDays（业主不需要为每个空间单独配一套）。
import { backupDb } from './db.js'
import { listAgents, agentSpaceRoot, PUBLIC_SPACE } from './agent-registry.js'

/**
 * 备份公共库 + 所有仍存在库文件的宿主空间。
 * @returns {{ok:boolean, results:Array<{space:string,root:string,ok:boolean,path?:string,error?:string}>}}
 */
export async function backupAllSpaces(publicRoot, { keepDays = 30, maxKeep = 0 } = {}) {
  const results = []
  try {
    const r = await backupDb(publicRoot, { keepDays, maxKeep })
    results.push({ space: PUBLIC_SPACE, root: publicRoot, ...r })
  } catch (e) {
    results.push({ space: PUBLIC_SPACE, root: publicRoot, ok: false, error: String((e && e.message) || e) })
  }
  let agents = []
  try { agents = listAgents(publicRoot) } catch { agents = [] }
  for (const a of agents) {
    if (a.revokedAt) continue
    const d = agentSpaceRoot(a.name)
    if (!d.exists) continue   // 登记了但还没写过：没有库文件，不必凭空建一份空备份
    try {
      const r = await backupDb(d.root, { keepDays, maxKeep })
      results.push({ space: a.name, root: d.root, ...r })
    } catch (e) {
      results.push({ space: a.name, root: d.root, ok: false, error: String((e && e.message) || e) })
    }
  }
  return { ok: results.every((x) => x.ok !== false), results }
}
