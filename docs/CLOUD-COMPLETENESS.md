# memory-eternal 云端交互完成度与后续开发

> 版本：2026-12-01（个人版 0.56.0 / 企业服务端 0.6.0 / 线上 0.5.60）  
> 对象：本机插件 ↔ 云端（`mem.mengbot.vip`）的读写、同步、库管理  
> 口径：只写实测与代码事实；未验证的不写成“已完成”  
> 更新时间：2026-12-01 18:50（P0 同步健康落地后重测）

---

## 1. 结论摘要

| 维度 | 结论 |
|---|---|
| 读 | **纯本地**；召回/列表/图谱/日志都读本机 SQLite，不走云端 |
| 写 | **双写**：先写本地，再异步 push 到云端；失败入队重试 |
| 云端 → 本地 | **已打通**：pull 事件 + snapshot 补齐 + digest 对账 |
| 当前状态 | `mode=cloud active=true`；本地 11477 卡（approved 11214 + 隔离区 263）/ 云端 11204；cursor 17106；设备维度 pending 0，但**未推送事件 42649 条**（见 §5.1） |
| 主要剩余风险 | 状态差异（本次实测 111 条）、孤儿事件推不出去、历史事件成本 |
| 下一步 | 0.56.x 稳定化（P0 已落地）→ 服务端搜索/回填接口 → SDK/企业 UI |

---

## 2. 当前运行状态（实测）

```
抓取时刻: 2026-12-01 18:40（P0 落地后重测；数字是快照，不是恒定值）
本地版本: 0.56.0
云端线上: 0.5.60（企业仓库 0.6.0，待部署）
模式:     cloud / active=true
设备:     4e216a55b4e8487a
本地卡:   11477（approved 11214 / 待审 249 / 驳回 2 / 回收站 12）
云端卡:   11204（待审 243）
cursor:   17106（device 维度持续推进）
pending:  0（本设备 outbox 已清）
未推送:   42649 条（device=f9f7066853cb4871 34261 + device=local 8388，见 §5.1）
重复卡:   无（cards = distinct = 11214）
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
| **状态差异对账（只读）** | ✅ | `GET /api/sync/status-diff`；分页读云端列表（23 请求 / 11 秒 / 1.1 万卡），**不导全库、不逐张探测** |
| **状态差异按内容合并** | ✅ | `POST /api/sync/status-merge`（默认 dryRun）；只向「已审核」收敛，不删卡 |
| **失败队列可视化** | ✅ | `GET /api/cloud/queue`（只读）+ 设置页「🩺 同步健康」卡片 + 一键补推 |
| **积压事件按设备拆分** | ✅ | `/api/sync/status` 增 `pendingAll` / `orphanPending` / `devices` / `stalled` |
| **对账常态化** | ✅ | `node scripts/sync-diff.mjs`（改走新接口，不再 ECONNRESET / 不再触发 rpm 429）+ `--apply [--yes]` |
| 服务端按 bot 过滤 | ❌ | 个人版/企业版均未实现（Chatbot 需客户端兜底） |
| 回填 `/api/cards/retag` | ❌ | 未实现（Chatbot 已准备客户端） |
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
| 0.56.0+P0 | 同步健康：状态对账（不导全库）/按内容合并/队列可视化/积压按设备拆分/进程设备对齐（见 §5.1） |

实测效果：

- 本地 8278 → 11213（历史补齐），无重复；
- cursor 0 → 17105；
- 旧 token 回滚被拒（`keptToken=true`），旧 device 被拒（`keptDevice=true`）；
- 云端 `pull since=0` 返回事件、`hasMore` 正常。

---

## 5. 已知问题与边界

### 5.1 孤儿事件：42649 条未推送事件，面板却显示 pending=0（P0 实测发现）

`recordSyncEvent` 落库用的设备是 `deviceId()`（默认 `'local'`），而同步循环推的是**浏览器设备 id**
（`conn.deviceId`，当前 `4e216a55b4e8487a`）的 outbox。两边不一致 → 宿主写下的事件永远进不了推送队列：

```
card_events by device:
  f9f7066853cb4871  total 50661  unsent 34261
  local             total  8556  unsent  8388
  （4e216a… 一条都没有）
```

- **症状**：`/api/sync/status?device=4e216a…` 返回 `pending: 0`，面板一片健康；实际库里躺着 4.2 万条
  `server_seq IS NULL` 的记录，永远不会被推出去。卡片本身因为走 `/api/import/chunk` 仍然到了云端，
  所以「卡数看着对」，掩盖了事件通道这条断链。
- **已做的**：
  1. `syncStatusOf` 增 `pendingAll` / `orphanPending` / `devices[]` / `stalled` —— 不再只报本设备；
  2. 同步循环在云端模式下把进程设备对齐成浏览器设备（`MEMORY_ETERNAL_DEVICE`），此后写入的事件
     才会落到本设备名下、被下一轮推走。
- **没做的（故意的）**：没有一次性重放这 4.2 万条历史事件。`mergeInto` 对 `status` 没有 HLC 判定，
  重放历史 `status=pending` 事件会把云端**已批准**的卡打回待审 —— 那是数据事故，不是同步。
  需要时只能按内容逐条判定（现有 `status-diff` 工具就是为这件事准备的）。

### 5.2 对账取数：导出会断、逐张探测会打满限速

- **全库导出不可用**：`/vaults/export`（带正文）在 1.1 万卡量级约 30MB，线上直连 `ECONNRESET`
  （2026-12-01 实测，`scripts/sync-diff.mjs` 的老实现稳定失败在 fetch 阶段）。
- **逐张探测也不可用**：云端是**每分钟 150 次**滑动窗口（`PLAN_QUOTA.personal.rpm = 150`，超限 429
  `quota_exceeded`）。实测逐张探测 90 张就把额度打满，直接 429「已达套餐上限：请求 150/150」。
- **现在**的做法：分页读云端**列表**接口（`/cards?status=all` + `status=deleted`，只有标题/摘要，
  不含正文），每页 500 条 → 1.1 万卡 = **23 个请求 / ~7MB**；单页约 2 秒，3 路并发翻页
  （24 请求 / 11 秒 ≈ 130 rpm，仍在 150 以内），实测整轮 **11 秒**。
  单次对账请求预算上限 60（超了明确报 `budget`，不静默少算）。
- 429 会被单独识别成 `cloud-busy` 并提示「等一分钟再试」，不会伪装成「云端缺卡」。

### 5.4 path 也不是身份：2136 张卡两边路径不同

云端 `import/chunk` 去重会给同内容卡改路径（`x.md` → `x-2.md`），实测 1.1 万卡里：

| 判定方式 | 张数 |
|---|---|
| path 精确命中 | 9306 |
| 路径不同、标题+摘要相同（同一份内容） | 2136 |
| 同名多副本，无法确定对应哪张 | 22 |
| 云端确实没有 | 20 |

所以先按 path 硬比会假报「本地独有 2178 / 云端独有 2149」。现在的身份判定顺序是：

1. **path 精确命中**；
2. **标题 + 摘要**唯一命中（摘要 = 正文前 200 字，两侧同一份代码截断，等价于内容指纹）；
3. 标题唯一命中；
4. 同名多副本 → 标 `manual`，只报不动；
5. 真的缺失 → `skip-missing`（只有 20 张，人工决定上传/忽略）。

合并时「批准云端」打的是**云端那份的路径**（可能是 `x-2.md`），不是本地路径 ——
打到本地路径云端会 500「卡片不存在」。

### 5.3 其它

1. **状态差异**：本次实测 **111 条** —— 云端待审/本地已批准 30 条、本地待审/云端已批准 33 条、
   云端缺卡 20 条、其它状态组合（驳回/回收站/同名多副本）28 条；另有云端独有 71 张。
   合并方向只向「已审核」收敛；云端缺卡与同名多副本都不自动处理（需要人工判断）；
2. **少量独有卡**：本地独有约 14 张、云端独有约 1 张（多为 pending/测试卡）；
3. **历史事件成本**：旧服务器事件表为空，历史卡只能靠 snapshot；首次补齐会拉全量；
4. **cursor/设备**：设备 ID 被旧页面改掉会归零，0.55.24 已加守卫；
5. **日志不同步**：各端日志独立；企业版如需集中审计，要单独设计；
6. **服务端过滤缺失**：`search?bot=` 仍被忽略，Chatbot 必须保留客户端兜底；
7. **回填缺失**：`/api/cards/retag` 404，旧卡来源标签无法自动补；
8. **冲突副本**：sync-conflict 进审核，但没有专门的合并视图（P2）。

---

## 6. 后续开发路线

### P0（稳定化，0.56.x）—— 已落地 2026-12-01

- [x] 观察 cursor 是否持续前进；异常时自动修复 deviceId；
      → `/api/sync/status` 报 `pendingAll` / `orphanPending` / `devices[]` / `stalled`；
        同步循环在云端模式把进程设备对齐成浏览器设备（见 §5.1，历史 4.2 万条孤儿事件**不重放**）；
- [x] `sync-diff` 常态化：每日/每次升级后跑一次；
      → `node scripts/sync-diff.mjs` 改走 `/api/sync/status-diff`，3.8s 跑完、不再 ECONNRESET；
        `--json` 给 CI，`--apply [--yes]` 出计划并执行合并；
- [x] 状态差异清单工具（只读列出 pending/approved 冲突，支持一键按内容合并）；
      → `GET /api/sync/status-diff`（只读，24 个请求读全 1.1 万卡状态）
        + `POST /api/sync/status-merge`（默认 dryRun）+ 设置页「🩺 同步健康」逐条/批量合并；
- [x] 同步失败可视化（设置页显示 lastError / 队列长度 / 重试按钮）；
      → `GET /api/cloud/queue`（只读，不动队列）+ 复用 `POST /api/cloud/flush-queue`。

### P1（接口补齐，0.57）

- [ ] `/api/search?bot=` 服务端过滤 + `serverFiltered:true`；
- [ ] `/api/write` 返回 `deduped:true` + `existing.path`；
- [ ] `/api/cards/retag`（dryRun/execute、幂等）；
- [ ] core 记忆注入与预算（≤6 条 / ≤2000 字）。

### P2（企业版/多端）

- [ ] 冲突副本合并 UI（保留/覆盖/并存）；
- [ ] 日志集中审计（可选上传，脱敏）；
- [ ] SDK（JS/Python）与协议冻结；
- [ ] 企业离线极简版 UI（见**企业仓** `F:\MengBotJob\memory-eternal-cloud\docs\UI-DUAL-TRACK.md`；
      该文件不在本仓 `docs/` 下，之前写成同目录链接是断链）。

---

## 7. 诊断与回滚手册

```powershell
# 对账（只读；3~5 秒）
node scripts/sync-diff.mjs
node scripts/sync-diff.mjs --json --limit 50

# 合并：先看计划（dryRun），确认后加 --yes 真写（只向「已审核」收敛）
node scripts/sync-diff.mjs --apply
node scripts/sync-diff.mjs --apply --yes

# 同步状态（pendingAll / orphanPending / devices 才看得出来「推不出去」）
Invoke-RestMethod "http://127.0.0.1:7999/memory-eternal/api/sync/status?device=<id>"

# 失败推送队列（只读，不动队列）
Invoke-RestMethod "http://127.0.0.1:7999/memory-eternal/api/cloud/queue"

# 真补推（有副作用）
Invoke-RestMethod "http://127.0.0.1:7999/memory-eternal/api/cloud/flush-queue" -Method Post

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
- 企业版复用同一套同步内核，但 UI 走企业仓 `docs/UI-DUAL-TRACK.md` 的极简/旗舰双路线
  （`F:\MengBotJob\memory-eternal-cloud\docs\UI-DUAL-TRACK.md`）；
- 企业版 0.6.0 已接收个人版剥离的 accounts/admin/merchant/license 模块，线上仍为 0.5.60，部署前需回归。
