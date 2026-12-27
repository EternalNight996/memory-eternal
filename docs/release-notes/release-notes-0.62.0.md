# memory-eternal v0.62.0（正式版）

> 发布日期：2026-12-27 · 类型：**正式版（minor）** · 说明：把 0.61.27 / 0.61.28 两个补丁收口为稳定版，并作为 **npm `latest` 上首个兼容 DSH 0.4.0-rc.1 的版本**发布。
> npm：`@mengbot/mem@0.62.0`（`latest`） · GitHub / Gitee：`v0.62.0`

## 本版包含的修复（0.61.27 → 0.62.0）

### 1. 兼容 DSH 0.4.0-rc.1（0.61.28）

DSH 升级到 0.4.0-rc.1 后插件被组合阶段拒载：

```
incompatible-version  @mengbot/mem  runtimeVersion=0.4.0-rc.1
requirements: { "engines.dsh": ">=0.1.5-alpha.2 <0.4.0-0" }
```

- `engines.dsh` → **`>=0.1.5-alpha.2 <0.5.0-0`**（旧上界 `<0.4.0-0` 排除所有 0.4.0 预发布）
- `peerDependencies` 的 `@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-tools` 同步放宽到 `<0.5.0-0`
- 市场元数据 `dsh.compatibility.dsh` 同步，`dshReleases["0.4.0-rc.1"] = "compatible"`
- 逐条核对 0.3.0-rc.1 → 0.4.0-rc.1 升级指南：`systemPrompt.section`、`settings.describe/update/replace/mutate/configure`、`tools.register` + `defineTool`、`skills` 注册表（`snapshot/list/get`）、`webServer.register/port`、`agent/inbox/claimed` / `agent/turn-stopping` / `skills/change` / `loader/volatile-update` 事件（均为两参监听）、`@deepseek-ai/dsh-llm` 根入口的 `BlockAssembler`/`createUserMessage`、客户端 `settings.section` 与 `sidebar.footer.action` 插槽 —— **全部保留，插件代码无需修改**
- 实测（DSH 0.4.0-rc.1，本机热加载）：`plugin_manager set_bundle @mengbot/mem enabled=true` → `applied`；`memory_recall` / `memory_note` 实时注册可用；两个客户端插槽 occupants 均为 active

### 2. 空间备份 zip 还原被 2MB 请求体上限误拦（0.61.27，issue #79）

- `/spaces/import` 的 handler 按 256MB 读，但 `BODY_LIMITS` 漏登记 → 预检套默认 2MB；zip 经 base64 膨胀 ~1.33×，真实空间备份（>1.5MB zip）必然 413
- 现在 `/spaces/import` 与同类漏登记的 `/vaults/upload/begin` 登记为 `LARGE_BODY_BYTES`（256MB），旧前缀 `/memory-eternal/api` 同样命中；其余路由仍默认 2MB
- 新增 `tests/spaces-import-body-limit.test.mjs`：用 >2MB 的真实导出 zip 走完整 HTTP 路径还原成功

## 同时包含的 0.61.23–0.61.26（若从更早版本升级）

| 版本 | 内容 |
|---|---|
| 0.61.23 | 核心记忆分宿主：**私有**（本宿主空间）/ **共用**（显式 public + 已批准，注入带 `[共用·<空间>]`） |
| 0.61.24 | 面板切空间：所有 GET 数据请求显式带 `?space=`，不再依赖 iframe 里失效的 cookie |
| 0.61.25 | 公共（全部）视图隔离：`/overview /stats /graph /type-cloud` 只统计显式 public 且已批准的卡；`knowledge`/`core` 缺省 private，`project` 永远 private |
| 0.61.26 | 合入 PR #76：`append_to` 裸 slug 归一（歧义放弃、失败降级新建不丢内容）+ 补独立进程 issue #64 |

## 验证

- `node scripts/verify.mjs`：**210 个测试文件 0 失败**（含构建、冒烟）
- 新增守卫：`tests/dsh-compat-engines.test.mjs`（版本区间 / marketplace 元数据 / peer 范围）
- 版本同步：`package.json`、`package-lock.json`、各 plugin manifest、`server.json`（version + serverVersion）

## 升级

```bash
npm i -g @mengbot/mem@0.62.0
dsh-memory stop --port 7999
dsh-memory restart --port 7999 --vault ~/.dsh/memory-vault
node scripts/doctor.mjs
```

DSH 桌面端升级插件后：在插件管理器刷新/重启 DSH；0.4.0-rc.1 下无需 version exemption。
