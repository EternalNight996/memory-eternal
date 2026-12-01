import { readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const files = readdirSync('tests').filter(f => f.endsWith('.test.mjs'))

// 测试必须是**环境无关**的：宿主进程（index.js 的同步循环）会把当前设备 id 写进
// process.env.MEMORY_ETERNAL_DEVICE，而工具的每个子进程都会继承它 ——
// 于是「默认设备 = local」这类断言在宿主里跑就挂（2026-12-01 实测：
// sync-identity 直接 `node tests/...` 通过，经 verify 的子进程跑却拿到 f9f7…）。
// 这里统一剥掉这层继承，让每个用例看到干净的默认值。
const env = { ...process.env }
delete env.MEMORY_ETERNAL_DEVICE

let pass = 0, fail = 0
for (const f of files) {
  // 单个用例超时 180s：tui-scroll 会真起 dsh-tui 场景，实测 130s；
  // 旧的 60s 会把它当失败（此前 verify 里那条红就是这么来的，不是用例挂了）。
  // 2026-12-01：偶发过一次「171 全绿 / 下一轮 170」，说明 180s 对最慢的用例余量不够，抬到 240s。
  try { execFileSync(process.execPath, ['tests/' + f], { stdio: 'pipe', timeout: 240000, env }); pass++ }
  catch (e) {
    fail++
    const why = String(e.stdout || e.message || '').trim().slice(0, 300).replace(/\s+/g, ' ')
    console.log('FAIL', f, why)
  }
}
console.log(`测试: pass=${pass} fail=${fail} total=${files.length}`)
