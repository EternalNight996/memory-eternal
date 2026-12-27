# memory-eternal v0.61.28（正式版）

> 发布日期：2026-12-27 · 类型：正式版（兼容性补丁） · 主题：**兼容 DSH 0.4.0-rc.1**

## 现象

DSH 升级到 **0.4.0-rc.1** 后，组合阶段直接拒载 memory-eternal：

```
incompatible-version  @mengbot/mem@0.61.27  runtimeVersion=0.4.0-rc.1
requirements: { "engines.dsh": ">=0.1.5-alpha.2 <0.4.0-0" }
```

`<0.4.0-0` 上界把所有 `0.4.0-*` 预发布都排除了（预发布参与 semver 匹配）。这与 0.61.16 兼容 DSH 0.3.0-rc.1 时是同一类问题。

## 修复

- `engines.dsh`：`>=0.1.5-alpha.2 <0.4.0-0` → **`>=0.1.5-alpha.2 <0.5.0-0`**
- `peerDependencies`：`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-tools` 的 `<0.4.0-0` 同步改为 `<0.5.0-0`
- 市场元数据 `dsh.compatibility.dsh` 同步更新，`dshReleases` 追加 `"0.4.0-rc.1": "compatible"`
- 新增 `tests/dsh-compat-engines.test.mjs`：迷你 semver 断言 0.4.0-rc.1 / 0.4.0 / 0.3.x 被接受、0.5.0 与过旧版本被拒、marketplace 元数据一致

## 兼容性核对（按 dsh-doc《dsh-version》《upgrading》）

逐条核对 0.3.0-rc.1 → 0.4.0-rc.1 升级指南后，memory-eternal 用到的宿主面在 0.4.0-rc.1 全部保留、**无需改代码**：

| 插件用到的面 | 0.4.0-rc.1 实测 |
|---|---|
| `inject: ['systemPrompt','settings']` + `ctx.inject(['skills'],['tools'],['webServer'])` | 服务键全部存在 |
| `ctx.systemPrompt.section({name,order,text})` | 存在，签名不变 |
| `ctx.settings.describe/update/replace/mutate/configure` | 存在，签名不变 |
| `tools.register(defineTool({...}))`（`memory_recall` / `memory_note`） | `@deepseek-ai/dsh-tools@0.4.0-rc.1` 仍导出 `defineTool`，`register(tool)` 不变 |
| `@deepseek-ai/dsh-llm` 根入口 `BlockAssembler` / `createUserMessage` | 仍导出（alpha.3 的改动只影响 TypeScript 模块增强，运行时导出不变） |
| `ctx.on('agent/inbox/claimed' / 'agent/turn-stopping')`、`ctx.on('skills/change')`、`ctx.on('loader/volatile-update')` | 事件仍被发射；均为两参监听（未用 alpha.1 移除的布尔 prepend 简写） |
| `ctx.skills` 注册表（`snapshot` / `list` / `get`） | 服务 `skills` 存在，`skills/change` 仍在 |
| `webServer.register(route)` / `webServer.port` | 存在 |
| 客户端 `ctx.slots.inject('settings.section' | 'sidebar.footer.action')` + `@deepseek-ai/cordis@4.3.0` | 两插槽都存在，`memory-eternal`（order 25）与 `memory-eternal:footer`（order 100）均为 active 占用者 |

未涉及的指南项（与插件无关，已跳过）：`ctx.agentLoop.create→ctx.agents.create`、`std:timer`（本插件不用 `inject:['timer']`，只用 `setTimeout/setInterval`）、辅助模型/压缩/Forge/Workspace/会话存储/CUA 等。

## 实测（本机 DSH 0.4.0-rc.1）

- 打包 `mengbot-mem-0.61.28.tgz` 安装到 profile 后，`plugin_manager set_bundle @mengbot/mem enabled=true` → `application: applied`（热加载，无需重启）
- 宿主工具表实时出现 **`memory_recall`**、**`memory_note`**
- `memory_recall` 正常返回 4 个库的检索结果；`memory_note read` 正常返回当前会话工作区
- Client 插槽实时拓扑：`settings.section` occupants 含 `memory-eternal (order 25, active)`；`sidebar.footer.action` occupants 含 `memory-eternal:footer (order 100, active)`

## 验证与发布

- `node scripts/verify.mjs`：**210 个测试文件 0 失败**（含构建、冒烟）
- 版本 0.61.28（package / lock / 各 plugin manifest / server.json version+serverVersion 全同步）
- tag `v0.61.28`、GitHub Release（附件 `mengbot-mem-0.61.28.tgz`）、npm staged 待审批
- 升级：`npm i -g @mengbot/mem@0.61.28`（或等 npm approve 后）→ 重启 DSH

## 仍待处理（不在本次范围）

- `@mengbot/dsh-mengbot-bridge@0.1.0`（link: E:\Desktop\worker\mengbot\integrations\dsh-mengbot-bridge）同样因 `engines.dsh: ^0.3.0-rc.3` 被 0.4.0-rc.1 拒载，需在其仓库另行放宽并核对接口。
