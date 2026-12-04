# 🧠 memory-eternal —— 给 AI 装一个可信的第二大脑

<p align="center"><img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/icon-400.png" width="92" height="92" alt="memory-eternal icon" /></p>

<p align="center"><img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/hero.png" width="100%" alt="memory-eternal：本地、可审核、可同步云端的 AI 长期记忆" /></p>

<p align="center">
  <img src="https://img.shields.io/github/stars/EternalNight996/memory-eternal?style=flat" alt="stars" />
  <img src="https://img.shields.io/npm/v/@mengbot/mem" alt="npm" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="license" />
</p>

[English](README.en.md) · **简体中文（默认）**

本地 SQLite 知识库 + 人工审核闸门，一份库同时服务 DSH、Claude Code、Codex、Cursor 和任何 MCP 客户端。
写入先排队、人批了才进库；读取走 FTS5 + 向量召回，省 token 且可核对。

> **v0.58.0（正式版）**：极简版卡片支持**「加载更多」**（服务端 offset 分页，1 万+ 张库能翻到底，
> 不是只看得见前 150 张了）；屏外卡片 `content-visibility` 跳过布局绘制；追加上限 600 张后引导用筛选。
> 上一版 0.57.0 带**两套界面**（经典版 / 极简版，顶栏一键切、不刷新不丢状态）、**分流视图**、
> 卡片**两行来源**、宿主嵌入参数，极简版独立 chunk 让经典版首屏只多 **1.7 KB**。
> 细节见 [更新日志](https://github.com/EternalNight996/memory-eternal/blob/main/docs/CHANGELOG.md) ·
> [性能实测](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md)。

---

## ✨ 三个核心

| | |
|---|---|
| **本地优先，云可选** | 库就是 `~/.dsh/memory-vault-ok/memory-eternal.db`，断网可用；登录云端后同一套卡在多台设备、多个 Agent 上都能读到 |
| **先审核，再入库** | Agent 写卡一律进待审队列，驳回/改写/归档都留审计链；删除进回收站（默认保留 30 天） |
| **一份库，谁都能接** | DSH 插件 · MCP（stdio + Streamable HTTP）· CLI/TUI · Web 面板；15 个宿主，见 [docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md) |

## 🎨 两套界面（v0.57 起）

顶栏 `经典版 | 极简版` 一键切换：**不刷新、不丢搜索词、当前卡片自动接着开**。
选择记在 `localStorage`，URL 参数优先（`?ui=minimal` 可直接深链给宿主/iframe）。

| 经典版（默认） | 极简版 |
|---|---|
| 原有全部模块：左栏、审核中心、备份、设置、皮肤、星图 | 只留 搜索 / 卡片 / 分流 / 图谱 / 详情，信息密度高、首屏更快 |
| 一屏 3 列、卡片 1:1 复用同一组件 | 同款卡片 + **两行来源**：`💬 私聊 · 散修道人 · 小梦` / `QQ 2147314156 · 会话 2472674814` |

<p align="center">
  <img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/minimal-cards.png" width="100%" alt="极简版：卡片列表与两行来源" />
</p>

极简版还有两个视图：**分流**（流程图形态，源 → 总线 → 按类型/场景/机器人分列）和**图谱**（复用经典版星图）。
切过去才加载极简版代码（`web/minimal.js`，86KB），经典版用户不付这份体积 —— 实测见 [docs/PERF.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md)。

<p align="center">
  <img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/minimal-flow.png" width="100%" alt="极简版分流视图：源 → 总线 → 按类型分列" />
</p>

### 嵌入到自己的产品（换名 / 换色 / 只留列表，不用改代码）

```text
http://127.0.0.1:7999/?ui=minimal&title=AutoKill%20Purge&accent=%237c3aed&hide=flow,graph
```

| 参数 | 作用 |
|---|---|
| `?ui=classic` / `?ui=minimal` | 选模板（默认 classic） |
| `?title=<文本>` | 顶栏品牌名（默认「记忆库」） |
| `?accent=#rrggbb` | 主色：页签选中态 / 来源筛选 / 详情强调一起变 |
| `?hide=flow,graph` | 关掉不需要的视图 |

<p align="center">
  <img src="https://raw.githubusercontent.com/EternalNight996/memory-eternal/main/assets/screen/minimal-embed.png" width="100%" alt="宿主定制示例：AutoKill Purge + 紫色主色 + 只保留列表" />
</p>

来源字段（可选，缺失自动降级）与接口契约见 [docs/EMBED.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/EMBED.md)。

## ⚡ 快速开始

```bash
# DSH 桌面版 / Web：装插件，重开 DSH → 左栏「记忆」
dsh plugin --profile desktop add @mengbot/mem

# 同一套库接 Claude Code / Codex / Cursor（MCP）
npm i -g @mengbot/mem && dsh-memory connect claude     # codex / cursor 同理

# 任意 MCP 客户端（MengBot / OpenClaw / Hermes…）
npx -y -p @mengbot/mem dsh-memory mcp

# 浏览器 / 终端
dsh-memory open                                         # http://127.0.0.1:7999
npx -y -p @mengbot/mem dsh-memory tui                   # 终端里的实时待审队列
```

命令三种写法等价：`memory`（主名）· `mem`（简写）· `dsh-memory`（兼容）。
库位置可用 `MEMORY_VAULT_DIR` / `MEMORY_DB_FILE` / `MEMORY_WEB_PORT` 改，不必待在 `~/.dsh` 下。

## 🧩 宿主支持（摘要）

| 宿主 | 挂载 |
|---|---|
| DeepSeek Harness（内嵌面板） | 装插件即挂 |
| Claude Code / Codex CLI / Cursor | `dsh-memory connect <host>` 一键 |
| Windsurf / Cline / Gemini CLI / Antigravity / Qwen Code / Kimi CLI / OpenClaw / Hermes / MengBot | 面板点一下或 `dsh-memory mcp mount --host <name>` |
| 云端 bot / 远程 agent | `POST /memory-eternal/api/mcp`（Streamable HTTP，带 `Bearer me_…`） |

完整 15 宿主表格、字段名与坑：[docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md)。
MCP 对外就是标准 stdio server：`memory_recall` / `memory_capture` / `memory_stats` / `memory_audit_list` / `memory_revise`。

## ☁️ 云端记忆（可选）

库跟着人走，不跟着机器走。登录后「本地库 ⇄ 云端库」**热切换**，卡片/星图/待审/回收站一次性换源、不刷新页面。

```bash
MEMORY_CLOUD=1 node lib/web.js --port 7999              # 起云端实例（默认关闭；管理令牌自动生成在 $DSH_HOME/cloud-admin-token）
dsh-memory cloud keys issue --owner alice --note laptop # 签发访问密钥（me_ 开头，也能在面板里点）
# 面板 → 设置 → 🧪 实验性 → 云端连接 → 填地址 + 密钥 → 测试 → 保存并切换
```

订阅、多库隔离（每个 owner 一个独立 SQLite）、纯 API 模式（`MEMORY_CLOUD_NO_UI=1`）等细节见
[docs/README-full.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/README-full.md)（含云端完整说明）与 [docs/DEPLOY.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/DEPLOY.md)。

## ⭐ 核心记忆

一组**每次会话都必须遵守**的偏好与硬约束：已批准的核心卡直接注入 systemPrompt，不靠 `memory_recall` 调用。
自动沉淀只会建议、core 候选一律待审；条数与字符预算在「设置 → 记忆 → 核心记忆」里配。
**别把密钥/Token 的值写进核心卡**，只存凭证目录的引用。

## 📚 文档

| 想了解 | 看 |
|---|---|
| 完整手册（中文） | [docs/GUIDE.zh-CN.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/GUIDE.zh-CN.md) |
| Full manual (English) | [docs/GUIDE.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/GUIDE.md) |
| 私有化部署（Docker / systemd） | [docs/DEPLOY.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/DEPLOY.md) |
| 架构、召回实测、MEM Pair、多实例 | [docs/README-full.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/README-full.md)（旧版长文，未删）· [docs/ARCHITECTURE.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/ARCHITECTURE.md) |
| 极简版/经典版、嵌入参数、来源字段 | [docs/EMBED.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/EMBED.md) |
| 性能与体积前后对比（实测） | [docs/PERF.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/PERF.md) |
| 宿主挂载细节 | [docs/INTEGRATIONS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/INTEGRATIONS.md) |
| 皮肤与主题 | [docs/UI-SKINS.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/UI-SKINS.md) |
| 更新日志 | [docs/CHANGELOG.md](https://github.com/EternalNight996/memory-eternal/blob/main/docs/CHANGELOG.md) |

**版本通道**：`vX.Y.Z` 是正式版（npm `latest` + GitHub Release + Gitee Release）；
`vX.Y.Z-beta.N` / `-rc.N` 只发 GitHub Pre-release，不进 `latest`。

## 📄 License

MIT © EternalNight996

<p align="center"><sub>⭐ 如果它帮你少解释了一遍上下文，点个 Star 就是最大的支持</sub></p>
