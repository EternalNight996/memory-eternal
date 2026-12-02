# v0.57.0-beta.4 — 测试版（个人版极简 UI）

> 通道：GitHub Pre-release（测试版）。npm / Gitee / `latest` 均未动。
> 正式版需要业主明文批准后才走 `scripts/release.mjs --approved`。

## 这版有什么

1. **两套 UI 模板**（同包 / 同产物 / 同路由）
   - 经典版：现有全部模块，一行没删。
   - 极简版：去掉左栏与无关模块，只留 搜索 / 卡片 / 分流 / 图谱 / 详情。
   - 顶栏 LOGO 右侧分段控件切换；优先级 `URL ?ui=` > `localStorage me-ui-mode` > 默认 `classic`；
     切换不刷新、不丢当前搜索与当前打开的卡片。
2. **极简版卡片 1:1 复用经典版**（同一 `CardRow`、同一 `.mc-grid`、同一份 CSS）。
3. **分流视图**（新）：流程图形态 —— 源 → 总线 → 分列；分列维度可切 **类型 / 场景 / 机器人**；
   每列独立纵向滚动、单列限流 60 张；列头 `→` 回到列表并按该列条件筛。
4. **来源字段通用兼容**：结构化 `source` 优先，否则按 tags 前缀解析（`host_id:` / `bot:` / `host:bot:` /
   `platform:` / `agent:` / `person:` / `from:` / `session:` / `scope:` / `visibility:` / `group:` /
   `reply_to:` / `memtype:`）。列表来源行（QQ 脱敏）+ 来源筛选面板 + 详情来源块（完整值）+ 回填入口
   （后端无 `/cards/retag` 时明确提示「需要 wip/source-governance 分支」，不静默失败）。

## 验收

```
node scripts/verify.mjs                 # 门禁：174 个测试文件级通过 + 接口冒烟
node scripts/ui-mode-check.mjs          # 39 项：切换/持久化/卡片 1:1/分流/维度/图谱/耗时
node scripts/ui-source-check.mjs        # 22 项：来源行/筛选/场景隔离/详情来源块/回填提示/分流维度
node --test tests/source-view.test.mjs  # 12 条：来源解析与筛选的纯函数
```

## 安装（测试版）

```bash
# 从 GitHub tag 装
npm i github:EternalNight996/memory-eternal#v0.57.0-beta.4
# 或用本 Release 附带的 tgz
npm i ./mengbot-mem-0.57.0-beta.4.tgz
```

## 已知边界

- 接口隔离（bot/host_id 服务端过滤、`/cards/retag`）在 `wip/source-governance` 分支，**不在本 tag**；
  本版 UI 对两种后端都兼容（无服务端过滤时自动本地兜底并在界面上明示）。
- 知识图谱在极简版保留（业主口头要求，与早期需求文档相反）。
