# v0.57.0-beta.3 — 测试版（Beta）

> ⚠️ 未经正式发布审批的测试版。正式版需业主明文批准后走 `npm run release:approved`。

- 通道：Beta
- 版本：0.57.0-beta.3
- 安装：`npm i github:EternalNight996/memory-eternal#v0.57.0-beta.3`，或从本 Release 的 Source code 解压

## 本版修的是什么

### ① 令牌守卫死锁：重新登录拿到的新 token 永远写不进去

`writeCloudConn` 的轮换守卫把「空的 `tokenUpdatedAt`」当成「刚轮换过」：

```js
// 旧：空字符串 → !'' 为 true → 永远 fresh → 永远保留旧令牌
const tokenFresh = !!prev.token && (!prev.tokenUpdatedAt || (Date.now() - Date.parse(prev.tokenUpdatedAt)) < 24 * 3600 * 1000)
```

死循环：令牌被吊销 → 重新登录拿新令牌 → 守卫判定「旧令牌很新鲜」把新令牌丢掉 →
继续用旧令牌 401 → 又提示登录 …… 而且 `keepToken` 分支会原样保留空时间戳，**永不自行解除**。

修复后：**只有能解析成时间且不到 24 小时才算 fresh**，空/非法一律按「未知」处理（允许覆盖），
并在写入时补上时间戳自愈。

### ② 客户端的「显式操作」标记从来没发出去过

三处断链叠加，服务端永远收不到「这是用户显式登录」：

1. `commitCloudConn(c, extra)` 声明了 `extra` 却没用；
2. `syncCloudConnToServer` 的 POST body 只白名单了几个字段，`explicitMode` 被过滤；
3. 登录成功路径走 `saveCloudCredentials` / `saveCloudConn`，压根没带标记。

现在：`extra` 合并、标记转发、登录路径带 `tokenRotated`（窄标记，只放开令牌守卫，
不放开「cloud→local 降级」与「deviceId 变更」这两个守卫）。

### ③ 漏 await 不再杀宿主

`index.js` 与 `lib/web.js` 都装了 `installRejectionGuard()`：
未处理的 Promise 拒绝只记录一行日志、进程继续（同一错误只记一次）。
issue #72 ③ 的真实事故是 `renameWithRetry` 漏 await → EBUSY → 整个 DSH fatal；
插件是后台旁路，不该因为自己的 bug 关掉用户的编辑器。

### ④ 新增「发版前自审」：`npm run audit:release`

27 项检查，已纳入 `scripts/verify.mjs` 门禁（测试之前跑，秒级）：

- **A 道印灵钥与连接**：真的调用 `writeCloudConn` 跑 6 个场景（空/非法/2h/30h/登录标记），
  外加客户端三条转发通道的源码断言；
- **B 崩溃面**：两个入口必须有 rejection 兜底；行首裸调用异步函数要拦；
- **C 安装身份**：patch name = 包名 = bundle id；别名迁移脚本必须存在且默认 dry-run；
- **D 数据安全**：删除默认进回收站；恢复出厂要确认文字 + 先备份；`renameWithRetry` 必须 await；
- **E 环境隔离**：测试子进程剥离宿主设备 id；bundle 内嵌当前版本；
- **F 发布一致性**：7 个清单 + CHANGELOG 版本一致。

口径：**error 必须清零才能发版**，warn 写进 release notes。详见 `docs/RELEASE-AUDIT.md`。

## 门禁

`node scripts/verify.mjs`：语法 / 私有边界 / 产物 / 构建 / 作用域 / 跨作用域 / **发版自审** /
测试 / 冒烟，全绿。

## 如果你现在正卡在「登录了但一直 401」

1. 升级到本版；
2. 在设置页**重新登录一次**（这次会带 `tokenRotated`，新令牌能落盘）；
3. 或手动删掉 `~/.dsh/memory-eternal-cloud-conn.json` 再登录（会重新引导，不碰库数据）。

## 已知边界

- 本机历史连接文件若 `tokenUpdatedAt` 为空，自审会给一条 warn（A12）：这是文件状态，不是代码问题，
  下次显式登录后自愈；
- 本轮没有改动云端服务端（`mem.mengbot.vip` 仍为 0.5.60）。
