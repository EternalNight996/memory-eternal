# memory-eternal v0.62.2（正式版）

> 发布日期：2026-12-30 · 类型：正式版（补丁） · 修复自动沉淀 `UNPARSEABLE_OUTPUT: Bad escaped character in JSON`

## 现场

自动沉淀报错：

```
蒸馏调用失败（deepseek-account/deepseek-flash）：
UNPARSEABLE_OUTPUT 模型输出无法解析为 JSON
（JSON.parse 原始报错：Bad escaped character in JSON at position 1034）
```

## 根因

模型在卡片正文/标题的 JSON 字符串里**原样写出了非法的反斜杠转义**，例如 Windows 路径 `C:\Users\…`、正则 `\d+`、`\'`、或不足 4 位十六进制的 `\u12ZZ`。JSON 规范只允许 `\" \\ \/ \b \f \n \r \t \uXXXX`，严格 `JSON.parse` 必然抛 `Bad escaped character` / `Bad Unicode escape`。

`parseCaptureJsonDetailed()` 此前只有两档容错——「字符串内裸控制字符」和「字符串内裸引号」（且只做两层线性组合）——覆盖不了这类输出，于是整轮沉淀被判 `UNPARSEABLE_OUTPUT`，真正的知识卡只能落原文兜底或丢失。

## 修复（`lib/capture.js`）

1. 新增 **`repairInvalidEscapes(text)`**：只在 JSON 字符串内部检查反斜杠的下一个字符
   - 合法转义（`\" \\ \/ \b \f \n \r \t \uXXXX`）**原样保留**；
   - 非法转义（`\U`、`\d`、`\'`、`\u` 后不是 4 位十六进制、结尾孤立反斜杠…）把这一个反斜杠转义成字面 `\\`，后续字符按普通文本继续（正文里的 `\d+`、`C:\Users` 解析后仍是原样反斜杠文本）；
   - `\uXXXX` 合法时照常解码为 Unicode（`\u4e2d` → 中）。
2. **多档组合候选**：把三档修复（控制字符 / 非法转义 / 裸引号）放进闭包循环，反复对每个候选应用各修复器直到候选不再增加（上限 6 轮）——模型同时犯多种格式病（非法转义 + 真实换行 + 裸引号）时也能拼出可解析的候选。原始输出永远作为第一个候选先严格解析；修复只在严格失败后生效，成功解析仍要过卡片体检。
3. 合法 JSON 保持恒等（三档修复对合法输入 `repaired=false`），不会误改 `\n` 换行或合法 Unicode 转义。

## 验证

- 新增 `tests/capture-json-invalid-escape.test.mjs`（5 项）：
  1. 现场复现：非法转义导致 `JSON.parse` 失败
  2. `repairInvalidEscapes`：非法转义还原成字面量，合法 `\n` / `\uXXXX` / `\"` / `\\` 保持不变
  3. `parseCaptureJsonDetailed` 走修复候选解析出卡片（`parsed=true, repaired=true`，正文保留 `C:\Users\demo\Temp`、`\d+`、`\'单引号\'`、`\u12ZZ`）
  4. 组合病症：非法转义 + 字符串内裸换行 + 裸引号同时存在也能解析
  5. 三档修复对合法 JSON 幂等
- 既有 capture 测试全部通过：`capture-json-repair` / `capture-kind` / `capture-route` / `capture-selfcheck` / `capture-session-id` / `capture-target` / `capture`
- `node scripts/verify.mjs`：**212 个测试文件 0 失败**

## 升级

```bash
npm i -g @mengbot/mem@0.62.2   # 或本 Release 的 mengbot-mem-0.62.2.tgz
```

然后重启 DSH 桌面端（宿主进程内是插件代码）。升级后无需改 Key / 切模型：下一轮自动沉淀会用修复后的解析器处理同类输出。

## 已知边界

- 如果模型把合法转义当字面量写（例如路径里出现 `\notes` 的 `\n`），JSON 语义上它就是一个换行符——本修复不会猜测改写合法转义（否则会破坏正常正文换行）。真正非法（`\U`、`\d`、`\'` 等）的反斜杠才会被还原为字面量。
- 输出被截断（JSON 未闭合）仍走 `TRUNCATED_OUTPUT` / `MAX_TOKENS` 分支，由原有加大预算阶梯处理，与此修复无关。
