# v0.57.0-beta.6 — 测试版（卡片布局规范落地）

> 通道：GitHub Pre-release。npm / Gitee / `latest` 均未动。

## 这版改了什么（只影响极简版）

按 `D:\Chatbot\docs\memory-eternal-card-layout.md` 落地：

| 规范项 | 实现 |
|---|---|
| 卡片最小宽 360 / 间距 16 | `grid-template-columns: repeat(auto-fill, minmax(360px,1fr)); gap:16px` |
| ≥1500 固定 3 列 / 4K 收口 | `@media(min-width:1500px)` 三列；内容 `max-width:1500px` 居中 |
| 卡片内边距 16/18、圆角 14、最小高 190 | 外壳统一承载（CardRow 在内部改为无边框内容区） |
| 标题 2 行 / 摘要 3 行 | `-webkit-line-clamp` 2 / 3 |
| **来源固定两行** | `● 私聊 · 散修道人 · 小梦` + `QQ 2147314156 · 会话 2472674814`（群聊：`群 984074316`） |
| 卡片上不展示原始 tag | 过滤 `host:/bot:/person:/session:/memtype:` 等来源标签（详情仍完整） |
| 不要 `+9` 角标 | 隐藏 `.mc-tag.more`，其余进详情 |
| 机器人只显示名字 | `bot_name:小梦`；绝不显示 `bot_…25b` 截断串 |
| 移动端降 1 列 | `@media(max-width:480px)` 单列 |

## 五条测试（需求方给的真实数据）

```
node --test tests/card-layout.test.mjs    # 5/5
1. 私聊卡两行 = 「私聊 · 散修道人 · 小梦」/「QQ 2147314156 · 会话 2472674814」
2. 群聊卡两行 = 「群聊 · 散修道人 · 小梦」/「QQ 2147314156 · 群 984074316」
3. 卡片上不出现 #host:bot_… / memtype: / 完整会话串 / bot id
4. 缺昵称/缺机器人展示名时优雅降级（不猜 id）
5. 无来源信息的卡不渲染来源块（老库观感与经典版一致）
```

## 验收

```
node scripts/verify.mjs                                  # 门禁（174 测试文件级）
node scripts/ui-mode-check.mjs --url http://127.0.0.1:18794/   # 39 项（对 Chatbot 内嵌实例）
node --test tests/card-layout.test.mjs                   # 5 条
```

实测几何（1280 宽）：3 列 / 列宽 397px / 间距 16px / 内边距 16px 18px / 圆角 14px / 最小高 190px / 一屏 9 张。

## 安装

```bash
npm i github:EternalNight996/memory-eternal#v0.57.0-beta.6
# 或用 Release 附带的 mengbot-mem-0.57.0-beta.6.tgz
```
