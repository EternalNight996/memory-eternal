# memory-eternal v0.61.22（正式版）

> 发布日期：2026-12-14 · 类型：正式版（含 0.61.17–0.61.22 六个补丁合并发布）
> npm：`@mengbot/mem@0.61.22`（`latest`） · GitHub / Gitee：`v0.61.22`

## 一句话

**空间切换终于「看得见、切得动、内容跟着变」**：顶栏下拉不再静默失败，切到「公共 / 某宿主」后顶部统计、类型芯片、卡片列表、图谱**一起**切过去。

## 为什么之前「切了空间没反应」

这一版把四个独立故障逐个拆掉（缺一个都表现为「点了没反应」）：

| # | 故障 | 真因 | 修法 |
|---|---|---|---|
| ① | 切空间 → 服务端 403 | 面板把「空间」当「库」去调 `POST /vaults/switch {path: <空间目录>}`，被路径守卫拦下 `PATH_NOT_ALLOWED` | 空间走 `POST /spaces/activate`，成功后 `applyViewSpace(空间名)` |
| ② | 服务端连请求都收不到 | 顶栏下拉在 `MemoryLibraryInner`，却调用 `ConfigPanel` 作用域的 `switchToLibrary`（反向也有一处）→ 两个方向都是 `ReferenceError`，被事件处理器吞掉 | 新增模块级 `cloudSwitchSpace()`、`applyViewSpaceGlobal()`，跨作用域一律走它们 |
| ③ | 再选同一个空间直接没反应 | 早退只比 `currentVaultKey`，而 `cloudVault` 会被上一次失败尝试改掉 | 早退额外比**视图空间**：空间要求 `viewSpace` 也等于它 |
| ④ | 切到「库」后数据仍被旧空间限制 | 切库时没清空间视图，请求还带着旧 `?space=` | 切库前 `applyViewSpace('')` |

另外：**切库/切空间请求不再静默失败** —— 新增 `cloudPostWithFallback()`，基址/令牌/前缀（`/memory-eternal/api` 与 `/api`）依次回退，失败信息带 HTTP 状态码与失败前缀。

## 内容真正跟着空间走

`/cards`、`/search` 早就按 `?space=` / `me_view_space` 作用域，但**统计类路由一直只读主库**：

| 路由 | 修前 | 修后 |
|---|---|---|
| `/overview` | 只取 `readTargets[0]` | 联邦视图（公共/全部）逐空间求和（总数、按类型、隔离区、最近更新） |
| `/stats` | 同上 | 逐空间求和 + 趋势按日期合并，回 `spaces[{space,total}]` |
| `/graph` | 只有 `all=1` 才跨库 | 按空间合并节点/边（`space::id` 前缀避免碰撞） |
| `/type-cloud` | **不在 `isViewScopedRoute` 里**，永远读主库 | 纳入作用域并按空间求和（同名标签合并计数） |

客户端 `GraphView` 接上 `version={dataVer}`：切空间时清层缓存、回根层重取，平铺图同样跟随。

实测（本机 7999，v0.61.22）：

| 空间 | overview | stats | 图谱节点 |
|---|---|---|---|
| `memory-eternal`（主库） | 10768 | 10768 | 10768 |
| `chatbot` | 52 | 52 | 52 |
| `dsh` | 50 | 50 | 50 |
| `public`（公共联邦） | 10870 | 10870 | 10870 |

## 界面

- 顶栏空间下拉**两种模式都显示**（云端选中 = 切库 + 本地同步切），条目带状态：`使用中 / 已注销 · 保留 N 天 / 空`
- 下拉宽度 180 → **280**（`空间名 · 已注销 · 保留 N 天 · 空` 不再被截断）
- 「公共（全部）」旁标注只读；在联邦视图里写/审批会被服务端以 `SPACE_READ_ONLY` 拒绝（不是 bug）

## 门禁与测试

- `node scripts/verify.mjs`：**204 个测试文件 0 失败**（含运行时冒烟：7 接口 200 / 版本字段齐 / 卡片数三处一致 / 宿主空间能力与 401 可执行错误）
- 新增守卫：`tests/panel-space-switch.test.mjs`（切空间走 activate、切库清视图）、`tests/space-view-aggregate.test.mjs`（默认=主库 / 宿主空间 / 公共联邦 三组断言）
- `audit-release`：error 0 / warn 0

## 升级说明

```bash
npm i -g @mengbot/mem@0.61.22      # 或按你的安装方式
dsh-memory stop --port 7999
dsh-memory restart --port 7999 --vault ~/.dsh/memory-vault
node scripts/doctor.mjs            # 磁盘=运行=0.61.22，卡片数三处一致
```

- **桌面端需重启 DSH**：面板的 `/memory-eternal/api` 是宿主进程内跑的，宿主不重启就还是旧代码。
- 云端配套：**0.7.23+**（`/cloud/connect` 返回库内空间，面板下拉才看得见空间条目）；控制台登录「记住 30 天」从 **0.7.25** 起。
- 数据：无库结构变更，旧库直接可用；`?space=` 与 `me_view_space` cookie 语义不变，宿主接口兼容。

## 已知边界

- 联邦视图（公共/全部）只读：写、审批、删除都会 403 `SPACE_READ_ONLY`，先切到具体空间。
- 宿主（带 `mek_` 密钥）忽略空间 cookie：身份优先，避免用 cookie 越权到别的空间。
- `/junk/scan`、`/optimize`、`/refine` 这类维护操作仍只作用于当前主库，不做跨空间聚合（避免在大库上做重扫描）。
