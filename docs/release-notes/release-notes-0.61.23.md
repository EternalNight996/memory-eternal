# memory-eternal v0.61.23（正式版）

> 发布日期：2026-12-14 · 类型：正式版（补丁） · 主题：**核心记忆分清「私有 / 共用」**

## 一句话

核心记忆不再是一锅端：**每个宿主有自己的私有核心，业主批准过的核心才成为所有宿主共用的那一份。**

## 之前的问题

`coreMemoryPrompt()` 只读 `vaultDir()` 一个库，于是：

- 别的宿主写进自己空间的私有 core 卡，会被**所有** agent 的 systemPrompt 读到（越权约束）；
- 主库/公共库里业主批准过的共用核心，反而读不到。

## 现在的语义

| | 来源 | 读取条件 | 注入标记 |
|---|---|---|---|
| **私有核心** | 本宿主自己的空间（`memory-spaces/dsh`） | 已批准的 core 卡（不要求 public） | 无 |
| **共用核心** | 主库 `memory-eternal` + 其它已登记宿主空间 | 已批准 **且** `visibility=public` | `[共用·<空间名>]` |

- 预算先花私有、再用共用：别人的公共卡不会把自己空间的核心挤掉。
- 任何一个空间读失败（坏库/无权限）都不影响其它空间。
- 写入侧：`core` 卡**缺省 private** —— 要让别人共用必须显式 `visibility:"public"`，并且仍然要业主人工批准。

## 验证

```bash
node tests/core-memory-space.test.mjs   # 6 项：归一化 / 私有+共用 / 别人私有不外泄 / 预算优先 / 缺省 private / 坏库不影响
node scripts/verify.mjs                 # 205 个测试文件全绿
```

## 升级

```bash
npm i -g @mengbot/mem@0.61.23
dsh-memory restart --port 7999 --vault ~/.dsh/memory-vault
node scripts/doctor.mjs
```

桌面端需重启 DSH（宿主进程里跑的是面板 API 与核心记忆注入）。
