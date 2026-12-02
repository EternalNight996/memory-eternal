# 把记忆库 UI 嵌进你自己的产品（宿主接入手册）

> 适用：memory-eternal ≥ 0.57.0。当前验证过的宿主：Chatbot 桌面版（Tauri）。
> 后续宿主：autokill-purge。目标：**换宿主不用改我们一行代码**。

---

## 1. 三种接入方式，按投入从低到高

| 方式 | 你要做的 | 适合 |
|---|---|---|
| **iframe / 内嵌页** | 起一个 memory-eternal 实例，把 `http://127.0.0.1:<port>/?ui=minimal` 塞进 WebView | 只想有「记忆」这一屏 |
| **整包 vendoring**（Chatbot 走的路） | 把 tgz 解到你自己的 resources 目录，用自己带的 node 跑 `lib/web.js` | 桌面端离线、要控版本 |
| **npm 依赖** | `npm i github:EternalNight996/memory-eternal#v<tag>` | 有构建链的服务端/Web |

---

## 2. 外观与可见性参数（都不用改代码）

| 参数 | 作用 | 示例 |
|---|---|---|
| `?ui=minimal` / `?ui=classic` | 选模板（默认 classic） | `/?ui=minimal` |
| `?title=AutoKill Purge` | 顶栏品牌名（默认「记忆库」） | 见下 |
| `?accent=%237c3aed` | 主色：页签选中态 / 来源筛选 / 详情强调一起变 | 紫色主题 |
| `?hide=flow,graph` | 关掉不需要的视图（列表页嵌入） | `?hide=flow,graph` |
| `?lang=zh` / `?lang=en` | 界面语言 | — |
| `?tab=cards\|flow\|graph` | 深链到某个视图（被 `hide` 的不生效） | — |

组合示例（autokill-purge 首页内嵌）：

```text
http://127.0.0.1:18795/?ui=minimal&title=AutoKill%20Purge&accent=%237c3aed&hide=flow,graph
```

参数只影响**外观与可见性**，不动数据、不动接口、不写 localStorage（`ui` 除外，见下）。

---

## 3. 数据侧的字段约定（可选，但有就用）

卡片来源信息靠 tag 前缀，缺失时优雅降级：

```text
bot:bot_xxx          机器人 id（卡片上不显示）
bot_name:小梦        机器人展示名（卡片上显示这个；没有就省掉这一段）
platform:qq          平台
agent:qq:2147314156  机器人账号（卡片第二行的 QQ）
person:2472674814    发送者 id
from:散修道人         发送者昵称（有就优先显示）
session:qq:private:2472674814 / session:qq:group:984074316
scope:private|group  场景
visibility:private|public
group:984074316      群号
memtype:daily        记忆类型
```

卡片上固定两行（规范见 `docs/` 与需求方文档）：

```text
💬 私聊 · 散修道人 · 小梦          👥 群聊 · 散修道人 · 小梦
QQ 2147314156 · 会话 2472674814    QQ 2147314156 · 群 984074316
```

**降级规则**：没有 `bot_name` → 只显示「场景 · 发送者」；没有 `person/from` → 只显示场景 + 机器人；
完全没有来源标签 → 不渲染来源块（观感与经典版一致）。**任何情况下都不显示 `#host:…`、完整 session 串、`bot_…` 截断串。**

---

## 4. 接口契约（宿主若要走自己的后端）

```text
GET  /memory-eternal/api/health           → { ok, vault, db, db_bytes, … }
GET  /memory-eternal/api/overview         → { version, pkgVersion, total, vaultDir, dbPath, … }
GET  /memory-eternal/api/cards?limit&offset&q&kind&tag&includeArchived
GET  /memory-eternal/api/card?path=…
POST /memory-eternal/api/write            → { card:{kind,title,body,tags} }  （dedup 默认关）
POST /memory-eternal/api/cards/bulk       → 批量状态/归档
POST /memory-eternal/api/delete?path=…
```

来源筛选（`bot/person/session/memtype`）目前是**客户端兜底**：后端不支持服务端过滤时，
UI 只过滤已加载的一页，并在界面明示「后端未支持服务端来源过滤」。服务端过滤在 `wip/source-governance` 分支。

---

## 5. 接入自检（交付前必须跑）

```bash
node scripts/verify.mjs                                        # 门禁（含构建/冒烟）
node scripts/ui-mode-check.mjs --url http://127.0.0.1:<port>/  # 42 项：切换 / 卡片 1:1 / 分流 / 宿主参数
node scripts/ui-source-check.mjs                               # 22 项：来源行 / 筛选 / 回填
node --test tests/card-layout.test.mjs                         # 5 条：两行来源
```

`ui-mode-check` 里的三项就是宿主参数的回归：

```text
✓ 宿主可换品牌名（?title=）
✓ 宿主可关掉视图（?hide=graph,flow → 只剩卡片）
✓ 宿主可换主色（?accent= 生效到 CSS 变量）
```

---

## 6. 已知边界

- 两套模板共用同一个 bundle、同一个 API、同一份数据；`ui` 记在 localStorage（`me-ui-mode`），
  URL 参数优先，切换不刷新、不丢搜索/当前卡。
- 极简版对经典版卡片是 **1:1 复用**（同一 `CardRow`、同一网格），只在 `.mx-cards` 作用域下覆盖
  布局参数（360px 最小宽 / 16 间距 / 16-18 内边距 / 14 圆角）。
- 图谱在极简版保留；`?hide=graph` 可关。
- 反向嵌入（把别的产品的数据塞进记忆库）不在本手册范围：那要走 `/api/write` 与来源字段约定。
