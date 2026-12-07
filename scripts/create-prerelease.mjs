// 生成 Pre-release 的请求体 JSON（不联网）。随后由 PowerShell 用 -InFile 直接 POST，
// 避免 PowerShell 把字符串序列化成 PSObject 的坑。
import { readFileSync, writeFileSync } from 'node:fs'

const tag = process.argv[2]
const version = JSON.parse(readFileSync('package.json', 'utf8')).version

const notes = `## ${tag} — 测试版（issue #73）

> ⚠️ 这是**未经正式发布审批**的测试版，仅用于验证，**不要用于生产环境**。
>
> - 通道：issue #73 — 界面语言切换 + 英文覆盖补漏
> - 版本：\`${version}\`
> - 安装：npm / Gitee 上没有这个版本；请从本 Release 的 Source code 解压后本地安装验证。
> - 正式版发布需业主明文批准；问题请回到仓库 issue 反馈。

### 本版做了什么

**① 界面语言可以切了**

顶栏 \`[经典版 | 极简版]\` 右边新增 \`[中文 | English]\`（极简版顶栏同位置也有）。
点一下即时生效：不刷新页面、不动数据、不丢当前搜索与所在页。

判定优先级：URL \`?lang=\` > \`localStorage[me-ui-lang]\`（手动选过） > \`navigator.language\`。
**手动选过之后，DSH 系统语言再变化不会把你拽回去**。

**② 英文覆盖补漏：99.2%**

面板里约 1.5k 处中文是直接写在 JSX 表达式里的（\`{busy ? '保存中…' : '保存'}\`），不经 \`t()\`。
而这些字面量里混着逻辑值（\`kind === '记忆'\`、localStorage 键、SQL 参数、CSS 类名）——
统一包成 \`__i18n()\` 会让英文模式下**静默走错分支**，比露出中文严重得多。

所以翻译只发生在渲染层：DOM 文本节点 + \`title/aria-label/placeholder/alt\`，
整段精确匹配、保留首尾空白、React 重渲染后自动再翻、切回中文按记录还原。
\`pre/code/textarea/input/[data-i18n="off"]\` 一律跳过——那是用户内容（记忆卡正文、Markdown、代码）。

映射来源：\`ZH 值 → EN 值\` 反查（1.45k 条零成本）+ \`src/client/i18n-cn-en.js\` 205 条人工表。
极简版是独立 chunk，自己那套 \`MX_TEXT\` 在加载时经 \`window.__ME_i18nAddDict\` 登记。

覆盖率：源码 1930 处中文 / 1599 个唯一值，命中 **1587（99.2%）**；
剩下 12 条是《蛊真人》诗句、新建卡片的 Markdown 骨架、\`console\` 前缀——是内容不是文案。

### 验收

- \`node scripts/verify.mjs\` 全绿：180 项测试 / 7 接口运行时冒烟 / 构建产物与提交一致 / 清单版本一致
- Chrome headless 实测 \`en → 中文 → en\` 往返，经典版与极简版均无横向溢出、无 JS 异常
- 新增回归护栏 \`tests/i18n-lang.test.mjs\`（14 项），已挂进 \`npm test\`
- \`node scripts/i18n-gap.mjs\` 可随时体检覆盖率（\`--full\` / \`--write\`）

### 已知边界

- 拼接型句子（\`'共 ' + n + ' 条'\`）逐段替换，语序与英文不同的句子读起来可能略别扭
- \`document.title\` 由 \`index.html\` 写死，切语言后不跟着变
`

const payload = {
  tag_name: tag,
  name: `${tag} — 测试版：界面语言切换 + 英文覆盖 99.2%（issue #73）`,
  body: notes,
  prerelease: true,
  draft: false,
}

writeFileSync(process.argv[3] || 'release.json', JSON.stringify(payload), 'utf8')
console.log('payload 已生成，body 长度', notes.length)
