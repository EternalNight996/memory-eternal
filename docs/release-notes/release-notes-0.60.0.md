## v0.60.0 — 正式版

> 业主明文批准发布（2026-12-06）。npm / GitHub / Gitee 三端同一版本号。

### 主题：记忆空间 v2（联邦公共库）

每个宿主一个库 —— 主库 `memory-eternal.db`，其它宿主库放 `memory-spaces/<名>/<名>.db`；
库内按 `visibility` 分公共 / 私有：

- `project` 类型**永远 private**，其余默认 public（可显式覆盖）；
- 公共卡必须**人工批准**后才对其他宿主可见；
- 「公共（全部）」= 跨空间**只读**联邦视图。

### 新增接口

- `/api/spaces` —— 空间列表与状态
- `/api/spaces/consensus` —— 自动生成 `SPACES.md` 共识文件
- `/api/spaces/export|import` —— 整空间 zip（默认只含一致性快照 + manifest，`?history=1` 才带历史备份）
- `/promote` —— 改为「本空间改可见性 + 重回待审」，不再跨库搬运

### 沉淀与召回

- DSH 自动沉淀改写 `dsh.db`（项目库仍优先）
- DSH 召回改为**联邦**：自己 + 公共
- 核心记忆改为「提交待审卡」由业主批准（chatbot 不再自批）

### 类型与审核

- `knowledge` 面板显示名统一为「**记忆**」
- 新增 `idea`（创意，`11-Ideas`，默认公共）
- `core` / `skill` 默认进待审，按 `auditMode` / `auditExemptKinds` 豁免

### 修复与硬化（含 0.60.0-beta.1 ~ beta.5）

- 修复 `/lookup`、`/delete` 未跟随空间；`/upsert` 丢署名；旧库文件名校验
- 索引写入失败会留痕（`/health.index`）并在下次检索自愈
- 整空间 zip 导出默认不再打包 `backups/` 历史（实测主库 200MB 时带历史会让 zip 体积翻数倍），需要时用 `?history=1`
- 临时免 token 对接开关（默认关闭）

### 验收

- `node scripts/verify.mjs` 全绿（含运行时冒烟）
- `node scripts/audit-release.mjs`：error 0 / warn 0
- 本机实跑：v0.60.0 实例健康，`/health` 回报 `capabilities: ["agents","spaces"]`、索引 0 错误

### 升级

- npm：`npm i @mengbot/mem@0.60.0`
- 桌面版 profile（git 依赖）：更新后重启 DSH
- **面板侧新逻辑需重启 DSH 桌面端**（路由跑在宿主进程内）
- 库结构有迁移（空间目录 + visibility 字段），升级前请先备份：`dsh-memory doctor --vault <库>` 或面板「立即备份」
