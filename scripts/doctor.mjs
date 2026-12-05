#!/usr/bin/env node
// 一键自检：插件版本 / 实例 / 数据一致性 / 云端授权 / MCP 路径
// 用法：node scripts/doctor.mjs   （在有插件的机器上直接跑）
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const DSH = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
// 安装目录名跟着包名走：新包是 @mengbot/mem（node_modules/@mengbot/mem），
// 老安装仍可能是 memory-eternal。两个都找，找不到再报（issue #72：只认旧名会让自检「插件目录不存在」）。
const PLUGIN = [
  path.join(DSH, 'profiles', 'desktop', 'node_modules', '@mengbot', 'mem'),
  path.join(DSH, 'profiles', 'desktop', 'node_modules', 'memory-eternal'),
].find((p) => existsSync(path.join(p, 'package.json'))) || path.join(DSH, 'profiles', 'desktop', 'node_modules', '@mengbot', 'mem')
const pass = (s) => console.log('  \x1b[32m✓\x1b[0m ' + s)
const fail = (s) => console.log('  \x1b[31m✗\x1b[0m ' + s)
const info = (s) => console.log('    ' + s)

console.log('════ 1. 安装版本 ════')
let diskVer = ''
try { diskVer = JSON.parse(readFileSync(path.join(PLUGIN, 'package.json'), 'utf8')).version } catch {}
diskVer ? pass('磁盘版本 ' + diskVer) : fail('插件目录不存在: ' + PLUGIN)

console.log('════ 2. 运行实例 ════')
const ports = [7999, 7990, 7901]
let live = null
for (const p of ports) {
  try {
    const r = await fetch('http://127.0.0.1:' + p + '/memory-eternal/api/health', { signal: AbortSignal.timeout(3000) })
    if (!r.ok) continue
    const d = await r.json()
    live = { port: p, ...d }
    pass('端口 ' + p + '  运行版本 ' + d.version + '  卡片 ' + d.cards)
    if (diskVer && d.version !== diskVer) fail('  运行版本(' + d.version + ') ≠ 磁盘版本(' + diskVer + ') → 需要重启 DSH')
  } catch { /* 端口没开 */ }
}
if (!live) fail('没有任何实例在跑')

console.log('════ 3. 数据一致性 ════')
if (live) {
  const B = 'http://127.0.0.1:' + live.port + '/memory-eternal/api'
  try {
    const [c, v, s] = await Promise.all([
      fetch(B + '/cards?limit=1').then((r) => r.json()),
      fetch(B + '/vaults').then((r) => r.json()),
      fetch(B + '/stats').then((r) => r.json()),
    ])
    const cur = (v.vaults || []).find((x) => x.isCurrent)
    info('/cards.total=' + c.total + '  /vaults.current=' + (cur && cur.cards) + '  /stats.total=' + s.total)
    if (c.total === (cur && cur.cards) && c.total === s.total) pass('三处一致')
    else fail('三处不一致 —— 数据口径有问题')
  } catch (e) { fail('查询失败: ' + e.message) }
}

console.log('════ 4. 云端授权 ════')
try {
  // 兼容 BOM：PowerShell 的 Set-Content -Encoding UTF8 会写 BOM，
  // 直接 JSON.parse 会报 Unexpected token —— 实测踩到过一次。
  const cfg = JSON.parse(readFileSync(path.join(DSH, 'memory-eternal-cloud-conn.json'), 'utf8').replace(/^\uFEFF/, ''))
  info('mode=' + cfg.mode + ' active=' + cfg.active + ' owner=' + (cfg.owner || '-'))
  if (!cfg.token) fail('没有访问密钥')
  else if (!cfg.url) fail('没有实例地址')
  else {
    const r = await fetch(String(cfg.url).replace(/\/+$/, '') + '/api/cloud/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token },
      body: '{}',
      signal: AbortSignal.timeout(8000),
    })
    const d = await r.json().catch(() => ({}))
    if (r.ok && d.granted) {
      const realOwner = String((d.connect && d.connect.owner) || '')
      if (realOwner && realOwner !== String(cfg.owner || '')) {
        // 配置里的 owner 是旧的：换了账号但没同步。以服务端为准并提示。
        fail('账号不一致：配置写的是 ' + (cfg.owner || '(空)') + '，token 实际属于 ' + realOwner + ' → 客户端健康检查会自动纠正')
      }
      pass('授权有效  plan=' + d.connect.plan + '  到期=' + String(d.connect.expiresAt || '').slice(0, 10) + '  owner=' + (realOwner || '-'))
      info('云端库: ' + (d.connect.vaults || []).map((x) => x.name + '(' + x.cards + ')').join(', '))
    } else fail('授权失败 ' + r.status + ' ' + (d.code || '') + ' ' + (d.error || ''))
  }
} catch (e) {
  // 没有配置文件 = 还没启用云端（本地私有模式），不是故障。
  // 以前这里直接打红，用户每次跑 doctor 都以为“哪里坏了”。
  if (/ENOENT/.test(String(e && e.message || ''))) info('未启用云端（本地模式，无 cloud-conn 配置）')
  else fail('读配置失败: ' + e.message)
}

console.log('════ 5. 宿主空间 ════')
if (live) {
  try {
    const d = await fetch('http://127.0.0.1:' + live.port + '/memory-eternal/api/agents', { signal: AbortSignal.timeout(6000) }).then((r) => r.json())
    // v2：空间清单（主库 + 宿主），带 public/private 计数
    try {
      const sp = await fetch('http://127.0.0.1:' + live.port + '/memory-eternal/api/spaces', { signal: AbortSignal.timeout(6000) }).then((r) => r.json())
      const list = Array.isArray(sp.spaces) ? sp.spaces : []
      for (const s of list) {
        info(String(s.name).padEnd(18) + (s.system ? '[主库] ' : '       ') +
          '卡 ' + (s.cards || 0) + '  公 ' + (s.public || 0) + ' / 私 ' + (s.private || 0) +
          '  待审 ' + (s.pending || 0) + '  ' + ((s.db || '').split(/[\\/]/).pop() || '(无库)'))
      }
      pass('空间清单（v2）读取正常：' + list.length + ' 个')
    } catch (e) { fail('/spaces 读取失败: ' + e.message) }
    const rows = Array.isArray(d.agents) ? d.agents : []
    if (!rows.length) info('还没有登记宿主（dsh-memory agent add <名字>）')
    for (const a of rows) {
      info(String(a.name).padEnd(18) + (a.revokedAt ? '[已撤销] ' : '') +
        '卡 ' + (a.cards || 0) + '  待审 ' + (a.pending || 0) + '  ' + (a.sizeMB || 0) + 'MB  ' +
        '公共写=' + (a.grants && a.grants.publicWrite ? '是' : '否') +
        '  私有免审=' + (a.grants && a.grants.privateAutoApprove ? '是' : '否'))
    }
    // 有登记但空间库不存在 = 登记了没写过（正常）；建过库却没备份才是要提醒的事
    const missing = rows.filter((a) => !a.revokedAt && a.exists === false)
    if (missing.length) info('未写过任何卡的空间: ' + missing.map((a) => a.name).join(', '))
    // 免 token 模式是安全边界临时关闭 —— 自检必须显式说出来，不能让人忘了它还开着
    try {
      const an = await fetch('http://127.0.0.1:' + live.port + '/memory-eternal/api/anon', { signal: AbortSignal.timeout(4000) }).then((r) => r.json())
      if (an && an.enabled) {
        fail('免 token 对接已开启（临时）：本机无密钥也可写入 → 迁移完请在面板关掉')
        info('开启时间：' + (an.since || '未知'))
      } else pass('身份校验正常（无 key 写入会被拒）')
    } catch { /* 旧服务端没有 /anon */ }
    pass('空间清单读取正常（' + rows.length + ' 个）')
  } catch (e) { fail('查询失败: ' + e.message) }
} else {
  info('实例未运行，跳过')
}

console.log('════ 6. MCP 挂载路径 ════')
if (live) {
  try {
    const d = await fetch('http://127.0.0.1:' + live.port + '/memory-eternal/api/setup-status', { signal: AbortSignal.timeout(6000) }).then((r) => r.json())
    for (const a of (d.agents || []).slice(0, 5)) {
      info(String(a.label || a.name).padEnd(28) + (a.installed ? '[已装]' : '[未装]') + '  ' + (a.mcpPath || '-'))
    }
    const bad = (d.agents || []).filter((a) => a.mcpPath && /^\/(root|opt|var|etc)\b/.test(a.mcpPath))
    bad.length ? fail('出现服务器路径（说明被代理到云端了）: ' + bad.map((a) => a.mcpPath).join(',')) : pass('全是本机路径')
  } catch (e) { fail('查询失败: ' + e.message) }
}
console.log('')
