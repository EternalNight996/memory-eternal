// 市场清单元数据的守卫：版本必须与 package.json 一致、仓库地址不许指向废弃仓。
//
// 为什么要这条：市场（awesome-dsh-plugin）靠 nightly 抓这些清单生成卡片。
// 清单里写旧仓库 = 用户点"仓库"404；serverVersion 陈旧 = 卡片显示错版本。
// 这两个错误都不会让任何测试失败，只会在市场上丢人。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8')
const pkg = JSON.parse(read('package.json'))
const VERSION = pkg.version
const CANON_REPO = 'github.com/EternalNight996/memory-eternal'
const DEAD_REPO = 'dsh-memory-eternal'

test('server.json：version / packages[].version / serverVersion 三处都要等于插件版本', () => {
  const j = JSON.parse(read('server.json'))
  assert.equal(j.version, VERSION, 'server.json version 落后了')
  assert.equal(j.packages[0].version, VERSION, 'packages[].version 落后了（市场按它显示安装版本）')
  assert.equal(j.serverVersion, VERSION, 'serverVersion 落后了（现状曾经写着 0.5.55）')
})

test('所有清单都不许再指向已废弃仓库 dsh-memory-eternal', () => {
  for (const f of ['.codex-plugin/plugin.json', '.cursor-plugin/plugin.json', '.claude-plugin/plugin.json', 'server.json', '.mcp.json', 'dsh-tui-plugin/dsh-plugin.json', 'smithery.yaml', 'glama.json']) {
    let t = ''
    try { t = read(f) } catch { continue }
    assert.ok(!t.includes(DEAD_REPO + '"') && !t.includes(DEAD_REPO + '/'), f + ' 里还有废弃仓库地址：市场点进去会 404')
  }
})

test('市场脚本要用的截图清单存在且指向真实文件', () => {
  const shots = JSON.parse(read('screenshots.json'))
  assert.ok(Array.isArray(shots) && shots.length >= 3, '至少 3 张截图（市场卡片取前 3 张）')
  for (const s of shots) {
    const p = path.join(ROOT, s)
    assert.ok(readFileSync(p).length > 1000, '截图文件太小或不存在：' + s)
  }
})

test('仓库地址统一指向正式仓', () => {
  const codex = JSON.parse(read('.codex-plugin/plugin.json'))
  const cursor = JSON.parse(read('.cursor-plugin/plugin.json'))
  for (const [name, j] of [['codex', codex], ['cursor', cursor]]) {
    const url = String((j.repository && (j.repository.url || j.repository)) || j.homepage || '')
    assert.ok(url.includes(CANON_REPO), name + ' 的仓库地址不对：' + url)
  }
})
