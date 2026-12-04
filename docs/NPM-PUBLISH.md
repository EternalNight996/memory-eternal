# npm 发布 0.58.0：卡在哪里、怎么一步通

> ✅ **已解决（2026-12-04）**：用包 owner（mengbot）的 Granular token 走 **staged publishing** 发布成功：
> `npm stage publish` → 网页 Approve → `dist-tags.latest = 0.58.0`
> （tarball shasum `f019b9fe…`、146 文件 / 13.5 MB，可正常 `npm pack` 下载）。
> 备忘：Trusted publishing（OIDC）在包侧仍未配好，CI 走它仍是 404；要长期自动化，
> 请给仓库加 `NPM_TOKEN` secret（工作流已支持 token 兜底），或在包页面配好 trusted publisher。

> 过程记录（2026-12-04 之前）：GitHub Release / git tag / gitee 代码 都已是 0.58.0，
> 而 npm 停在 0.56.0 —— 原因是包授权（404），不是仓库问题。

## 1. 事实（都不是猜的）

| 检查 | 结果 |
|---|---|
| `npm view @mengbot/mem version` | `0.56.0`（`latest` 还停在 0.56.0） |
| `npm view @mengbot/mem maintainers` | `["mengbot <mengbot996@163.com>"]` — 包属**另一个账号**，不是本机登录的那个 |
| 本机 `~/.npmrc` | `_authToken=npm_oLnnq1…` → `npm whoami` **E401**（失效） |
| `npm publish`（本机） | `PUT https://registry.npmjs.org/@mengbot%2fmem` → **404**（npm 把「无权限」掩成 404） |
| CI `Publish to npm`（tag `v0.58.0`，run `47268287246`） | **失败**：provenance 已成功签名，但 `PUT …@mengbot%2fmem` → **404** |
| CI 工作流 `.github/workflows/publish.yml` | 配置**正确**：`id-token: write` + npm `^11.5.0` + `--provenance`（OIDC trusted publishing） |

结论：包 `@mengbot/mem` 的 **Trusted publishing 未配置**（或配置的仓库/工作流名对不上），
所以 GitHub Actions 用 OIDC 拿到的身份不被该包接受 → npm 回 404。

## 2. 修复（二选一，都在包 owner 的 npm 账号 `mengbot996@163.com` 下操作）

### 方案 A（推荐）：给包配 Trusted publishing —— 配完即可 `gh run rerun`，无需 token

1. 用 `mengbot996@163.com` 登录 npmjs.com
2. 打开 **https://www.npmjs.com/package/@mengbot/mem/settings** → **Trusted publishing**
3. 填：

   ```text
   Provider:        GitHub Actions
   Repository owner: EternalNight996
   Repository name:  memory-eternal
   Workflow filename: publish.yml      ← 只填文件名，不带 .github/workflows/
   Environment:      （留空）
   ```

4. 保存后重跑失败的那次发布（或重新推一个 tag）：

   ```bash
   gh run rerun 47268287246 --repo EternalNight996/memory-eternal
   # 或
   gh workflow run publish.yml --repo EternalNight996/memory-eternal -f dry_run=false
   gh run watch
   ```

5. 校验：

   ```bash
   npm view @mengbot/mem version      # 期望 0.58.0
   npm view @mengbot/mem dist-tags    # 期望 { latest: '0.58.0' }
   ```

### 方案 B：本地用新 token 发（需要 2FA 设备在身边）

1. npmjs.com → Access Tokens → **Generate New Token** → Granular Access Token
   - 权限：`Read and write`，勾 **`@mengbot` scope** + 该包 publish
2. 写进本机（只影响这台机器，不进仓库）：

   ```powershell
   npm config set //registry.npmjs.org/:_authToken "npm_新token"
   npm whoami        # 应返回 mengbot（不是 401）
   ```

3. 发布（首次会要 2FA OTP；若 npm 开了 staged publishing，发完还要在网页端 Approve）：

   ```bash
   cd F:\MengBotJob\memory-eternal
   npm publish --access public
   ```

> ⚠️ 若只有 `mengbot996@163.com` 这个账号能发，而 2FA 设备不在手边 —— 只能走方案 A。
> 另：npm 已限制「跳过 2FA 的 token 用于直接发布」，方案 B 若报 `E_STAGE_REQUIRED`，
> 说明该账号已启用 staged publishing，需要网页端 Approve 后才进 `latest`。

## 3. 已准备好的东西（无需再动）

- 打包产物：`dist/mengbot-mem-0.58.0.tgz`（9.4 MB / 147 文件），与 CI 打出的 tarball 同源
- GitHub Release 资产：`mengbot-mem-0.58.0.tgz`
- 版本号 / CHANGELOG / release notes 已提交并打 tag（`v0.58.0` → `9808750`）
- CI 已知唯一失败点就是上面那个 404，其余步骤（build / provenance）都是绿的

## 4. 我能代做的边界

- ✅ 打包、版本、CHANGELOG、tag、GitHub/Gitee 代码推送、重跑 CI、发布后校验
- ❌ 登录 npm 账号、输入 2FA OTP、改包设置 —— 这些只有你能做
- 若你把 **Granular token** 通过环境变量给我（例如先 `setx NPM_TOKEN ...` 再开新会话），
  我可以按方案 B 直接跑完并校验；否则请走方案 A。
