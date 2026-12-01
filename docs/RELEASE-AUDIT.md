# 发版前自审（RELEASE-AUDIT）

> 一句话：**发版前必须跑 `npm run audit:release`（或 `node scripts/audit-release.mjs`），
> error 必须清零。** 它是 `node scripts/verify.mjs` 的第 4c 步，也会在门禁里自动跑。

## 为什么有这一层

2026-12 之前连着踩的 bug 有同一个形状：**静态检查过、构建过、测试过，但真实使用时会静默丢东西**。

| 事故 | 形状 | 用户看到的现象 |
|---|---|---|
| 令牌守卫把空 `tokenUpdatedAt` 当「刚轮换过」 | 守卫保护了「错的东西」，新令牌被丢弃 | 登录了跟没登录一样，一直 401 |
| `renameWithRetry` 漏 `await` | async reject 不进同步 catch → unhandled rejection | 导入备份时整个 DSH 进程消失 |
| `commitCloudConn(c, extra)` 声明了 extra 却没用 | 数据在传输链中间被丢掉 | 显式登录/切换不生效 |
| 安装别名 `memory-eternal` vs 包名 `@mengbot/mem` | 两套身份对不上 | 面板图标消失 |

共同点：**没有一个异常抛到用户能看见的地方**。所以这一层不看「能不能跑」，只看
「该写进去的东西有没有真的写进去、该拦的东西有没有真的拦住」。

## 检查项（27 项，分 6 组）

| 组 | 守什么 | 例子 |
|---|---|---|
| A 道印灵钥与连接 | 守卫不许静默丢令牌；显式标记必须能到达服务端 | 空/非法时间戳要允许覆盖；2h 内要拦并给出原因；`tokenRotated` 只能由登录触发 |
| B 崩溃面 | 漏 `await` 不许杀宿主 | 两个入口都要装 `installRejectionGuard`；行首裸调用异步函数要拦 |
| C 安装身份 | 三段一致（patch name / 包名 / bundle id） | 别名迁移脚本必须存在且默认 dry-run |
| D 数据安全 | 删除、恢复、迁移都不可逆丢数据 | 删除默认进回收站；恢复出厂要确认文字 + 先备份 |
| E 环境隔离 | 测试与产物必须与环境无关 | 子进程剥离 `MEMORY_ETERNAL_DEVICE`；bundle 内嵌当前版本 |
| F 发布一致性 | 7 个清单与 CHANGELOG 对齐 | 版本漂移会在发布后变成「面板旧、npm 新」 |

A 组的核心不是读代码，而是**真的调用** `writeCloudConn` 跑 6 个场景（临时 DSH_HOME，不碰本机配置）。
其余是源码断言 + 静态扫描。

## 输出口径

```
发版自审  v0.57.0-beta.3  （error 0 / warn 1 / 共 27 项）
  ! A12 本机 tokenUpdatedAt 非法/为空
      守卫已按「未知」处理，下次显式登录会自愈；如仍 401 请重新登录一次
```

- **error**：必须清零才能发版；
- **warn**：允许带 warn 发测试版，但要写进 release notes（例如 A12 是本机历史文件状态，不是代码问题）。
- `--json` 给 CI / 脚本用。

## 加一条新检查

在 `scripts/audit-release.mjs` 里对应分组函数中加一行即可：

```js
// 行为断言（推荐）：真的跑一遍，别只读代码
const out = await someFunction(...); out.ok ? ok('X1', '说明') : bad('X1', '说明', '实际: ' + JSON.stringify(out))

// 源码断言（退而求其次）：断了就报 error
/必须存在的写法/.test(read('lib/xxx.js')) ? ok('X2', '说明') : bad('X2', '说明', '被改断了')
```

约定：**能跑就别只读**。这一层的价值全在「行为断言」——源码断言只能拦住「被人改回去」，
拦不住「当初就写错了」。

## 和 verify.mjs 的关系

```
语法 → 私有边界 → 产物完整性 → 构建 → 关键函数作用域 → 跨作用域
  → 发版自审（本清单）  ← 新增
  → 测试套件 → 运行时冒烟
```

顺序是刻意的：自审放在测试之前——它更便宜（秒级），先拦住「注定要退回去重做」的问题。
