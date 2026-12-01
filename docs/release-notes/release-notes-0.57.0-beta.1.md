# v0.57.0-beta.1 — 测试版（Beta）

> ⚠️ 这是**未经正式发布审批的测试版**，仅用于验证，**不要用于生产环境**。
> 正式版需业主明文批准后走 `npm run release:approved`（npm + GitHub + Gitee 三端同步）。

- 通道：Beta — 公开测试版：功能基本完成，仍可能存在缺陷
- 版本：0.57.0-beta.1
- 安装：npm / Gitee 上没有这个版本；请从本 Release 的 Source code 解压后本地安装验证

## 本次内容：P0 同步健康

### 1. 状态差异只读对账

```powershell
node scripts/sync-diff.mjs              # 摘要
node scripts/sync-diff.mjs --json       # 给脚本/CI
Invoke-RestMethod "http://127.0.0.1:7999/memory-eternal/api/sync/status-diff?limit=20"
```

- **不导全库**：1.1 万卡带正文导出约 30MB，线上会 `ECONNRESET`（实测）
- **不逐张探测**：云端 rpm=150，逐张探测 90 张就打满额度 → 429
- 改为分页读云端列表接口：23 个请求 / 约 11 秒读全 1.1 万卡状态
- 身份按 `path → 标题+摘要 → 标题` 判定（云端 import 去重会给同内容卡改名，实测 2136 张两侧路径不同）

### 2. 按内容合并状态差异

```powershell
node scripts/sync-diff.mjs --apply          # dryRun：只打印计划
node scripts/sync-diff.mjs --apply --yes    # 真写：只向「已审核」收敛
```

- 只做 `pending → approved`；**不会**把审过的卡退回待审，不删卡，不自动上传云端缺卡
- 接口 `POST /api/sync/status-merge` 默认 `dryRun`，必须显式 `dryRun:false` 才写

### 3. 失败队列可视化

- 设置 → 云端 →「🩺 同步健康」：队列条数 / 最近一次失败原因 / 立即补推 / 对账 / 逐条与批量合并
- 新增只读接口 `GET /api/cloud/queue`（看一眼不会触发补推）

### 4. 积压事件不再被 `pending=0` 掩盖

`/api/sync/status` 增 `pendingAll` / `orphanPending` / `devices[]` / `stalled`。
实测发现宿主写下的事件记在 `deviceId()='local'` 名下、而同步循环推的是浏览器设备 id，
导致 4.2 万条事件永远推不出去、面板却显示健康。本次对齐设备归属（**不重放历史事件**，
重放会把云端已批准的卡打回待审）。

## 门禁

- `node scripts/verify.mjs`：语法 9 入口 / 私有边界 / 产物完整性 / 构建 / 作用域 / 跨作用域 /
  测试 **pass=169 fail=0** / 运行时冒烟 **7 接口**（含 `/cloud/queue` 与 `/sync/status` 字段断言）
- 新增 `tests/sync-health.test.mjs` 8 例（假云端，无需网络与令牌）

## 已知边界

- 云端缺卡（本机有、云端没有）只报不传；同名多副本标 `manual` 不自动处理
- 对账结果依赖「本机设备 → 云端活跃库」的指向；换账号/换设备后数字不可比
