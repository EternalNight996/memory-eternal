# 安装形态迁移：别名安装 → 规范安装（@mengbot/mem）

> 适用：0.55.x 及更早装的 profile（依赖键是 `memory-eternal`），升级到 0.56.0+ 后
> 面板图标消失 / 插件不激活 / 日志出现 `ERR_MODULE_NOT_FOUND` 或
> `client-modules: could not load "…"`。

## 为什么必须迁

DSH 认定一个客户端插件，靠**三段一致**：

| # | 位置 | 由谁决定 |
|---|---|---|
| ① | Loader 行的名字 = profile `dependencies` 的键 = `dsh.profile.bundles` 里的字符串（也来自插件自带 `cordis.patch.yml` 的 `name:`） | profile / 插件清单 |
| ② | 包 `package.json` 的 `name` | 发布方（npm 上必须是 `@mengbot/mem`） |
| ③ | `lib/client.js` 里 `window.__ModuleLoader__.load({ id })` 的 id | 构建产物 |

DSH 的实现（`@deepseek-ai/dsh-client-modules`）：

- `graphRow(packageName, …)` —— 浏览器 boot 图的 `entry.id` 就是**包名**；
- `nearestPackage(moduleUrl, expectedPackageName)` —— 从 Loader 行解析出的模块向上找
  `package.json`，**要求 `name` 等于行名**，找不到就 `undefined`；
- 结果：`undefined` → 不发布客户端 bundle → 面板没有图标、设置里没有「记忆」分区。

0.55.x 的包名就叫 `memory-eternal`，所以 `"memory-eternal": "file:…tgz"` 这种别名安装天然一致。
0.56.0 把发布名改成 `@mengbot/mem` 之后，老 profile 的 ①②③ 里 ① 和 ② 就对不上了。

## 怎么做（一条命令）

```powershell
# 1) 先看（dry-run，不动任何文件）
node scripts/migrate-install.mjs --profile desktop --tgz <包.tgz>

# 2) 真改
node scripts/migrate-install.mjs --profile desktop --tgz <包.tgz> --apply

# 3) 重启 DSH（profile 的 bundles 名单是启动时读的，热切换不重新解析依赖键）
Stop-Process -Name "DeepSeek Harness" -Force; Start-Sleep 3
Start-Process "C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe"
```

脚本会做五件事，每件都可回滚：

1. 备份 `package.json` / `pnpm-lock.yaml` / `cordis.patch.yml` 到
   `~/.dsh/backups/profile-<name>-<时间>/`；
2. 旧目录 `node_modules/memory-eternal` 整体挪进同一个备份目录（不删）；
3. 新包解到 `node_modules/@mengbot/mem`；
4. 依赖键 `memory-eternal` → `@mengbot/mem`（指向同一个新 tgz）；
5. `dsh.profile.bundles` 里的同名条目 → `@mengbot/mem`。

最后它会自己校验：`resolve('@mengbot/mem')` 能解析、`nearestPackage` 命中、
bundle id 与 `cordis.patch.yml` 的 name 都是 `@mengbot/mem`，否则以退出码 3 报错。

## 回滚

```powershell
$bak = "C:\Users\Administrator\.dsh\backups\profile-desktop-<时间>"
$prof = "C:\Users\Administrator\.dsh\profiles\desktop"
Copy-Item "$bak\package.json","$bak\pnpm-lock.yaml","$bak\cordis.patch.yml" $prof -Force
Remove-Item "$prof\node_modules\@mengbot" -Recurse -Force
Move-Item "$bak\memory-eternal.bak" "$prof\node_modules\memory-eternal"
```

## 其它 profile

同一个脚本换个 `--profile` 就行。已知的另一处别名（2026-12-01）：

- `profiles/web`：`"memory-eternal": "npm:@mengbot/mem@0.55.21"` —— 同样是别名形态，
  升级前需要迁移；否则 web profile 的表现和 desktop 一样（没图标）。

## 为什么不在仓库里把 `name` 改回 `memory-eternal`

npm 发布名就是 `package.json` 的 `name`，发布名是 `@mengbot/mem` 时不能改。
想让别名继续可用只能「打包时改名」（`pack:alias`），那会产出一个和 npm 上不一致的包，
签名/来源都对不上——不如把 profile 迁到规范形态，一次到位。

## 相关

- `tests/install-identity.test.mjs` —— 守住仓库侧的三段一致（patch name / bundle id / 包名）；
- issue #72 —— 别名安装 + 旧 patch name 导致的 `ERR_MODULE_NOT_FOUND` 与面板不发布。
