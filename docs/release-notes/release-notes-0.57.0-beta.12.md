# v0.57.0-beta.12 — 测试版（极简版 chunk 兜底链）

## 为什么还要再修一次

beta.11 把 chunk 地址改成「跟着 app.js 所在目录走」，路径推导本身是对的。
但 **宿主插件是进程内代码**：磁盘上的 `index.js` 已经是新版，运行中的插件还是旧版（实测
DSH 宿主 `/overview` 报 `version=0.55.23`、`pkgVersion=0.57.0-beta.11`）。
于是出现窗口期：`/ui/app.js` 是新版（每次请求读磁盘），`/ui/minimal.js` 仍是 404。

## 这版怎么解决

加载 chunk 时按候选地址**依次尝试**，任一命中就挂起来：

1. 加载本页那支 app.js 的**同目录** `minimal.js`（独立 Web / 内嵌面板）
2. 站点根 `/minimal.js`
3. `GET /memory-eternal/api/web-info` 报出的**本地常驻实例**（通常是 `http://127.0.0.1:7999`）

三条都失败才显示错误页，并在控制台列出试过的地址。浏览器控制台里能看到每次尝试的结果。

## 验证

```
node scripts/ui-embed-check.mjs   # 模拟宿主面板：4/4（chunk 落在 ui 目录）
node scripts/ui-mode-check.mjs    # 独立 Web：42/42
node scripts/verify.mjs           # 176 全绿
```

真机（DSH 宿主 64392，路由尚未重启生效）实测：同目录 404 → 站点根 404 → 7999 命中，
极简版正常挂起，无错误页。
