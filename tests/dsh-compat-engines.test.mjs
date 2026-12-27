// DSH 兼容声明守卫（dsh-doc《dsh-version》）：
//   · `engines.dsh` 一旦存在就只由它裁决；预发布版本参与匹配。
//   · 旧上界 `<0.4.0-0` 把所有 0.4.0 预发布排除 → DSH 0.4.0-rc.1 直接拒载（incompatible-version）。
// 这组断言锁住：当前运行版本（0.4.0-rc.1）、0.3.x 历史线都被接受，下一代 0.5.0 不被误接受。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

/** 迷你 semver（只支持本仓库声明的 `>=A <B` 形式）。 */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim())
  if (!m) throw new Error('bad version: ' + v)
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}
function cmpIdent(a, b) {
  const an = /^\d+$/.test(a), bn = /^\d+$/.test(b)
  if (an && bn) return Number(a) - Number(b)
  if (an) return -1
  if (bn) return 1
  return a < b ? -1 : a > b ? 1 : 0
}
function cmp(a, b) {
  const A = parse(a), B = parse(b)
  for (let i = 0; i < 3; i++) if (A.nums[i] !== B.nums[i]) return A.nums[i] - B.nums[i]
  if (!A.pre.length && !B.pre.length) return 0
  if (!A.pre.length) return 1
  if (!B.pre.length) return -1
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    if (A.pre[i] === undefined) return -1
    if (B.pre[i] === undefined) return 1
    const c = cmpIdent(A.pre[i], B.pre[i])
    if (c) return c
  }
  return 0
}
function satisfies(version, range) {
  return String(range).split(/\s+/).filter(Boolean).every((tok) => {
    const m = /^(>=|<=|>|<|=|\^)?(.+)$/.exec(tok)
    const op = m[1] || '='
    const want = m[2]
    if (op === '^') {
      // ^0.x.y：同 major/minor 的 >= want（预发布下界照常）
      if (cmp(version, want) < 0) return false
      const w = parse(want)
      return w.nums[0] === 0 ? cmp(version, `0.${w.nums[1] + 1}.0-0`) < 0 : cmp(version, `${w.nums[0] + 1}.0.0-0`) < 0
    }
    const c = cmp(version, want)
    if (op === '>=') return c >= 0
    if (op === '<=') return c <= 0
    if (op === '>') return c > 0
    if (op === '<') return c < 0
    return c === 0
  })
}

test('engines.dsh 接受 DSH 0.4.0-rc.1（当前运行版本）与 0.3.x，拒绝 0.5.0 / 过旧版本', () => {
  const range = String((pkg.engines && pkg.engines.dsh) || '')
  assert.ok(range, '必须声明 engines.dsh')
  assert.equal(satisfies('0.4.0-rc.1', range), true, '必须接受 DSH 0.4.0-rc.1（否则 incompatible-version 拒载）')
  assert.equal(satisfies('0.4.0', range), true, '0.4.0 正式版应在范围内')
  assert.equal(satisfies('0.4.0-alpha.3', range), true)
  assert.equal(satisfies('0.3.0-rc.1', range), true, '历史 0.3 线仍要能用')
  assert.equal(satisfies('0.3.0', range), true)
  assert.equal(satisfies('0.5.0', range), false, '下一代大版本不应被静默接受（需重新核对）')
  assert.equal(satisfies('0.5.0-rc.1', range), false)
  assert.equal(satisfies('0.1.0', range), false, '低于下界的版本不接受')
})

test('市场元数据 dsh.compatibility 与 engines.dsh 保持一致', () => {
  const c = (pkg.dsh && pkg.dsh.compatibility) || {}
  assert.equal(satisfies('0.4.0-rc.1', String(c.dsh || '')), true, 'dsh.compatibility.dsh 必须接受 0.4.0-rc.1：' + c.dsh)
  assert.equal(c.dshReleases && c.dshReleases['0.4.0-rc.1'], 'compatible', 'dshReleases 要列出 0.4.0-rc.1')
})

test('peerDependencies 的 DSH 包范围同样覆盖 0.4.0-rc.1', () => {
  const peers = pkg.peerDependencies || {}
  for (const name of ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-tools']) {
    const r = String(peers[name] || '')
    assert.ok(r, '缺 peer ' + name)
    assert.equal(satisfies('0.4.0-rc.1', r), true, name + ' 的 peer 范围必须接受 0.4.0-rc.1：' + r)
    assert.equal(satisfies('0.3.0-rc.1', r), true, name + ' 的 peer 范围仍要接受 0.3.x：' + r)
  }
})
