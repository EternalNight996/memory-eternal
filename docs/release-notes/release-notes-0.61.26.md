# memory-eternal v0.61.26（正式版）

> 发布日期：2026-12-22 · 类型：正式版（补丁合集） · npm `@mengbot/mem@0.61.26` 已发布（`latest`）
> 覆盖 0.61.23 → 0.61.26：核心记忆私有/共用、面板切空间、公共视图隔离、自动沉淀 append_to 归一。

## 一、核心记忆分「私有 / 共用」（0.61.23）

- **私有核心**：本宿主自己空间（`memory-spaces/<宿主>`）里已批准的 `core` 卡。
- **共用核心**：主库与其它宿主空间里 **`visibility=public` 且已批准**的 `core` 卡，注入时带 `[共用·<空间名>]`。
- 预算先私有、后共用；单个空间读失败不影响其它空间。
- 写入侧：`core` 与 `knowledge` 缺省可见性改为 **private**（各宿主私有）；要共用必须显式 `visibility:"public"` 并经业主批准。

## 二、面板切空间：显式带 `?space=`，不再依赖 cookie（0.61.24）

- 面板在 DSH 里是 iframe，`document.cookie` 可能写不进/带不出 → 之前切到 `autokill-purge` 仍显示主库数字。
- 现在模块级记录当前空间，全局 fetch 包装给所有 **GET** 数据请求自动补 `?space=`（跳过静态资源、已有 space 不重复）；cookie 仅作「记住上次选择」。

## 三、公共（全部）视图隔离（0.61.25）

- `/overview`、`/stats`、`/graph`、`/type-cloud` 在联邦公共视图下只统计**显式 public 且已批准**的卡；修复前 overview=10936 把 3364 张 project 私有卡也算了进去，而 `/cards` 是 7521。
- 默认可见性收紧：`knowledge`（记忆）、`core`（核心记忆）、`project` 缺省/始终 private；显式 public 仍需业主批准才进公共视图。
- 实测（本机 7999）：`/cards = /overview = /stats = /graph = 7523`（public），`project = 0`；主库默认视图不受影响。

## 四、自动沉淀 `append_to` 目标归一（0.61.26，合入 PR #76 by @Julius0054）

- 模型常把 `append_to` 填成标题派生的**裸 slug**（无 kind 根目录、无 `.md`），`appendUpdate` 精确匹配落空 → 抛「卡片不存在」→ 整轮沉淀内容丢失。
- 新增 `resolveCardPath(root, rel)`：原样 → 补 `.md` → basename → basename `safeSlug` 四级归一，**每级要求唯一命中、歧义放弃**；`appendUpdate` 下游统一用归一后的真实 path。
- 宿主 `index.js` 与独立进程 `capture-run.js` 同样先归一再追加，仍失败则**降级新建**（不丢内容）；顺带补上独立进程漏移植的 issue #64（`append_to` 结果没有 `save` 字段）。

## 五、云端配套（已部署 0.7.29）

- 切空间两处修复：`activateSpace` 对已 active 空间再激活会顶 `activated_at`；`activeSpaceOf` 改由存储层 `ORDER BY activated_at DESC` 判定「当前空间」（此前 JS 里 `Date.parse(String(timestamptz))` 解析失败导致排序退化，切了空间数据不变）。
- 重新打包插件 lib 后公共视图口径与本地一致。

## 六、验证

- `node scripts/verify.mjs`：**208 个测试文件 0 失败**（含构建、冒烟）。
- npm：`latest = 0.61.26`，`dist.shasum = 3867570f1592b6859122f9b1dc780dcd724ddf95`（与 staged 一致）。
- 本机运行实例：`0.61.26`，`capabilities:["agents","spaces"]`。

## 七、升级

```bash
npm i -g @mengbot/mem@0.61.26
dsh-memory stop --port 7999
dsh-memory restart --port 7999 --vault ~/.dsh/memory-vault
node scripts/doctor.mjs
```

桌面端请**重启 DSH**（面板 API 与核心记忆注入跑在宿主进程里）。

## 已知边界

- 历史已显式标记 `public` 并批准过的卡（如主库 4 张公共 core、5588 张公共 knowledge）仍会被共享；只有新写入的记忆/核心默认私有。
- 联邦公共视图只读；写/审批需切到具体空间。
- 本机 7999 与云端已上线；Gitee Release 页需 `GITEE_TOKEN` 才能建（tag 与 main 已同步）。
