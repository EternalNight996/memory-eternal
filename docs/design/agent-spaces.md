# 宿主空间（Agent Spaces）· 契约 v1（**已被 v2 取代，见 spaces-v2.md**）

> 状态：P0 已实现（注册表 / 密钥身份 / 可执行错误 / 写入落点 / 顶部切换器）。
> 本文是**对外契约**：接入方按它调用；服务端按它判定。改动必须同步这里。

## 1. 名词

| 中文（业主口径） | 代码标识 | 含义 |
|---|---|---|
| 宿主 | `agent` | 接入本记忆库的客户端程序：DSH、autokill-purge、chatbot、codex…… |
| 空间 | `space` | 一个独立的库（目录 + 自己的 .db） |
| 公共空间 | `public` | 业主原有的 `~/.dsh/memory-vault`，存量卡都在这 |
| 私有空间 | `<宿主名>` | `$DSH_HOME/memory-spaces/<宿主名>/<宿主名>.db` |

> 英文标识一律用 `agent`，不用 `host` —— `Host` 头 / `hostRole` / `hostAllowed` 已经是别的含义。

## 2. 身份：只认密钥

```
Authorization: Bearer mek_<宿主名>_<48 位 hex>
# 或
X-Memory-Key: mek_<宿主名>_<48 位 hex>
```

- 密钥只在登记时显示一次；库里存 `sha256$盐$哈希`，不存明文。
- **请求体里的 `submittedBy` / `source` / `agent` / `x-memory-agent` 一律不作为身份**，只进日志。
- 无 key（本机脚本）：只能读公共空间；内容写入返回 401 `NOT_REGISTERED`。
- 面板（浏览器）：带 `Origin` 的本机请求视为业主，可读写任意空间。
- 云端实例：上游已验过的 owner token（非 `mek_`）视为业主。

## 3. 写入：宿主只说 private / public

| 调用方 | 声明 | 落点 | 状态 |
|---|---|---|---|
| 宿主 | 缺省 / `space=private` | 自己的私有空间 | pending；有 `privateAutoApprove` 授权才直接 approved |
| 宿主 | `space=public` | 公共空间 | **必须 pending**（人工审）；且要求 `publicWrite` 授权 + `kind ∈ {skill, knowledge, core}` |
| 宿主 | `space=public` 但 kind 是 content/project 等 | 拒绝 `SPACE_DENIED` | 不会静默改道 |
| 业主/面板 | `space=public`（缺省） | 公共空间 | pending |
| 业主/面板 | `space=<宿主名>` | 该宿主私有空间 | pending |
| 任意 | `space=all` | — | 403 `SPACE_READ_ONLY`（「全部」只读） |

接口：`POST /api/write`（`space` 可在 body 或 query）、`POST /api/upsert`（`card.space`）。

## 4. 读取：先私有，再按需公共

- 宿主读：默认 `[自己的私有, 公共]`，结果按空间标注；`all` 只给到公共（不能跨到别人的私有空间）。
- 业主读：`space=public`（缺省）/ `space=<宿主名>` / `space=all`（公共 + 各已登记且有库的宿主空间，只读聚合）。
- `/api/cards` 与 `/api/search` 在多空间时返回每条结果带 `space` 字段；`path` **保持裸相对路径**（不改格式 → 旧客户端不炸）。
- 单卡操作（`/card`、`/card/revise`、`/delete`、`/audit/*`）按 `path` 在候选空间里定位；业主遇到多个空间同路径 → 409 `SPACE_AMBIGUOUS`，必须带 `space=`。
- 面板「空间」切换器写 cookie `me_view_space`（`public` / `all` / 宿主名），服务端校验白名单后才采信；宿主请求忽略 cookie。

## 5. 可执行错误（唯一的“协议反馈”）

所有错误都是同一种形状，**`hint` + `example` 必有**（verify.mjs 强制）：

```json
{ "ok": false, "code": "NOT_REGISTERED", "error": "…", "hint": "为什么错、怎么改", "example": "照抄就能对的调用" }
```

| code | status | 含义 |
|---|---|---|
| `NOT_REGISTERED` | 401 | 无身份写入 / 密钥无效 |
| `KEY_REVOKED` | 401 | 密钥已撤销 |
| `SPACE_DENIED` | 403 | 无公共写授权，或 kind 不在白名单 |
| `SPACE_AMBIGUOUS` | 409 | 路径在多个空间都存在，需 `space=` 指明 |
| `SPACE_READ_ONLY` | 403 | 在「全部」视图里写入/审批 |
| `AGENT_FORBIDDEN` | 403 | 宿主调用了管理类接口 |
| `AUDIT_OWNER_ONLY` | 403 | 宿主试图自己审批 |
| `OWNER_ONLY` | 403 | 登记/撤销/改授权只能业主做 |
| `AGENT_EXISTS` / `AGENT_NOT_FOUND` / `AGENT_NAME_INVALID` | 409/404/400 | 注册表操作 |

## 6. 注册表接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agents` | 列表（含已撤销）+ 空间清单；本机可读 |
| GET | `/api/agents/me` | 宿主自检：我是谁、我的空间、我的授权 |
| POST | `/api/agents` | `{ name, grants? }` → **一次性返回 key**；仅业主 |
| DELETE | `/api/agents?name=` | 撤销（key 立即失效，空间数据保留）；仅业主 |
| POST | `/api/agents/grant` | `{ name, grants }` 改授权；仅业主 |
| GET | `/api/health` | 含 `capabilities: ['agents','spaces']`、`identity`、`space` |

CLI：`dsh-memory agent add <名字> [--public] [--auto-approve]` / `ls` / `rm` / `grant`。

## 7. 兼容纪律（旧版本）

1. **读与数据不受影响**：无 key 读公共，返回结构与以前一致；新增字段（`space`/`spaces`/`capabilities`）旧客户端会忽略。
2. **写有意不兼容**：无 key 内容写入从“静默写公共”变成 401 + 可执行提示。过渡期可用 `MEMORY_LEGACY_OPEN=1`（默认关闭，且不预留长期）。
3. **不改既有字段格式**：`path` 永远裸相对路径；限定寻址只用 `space=` 参数表达。
4. **旧式路径入口挡住私有空间**：`memory-spaces/**` 不出现在 `/api/vaults`，也不能经 `/vaults/*` 或 `guardPath` 打开。
5. **能力探测看 `/api/health.capabilities`**，不看 `schema_version`（旧版每次 `getDb` 都会把它写回 `'2'`）。
6. **新客户端连旧服务端**：写前先探 capabilities，没有 `spaces` 就报“服务端过旧”、拒绝降级写入（否则会静默写进公共库）。

## 8. 运维注意

- 私有空间**不在**「恢复出厂」范围内（只清公共库）；`/factory-reset` 的响应里会列出未受影响的空间。
- 备份：`backupDb(root)` 是单根的；多空间需要逐个备份（P1 待补齐）。
- 云端：私有空间默认不同步（隐私 + 成本），公共照旧。
- 多实例/多库：私有空间根目录可用 `MEMORY_SPACES_DIR` 指定；同一台机跑多个库实例时应各指定一份，避免同名宿主串空间。

## 9. P1 已实现

- 面板「宿主空间」管理：登记 / 一次性 key / 撤销 / 两个授权开关（设置 → 记忆库 → 宿主空间）。
- 多空间备份：`/api/backup` 与插件定时备份都会遍历「公共 + 各宿主空间」；单空间失败不影响其它。
- `doctor` 新增「宿主空间」一节（卡数 / 待审 / 大小 / 未写过卡的空间）。
- 私有 → 公共：`POST /api/promote { space, path }`（**仅业主**）+ 审核中心「提交到公共」按钮；落公共后仍进待审；同内容已在公共则返回 `action: "exists"`。
- CLI：`dsh-memory agent add|ls|rm|grant`。

## 9b. 临时「免 token 对接」（可关的过渡桥）

业主担心宿主换环境/迁移时 token 丢失导致连锁 401，所以提供一个**显式、顶栏可见、可关**的开关：

- 开关文件：`$DSH_HOME/memory-eternal-anonymous.json`（不走 /config，避免 schema 静默丢键）
- 面板：设置 → 记忆库 → 宿主空间 → 「临时免 token 对接」；开启后**顶栏出现红色 ⚠ 免 token 模式**
- 语义（仅本机、仅开关打开时）：
  | 调用方 | 落点 |
  |---|---|
  | 带 `X-Memory-Agent: <已登记宿主>`、无 key | 写进**该宿主的私有空间**（归位，按注册表校验，未登记的名字不认） |
  | 无 key、无自述 | 只能写**公共空间** |
  | 带合法 key | 与之前完全一致（密钥优先） |
- 开关只能业主改（`POST /api/anon`，无身份/宿主 → 403）；保持开启时活动日志会照常记录来源。
- **风险**：开启期间本机任何进程都能借这个口子写入；迁移完必须关闭。关闭后立即回到「无 key 写入 401」。

## 10. 仍未做（下一阶段）

- 私有空间免审（`privateAutoApprove`）机制已就绪但**默认关闭**；是否默认放宽需业主明文批准（会改动“写卡一律 pending”的红线）。
- 召回侧“先私有、命中不足再公共”的自动闸门（当前是私有 + 公共合并后按分数排序）。
- 私有空间的云端同步（当前默认不同步，只有公共库上云）。
