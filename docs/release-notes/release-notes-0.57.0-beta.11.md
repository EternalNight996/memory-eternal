# v0.57.0-beta.11 — 测试版（修复：内嵌面板「极简版没能加载」）

## 现象

宿主面板（DSH 里打开记忆页）切极简版，整页只剩：

```text
极简版没能加载
界面代码（web/minimal.js）缺失，重装或重新构建即可。
```

## 根因

beta.9 把极简版拆成独立 chunk 时，`app.js` 里写的是**绝对路径** `/minimal.js`。
内嵌面板的页面在宿主源上（`/memory-eternal/api/ui/app`），这个请求就打到 app.asar 去了 → 404。
独立 Web（`http://127.0.0.1:7999/`）路径刚好对，所以本地验收没暴露。

## 修复

1. `app.js` 从 `document.scripts` 里找到**加载自己的那支 app.js**，按它的目录拼 `minimal.js`：
   独立 Web → `/minimal.js`；内嵌面板 → `/memory-eternal/api/ui/minimal.js`。
2. `index.js`（DSH 插件内嵌路由）补 `/ui/minimal.js`；文件缺失时回 JS 标记而不是 404，
   前端给「极简版没能加载 / 切回经典版」的明确提示，不白屏。
3. 回归测试 `tests/minimal-chunk-route.test.mjs`：断言不写死绝对路径、两条入口都有路由。

## 注意

DSH 插件侧的 `index.js` 是进程内代码，**装完需要重启 DSH（或重开面板）** 才会挂上新路由；
独立 Web UI 只需刷新页面。

## 验收

```
node scripts/verify.mjs                                    # 176 全绿（新增 2 条）
node scripts/ui-mode-check.mjs --url <实例>/               # 42/42
```
