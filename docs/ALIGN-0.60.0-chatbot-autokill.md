# 对齐清单：memory-eternal **v0.60.0**（chatbot / autokill-purge）

> 目标：两个宿主在**不改上游源码**的前提下，接上 0.60.0 的「宿主身份 + 空间 v2 + 可执行错误」。
> 事实基线：npm `@mengbot/mem@0.60.0` 已发布（`dist-tags.latest = 0.60.0`），GitHub / Gitee tag `v0.60.0` = `7250d2e`。
> 本机核对时间：2026-12-06。

## 0. 一页结论

| | chatbot | autokill-purge |
|---|---|---|
| 当前钉的版本 | `@mengbot/mem **0.58.2**`（`control-plane/deps/memory-eternal`） | `MEM_RUNTIME_VERSION = **0.58.2**`（runtime 目录里还有 0.58.0/0.58.2） |
| 目标版本 | **0.60.0** | **0.60.0** |
| 现在能写吗 | ⚠️ 靠「无 key 回环」写入 —— 0.60.0 起这条路**写不进去了**（401 `NOT_REGISTERED`） | 同左 |
| 必须做的前置 | 登记宿主 `chatbot` → 拿 `mek_chatbot_…`，注进 `CCP_MEMORY_ETERNAL_TOKEN` | 登记宿主 `autokill-purge` → 拿 `mek_…`，注进控制台设置 |
| 接口前缀 | `/memory-eternal/api` **继续可用**（legacy 别名，无需改） | 同左 |
| 库结构 | 自动迁移（新增 `visibility` 等列），升级前照旧先备份 | 同左 |

**唯一会「升级完就坏」的点：写入需要宿主密钥了。** 其余都是增量（新接口/新字段）。

---

## 1. v0.60.0 的硬契约（照这个改，别猜）

### 1.1 身份：只认 `mek_` 宿主密钥

- 取法：`Authorization: Bearer mek_…` 或请求头 `x-memory-key: mek_…`。
- **不接受自述身份**：`X-Memory-Agent` / `body.submittedBy` 都不算身份（旧脚本那样写会被当 legacy）。
- 身份四态：`agent`（有效 key）/ `owner`（本机面板：回环 + Origin）/ `invalid`（key 无效或已撤销）/ `legacy`（回环但没 key）。
- `invalid` 除 `/health` 外**一律拒绝**（撤销后连读都不给）。
- 登记/撤销只能业主做：
  ```bash
  dsh-memory agent add chatbot                 # 一次性打印 key，库里只存盐+哈希
  dsh-memory agent ls                          # 公共写 / 私有免审 / 上次使用
  dsh-memory agent grant chatbot --auto-approve # 私有空间写入免审（可选）
  dsh-memory agent rm chatbot                  # 撤销：key 立即失效，空间数据保留
  ```
  面板同样有「宿主」页；API 侧是 `GET/POST/DELETE /api/agents`、`POST /api/agents/grant`、`GET /api/agents/me`。
- **过渡桥**：业主可开 `/api/anon`（`POST {enabled:true}`，owner-only，默认关）。
  开启后本机无 key 也能写：带 `X-Memory-Agent: <已登记名>` → 写进该宿主私有空间；不带 → 只能写公共。
  用于「token 丢了先别停工」，**不是长期方案**。

### 1.2 空间 v2：一个宿主一个库

- 主库（公共）：`vault/memory-eternal.db`，空间名 `memory-eternal`。
- 宿主库：`vault/memory-spaces/<宿主名>/<宿主名>.db`。
- `visibility`：`project` 类型**永远 private**；其余默认 `public`（可显式 `"visibility":"private"`）。
  `public` **不等于**别人立刻能看 —— 必须**业主人工批准**后才进联邦公共视图。
- 写入落点（`/write`、`/upsert`）：
  | 身份 | 默认落点 | 可选 `space` |
  |---|---|---|
  | 宿主（key） | 自己的库 | `private` / `public` / 自己名字（其它空间一律 `SPACE_DENIED`） |
  | 业主（面板） | 主库 | `public` / `memory-eternal` / 任一已登记宿主名 |
  | legacy（无 key） | ❌ 401 | 只有 `/anon` 开启时放行 |
- **`publicWrite` 授权不再是写公共的前提**（v2 已取消这道门）；真正的门是人工审核。
- 私有空间免审：`agent grant <名> --auto-approve`（默认**不免审**，照样进待审）。

### 1.3 读：`?space=` 与只读联邦视图

| 身份 | 不传 `space` | `space=public` / `all-public` | `space=all` | `space=<宿主名>` |
|---|---|---|---|---|
| 宿主 | 自己空间 + 全部公共卡 | 全部公共卡 | 同 public（不含私有） | 同 public |
| 业主 | 主库 | 全部空间的公共卡（**只读**） | 全部空间（排障用，含私有） | 只看该空间 |

- 联邦视图（`public`/`all-public`/`all`）对业主是**只读**：任何写/审批 → 403 `SPACE_READ_ONLY`，必须先切到具体空间。
- 单卡路由（`/card`、`/delete`、`/audit/*`、`/recycle/*`）按 `?path=` 在候选空间里定位：
  同一 path 多空间命中 → 409 `SPACE_AMBIGUOUS`，**必须带 `space=`**。
- `/lookup`、`/delete` 在 0.60.0 起**跟随 space**（以前会被主库截走）。

### 1.4 新接口（0.60.0 才有，用 `capabilities` 探测）

| 接口 | 用途 | 备注 |
|---|---|---|
| `GET /api/spaces` | 空间清单（含 public/私有/待审数） | 同时刷新 `SPACES.md` |
| `GET /api/spaces/consensus` | 声明共识 markdown | `text/markdown` |
| `GET /api/spaces/export?space=<名>[&history=1]` | 整空间 zip（快照 + manifest） | 默认**不含** backups；`history=1` 才带 |
| `POST /api/spaces/import` | `{data: base64(zip)}` 还原 | **仅业主**（宿主 403） |
| `POST /api/promote` | `{space, path}`：本空间内把 `visibility` 改 public + **重回待审** | 仅业主；`project` 卡拒绝 |
| `GET /api/agents` / `POST` / `DELETE` | 宿主登记表 | 仅业主 |
| `GET /api/agents/me` | 我是谁、落在哪个空间 | 宿主自检用 |
| `GET /api/anon` / `POST` | 免 token 过渡开关 | 仅业主 |

### 1.5 `/health` 新增字段（探活逻辑要认）

```json
{ "ok": true, "version": "0.60.0", "cards": 10058,
  "capabilities": ["agents", "spaces"],
  "index": { "errors": 0, "lastError": "" },
  "identity": "agent", "space": "chatbot" }
```

- **不要用 `schema_version` 判特性**（旧版会把它写回 2）。
- `identity` / `space` 回显服务端认定结果 —— 客户端拿它自检「key 生效了没、落点对不对」。
- `index.errors > 0` 表示写路径曾索引失败（会自愈），面板/日志应上报。

### 1.6 错误契约：每个错误都能自己改对

所有 `fail()` 响应体固定四件套：`{ ok:false, code, error, hint, example }`（另附 `space`/`path`/`route` 等上下文）。
0.60.0 的 13 个码：

| code | HTTP | 触发 | 宿主该怎么做 |
|---|---|---|---|
| `NOT_REGISTERED` | 401 | 没带合法 `mek_` key | 去登记宿主，把 key 放进请求头 |
| `KEY_REVOKED` | 401 | key 被撤销 | 重新登记（旧 key 不可复用） |
| `SPACE_DENIED` | 403 | 想写别人的空间 / 非法空间名 | 只写 `private` 或自己名字 |
| `SPACE_AMBIGUOUS` | 409 | path 在多空间同名 | 带 `space=` |
| `SPACE_READ_ONLY` | 403 | 在「全部」视图里写/审批 | 切到具体空间 |
| `CARD_NOT_FOUND` | 404 | promote 的 path 不在该空间 | path 取自该空间列表 |
| `AGENT_EXISTS` | 409 | 宿主名已登记 | 换名或先撤销 |
| `AGENT_NAME_INVALID` | 400 | 名字不合规 | 小写字母/数字/`.`/`_`/`-`，2–40 位，字母数字开头 |
| `AGENT_NOT_FOUND` | 404 | 空间名不存在 | `GET /api/agents` |
| `OWNER_ONLY` | 403 | 宿主调业主接口 | 只能业主/面板做 |
| `AGENT_FORBIDDEN` | 403 | 宿主调管理接口（delete/import/merge/审核/回收站/批量/vaults） | 宿主只写自己的内容 |
| `AUDIT_OWNER_ONLY` | 403 | 宿主想自己批卡 | 写完等业主批 |
| `PROMOTE_SPACE_REQUIRED` / `PROMOTE_PATH_REQUIRED` | 400 | promote 少参数 | 按 `example` 补齐 |

**纪律：宿主日志里必须原样落 `code` + `hint` + `example`**，不要只打印 `error`——这正是 0.60.0 替宿主省排查的地方。

---

## 2. chatbot 改动清单

现状：`control-plane/deps/memory-eternal` = `@mengbot/mem 0.58.2`；独立 vault（`D:\Chatbot\data\memory-eternal-chatbot` 或 `%LOCALAPPDATA%\com.eternal.chatbot\memory-eternal`）+ 独立 DB `chatbot-memory.db`；控制面走 HTTP（`CCP_MEMORY_ETERNAL_*`）。

### 2.1 运行时升级

- [ ] 把 `deps/memory-eternal` 升到 **0.60.0**（`npm pack` 出 `mengbot-mem-0.60.0.tgz` 内嵌，或从 registry 拉），保持「不改上游源码」。
- [ ] 同步版本号面：`README.md` 徽章（现在是 `0.58.2`）、`docs/ops/MEMORY-ETERNAL-EMBED.md`、`CHANGELOG.md` 新条目。
- [ ] 升级前备份：`chatbot-memory.db` + `-wal` + `-shm`（或在新版面板用 `/api/spaces/export?space=chatbot` 打 zip）。

### 2.2 身份（**必做，否则写入全 401**）

- [ ] 登记宿主：`dsh-memory agent add chatbot`（或面板「宿主」页）→ 拿 `mek_chatbot_…`
- [ ] 注进 `CCP_MEMORY_ETERNAL_TOKEN`（`docs/11-AI回复.md` 已有这个变量，语义从"可选"变"必需"）
  > 该文档里已经写了 `mek_chatbot_…` 的约定 —— 如果你的 ccp 已经在发这个 key，升级后重点确认**key 没被撤销**、且请求里补了 `space`。
- [ ] 请求头带 `Authorization: Bearer <key>`（或 `x-memory-key`）
- [ ] 401 处理：读 `code`（`NOT_REGISTERED` / `KEY_REVOKED`），把 `hint` 原样展示到控制台日志；**不要**再兜底成"记忆不可用"

### 2.3 写入落点

- [ ] 写入时显式带 `space`：日常沉淀 `"space":"private"`；需要复用的内容显式 `"visibility":"public"`（仍要人工批）
- [ ] 不要再用 `submittedBy` 冒充身份（0.60.0 不再采信；署名仍会记录，但不决定空间）
- [ ] 核心记忆：**停止自批**。改为提交待审卡，由业主在审核中心批（0.60.0 的产品决定）

### 2.4 读取与视图

- [ ] 「公共（全部）」列表改用 `GET /api/cards?space=public`（或 `/api/search?space=all-public`）
- [ ] 单卡操作带 `space=`（`/audit/approve?space=chatbot&path=…`），否则同名 path 会 409
- [ ] 自己的空间视图：`GET /api/cards?space=chatbot`；缺省则是主库（会看到别人的卡，不是你要的）

### 2.5 健康与备份

- [ ] 健康代理透传新字段：`capabilities` / `index` / `identity` / `space`；版本不一致时提示升级
- [ ] 整空间备份/迁移改用 `/api/spaces/export?space=chatbot`（`?history=1` 需要历史备份时）
- [ ] 还原只走业主（`/api/spaces/import`）——控制面若要提供按钮，必须带业主身份

### 2.6 验收（curl 级）

```bash
KEY=mek_chatbot_xxx
B=http://127.0.0.1:18792/memory-eternal/api   # 端口以实际监听为准（文档写 18792，本机实测有 18795 的实例）

# 1) 身份生效：identity=agent, space=chatbot
curl -s -H "Authorization: Bearer $KEY" $B/health | jq '{version,capabilities,identity,space,index}'
# 2) 能写自己的空间
curl -s -X POST $B/write -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"space":"private","kind":"knowledge","title":"验收卡","body":"...","key":"chatbot.smoke.1"}'
# 3) 无 key 写入必须 401 且带 hint
curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/write -H 'content-type: application/json' -d '{"title":"x","body":"y"}'
# 4) 联邦公共视图只读
curl -s -H "Authorization: Bearer $KEY" "$B/cards?space=public" | jq '.total'
```

---

## 3. autokill-purge 改动清单

现状：`lib/mem-runtime.mjs` 里 `MEM_RUNTIME_VERSION = '0.58.2'`；runtime 目录有 `0.58.0`/`0.58.2`；DSH_HOME 重定向到 `~/.dsh/autokill-purge`，vault 钉在 `~/.dsh/memory-vault-mem-purge`；控制台用 `/memory-eternal/api` 前缀代理。

### 3.1 运行时升级

- [ ] `lib/mem-runtime.mjs`：`MEM_RUNTIME_VERSION = '0.60.0'`
- [ ] 跑 `node scripts/ensure-mem-runtime.mjs`（钉死版本优先：profile → 本地 tgz → chatbot 运行时 → registry），确认 `source=runtime`
- [ ] 清理旧 runtime 目录时保留回退：`0.58.2` 留一份，回滚要用
- [ ] `scripts/mem-profile-guard.mjs` 的 `file:*.tgz` 钉死版本同步到 0.60.0（如果仍启用）

### 3.2 身份（**必做**）

- [ ] 登记宿主：`dsh-memory agent add autokill-purge --vault ~/.dsh/memory-vault-mem-purge`
- [ ] 控制台设置里新增「记忆宿主密钥」字段（建议 `memoryKey`），`web/server.mjs` 发请求时带 `Authorization: Bearer`
- [ ] 401 映射：`NOT_REGISTERED`/`KEY_REVOKED` → 面板给「去登记/换 key」的按钮文案；不要只显示"记忆服务不可用"
- [ ] 过渡期可选：面板提供 `/api/anon` 开关（默认关），写明"临时、用完关"

### 3.3 接口适配

- [ ] `web/server.mjs` 的 `/upsert`：保留 `source` + `submittedBy`，新增可选 `space`（默认自己的空间）
- [ ] `/lookup`：加 `space` 透传（同名 path 在多空间时会 409）
- [ ] 单卡删除/审核类代理：带 `space=`
- [ ] 健康探针（`web/deploy.mjs`、`scripts/launch.mjs`、`scripts/mem-keepalive.mjs`）：增加 `capabilities`/`identity` 判断，版本落后时明确告警
- [ ] `scripts/memcli.mjs`：CLI 路径回退里 `profiles/desktop/node_modules/memory-eternal` 之外，优先用自维护 runtime 的 `bin/dsh-memory.mjs`；`audit/ledger` 仍必须注入 `MEMORY_VAULT_DIR`
- [ ] `scripts/seed-redteam-memory.mjs`：写入需要 key；继续写 pending（语义不变）

### 3.4 空间与库形态（决策点，二选一）

- **保持现状**：独立 vault `memory-vault-mem-purge` + 独立实例。升级即可，改动最小。
- **收敛到空间**：共用主库 vault，把 mem-purge 作为 `memory-spaces/mem-purge/mem-purge.db` 空间；好处是「公共卡」真的能互通，坏处是 `mem-keepalive`/`mem-home` 的隔离假设要重写。**建议先保持现状**，等确认公共卡互通是刚需再收敛。

### 3.5 验收

```bash
B=http://127.0.0.1:17890/memory-eternal/api   # 以 ~/.dsh/autokill-purge/memory-eternal-config.json 的 webPort 为准（当前 17890）
curl -s $B/health | jq '{version,capabilities,index,identity}'
curl -s -H "Authorization: Bearer mek_autokill-purge_xxx" $B/agents/me | jq
node _smoke/ac-check.mjs        # 现有 19 项
node test/ux2layer.mjs          # 双层面板
```

---

## 4. 迁移 / 回滚

1. **先备份**：`dsh-memory doctor --vault <vault>`（看库健康）+ 面板「立即备份」；或用 `/api/spaces/export?space=<名>&history=1`。
2. 升级（换 runtime / 换内嵌目录），**重启**对应实例。
3. 首启会加列（`visibility` 等）——**只增不改**；旧版本读新库一般能跑，但**回滚请用升级前的 .db**，别拿半迁移的库回退。
4. 回滚：把 runtime 指回 `0.58.2` + 还原备份库；两边的配置（key、space）留在那一版不认也无妨（会被忽略）。

## 5. 已知坑（两个项目都踩过）

- **库选择优先级**：`MEMORY_VAULT_DIR` > `activeVault` > `matches.workspace` > `vaultDir` > 默认。autokill-purge 的 `mem-home.mjs` 就是为这个存在，别绕过。
- **看门狗会把实例拽回运营库**（vault-pref 优先）——自维护实例必须显式 `--vault` + 独立 `DSH_HOME`。
- **`/memory-eternal/api` 前缀仍然有效**（legacy 别名），但**新能力看 `capabilities`，不要看前缀**。
- **联邦视图只读**：在「全部」上点删除/审批会 403 `SPACE_READ_ONLY`，不是权限 bug。
- **`project` 类型永远私有**，`/promote` 会明确拒绝；要公共内容请用 `knowledge` / `skill`。
- **`index.errors > 0`** 不是数据损坏，是索引写入失败留痕，下次检索会自愈；但持续 >0 要查磁盘/权限。

---

## 附录：本机 0.60.0 实例的实测回放（2026-12-06，端口 7999）

```text
GET /health            → version=0.60.0  capabilities=agents,spaces  index.errors=0  identity=legacy  space=public
GET /agents/me (无key) → {"identity":"legacy","space":"public","note":"未登记：只能读公共空间；写入请让业主在「宿主」页登记并取 key。"}
GET /spaces            → primary=memory-eternal；主库 cards=10058（public=6981 / private=3077 / 待审若干）
GET /search?space=public&q=test → 200，hits 带 space 字段
POST /write（无 key）  → HTTP 401
  {"ok":false,"code":"NOT_REGISTERED",
   "error":"写入需要一个已注册的宿主密钥",
   "hint":"本机 API 不再接受无身份写入。请让业主在面板「宿主」页登记本程序，取回 key 后放进请求头。",
   "example":"curl -X POST http://127.0.0.1:7999/api/write -H 'Authorization: Bearer mek_<宿主名>_<key>' ..."}
```

> 备注：`/health` 对 `invalid` 身份也放行（宿主自检要用），但**其余路由一律拒**。
> 上面这次写入是被拒的 —— 研制/联调时也别拿「没报错」当成功，先看 `code`。
