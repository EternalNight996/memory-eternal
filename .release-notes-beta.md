## v0.58.1-beta.1 — 测试版（Beta β）

> ⚠️ 这是**未经正式发布审批**的测试版，仅用于验证，**不要用于生产环境**。
> npm / Gitee 上没有这个版本；需要验证请从本 Release 的 Source code 解压后本地安装。

### 修的是什么

**① 面板「导入还原」必失败（Windows）**
真因不是备份坏了，而是**两个进程各持一份 SQLite 连接**：留证改名时只要还有一个进程开着
`memory-eternal.db` / `-wal` / `-shm`，Windows 就不允许改名 → `EBUSY`。旧实现只 `closeAllDb()`
关掉自己进程那一份（面板挂在哪个进程上都会撞上另一个）。

现在导入前会先让别的进程放掉句柄：
- 宿主侧：停掉常驻实例（7999），还原后 `restartResident` 自动拉回；
- 常驻实例侧：用心跳里的端口 + 一次性令牌请宿主 `POST /db-release` 放开连接；
- 仍被占用时返回 `code=db_locked` + 可操作提示（不再是一串裸 `EBUSY`），主库一个字节都不动。

**② 失败的导入不再留垃圾**
`backups/import-*.db` 成功与失败都删（含 `-wal` / `-shm` 边车）；备份保留策略额外清 >24h 的孤儿介质。
实测 4 次失败曾永久占掉 749MB，而旧保留策略只认 `memory-eternal-*.db`，永不清理。

**③ 备份不再有 41 天空档**
窗口只在每天 03:00–03:59，机器半夜关机就永远赶不上（实测 10-24 后 41 天没有任何备份）。
现在逾期 ≥2 个周期即使不在窗口内也补一份，`nextBackupAt` 同步。

**④ 还原后自动补齐检索索引**
备份里的 `cards_fts` 可能不全（12313 张卡只索引了 8350），而 `ensureIndex()` 在生产代码里没有调用点
→ 恢复完整库后召回静默退化。现在还原结束自动对账，检索路径也补上调用点。

**⑤ 本机多库原语（新增）**
```bash
dsh-memory vault new <name>        # 建目录 + 初始化 schema，面板「切换库」立刻可见并可热切
dsh-memory vault ls                # 列出本机 memory-vault*（卡片数 / 体积 / 路径）
dsh-memory vault split <name> --prefix <路径前缀> [--workspace DIR] [--move] [--yes]
                                   # 按项目拆库：连历史卡一起搬，默认演练；--move 源库进回收站（可恢复）
```

### 验收

- `node scripts/verify.mjs` 全绿（177 个测试文件，0 失败）+ 运行时冒烟 7 接口
- 端到端：锁占用 → `503 db_locked` 且零残留、主库未变；正常 → `200` 且 FTS 追平
- `node scripts/doctor.mjs` 版本 / 实例 / 数据一致性 / MCP 全绿

### 升级 / 回滚

- 本版本**未上 npm**：`npm i @mengbot/mem` 仍会装到 `0.58.0`。
- 桌面 profile 走 git 依赖，`main` 分支未推送本次提交（测试版只推 tag），所以不会被动升级。
- 回滚：继续用 `0.58.0` 即可；本版未改数据库结构。
