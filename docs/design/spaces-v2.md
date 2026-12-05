# 宿主空间 v2 · 联邦公共库（按业主 2026-12-05 决策）

> 状态：**已实现**（按业主默认：project=private、公共卡强制人工批、引用只读不复制）。
> 实现落点：`lib/spaces-doc.js`（清单/共识）、`lib/space-archive.js`（zip 备份还原）、
> `cards.visibility`（`lib/db.js` 迁移）、`writeTargetOf/readTargetsOf`（`lib/api.js`）、
> `/api/spaces`、`/spaces/consensus`、`/spaces/export|import`、`/promote`（改为改可见性 + 重回待审）。
> v1（已发布 0.59.0-beta.1）是「一个共享公共库 + 每宿主一个私有库」；
> v2 改成「每个宿主一个库，库里同时有公共与私有卡片，公共部分联邦可见」。

## 1. 一句话模型

**空间 = 宿主 = 一个独立的库文件；库里的卡按可见性分公共/私有；公共部分对所有宿主只读可见。**

```
$DSH_HOME/memory-vault/memory-eternal.db     ← 官方/主库（存量 1 万张卡在这）
$DSH_HOME/memory-spaces/dsh/dsh.db           ← DSH 宿主
$DSH_HOME/memory-spaces/chatbot/chatbot.db   ← chatbot 宿主
$DSH_HOME/memory-spaces/autokill-purge/autokill-purge.db

每个库内部：
  cards.visibility = 'public' | 'private'
    · private：只在本空间可见（跨宿主绝不可见）
    · public ：对本机所有宿主只读可见，并进入「公共空间 · 全部」
```

这与 v1 的区别：v1 的「公共」是**一个共享库**，所有宿主写进去；
v2 的「公共」是**每个宿主自己的公共分区**，联邦读取，不互相写。

## 2. 可见性：显式字段 + kind 兜底

- 写入时显式 `visibility` 优先；没写就按 kind 兜底：
  - `kind = project` → **private**（项目内容不出本空间）
  - 其它 kind（knowledge / skill / mistake / idea / recipe …）→ **public**
- 为什么要有显式字段而不是只看 kind：以后新增 kind 时，不能靠“猜”决定它是否对全机公开。
- 存量迁移：`kind='project'` → private；其它 → public（可回滚，只动一列）。

## 2b. 类型（kind）命名（2026-12-05 业主口径）

| kind | 面板显示 | 目录 | 默认可见性 | 用途 |
|---|---|---|---|---|
| `knowledge` | **记忆** | 03-Knowledge | public | 通用结论/方案/决策；chatbot 与后续宿主的**默认类型** |
| `idea` | **创意** | 11-Ideas | public | 创业点子、产品方向、开发想法、玩法设想 |
| `project` | 项目 | 02-Projects | **private** | 只在“确属某个具体项目背景/进度”时用，不再是默认 |
| `mistake` / `tool` / `prompt` / `business` / `content` | 教训/工具/提示词/业务/内容 | 各自目录 | public | 专门维度，按需使用 |
| `core` | 核心记忆 | 09-Core | 注入用 | 默认待审，业主批准后每次会话前置注入 |

- 采集提示词明确要求：**大多数对话归 `knowledge`（记忆）**，不要因为出现“项目/需求”就标 `project`；
  有创业/开发点子的用 `idea`（“点子/创意/灵感/玩法/可以做…”启发式也会识别）。
- 存量 `project` 卡不会自动改写（避免误伤），需要时可一次性改类型。

## 3. 读写与审核

| 动作 | 规则 |
|---|---|
| 写 | 只能写**自己的空间**（密钥/自述身份 → 对应 db）。不能写别人的库。 |
| 公共可见 | 必须是 `status=approved` 且 `visibility=public`。待审的公共卡只有本空间可见。 |
| 私有 | 不跨空间暴露；「公共空间·全部」永不包含 private 卡。 |
| 审核 | 公共卡仍需人工批准（红线不变）；私有卡可按宿主授权免审。 |
| 私有→公共 | 同一张卡改 `visibility`，进待审，由业主批准；不复制、不搬家。 |
| 跨宿主访问 | **只走 memory-eternal HTTP API**（单进程持有所有 db），不允许宿主直接打开别人的 .db —— 否则 SQLite 单写者/WAL 和身份校验都没了。 |

## 4. 共识声明（声明共识 md）

业主指定的“注册了库的宿主写进声明共识 md，其他宿主交互时知道有这个空间会去访问”。

- **唯一真源 = 注册表**（公共库里的 `spaces`/`agents` 表），HTTP：`GET /api/spaces`（JSON）。
- **镜像文件**（给人和 CLI 看，自动生成、不手改）：
  `$DSH_HOME/memory-spaces/SPACES.md`
- 内容模板：

```md
# 记忆空间共识（自动生成，勿手改）

## 已注册空间
| 空间 | 库文件 | 角色 | 公共卡 | 私有卡 | 上次活动 |
|---|---|---|---|---|---|
| memory-eternal | ~/.dsh/memory-vault/memory-eternal.db | 主库 | 10012 | 2 | 2026-12-05 |
| chatbot | ~/.dsh/memory-spaces/chatbot/chatbot.db | 宿主 | 0 | 0 | - |

## 存储标准（宿主必须遵守）
1. 只能写自己的空间；`space` 参数指定目标空间，缺省=自己。
2. `kind=project` 一律 `visibility=private`；其它 kind 默认 public（可显式覆盖）。
3. public 卡必须经人工批准后才对其它宿主可见。
4. 跨空间读取只走 API：`GET /api/cards?space=<名字|all-public>`。
5. 卡片 frontmatter 必填：title / kind / tags / created；经验卡建议 goal/context/outcome。

## 怎么访问别人
```http
GET /api/spaces                       # 有哪些空间、各自路径与计数
GET /api/cards?space=all-public       # 所有宿主的公共卡（不含 private）
GET /api/cards?space=chatbot          # 只看 chatbot 空间（含其 private）
```
```
- 生成时机：登记/撤销/卡片计数变化（防抖 30s）；`GET /api/spaces/consensus` 返回同一份 markdown。

## 5. UI

顶栏「空间」下拉：

```
公共（全部）   ← 只读：所有空间 visibility=public 且 approved 的卡（跨库聚合）
memory-eternal ← 主库自己的全部（公共 + 私有）
dsh            ← 只显示 dsh 自己的（公共 + 私有）
chatbot
autokill-purge
```

- 「公共（全部）」= 只读、不可审批/编辑/删除；卡片带来源空间标签。
- 切到某宿主 = 只读那个 db，**不混入**其它宿主的公共或私有卡。
- 审核中心按空间单独看；公共卡审批仍需切到作者空间。

## 6. 备份与还原：整文件夹 zip

- 每个空间一个目录 → 一个 zip：`<space>-<yyyyMMdd-HHmmss>.zip`
- zip 内容：`<space>.db`（+ `-wal/-shm` 已合并）、`backups/`、`manifest.json`（版本/空间名/卡数/时间/校验和）
- 还支持 `全部.zip`：把 `memory-vault/` + `memory-spaces/*` 打成一个包（换机迁移用）
- 还原：校验 manifest → 解包到临时目录 → 校验 SQLite → 替换目录（旧的改名留证，和现有 restore 一致）
- CLI：`dsh-memory space export <名字|all> [--out dir]`、`dsh-memory space import <zip>`
- UI：宿主空间页每个空间一个「导出 zip」；备份分区一个「全部导出」

## 7. API 变更（v1 → v2）

| v1 | v2 |
|---|---|
| `space=public`（写共享公共库） | `space=<自己的空间>`；可见性由 `visibility`/kind 决定 |
| `space=all`（公共 + 各空间，只读） | `space=all-public`（只聚合公共卡）；`space=all` 保留给业主排障（含私有，仅本机 owner） |
| `GET /api/agents` | 增加 `GET /api/spaces`（含 memory-eternal 自身空间）；`/agents` 保留 |
| `/api/promote`（复制到公共库） | 改为 `POST /api/visibility`（private→public，本空间内、进待审） |
| 单库备份 | 整文件夹 zip（见 §6），保留旧 `/backup` 兼容 |

## 8. 迁移（存量不动）

1. 新增 `cards.visibility` / `quarantine.visibility` 列（additive，默认按 kind 回填）。
2. 注册表增加一行 `memory-eternal`（把现有 `~/.dsh/memory-vault` 视为它的空间），旧 `agents` 名字沿用。
3. 现有 10k 卡：kind=project → private，其余 public。**不搬库、不复制**。
4. DSH 的自动沉淀（进程内写入）改为写 `dsh` 空间；`kind=project` 的自动私有化。
5. 旧 `space=public` 调用：映射为“写到调用者自己的空间、visibility=public”，返回里带 `deprecated: true` 提示。

## 9. 三个待确认（开工前）

1. **私有兜底**：只有 `kind=project` 算私有，还是再留一个 `kind=personal`（个人偏好/闲聊）？
2. **公共卡是否必须人工批**：现在红线是“写卡必 pending”；v2 里 public 卡对外可见，是否仍强制人工批（建议：强制）？
3. **公共卡能否被别的宿主“引用/收藏”**：只读引用（存一个 path 指针）还是允许复制一份到自己的库？
