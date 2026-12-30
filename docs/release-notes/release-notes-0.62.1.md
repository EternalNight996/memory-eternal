# memory-eternal v0.62.1（正式版）

> 发布日期：2026-12-30 · 类型：正式版（补丁） · 关闭 issue #81：声明 `dsh.dataDirs`（协议 v3）

## 背景

[issue #81](https://github.com/EternalNight996/memory-eternal/issues/81)（`dsh-config-manager` 作者提出）：memory-eternal 的持久化数据在 DSH 插件包之外，第三方备份/迁移工具没有统一声明只能硬编码路径。现在插件在 `package.json` 的 `dsh` 字段里按 **`dsh.dataDirs` 协议 v3** 声明了自己的数据区域——纯静态元数据，**无新增运行时依赖、不改存储逻辑、不授予任何写权限**。

## 声明内容（7 个区域，全部 `root: "dshHome"`）

| id | 路径（相对 `$DSH_HOME`） | 说明 | 特殊声明 |
|---|---|---|---|
| `memory-eternal-vault` | `memory-vault` | 记忆核心主库（SQLite WAL 库、备份、新闻缓存等） | `env: ["MEMORY_VAULT_DIR"]`、`allowOutsideHome: true`、`consistency: "sqlite-wal"`、`exclude: ["*.lock","*.tmp","*.log"]` |
| `memory-eternal-spaces` | `memory-spaces` | 宿主私有记忆空间（每宿主一个 SQLite WAL 库 + `SPACES.md`） | `env: ["MEMORY_SPACES_DIR"]`、`allowOutsideHome: true`、`consistency: "sqlite-wal"`、同样的 exclude |
| `memory-eternal-working` | `memory-eternal.working` | 会话工作区草稿（每会话临时笔记归档） | `role: "config"`、同样的 exclude |
| `memory-eternal-config` | `memory-eternal-config.json` | 记忆核心主配置 | `role: "config"` |
| `memory-eternal-config-overrides` | `memory-eternal-config-overrides.json` | 独立页写入的配置覆盖 | `role: "config"` |
| `memory-eternal-active-vault` | `memory-eternal-active-vault.json` | 当前激活库偏好 | `role: "config"` |
| `memory-eternal-mcp-mount` | `memory-eternal-mcp-mount.json` | MCP 挂载登记 | `role: "config"` |

每个区域都带中英文 `label`（如 `记忆核心知识库` / `Memory Eternal vault`）。

### 刻意**不**声明的（凭据 / 瞬态）

- `memory-eternal-cloud-conn.json`（云端连接含 access token）
- `memory-eternal-config.embedding.v2.json`（embedding 配置含 `apiKey`）
- `memory-eternal-peer.json`（含 `secret` / `pairCode`）
- `memory-eternal-config.host.json`（宿主心跳含运行时 token）
- `memory-eternal-watchdog.json`、`memory-eternal-cloud-queue.jsonl`、`memory-eternal-capture.jsonl`（pid/队列/日志）
- `memory-eternal-anonymous.json`、`memory-eternal-junk-auto.json`、`memory-eternal-config.star.json`（过渡开关/扫描状态/UI 提醒状态）

## 离线校验

```bash
npx --yes dsh-data-dirs@latest validate package.json --json
# => ok: true, protocolVersion: 3, areas: 7, errors: [], warnings: []
```

> `--strict` 会对三个 `role: "config"` 目录给出通用的 `declaration.missing-sensitive-exclude` 提示（建议排除 `*token*`/`*secret*` 等）。**没有套用**：知识库里本来就有标题含 token/secret 的合法知识卡，按文件名排除会漏备；凭据文件已通过"不声明"隔离。需要更严格时可自行加 `include` 白名单。

## 测试

- 新增 `tests/dsh-data-dirs.test.mjs`（4 项）：
  - 协议版本 3、每个区域有合法 `id`/`root: dshHome`/中英文 `label`、`allowOutsideHome` 必带 `id`
  - 声明的路径与代码里的真实路径函数一致（`defaultVaultRoot` / `spacesRoot` / `workingDir` / `vaultPrefPath`）
  - 主库与宿主空间均声明 `sqlite-wal`、`allowOutsideHome`、env 与排除项
  - 凭据/瞬态文件绝不进声明
- `node scripts/verify.mjs`：**全绿**（含构建、发版自审、运行时冒烟、全部测试文件）

## 已知边界

- `vaultProfiles` 里的自定义项目库、以及 `vaultDir` 配置指定的其他路径（如 `memory-vault-mem-purge`）属于**用户自定义位置**，协议 v3 的静态声明无法枚举它们；主库区域已带 `env: ["MEMORY_VAULT_DIR"]` 以覆盖最常见的迁移方式。自定义库请让备份工具按设置/配置补充，或在工具侧支持 `vaultProfiles`。

## 升级

```bash
npm i -g @mengbot/mem@0.62.1   # 或 GitHub Release 附件
```

然后重启 DSH / 常驻实例。运行时逻辑与 0.62.0 完全一致，仅新增静态声明与测试。
