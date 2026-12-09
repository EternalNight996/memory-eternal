// 面板侧「额度闸门」接线守卫：命中 429 后必须真的停止自动请求，而不是继续刷。
//
// 现场：额度（150 次/分）被界面自己的刷新循环刷光 —— 报错不可怕，
// 可怕的是「界面一直重试」，窗口永远回不来，用户也看不到原因。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const src = readFileSync(path.join(ROOT, 'src/client/index.tsx'), 'utf8')

test('面板接入了额度闸门，并且所有 API 请求都走 apiFetch', () => {
  assert.match(src, /from '\.\/quota-gate\.js'/, '要引入闸门模块')
  assert.match(src, /const cloudQuotaGate = createQuotaGate\(\)/, '要有模块级闸门实例')
  assert.match(src, /async function apiFetch\(/, '要有统一请求入口')
  const bare = (src.match(/[^a-zA-Z]fetch\(API/g) || []).length
  assert.equal(bare, 0, '不能再有裸 fetch(API 调用（否则那条路径不会关闸）：剩余 ' + bare)
})

test('apiFetch：闸门关着时不发网络，直接给出可读错误', () => {
  const i = src.indexOf('async function apiFetch(')
  assert.ok(i > 0)
  const body = src.slice(i, i + 1400)
  assert.match(body, /cloudQuotaGate\.waitMs\(\)/, '要先看闸门')
  assert.match(body, /code = 'quota_blocked'/, '要被识别为额度阻断（不是普通网络错误）')
  assert.match(body, /res\.status === 429/, '要识别 429')
  assert.match(body, /parseRetryAfter/, '要听服务端的 Retry-After')
})

test('429 后展示横幅：说明原因 + 倒计时 + 立即重试', () => {
  assert.match(src, /me-quota-banner/, '要有横幅容器')
  assert.match(src, /额度已用完/, '文案要说明原因')
  assert.match(src, /秒后自动恢复/, '要给倒计时/恢复时间')
  assert.match(src, /me-quota-retry/, '要给「立即重试」按钮')
  assert.match(src, /cloudQuotaGate\.reset\(\)/, '按钮要能清闸门')
})

test('自动探活在闸门关闭期间被跳过（探活本身也是一次请求）', () => {
  const i = src.indexOf('async function probeCloudHealth()')
  assert.ok(i > 0)
  const body = src.slice(i, i + 600)
  assert.match(body, /cloudQuotaGate\.isBlocked\(\)/, '探活前要检查闸门')
  assert.match(body, /暂停探活/, '要记录「暂停探活」而不是继续打')
})

test('403 device_limit 也要关闸（用户是在另一台设备上测出来的）', () => {
  const i = src.indexOf('async function apiFetch(')
  assert.ok(i > 0)
  const body = src.slice(i, i + 2000)
  assert.match(body, /res\.status === 403/, '要显式处理 403')
  assert.match(body, /body\.code === 'device_limit'/, '只对设备超限关闸，别把普通 403 也锁死')
  assert.match(body, /tripDevice\(/, '要冻结闸门（5 分钟）而不是每轮继续打云')
  assert.match(src, /当前套餐只允许 ' \+ \(qs\.limit \|\| 1\) \+ ' 台设备同时在线/, '横幅要说明「几台」')
  assert.match(src, /请到控制台「已连接设备」删掉不再用的旧设备/, '要给出可执行动作')
})
