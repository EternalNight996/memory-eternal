# v0.57.0-beta.10 — 测试版（README 精简 + 极简版说明）

> 通道：GitHub Pre-release。npm / Gitee / `latest` 均未动。

## 改了什么

- `README.md` **41.6 KB → 6.6 KB**，`README.en.md` **42.4 KB → 5.3 KB**；
  旧长文原样归档为 `docs/README-full.md`（链接已按 docs/ 改写，内容零丢失）。
- 新增「🎨 两套界面（v0.57 起）」：经典版/极简版对比、切换语义（不刷新/不丢搜索/卡片交接）、
  分流与图谱、宿主嵌入参数（`?title` / `?accent` / `?hide`）、两行来源样例；
  截图 `assets/screen/minimal-cards.png`、`assets/screen/minimal-embed.png`。
- 核心信息收敛：三个核心（本地优先 / 先审后入库 / 一份库多宿主）· 快速开始 5 条 ·
  宿主摘要表 · 云端 3 条命令 · 核心记忆 · 文档索引 · License。
- README 内链全部改成绝对地址（GitHub / npm / Gitee 三处都能点开）；
  修掉指向不存在的 `docs/CLOUD.md`、`docs/UI-SKIN.md` 的链接，以及我第一版里写错的云端命令
  （原文是 `MEMORY_CLOUD=1 node lib/web.js --port 7999` + `dsh-memory cloud keys issue`）。

## 验收

```
node scripts/verify.mjs            # 175 全绿
node scripts/check-sensitive.mjs   # 无高危词
# README 断链/缺图检查：链接全存在、4 张图全存在
```
