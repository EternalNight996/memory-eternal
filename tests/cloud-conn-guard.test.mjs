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
