# v0.57.0 — 正式版

> 发布依据：业主在对话中明确要求「发布正式版本」。
> 通道：npm `latest` + GitHub Release（正式）+ Gitee Release + tag。

## 这一版带来了什么

### 1. 两套界面（本轮主线）

- 顶栏 `经典版 | 极简版` 一键切换：**不刷新页面、不丢搜索词、当前卡片自动接着开**；
  选择记在 `localStorage`，URL `?ui=` 优先。
- 极简版只留 搜索 / 卡片 / 分流 / 图谱 / 详情；卡片 **1:1 复用**经典版组件与样式。
- 极简版是**独立 chunk**（`web/minimal.js`）：经典版用户首屏不再背它的体积 ——
  实测经典版传输只多 **1.7 KB（+0.3%）**、DCL 391 ms（基线 395 ms）；极简版 DCL **176 ms**、堆 8.0 MB。
  详见 `docs/PERF.md`。

### 2. 分流视图（新）

流程图形态：源 → 总线 → 按 **类型 / 场景 / 机器人** 分列，每列独立滚动、单列限流 60，
列头 `→` 回到列表并按该列条件筛。维度选择会被记住。

### 3. 卡片两行来源 + 来源字段

```text
💬 私聊 · 散修道人 · 小梦          👥 群聊 · 散修道人 · 小梦
QQ 2147314156 · 会话 2472674814    QQ 2147314156 · 群 984074316
```

- 解析 `host_id / bot / bot_name / platform / agent / person / from / session / scope /
  visibility / group / reply_to / memtype`；有结构化 `source` 用 source，否则按 tags 前缀解析。
- 卡片上**不显示**原始标签、完整会话串、`bot_…` 截断串；完整值在详情里。
- 卡片布局按规范落地：最小宽 360、间距 16、内边距 16/18、圆角 14、最小高 190、标题 2 行、摘要 3 行。

### 4. 宿主嵌入（为 autokill-purge 这类复用方）

`?title=AutoKill%20Purge&accent=%237c3aed&hide=flow,graph` —— 换名、换主色、只留需要的视图，
不改代码。来源字段约定与接口契约见 `docs/EMBED.md`。

### 5. 稳定性

- 内嵌面板（`/memory-eternal/api/ui/app`）的极简版 chunk：同目录优先 + 站点根 + `web-info` 兜底链，
  宿主插件未重启的窗口期也能正常挂起；缺文件给明确提示并可切回经典版。
- 宿主版本错配时给「版本不匹配」提示，不白屏。

## 验收

```
node scripts/verify.mjs            # 176 全绿（语法/产物/作用域/测试/冒烟）
node scripts/ui-mode-check.mjs     # 42/42（切换不刷新、卡片 1:1、分流、宿主参数）
node scripts/ui-embed-check.mjs    # 4/4（内嵌面板 chunk 路由）
node --test tests/card-layout.test.mjs   # 5/5（两行来源）
```

真机实测：DSH 内嵌面板、独立 Web（7999）、Chatbot（18795）三处均可切换并正常加载极简版。
