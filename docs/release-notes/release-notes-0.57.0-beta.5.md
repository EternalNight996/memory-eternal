# v0.57.0-beta.5 — 测试版（极简版视图切换凸显）

> 通道：GitHub Pre-release。npm / Gitee / `latest` 均未动。

## 这版改了什么

1. 极简版顶部的 **卡片 / 分流 / 图谱** 三枚视图页签：
   - 从「和筛选芯片同级的小胶囊」提升为**主按钮量级**；
   - 带图标（🗂️ 卡片 / 🔀 分流 / 🕸️ 图谱）、字号 +1、内边距加大；
   - 选中项：品牌橙渐变 + 投影 + 白色文字（与经典版主按钮同一套视觉语言）；
   - 键盘 `:focus-visible` 有描边；窄屏筛选条可横向滚动，不被压缩。
2. 页签按钮加 `data-view="cards|flow|graph"`（稳定选择器，UI 改文案/图标不再影响自动化）。
3. 验收脚本改用 `data-view` 定位页签：`node scripts/ui-mode-check.mjs` → 39/39。

## 验收

```
node scripts/verify.mjs                                   # 门禁
node scripts/ui-mode-check.mjs --url http://127.0.0.1:18794/   # 对 Chatbot 内嵌实例 39 项
node scripts/ui-source-check.mjs                          # 来源字段 22 项
```

## 安装

```bash
npm i github:EternalNight996/memory-eternal#v0.57.0-beta.5
# 或用 Release 附带的 mengbot-mem-0.57.0-beta.5.tgz
```
