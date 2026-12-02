# v0.57.0-beta.7 — 测试版（卡片连接数口径修复）

> 通道：GitHub Pre-release。npm / Gitee / `latest` 均未动。

## 改了什么

极简版卡片底部的「N 连接」原先按**全部 tags** 算交集。来源标签（`host:bot_…` / `bot:` / `person:` /
`from:` / `session:` / `memtype:`）几乎每张卡都有，于是「所有卡都连所有卡」——Chatbot 真实库（86 张）
实测每张卡都显示「84 连接」，等于噪音。

现在按**过滤后的用户标签**计算（与卡片上展示的标签同一口径 `userTags`），数字恢复有意义。

## 验收

```
node scripts/verify.mjs                                        # 门禁（175 测试文件级）
node scripts/ui-mode-check.mjs --url http://127.0.0.1:18795/   # 39 项（对 Chatbot 实例）
node --test tests/card-layout.test.mjs                         # 5 条（两行来源）
```
