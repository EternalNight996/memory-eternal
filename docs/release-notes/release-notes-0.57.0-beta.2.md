# v0.57.0-beta.2 — 测试版（Beta）

> ⚠️ 未经正式发布审批的测试版，仅用于验证。正式版需业主明文批准后走 `npm run release:approved`。

- 通道：Beta
- 版本：0.57.0-beta.2
- 安装：npm / Gitee 上没有这个版本；从本 Release 的 Source code 解压，或
  `npm i github:EternalNight996/memory-eternal#v0.57.0-beta.2`

## 本版只修 issue #72：装 `@mengbot/mem` 后宿主不激活 / 导入备份打死宿主

### ① 宿主 activate 失败（`ERR_MODULE_NOT_FOUND: Cannot find package 'memory-eternal'`）

`cordis.patch.yml` 的 patch 条目 `name` 还是旧包名。宿主是按**这个 name 去 import 条目**的，
装的是 `@mengbot/mem`，自然找不到：

```yaml
- id: memory-eternal          # 保持不变（见下）
  name: '@mengbot/mem'        # ① 改成真实包名
```

**为什么 id 不改**：老用户 profile 里已经有 `id: memory-eternal` 的条目，
改 id 会**再插一条**，两行 Loader 同时 import 同一个包 →
`client-modules: package @mengbot/mem resolves from multiple active Loader sources`。那比原 bug 更难查。

### ② 客户端面板加载失败（`client-modules: could not load "@mengbot/mem"`）

client-modules 用**包名**作为浏览器 boot 图里的 entry id，而 bundle 里写死了 `id: "memory-eternal"`，
两者对不上就报错。现在 `build.mjs` 的 `PACKAGE_ID` 从 `package.json` 的 `name` 取：

```js
const PACKAGE_ID = String(pkg.name || 'memory-eternal')
```

产物已重建，`lib/client.js` 首行即 `window.__ModuleLoader__.load({ id: "@mengbot/mem" })`。

### ③ 面板「导入备份」选 macOS 产出的 .db → 宿主崩溃（EBUSY）

`lib/db.js` 的现场留证循环里 `renameWithRetry(f, to)` **漏了 await**：

- 它是 async 的，reject 不会被同步 `try/catch` 接住 → unhandled rejection 直接带走宿主进程；
- 后面的 `rollback()`（把已改名的文件改回去）成了**死代码**，永远不执行。

补 `await` 之后：改名失败会被正常捕获 → 回滚 → 返回「现场留证失败…别的进程还占着库时先完全退出 DSH 再试」，
不再崩进程。

> 双进程占库（桌面端 + 7999 常驻）仍是真实风险：替换文件前请先 `dsh` 退出或至少确认没有第二个实例在写。

### ④ 连带修正

- 面板「有更新」的升级命令：`add memory-eternal@latest` → `add @mengbot/mem@latest`（照旧命令装会失败）
- 错误页修复指引同改
- `scripts/doctor.mjs` 同时识别 `node_modules/@mengbot/mem` 与老安装目录 `node_modules/memory-eternal`

## 回归守卫

新增 `tests/install-identity.test.mjs`（5 例），任何一处回退都会被门禁拦住：

1. `cordis.patch.yml` 的 name 必须等于 `package.json` 的 name，且 id 保持 `memory-eternal`；
2. `build.mjs` 不许写死包名，`lib/client.js` 注册 id 必须等于包名；
3. `lib/db.js` 必须 `await renameWithRetry(`（并扫描任何未 await 的调用）；
4. `lib/` 里不许再出现 `add memory-eternal@`；
5. doctor 必须能找到 `@mengbot/mem` 目录。

## 门禁

`node scripts/verify.mjs`：**pass=170 fail=0**，冒烟 7 接口全绿。

## 复核建议（issue 里那种数据无损的复核方式）

逐卡 `path + body sha1` 比对：替换前后应完全一致（本版只改文件名/加载方式，不动卡内容）。
