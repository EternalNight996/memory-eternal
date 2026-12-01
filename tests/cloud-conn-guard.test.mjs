// 云端连接守卫：自动回写 local 不得把 cloud 降级；显式切换/登出才允许。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readCloudConn, writeCloudConn } from '../lib/cloud-push.js'

test('writeCloudConn：非显式 local 不降级；显式/登出允许', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'me-conn-'))
  const env = { ...process.env, DSH_HOME: home }
  try {
    const base = { url: 'https://mem.example.com', token: 'me_abcdefghijklmnopqrstuvwx', owner: 'u', active: true }
    assert.equal(writeCloudConn({ ...base, mode: 'cloud' }, env).ok, true)
    assert.equal(readCloudConn(env).mode, 'cloud')

    // 旧页面/健康检查失败回写 local（无 explicitMode）→ 必须保持 cloud
    const keep = writeCloudConn({ ...base, mode: 'local', active: false }, env)
    assert.equal(keep.ok, true)
    assert.equal(keep.keptCloud, true)
    assert.equal(readCloudConn(env).mode, 'cloud')
    assert.equal(readCloudConn(env).active, true)

    // 用户显式“先不用云端库” → 允许 local
    const off = writeCloudConn({ ...base, mode: 'local', active: false, explicitMode: true }, env)
    assert.equal(off.ok, true)
    assert.equal(off.keptCloud, false)
    assert.equal(readCloudConn(env).mode, 'local')

    // token 轮换守卫：旧 token 不得覆盖 24h 内的新 token
    const t1 = writeCloudConn({ ...base, mode: 'cloud', active: true, token: 'me_aaaaaaaaaaaaaaaaaaaaaaaa', tokenUpdatedAt: new Date().toISOString(), explicitMode: true }, env)
    assert.equal(readCloudConn(env).token, 'me_aaaaaaaaaaaaaaaaaaaaaaaa')
    const t2 = writeCloudConn({ ...base, mode: 'cloud', active: true, token: 'me_bbbbbbbbbbbbbbbbbbbbbbbb', explicitMode: true }, env)
    assert.equal(readCloudConn(env).token, 'me_bbbbbbbbbbbbbbbbbbbbbbbb', '显式轮换应生效')
    const t3 = writeCloudConn({ ...base, mode: 'cloud', active: true, token: 'me_aaaaaaaaaaaaaaaaaaaaaaaa' }, env)
    assert.equal(t3.keptToken, true)
    assert.equal(readCloudConn(env).token, 'me_bbbbbbbbbbbbbbbbbbbbbbbb', '旧 token 不得回滚新 token')
    // device 守卫：非显式不覆盖已有 deviceId
    writeCloudConn({ ...base, mode: 'cloud', active: true, token: 'me_bbbbbbbbbbbbbbbbbbbbbbbb', deviceId: 'devA', explicitMode: true }, env)
    const d2 = writeCloudConn({ ...base, mode: 'cloud', active: true, token: 'me_bbbbbbbbbbbbbbbbbbbbbbbb', deviceId: 'devB' }, env)
    assert.equal(d2.keptDevice, true)
    assert.equal(readCloudConn(env).deviceId, 'devA')
    // 登出（空 token）→ 允许 local
    writeCloudConn({ ...base, mode: 'cloud', active: true }, env)
    const out = writeCloudConn({ url: base.url, token: '', mode: 'local', active: false }, env)
    assert.equal(out.ok, true)
    assert.equal(readCloudConn(env).mode, 'local')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('令牌守卫：空/非法时间戳不能当「刚轮换过」（2026-12-01 死锁回归）', () => {
  const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'me-conn-t-'))
  const seed = (home, obj) => fs.writeFileSync(path.join(home, 'memory-eternal-cloud-conn.json'), JSON.stringify(obj), 'utf8')
  const base = { mode: 'cloud', url: 'https://mem.example.com', owner: 'u', active: true, deviceId: 'devA' }
  const T_OLD = 'me_' + 'o'.repeat(24)
  const T_NEW = 'me_' + 'n'.repeat(24)
  const run = (prev, next, extra = {}) => {
    const home = mk()
    try {
      seed(home, prev)
      const env = { ...process.env, DSH_HOME: home }
      const r = writeCloudConn({ ...base, ...next, ...extra }, env)
      return { r, after: JSON.parse(fs.readFileSync(path.join(home, 'memory-eternal-cloud-conn.json'), 'utf8')) }
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  }

  // ① 空时间戳 + 换新 token：必须接受（旧实现会 keepToken，掉进死锁）
  const empty = run({ ...base, token: T_OLD, tokenUpdatedAt: '' }, { token: T_NEW })
  assert.equal(empty.r.keptToken, false, '空时间戳不是「新鲜」，不许拦新令牌')
  assert.equal(empty.after.token, T_NEW)
  assert.ok(empty.after.tokenUpdatedAt, '写入时必须补上时间戳（否则下次仍然没有依据）')

  // ② 2 小时前：保留新 token（这是守卫的正常保护，别一起改坏）
  const fresh = run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 2 * 3600e3).toISOString() }, { token: T_NEW })
  assert.equal(fresh.r.keptToken, true)
  assert.equal(fresh.after.token, T_OLD)
  assert.ok(fresh.r.keptTokenReason, '拦下时必须给出可读原因，不能静默')

  // ③ 30 小时前：接受
  const stale = run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 30 * 3600e3).toISOString() }, { token: T_NEW })
  assert.equal(stale.r.keptToken, false)
  assert.equal(stale.after.token, T_NEW)

  // ④ 非法时间戳：当作未知 → 接受
  const junk = run({ ...base, token: T_OLD, tokenUpdatedAt: 'not-a-date' }, { token: T_NEW })
  assert.equal(junk.r.keptToken, false)
  assert.equal(junk.after.token, T_NEW)

  // ⑤ 显式登录窄标记：24h 内也能换（用户刚拿到新令牌）
  const rotated = run({ ...base, token: T_OLD, tokenUpdatedAt: new Date(Date.now() - 3600e3).toISOString() }, { token: T_NEW }, { tokenRotated: true })
  assert.equal(rotated.r.keptToken, false, 'tokenRotated 是登录专用出口')
  assert.equal(rotated.after.token, T_NEW)

  // ⑥ 自锁回归：空时间戳下第一次写入必须成功并补上时间戳；
  //    之后的「24h 内换另一个 token」按设计仍应被拦（要放行只能靠登录标记 tokenRotated），
  //    关键是它不再是因为「时间戳永远为空」而永久拦。
  const home = mk()
  try {
    seed(home, { ...base, token: T_OLD, tokenUpdatedAt: '' })
    const env = { ...process.env, DSH_HOME: home }
    writeCloudConn({ ...base, token: T_NEW }, env)
    assert.equal(readCloudConn(env).token, T_NEW)
    assert.ok(readCloudConn(env).tokenUpdatedAt, '第一次写入后必须有时间戳')
    const T3 = 'me_' + 'x'.repeat(24)
    const guarded = writeCloudConn({ ...base, token: T3 }, env)
    assert.equal(guarded.keptToken, true, '24h 内非登录换令牌：拦（正常保护）')
    assert.equal(readCloudConn(env).token, T_NEW)
    const rotated2 = writeCloudConn({ ...base, token: T3, tokenRotated: true }, env)
    assert.equal(rotated2.keptToken, false, '登录标记必须能放行')
    assert.equal(readCloudConn(env).token, T3)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('客户端三条断链不许再断：extra 合并 / 标记转发 / 登录带 tokenRotated', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/client/index.tsx'), 'utf8')
  // ① commitCloudConn 必须合并 extra（否则显式登出/切换发不出标记）
  assert.match(src, /function commitCloudConn\(c, extra\)[\s\S]{0,900}\.\.\.\(extra \|\| \{\}\)/, 'commitCloudConn 必须把 extra 合并进 merged')
  // ② syncCloudConnToServer 必须把标记放进请求体（用 flags 对象拼装，别写死成固定字段）
  assert.match(src, /function syncCloudConnToServer\(conn\)[\s\S]{0,1200}explicitMode === true/, '显式标记必须转发到服务端')
  assert.match(src, /function syncCloudConnToServer\(conn\)[\s\S]{0,1200}tokenRotated === true/, '登录标记必须转发到服务端')
  assert.match(src, /function syncCloudConnToServer\(conn\)[\s\S]{0,1400}\.\.\.flags/, '标记要真的拼进 POST body')
  // ③ 登录成功路径必须带 tokenRotated
  assert.match(src, /function saveCloudCredentials[\s\S]{0,900}tokenRotated: true/, 'saveCloudCredentials 必须带 tokenRotated')
})
