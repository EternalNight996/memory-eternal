# memory-eternal v0.61.27（正式版）

> 发布日期：2026-12-25 · 类型：正式版（补丁） · 修复 [issue #79](https://github.com/EternalNight996/memory-eternal/issues/79)

## 修复：空间备份从 zip 还原被 2MB 请求体上限误拦（413）

**现象**：设置 → 空间备份 → 从 zip 还原，选任意真实空间备份都失败：「请求体过大：上限 2MB」。

**根因**：前端把 zip 转 base64 放进 JSON body `{data: …}` POST 到 `/spaces/import`。zip 经 base64 膨胀约 1.33×，真实空间备份（>1.5MB zip）必然超过默认 2MB。`/spaces/import` 的 handler 本身是按 `LARGE_BODY_BYTES`（256MB）读的，但 `BODY_LIMITS` 只登记了 `/backup/import`、`/vaults/import-into`、`/import`、`/import/chunk`，漏了它 —— 预检在 handler 之前就返回 413。

**改动**：

- `BODY_LIMITS` 登记 `/spaces/import` → `LARGE_BODY_BYTES`（256MB）；旧前缀 `/memory-eternal/api` 经路由重写后同样命中
- 同类漏登记的 `/vaults/upload/begin`（handler 同样按 256MB 读）一并登记
- 其余路由**仍默认 2MB**，只放宽确实需要大体积的这几条
- 新增 `tests/spaces-import-body-limit.test.mjs`：用 **>2MB 的真实导出 zip** 走完整 HTTP 路径 → 不再 413、真的还原成功、卡片可读回；新/旧前缀都验
- `tests/body-limit.test.mjs` 补口径断言

## 验证

```
node scripts/verify.mjs    # 209 个测试文件 0 失败（含构建、冒烟）
```

本机 7999 已装 0.61.27：`/spaces/import` 缺 data 返回业务错误 400（不再是 413）。

## 升级

```bash
npm i -g @mengbot/mem@0.61.27
dsh-memory stop --port 7999
dsh-memory restart --port 7999 --vault ~/.dsh/memory-vault
node scripts/doctor.mjs
```

桌面端请重启 DSH 使宿主进程加载新版本。
