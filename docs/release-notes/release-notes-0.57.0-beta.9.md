# v0.57.0-beta.9 — 测试版（优化 + 瘦身）

> 通道：GitHub Pre-release。npm / Gitee / `latest` 均未动。

## 1. 极简版拆成独立 chunk

- `web/app.js`（经典版首屏）：2140.3 → **2057.1 KB** raw / 629.6 → **609.7 KB** gzip
- `web/minimal.js`（切到极简版才加载）：**86.5 KB** raw / 22.6 KB gzip
- chunk 复用经典版已在内存里的 React / CardRow / GraphView / 经典 CSS / 词典 / **uiState 交接棒** ——
  否则 chunk 会把整个经典版重打一份（实测 1381 KB，比不拆更糟）。
- 缺文件 / 版本错配：给「极简版没能加载 / 版本不匹配」提示 + 一键切回经典版，不白屏。

## 2. 实测（600 张卡，中位数 3 次；详见 docs/PERF.md）

| 指标 | 基线 beta.3 | 拆分前 beta.8 | 优化后 beta.9 |
|---|---|---|---|
| 经典·DCL | 395 ms | 408 ms | **391 ms** |
| 经典·传输 | 580,356 B | 598,925 B | **582,053 B（+0.3%）** |
| 经典·堆 | 10.3 MB | 10.5 MB | **10.3 MB** |
| 极简·DCL | — | 282 ms | **176 ms** |
| 极简·堆 | — | 9.1 MB | **8.0 MB** |
| 长任务 | 0 | 0 | **0** |

## 3. 瘦身与清理

- 极简版单页 200 → 150 张（DOM 8,758 → 6,572）
- 「N 连接」O(n²) → 标签倒排桶，跳过 >60 张卡的热标签
- 删死代码：`.mx-src-dot`、未用的 sourceParts/sceneLabel/hasSource 导入
- 删垃圾：dist 旧 tgz 7 个（60.9 MB）、Chatbot 旧备份 6 份（1,186 MB）、staging 旧备份（791 MB）

## 验收

```
node scripts/verify.mjs                    # 175 全绿（含新产物 web/minimal.js 的必须符号）
node scripts/ui-mode-check.mjs             # 42/42（切换 14/17 ms）
node --test tests/card-layout.test.mjs     # 5/5
```
