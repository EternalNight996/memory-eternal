# memory-eternal 云端交互完成度与后续开发

> 版本：2026-12-01（个人版 0.56.0 / 企业服务端 0.6.0 / 线上 0.5.60）  
> 对象：本机插件 ↔ 云端（`mem.mengbot.vip`）的读写、同步、库管理  
> 口径：只写实测与代码事实；未验证的不写成“已完成”

---

## 1. 结论摘要

| 维度 | 结论 |
|---|---|
| 读 | **纯本地**；召回/列表/图谱/日志都读本机 SQLite，不走云端 |
| 写 | **双写**：先写本地，再异步 push 到云端；失败入队重试 |
| 云端 → 本地 | **已打通**：pull 事件 + snapshot 补齐 + digest 对账 |
| 当前状态 | `mode=cloud active=true`；本地 11213 卡 / 云端 11203；cursor 17105；pending 0 |
| 主要剩余风险 | 状态差异（pending/approved）、少量本地/云端独有卡、历史事件成本 |
| 下一步 | 0.56.x 稳定化 → 服务端搜索/回填接口 → SDK/企业 UI |

---

## 2. 当前运行状态（实测）

```
本地版本: 0.56.0
云端线上: 0.5.60（企业仓库 0.6.0，待部署）
模式:     cloud / active=true
设备:     4e216a55b4e8487a
本地卡:   11213（pending 249）
云端卡:   11203（pending 243）
cursor:   17105（device 维度持续推进）
pending:  0（本地 outbox 已清）
重复卡:   无（cards = distinct = 11213）
```

---

## 3. 能力矩阵

| 能力 | 状态 | 说明 |
|---|---|---|
| 本地读写 / 召回 / MCP | ✅ | 不依赖网络 |
| 云端登录（MengBot / 密钥） | ✅ | token 轮换有守卫，旧页面不能覆盖新 token |
| 写卡自动 push | ✅ | `pushCardToCloud` → `/api/import/chunk`，按 hash 去重 |
| 失败入队 / 重试 | ✅ | `.dsh/memory-eternal-cloud-queue.jsonl` |
| 事件 push（outbox） | ✅ | `/api/sync/push`，服务端分配 `server_seq` |
| 事件 pull（增量） | ✅ | `/api/sync/pull?since=cursor`，cursor 前进 |
| 新设备快照种子 | ✅ | `/api/sync/snapshot` 分页 |
| digest / hello 对账 | ✅ | 内容身份比较；不一致触发快照 |
| 对齐任务（align task） | ✅ | 服务端创建任务，客户端完成 |
| 多设备库切换 | ✅ | 设备维度 active 库 |
| 上传本地库 → 云端 | ✅ | 批次 + hash 去重 + 续传 |
| 云端库 → 本地下载/合并 | ✅ | 导出/导入；按内容去重 |
| 待审卡同步 | ✅ | `includePending=1`，进云端隔离区 |
| 日志同步 | ⚠️ | 默认不随卡同步；日志属于各端本地库 |
| 服务端按 bot 过滤 | ❌ | 个人版/企业版均未实现（Chatbot 需客户端兜底） |
| 回填 `/api/cards/retag` | ❌ | 未实现（Chatbot 已准备客户端） |
| 状态差异自动合并 | ❌ | pending/approved 冲突需人工或工具 |
| 冲突副本 UI 合并 | ⚠️ | sync-conflict 进审核，但无专门合并视图 |

---

## 4. 已完成的关键修复（时间线）

| 版本 | 修复 |
|---|---|
| 0.55.17 | 连接配置始终写本机（不再被云端前缀吞掉） |
| 0.55.19 | 日志加类型/详情；设置页日志卡片弹窗 |
| 0.55.20 | 云端发布 `server_seq`；对齐块移出 pull 循环；cursor 正常推进 |
| 0.55.21 | 健康检查失败不再自动降级 local；写回守卫 |
| 0.55.22 | snapshot 按 content_hash 去重；digest 改内容身份 |
| 0.55.23 | 未知 uid 的 update 不再重复建卡 / 不完整 patch 不再造 junk |
| 0.55.24 | 24h 内新 token 不被旧页面覆盖；deviceId 不被旧页面冲掉 |
| 0.56.0 | 个人版/企业版仓库分离；npm 包不再含企业模块 |

实测效果：

- 本地 8278 → 11213（历史补齐），无重复；
- cursor 0 → 17105；
- 旧 token 回滚被拒（`keptToken=true`），旧 device 被拒（`keptDevice=true`）；
- 云端 `pull since=0` 返回事件、`hasMore` 正常。

---

## 5. 已知问题与边界

1. **状态差异**：本地 pending / 云端 approved（或反向）仍存在，最近一次对账约 70+ 条；不影响内容，但审核视图会不一致；
2. **少量独有卡**：本地独有约 14 张、云端独有约 1 张（多为 pending/测试卡）；
3. **历史事件成本**：旧服务器事件表为空，历史卡只能靠 snapshot；首次补齐会拉全量；
4. **cursor/设备**：设备 ID 被旧页面改掉会归零，0.55.24 已加守卫；
5. **日志不同步**：各端日志独立；企业版如需集中审计，要单独设计；
6. **服务端过滤缺失**：`search?bot=` 仍被忽略，Chatbot 必须保留客户端兜底；
7. **回填缺失**：`/api/cards/retag` 404，旧卡来源标签无法自动补；
8. **无自动状态合并**：pending/approved 冲突需工具或人工。

---

## 6. 后续开发路线

### P0（稳定化，0.56.x）

- [ ] 观察 cursor 是否持续前进；异常时自动修复 deviceId；
- [ ] `sync-diff` 常态化：每日/每次升级后跑一次；
- [ ] 状态差异清单工具（只读列出 pending/approved 冲突，支持一键按内容合并）；
- [ ] 同步失败可视化（设置页显示 lastError / 队列长度 / 重试按钮）。

### P1（接口补齐，0.57）

- [ ] `/api/search?bot=` 服务端过滤 + `serverFiltered:true`；
- [ ] `/api/write` 返回 `deduped:true` + `existing.path`；
- [ ] `/api/cards/retag`（dryRun/execute、幂等）；
- [ ] core 记忆注入与预算（≤6 条 / ≤2000 字）。

### P2（企业版/多端）

- [ ] 冲突副本合并 UI（保留/覆盖/并存）；
- [ ] 日志集中审计（可选上传，脱敏）；
- [ ] SDK（JS/Python）与协议冻结；
- [ ] 企业离线极简版 UI（见 `UI-DUAL-TRACK.md`）。

---

## 7. 诊断与回滚手册

```powershell
# 对账
node scripts/sync-diff.mjs

# 同步状态
Invoke-RestMethod "http://127.0.0.1:7999/memory-eternal/api/sync/status?device=<id>"

# 云端 pull 验证
Invoke-RestMethod "https://mem.mengbot.vip/api/sync/pull?since=0&limit=2" -Headers @{ Authorization = "Bearer <token>" }
```

回滚：

1. 暂停同步：`/cloud/conn` 写 `mode=local active=false explicitMode=true`；
2. 备份 DB：`VACUUM INTO` 到 `.bak-时间`；
3. 清理重复：`reconcileContentDuplicates`（保留一份、删除多余）；
4. 恢复旧版本包后重启常驻实例。

---

## 8. 与 Chatbot / 企业版的关系

- 个人版先对齐 Chatbot 协议（search bot / write dedup / retag），Chatbot 才能移除客户端兜底；
- 企业版复用同一套同步内核，但 UI 走 `UI-DUAL-TRACK.md` 的极简/旗舰双路线；
- 企业版 0.6.0 已接收个人版剥离的 accounts/admin/merchant/license 模块，线上仍为 0.5.60，部署前需回归。
