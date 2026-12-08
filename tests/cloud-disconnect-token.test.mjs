// 顶栏「断开连接」必须**清掉令牌**（断开 = 下次要重新授权）。
//
// 为什么用源码守卫而不是 UI 测试：这个面板是 2 万行单文件组件，跑 DOM 成本极高；
// 而这里要钉的是一条**语义**——按钮点到哪个动作。历史上这个坑出现过多次
// （跨组件引用导致「点了没反应」、hardDisconnect 只切模式不清令牌），
// 一条源码断言比一句注释可靠得多。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')

/** 取「顶栏断开按钮」所在的 onClick 片段。 */
function topbarDisconnectBlock() {
  const at = src.indexOf('>断开连接</button>')
  assert.ok(at > 0, '找不到顶栏「断开连接」按钮')
  const start = src.lastIndexOf('onClick={() => {', at)
  assert.ok(start > 0, '找不到按钮的 onClick')
  return src.slice(start, at)
}

test('顶栏「断开连接」调用 signOutCloud（注销 + 清令牌），不是只切模式', () => {
  const block = topbarDisconnectBlock()
  assert.match(block, /signOutCloud\(\)/, '断开必须走 signOutCloud：' + block.slice(0, 200))
  assert.doesNotMatch(block, /hardDisconnectCloud\(\)/, '不能只切回 local 而把令牌留着（那是「临时不用云端」的语义）')
})

test('signOutCloud 真的把令牌与身份清空（只留地址方便重连）', () => {
  const i = src.indexOf('function signOutCloud()')
  assert.ok(i > 0, '找不到 signOutCloud')
  const body = src.slice(i, i + 1600)
  assert.match(body, /token: ''/, '必须清 token')
  assert.match(body, /owner: ''/, '必须清 owner')
  assert.match(body, /mode: 'local'/, '必须切回本地模式')
  assert.match(body, /\/api\/signout/, '要通知服务端注销会话（否则重开面板又变回已登录）')
})

test('断开提示文案要说清「需要重新授权」（中英都有）', () => {
  assert.match(src, /cloudDisconnectCleared: '已断开并清除令牌/, '缺中文提示')
  assert.match(src, /cloudDisconnectCleared: 'Disconnected and cleared the token/, '缺英文提示')
  const block = topbarDisconnectBlock()
  assert.match(block, /cloudDisconnectedCleared/, '提示要用这条文案，不能再说「已断开云端连接」')
})
