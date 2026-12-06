// 记忆核心 · 极简版 UI（业主需求：D:\Chatbot\docs\memory-eternal-personal-minimal-ui.md）
//
// 与 src/client/index.tsx 的经典版是**两套独立的模板**：极简版没有左栏、没有新闻 / 运行状态 /
// 待审 / 回收中心 / 终端 / 配置 / 日志 / 支持 / 关于，只留 搜索 + 卡片 + 详情 + 图谱。
//
// 2026-12-01 业主决定（重要）：**卡片区 1:1 使用经典版**——
//   · 卡片 = 经典版同一个 `CardRow`（类型色、标题、insight、标签、连接数、置顶/核心、删除）；
//   · 网格 = 经典版同一个 `.mc-grid`（auto-fill 230px，无左栏时一屏 4–5 列）；
//   · 样式 = 经典版同一份 `CSS`。
// 理由：卡片是用户天天看的东西，另造一套行式列表既不熟、又在这套环境里踩过渲染坑；
// 极简的价值在「少模块、切换快」，不在「重造卡片」。
//
// 极速的实现点（切模式不刷新、不白屏、不重复拉数据）：
//   1) 首屏优先吃 ui-mode.js 里的 shellCache（经典版刚拉到的 overview/cards 直接复用）；
//   2) 有缓存就不出加载态，静默后台重取（stale-while-revalidate）；
//   3) 图谱懒挂载：不点「图谱」永远不加载那张图。

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
// 品牌图标与 markdown 渲染器也走 kit（见下方 destructure）：它们已经在经典版 bundle 里了，
// chunk 里再打一份 = 白多 ~32KB（icon 的 dataurl）+ ~9KB。
import { UiModeSwitch } from './ui-switch.jsx'
import { LangSwitch } from './lang-switch.js'
import { FlowView } from './flow-view.jsx'
// uiState / patchUiState / shellCache 也由入口注入（kit）。
// 原因：极简版是独立 chunk，如果它自己 import './ui-mode.js'，esbuild 会把那份模块**再打一份**，
// 于是 chunk 里的 uiState 跟经典版的是两个不同对象 —— 「搜索词/当前卡片」的交接会静默丢失
// （实测：切过去搜索框变空、卡片不再自动恢复）。共享同一个模块实例才能交接。 
// 来源字段的解析/筛选层（纯函数，单测在 tests/source-view.test.mjs）：
// 有结构化 source 用 source，没有就从 tags 前缀解析 —— 主干与 wip/source-governance 分支都能跑。
import {
  // 卡片上只用得到「两行来源」这一种形态，旧的一行摘要（sourceParts/sceneLabel/hasSource）
  // 已经不再调用 —— 留着只会让 bundle 变大，删掉。
  parseSource, maskId,
  cardSourceLines, userTags,
  EMPTY_FILTERS, hasFilters, filterCards, filterToQuery, collectFacets,
} from './source-view.js'

// 与经典版同一个本地宿主命名空间（云端模式下由 index.tsx 的 fetch 包装器改写到云端）。
const API = '/memory-eternal/api'
/** 极简版单页卡数。150 是实测后的折中：铺满 3×2 屏，DOM 节点比 200 张少约 25%（见 docs/PERF.md）。 */
const PAGE_LIMIT = 150
/** 追加加载到这个数量后提示「建议用筛选」——再多滚动体验会下降（卡片已用 content-visibility 兜底）。 */
const MORE_HINT = 600

const MX_TEXT = {
  zh: {
    brand: '记忆库',
    modeHint: '切换界面模式：经典版 = 全部模块，极简版 = 只留搜索 / 列表 / 详情 / 图谱（不刷新、不动数据）',
    langHint: '切换界面语言：中文 / English（不刷新、不动数据，选择会被记住）',
    search: '搜索记忆…',
    viewCards: '卡片',
    viewGraph: '图谱',
    viewFlow: '分流',
    all: '全部',
    more: '更多',
    fewer: '收起',
    loading: '加载中…',
    loadingMore: '加载更多',
    emptyTitle: '这里还没有记忆卡',
    emptyHint: '和智能体聊一次，它会自动沉淀；也可以在经典版里导入或新建。',
    noMatchTitle: '没有匹配的卡片',
    noMatchHint: '换个关键词，或点「全部」清空筛选。',
    clear: '清空筛选',
    retry: '重试',
    errorPrefix: '加载失败',
    del: '删除',
    delConfirm: '删除这张卡片？（进回收站，30 天内可恢复）',
    delOk: '已删除',
    delFail: '删除失败',
    archive: '归档',
    archiveConfirm: '归档这张卡片？（不再出现在列表与检索里，数据保留）',
    archiveOk: '已归档',
    archiveFail: '归档失败',
    close: '关闭',
    open: '查看',
    source: '来源',
    agent: '署名',
    updated: '更新',
    tags: '标签',
    cardsUnit: '张',
    pending: '待审',
    rejected: '已驳回',
    local: '本地',
    cloud: '云端',
    copyPath: '复制路径',
    copied: '路径已复制',
    kAll: '全部',
    kCore: '核心',
    kProject: '项目',
    kKnowledge: '知识',
    kSkill: '技能',
    kContent: '内容',
    kPrompt: '提示词',
    kBusiness: '业务',
    kTool: '工具',
    kMistake: '教训',
    kOther: '其他',
    // ---- 来源字段与筛选（Chatbot 接口需求 §3 / §5）----
    source: '来源',
    sourcePanel: '来源筛选',
    noSource: '当前库没有来源标签：卡片里还没写 bot / person / session。',
    localFilter: '后端未支持服务端来源过滤，本次已在已加载结果里本地过滤。',
    retag: '回填来源',
    retagUnsupported: '当前后端不支持回填接口（需要 wip/source-governance 分支）',
    retagPreviewing: '回填预览…',
    retagEmpty: '没有需要回填的卡片',
    clearSrc: '清除来源筛选',
    fBot: '机器人',
    fPerson: '发送者',
    fSession: '会话',
    fScene: '场景',
    fMemtype: '类型',
    sceneGroup: '群聊',
    scenePrivate: '私聊',
    srcHostId: '部署实例',
    srcBot: '机器人',
    srcPlatform: '平台',
    srcAgent: '机器人账号',
    srcPerson: '发送者',
    srcNick: '昵称',
    srcSession: '会话',
    srcScope: '场景',
    srcVisibility: '可见性',
    srcGroup: '群号',
    srcReply: '回复对象',
    srcMemtype: '记忆类型',
    srcCore: '核心记忆',
  },
  en: {
    brand: 'Memory',
    modeHint: 'Switch UI: Classic = all modules, Minimal = search / list / detail / graph only (no reload, no data change)',
    langHint: 'Switch the UI language: Chinese / English (no reload, data untouched, the choice is remembered)',
    search: 'Search memories…',
    viewCards: 'Cards',
    viewGraph: 'Graph',
    viewFlow: 'Flow',
    all: 'All',
    more: 'More',
    fewer: 'Less',
    loading: 'Loading…',
    loadingMore: 'Load more',
    emptyTitle: 'No memory cards yet',
    emptyHint: 'Chat with an agent once — it captures automatically. Import or create cards in Classic.',
    noMatchTitle: 'No matching cards',
    noMatchHint: 'Try another keyword, or click “All” to clear filters.',
    clear: 'Clear filters',
    retry: 'Retry',
    errorPrefix: 'Failed to load',
    del: 'Delete',
    delConfirm: 'Delete this card? (goes to recycle bin, restorable for 30 days)',
    delOk: 'Deleted',
    delFail: 'Delete failed',
    archive: 'Archive',
    archiveConfirm: 'Archive this card? (hidden from list and search, data kept)',
    archiveOk: 'Archived',
    archiveFail: 'Archive failed',
    close: 'Close',
    open: 'Open',
    source: 'Source',
    agent: 'By',
    updated: 'Updated',
    tags: 'Tags',
    cardsUnit: 'cards',
    pending: 'Pending',
    rejected: 'Rejected',
    local: 'Local',
    cloud: 'Cloud',
    copyPath: 'Copy path',
    copied: 'Path copied',
    kAll: 'All',
    kCore: 'Core',
    kProject: 'Project',
    kKnowledge: 'Knowledge',
    kSkill: 'Skill',
    kContent: 'Content',
    kPrompt: 'Prompt',
    kBusiness: 'Business',
    kTool: 'Tool',
    kMistake: 'Lesson',
    kOther: 'Other',
    // ---- source fields & filters ----
    source: 'Source',
    sourcePanel: 'Filter by source',
    noSource: 'No source tags in this vault yet (no bot / person / session written to cards).',
    localFilter: 'This backend does not filter by source server-side; filtering applied to the loaded page.',
    retag: 'Backfill source',
    retagUnsupported: 'Backend has no retag endpoint (needs the wip/source-governance branch)',
    retagPreviewing: 'Previewing…',
    retagEmpty: 'Nothing to backfill',
    clearSrc: 'Clear source filters',
    fBot: 'Bot',
    fPerson: 'Person',
    fSession: 'Session',
    fScene: 'Scene',
    fMemtype: 'Type',
    sceneGroup: 'group',
    scenePrivate: 'private',
    srcHostId: 'Host',
    srcBot: 'Bot',
    srcPlatform: 'Platform',
    srcAgent: 'Agent account',
    srcPerson: 'Person',
    srcNick: 'Nick',
    srcSession: 'Session',
    srcScope: 'Scope',
    srcVisibility: 'Visibility',
    srcGroup: 'Group',
    srcReply: 'Reply to',
    srcMemtype: 'Memory type',
    srcCore: 'Core memory',
  },
}

// 极简版自己这套文案表，登记给入口的「渲染层英文补丁」（issue #73）：
// 极简版是独立 chunk，经典版的字典里没有这些句子，不登记的话切到 English 后
// 极简版会整片留中文。入口会把它并进 CN→EN 映射并立刻重扫一遍。
try {
  if (typeof window !== 'undefined' && typeof window.__ME_i18nAddDict === 'function') {
    window.__ME_i18nAddDict(MX_TEXT.zh, MX_TEXT.en)
  }
} catch { /* 纯 SSR / 非浏览器环境忽略 */ }

const KIND_IDS = ['core', 'project', 'knowledge', 'skill', 'content', 'prompt', 'business', 'tool', 'mistake']
const KIND_PRIMARY = ['core', 'project', 'knowledge', 'skill', 'content']
const KIND_COLORS = { core: '#ff7a45', skill: '#a78bfa', project: '#60a5fa', knowledge: '#34d399', content: '#fbbf24', prompt: '#c084fc', business: '#f472b6', tool: '#22b8cf', mistake: '#fb7185', other: '#8ca0b3' }
const KIND_EMOJI = { core: '⭐', skill: '🧩', project: '📁', knowledge: '📚', content: '📝', prompt: '💬', business: '💼', tool: '🔧', mistake: '⚠️', other: '📎' }
const T_LABEL_KEY = { core: 'kCore', project: 'kProject', knowledge: 'kKnowledge', skill: 'kSkill', content: 'kContent', prompt: 'kPrompt', business: 'kBusiness', tool: 'kTool', mistake: 'kMistake', other: 'kOther' }

/** 极简版自有样式。前缀 .mx-，与经典版的 .mc-/.me- 完全不重叠。 */
const MX_CSS = `
.mx-root{
  --mx-bg:#14171c; --mx-panel:#1b1f26; --mx-panel-2:#20252e; --mx-line:#2b323c; --mx-line-soft:#242a33;
  --mx-text:#e8ebf0; --mx-dim:#98a1ad; --mx-faint:#6f7885; --mx-accent:#ff7a45; --mx-accent-soft:rgba(255,122,69,.14);
  position:relative; height:100%; width:100%; display:flex; flex-direction:column; overflow:hidden;
  background:var(--mx-bg); color:var(--mx-text);
  font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif; font-size:13px; line-height:1.5;
  -webkit-font-smoothing:antialiased;
}
@media (prefers-color-scheme: light){
  .mx-root{ --mx-bg:#f6f7f9; --mx-panel:#ffffff; --mx-panel-2:#f3f4f6; --mx-line:#e2e5ea; --mx-line-soft:#eceef2;
    --mx-text:#1f2430; --mx-dim:#6b7280; --mx-faint:#9aa1ad; --mx-accent:#e36a36; --mx-accent-soft:rgba(227,106,54,.12); }
}
.mx-root *{ box-sizing:border-box; }
.mx-top{ flex:none; display:flex; align-items:center; gap:10px; padding:9px 12px; border-bottom:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-brand{ display:flex; align-items:center; gap:7px; flex:none; }
.mx-logo{ width:22px; height:22px; border-radius:6px; display:block; }
.mx-brandname{ font-weight:700; font-size:14px; letter-spacing:.01em; white-space:nowrap; }
.mx-search{ flex:1 1 180px; min-width:120px; display:flex; align-items:center; position:relative; }
.mx-search input{ width:100%; height:32px; padding:0 10px 0 30px; border-radius:9px; border:1px solid var(--mx-line);
  background:var(--mx-panel-2); color:var(--mx-text); font:inherit; font-size:12.5px; outline:none; transition:border-color .14s, box-shadow .14s; }
.mx-search input::placeholder{ color:var(--mx-faint); }
.mx-search input:focus{ border-color:var(--mx-accent); box-shadow:0 0 0 3px var(--mx-accent-soft); }
.mx-search .ico{ position:absolute; left:9px; width:13px; height:13px; color:var(--mx-faint); pointer-events:none; }
.mx-sys{ flex:none; display:inline-flex; align-items:center; gap:6px; font-size:11px; color:var(--mx-dim);
  padding:3px 9px; border-radius:999px; border:1px solid var(--mx-line); white-space:nowrap; }
.mx-sys i{ width:7px; height:7px; border-radius:50%; background:var(--mx-accent); flex:none; }
.mx-bar{ flex:none; display:flex; align-items:center; gap:6px; padding:7px 12px; border-bottom:1px solid var(--mx-line-soft); overflow-x:auto; scrollbar-width:none; }
.mx-bar::-webkit-scrollbar{ display:none; }
/* 视图切换（卡片 / 分流 / 图谱）：这三个是极简版的主导航，必须**一眼看见**。
   之前做成了和筛选芯片同级的小胶囊，实测很难发现 —— 现在提到「主按钮」量级：
   更大、带图标、选中项用品牌橙渐变 + 投影（与经典版主按钮同一套视觉语言）。 */
.mx-seg{ display:inline-flex; gap:3px; padding:3px; border-radius:11px; flex:none;
  background:var(--mx-panel-2); border:1px solid var(--mx-line); box-shadow:inset 0 1px 0 rgba(255,255,255,.03); }
.mx-segbtn{ display:inline-flex; align-items:center; gap:6px; border:0; background:transparent; color:var(--mx-dim);
  font:inherit; font-size:13px; font-weight:650; padding:6px 14px; border-radius:8px; cursor:pointer; white-space:nowrap;
  transition:background .15s, color .15s, box-shadow .15s, transform .12s; }
.mx-segbtn .ico{ font-size:14px; line-height:1; }
.mx-segbtn:hover{ color:var(--mx-text); background:rgba(127,127,127,.12); }
/* 选中态跟 --mx-accent 走：宿主用 ?accent= 换主色时，页签、来源筛选、详情强调会一起变
   （否则「AutoKill 紫」里跳出一个橙色高亮按钮，一看就是拼的）
   注意：CSS 注释里**不能出现反引号**，会截断 MX_CSS 模板字符串（已踩三次）。 */
.mx-segbtn.on{ background:var(--mx-accent); color:#fff;
  text-shadow:0 1px 1px rgba(0,0,0,.18); box-shadow:0 4px 14px var(--mx-accent-soft), inset 0 1px 0 rgba(255,255,255,.18); }
.mx-segbtn:active{ transform:translateY(1px); }
.mx-segbtn:focus-visible{ outline:2px solid var(--mx-accent); outline-offset:1px; }
.mx-div{ width:1px; height:18px; background:var(--mx-line); flex:none; margin:0 2px; }
.mx-chip{ flex:none; border:1px solid var(--mx-line); background:transparent; color:var(--mx-dim); font:inherit; font-size:12px;
  padding:3px 10px; border-radius:999px; cursor:pointer; white-space:nowrap; transition:all .13s; }
.mx-chip:hover{ color:var(--mx-text); border-color:var(--mx-faint); }
.mx-chip.on{ background:var(--mx-accent-soft); border-color:var(--mx-accent); color:var(--mx-text); font-weight:650; }
.mx-chip-n{ margin-left:5px; opacity:.6; font-variant-numeric:tabular-nums; }
.mx-count{ margin-left:auto; flex:none; font-size:11px; color:var(--mx-faint); font-variant-numeric:tabular-nums; white-space:nowrap; padding-left:8px; }
.mx-main{ flex:1; min-height:0; display:flex; flex-direction:column; }
/* 卡片区：**1:1 用经典版**（业主 2026-12-01 决定）。
   这里只负责「一个能滚的容器 + 布局参数」，卡片/网格组件全部来自经典版；
   下面这组覆盖按「memory-eternal-card-layout.md」的规范**只在极简版生效**
   （全部挂在 .mx-cards 作用域下，经典版不受影响）。 */
.mx-cards{ flex:1; min-height:0; overflow:auto; padding:8px 16px 40px; overscroll-behavior:contain; }
/* 主内容收口（规范 §3）：4K 下不无限拉满 */
.mx-root .mx-cards > *{ max-width:1500px; margin-left:auto; margin-right:auto; }
/* 网格：最小 360px、间距 16、≥1500 固定 3 列（规范 §2/§3；1600 宽不再挤 4 列） */
.mx-root .mx-cards .mc-grid{ margin:6px 0 0; gap:16px; align-items:start;
  grid-template-columns:repeat(auto-fill, minmax(360px, 1fr)); }
@media (min-width:1500px){ .mx-root .mx-cards .mc-grid{ grid-template-columns:repeat(3, minmax(0,1fr)); } }
@media (max-width:480px){ .mx-root .mx-cards .mc-grid{ grid-template-columns:minmax(0,1fr); gap:12px; } }
/* 卡片本体（规范 §4/§5）：padding 16/18、圆角 14、最小高 190、标题 2 行、摘要 3 行 */
.mx-root .mx-cards .mx-cardwrap .mc-cardrow{ padding:16px 18px; border-radius:14px; min-height:190px; gap:8px; }
.mx-root .mx-cards .mc-v5-card-title{ font-size:13.5px; line-height:1.55; font-weight:600;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.mx-root .mx-cards .mc-v5-card-lead{ font-size:11px; line-height:1.6; display:-webkit-box;
  -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
/* 规范 §8：卡片上最多两三个关键标签，其余进详情；不要「+9」这种角标 */
.mx-root .mx-cards .mc-tag.more{ display:none; }
/* 卡片外壳 = **真正的一张卡**（规范 §4/§6）：边框/底色/圆角/内边距/最小高都在这里，
   经典版 CardRow 在内部变成「无边框的内容区」，来源两行用 margin-top:auto 贴到底部。
   这样来源属于卡片本身，而不是浮在卡片外面的注脚。 */
.mx-cardwrap{ display:flex; flex-direction:column; min-width:0; box-sizing:border-box;
  padding:16px 18px; border:1px solid var(--mx-line); border-radius:14px; min-height:190px;
  background:var(--mx-panel); transition:border-color .13s, box-shadow .13s, transform .13s;
  /* 屏外卡片不参与布局与绘制：1 万+ 张库「加载更多」后滚动仍然顺滑的关键
     （纯 CSS 虚拟化，不需要 JS 算行高）。contain-intrinsic-size 给一个占位高度，避免滚动条跳动。 */
  content-visibility:auto; contain-intrinsic-size:auto 190px; }
/* 加载更多：底部按钮 + 计数 + 到量后的筛选提示 */
.mx-more{ display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:8px 12px; padding:14px 0 6px; }
.mx-more-n{ font-size:11px; opacity:.6; font-variant-numeric:tabular-nums; }
.mx-more-hint{ flex-basis:100%; text-align:center; font-size:11px; color:#fbbf24; opacity:.9; }
.mx-cardwrap:hover{ border-color:var(--mx-accent); box-shadow:0 10px 30px rgba(0,0,0,.28); }
.mx-root .mx-cards .mx-cardwrap .mc-cardrow{ padding:0; border:0; border-radius:0; background:transparent;
  min-height:0; box-shadow:none; gap:8px; flex:1; }
.mx-root .mx-cards .mx-cardwrap .mc-cardrow:hover{ border:0; box-shadow:none; transform:none; }
.mx-src{ display:flex; flex-direction:column; gap:4px; margin-top:auto; padding:8px 0 0;
  font-size:11px; line-height:1.5; color:var(--mx-dim); min-width:0; }
.mx-src-l1{ display:flex; align-items:center; gap:5px; min-width:0; }
.mx-src-l1 > *, .mx-src-l2 > *{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-src-l1 b{ font-weight:600; color:var(--mx-text); }
.mx-src-scope{ flex:0 0 auto; padding:0 6px; border-radius:4px; font-size:9px; line-height:1.6;
  background:rgba(90,169,255,.12); color:#9fd0ff; }
.mx-src-scope.group{ background:rgba(57,217,138,.10); color:#8fe3b8; }
.mx-src-sep{ flex:0 0 auto; opacity:.45; }
.mx-src-l2{ display:flex; align-items:center; gap:5px; min-width:0; font-size:10.5px; opacity:.9; }
/* 来源筛选面板：展开在筛选条下面（不是浮层 —— 窄屏不被裁、不遮挡卡片） */
.mx-srcbar{ flex:none; display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px;
  padding:8px 12px; border-bottom:1px solid var(--mx-line-soft); background:var(--mx-panel); }
.mx-srcbar .grp{ display:flex; align-items:center; gap:4px; flex-wrap:wrap; min-width:0; }
.mx-srcbar .lbl{ font-size:10.5px; color:var(--mx-faint); white-space:nowrap; }
.mx-src-note{ flex-basis:100%; font-size:10.5px; color:#fbbf24; opacity:.9; line-height:1.5; }
/* 详情里的来源块：两列自适应，长值省略号（hover 有 title） */
.mx-md-src{ margin:0 0 12px; padding:8px 10px; border:1px solid var(--mx-line); border-radius:8px;
  background:var(--mx-panel-2); display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:4px 14px; font-size:11px; }
.mx-md-src-row{ display:flex; gap:6px; min-width:0; }
.mx-md-src-row span{ flex:none; color:var(--mx-faint); }
.mx-md-src-row b{ font-weight:600; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-empty{ margin:34px auto; max-width:420px; text-align:center; color:var(--mx-dim); border:1px dashed var(--mx-line); border-radius:12px; padding:26px 18px; }
.mx-empty b{ display:block; font-size:14px; color:var(--mx-text); margin-bottom:6px; }
.mx-empty p{ margin:0 0 12px; font-size:12px; line-height:1.6; }
.mx-btn{ border:1px solid var(--mx-line); background:var(--mx-panel-2); color:var(--mx-text); font:inherit; font-size:12px;
  padding:6px 12px; border-radius:8px; cursor:pointer; transition:all .13s; }
.mx-btn:hover{ border-color:var(--mx-accent); color:var(--mx-accent); }
.mx-btn.danger{ border-color:rgba(251,113,133,.5); color:#fb7185; }
.mx-btn.danger:hover{ background:rgba(251,113,133,.12); }
.mx-btn.ghost{ background:transparent; border-color:transparent; color:var(--mx-dim); }
/* ---- 卡片内部排版打磨（只作用于极简版）----
   目标：标题像「一条要读的内容」，工具按钮退到背景，来源与标签不抢戏。
   全部挂在 .mx-root .mx-cards 下，经典版一个字都不变。 */
.mx-root .mx-cards .mc-v5-card-top{ gap:6px; }
.mx-root .mx-cards .mc-v5-card-tile{ width:22px; height:22px; border-radius:7px; font-size:12px; }
.mx-root .mx-cards .mc-v5-card-kind-name{ font-size:10.5px; letter-spacing:.02em; opacity:.85; }
.mx-root .mx-cards .mc-v5-card-time{ font-size:10.5px; opacity:.66; font-variant-numeric:tabular-nums; }
.mx-root .mx-cards .mc-v5-core,
.mx-root .mx-cards .mc-v5-pin{ font-size:10px; padding:1px 7px; border-radius:999px; opacity:.55; transition:opacity .13s, color .13s; }
.mx-root .mx-cards .mx-cardwrap:hover .mc-v5-core,
.mx-root .mx-cards .mx-cardwrap:hover .mc-v5-pin{ opacity:1; }
.mx-root .mx-cards .mc-v5-card-title{ font-size:14px; font-weight:650; line-height:1.5; letter-spacing:-.01em; margin:2px 0 0; }
.mx-root .mx-cards .mc-v5-card-insight{ margin-top:1px; }
.mx-root .mx-cards .mc-v5-insight-k{ font-size:9.5px; padding:0 5px; border-radius:4px; opacity:.72; }
.mx-root .mx-cards .mc-v5-card-lead{ font-size:11.5px; line-height:1.62; color:var(--mx-dim); }
.mx-root .mx-cards .mc-v5-card-tags{ gap:4px; margin-top:auto; padding-top:6px; }
.mx-root .mx-cards .mc-tag{ font-size:10px; padding:1px 7px; border-radius:999px; border-color:transparent;
  background:rgba(127,127,127,.13); color:var(--mx-dim); }
.mx-root .mx-cards .mc-tag-type{ background:var(--mx-accent-soft); color:var(--mx-text); }
.mx-root .mx-cards .mc-v5-card-foot{ font-size:10px; opacity:.66; }
.mx-root .mx-cards .mc-v5-conn b{ font-variant-numeric:tabular-nums; }
.mx-root .mx-cards .mc-card-del{ opacity:.3; }
.mx-root .mx-cards .mx-cardwrap:hover .mc-card-del{ opacity:.85; }

/* ---- 详情：右侧抽屉（窄屏全屏） ---- */
.mx-sheet-mask{ position:fixed; inset:0; z-index:80; background:rgba(6,8,12,.55); display:flex; justify-content:flex-end; animation:mx-fade .16s ease; }
.mx-sheet{ width:min(760px,100%); height:100%; display:flex; flex-direction:column; background:var(--mx-bg);
  border-left:1px solid var(--mx-line); box-shadow:-18px 0 50px rgba(0,0,0,.35); animation:mx-slide .18s ease; }
.mx-sheet-head{ flex:none; display:flex; align-items:flex-start; gap:10px; padding:12px 16px; border-bottom:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-sheet-head .t{ flex:1; min-width:0; }
.mx-sheet-title{ font-size:15px; font-weight:700; line-height:1.4; overflow-wrap:anywhere; }
.mx-sheet-sub{ margin-top:3px; font-size:11px; color:var(--mx-faint); line-height:1.6; overflow-wrap:anywhere; }
.mx-x{ flex:none; border:0; background:transparent; color:var(--mx-dim); font-size:19px; line-height:1; cursor:pointer; padding:2px 6px; border-radius:6px; }
.mx-x:hover{ color:var(--mx-text); background:var(--mx-panel-2); }
.mx-sheet-body{ flex:1; min-height:0; overflow:auto; padding:16px 18px 28px; }
.mx-sheet-foot{ flex:none; display:flex; align-items:center; gap:8px; padding:10px 16px; border-top:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-sheet-foot .path{ flex:1; min-width:0; font-size:11px; color:var(--mx-faint); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-sheet-foot .path b{ color:var(--mx-dim); font-weight:600; }
/* ---- 详情正文（极简版自己的 Markdown 排版，不复用经典版 .md-doc） ---- */
.mx-md{ font-size:13px; line-height:1.72; color:var(--mx-text); overflow-wrap:anywhere; }
.mx-md p.md-p{ margin:0 0 10px; }
.mx-md .md-h{ display:flex; align-items:center; gap:6px; margin:16px 0 7px; font-weight:700; font-size:13.5px; }
.mx-md .md-h-h1{ font-size:15px; }
.mx-md .md-ico{ flex:none; }
.mx-md ul.md-ul, .mx-md ol.md-ol{ margin:0 0 10px; padding-left:20px; }
.mx-md li{ margin:2px 0; }
.mx-md pre.md-pre{ margin:0 0 10px; padding:10px 12px; border-radius:8px; background:var(--mx-panel-2); border:1px solid var(--mx-line);
  overflow:auto; font-family:ui-monospace,Consolas,Menlo,monospace; font-size:11.5px; line-height:1.6; }
.mx-md .md-callout{ display:flex; gap:7px; margin:0 0 10px; padding:8px 11px; border-radius:8px; font-size:12.5px;
  background:var(--mx-panel-2); border:1px solid var(--mx-line); border-left-width:3px; }
.mx-md .md-c-ok{ border-left-color:#34d399; } .mx-md .md-c-warn{ border-left-color:#fbbf24; }
.mx-md .md-c-bad{ border-left-color:#fb7185; } .mx-md .md-c-info{ border-left-color:#60a5fa; }
.mx-md .md-c-plan{ border-left-color:#a78bfa; } .mx-md .md-c-idea{ border-left-color:#f472b6; }
.mx-md hr.md-hr{ border:0; border-top:1px solid var(--mx-line); margin:14px 0; }
.mx-md a{ color:var(--mx-accent); }
.mx-md code{ padding:1px 4px; border-radius:4px; background:var(--mx-panel-2); font-family:ui-monospace,Consolas,Menlo,monospace; font-size:11.5px; }
.mx-md mark.mc-hl{ background:#fde68a; color:#3b2f00; border-radius:3px; padding:0 2px; }
.mx-graphwrap{ flex:1; min-height:0; display:flex; flex-direction:column; padding:8px 12px 12px; }
.mx-graphwrap .me-graph{ flex:1; min-height:0; }
.mx-flowwrap{ flex:1; min-height:0; display:flex; flex-direction:column; }
.mx-toast{ position:fixed; left:50%; transform:translateX(-50%); top:16px; z-index:120; max-width:88vw;
  padding:8px 16px; border-radius:10px; font-size:12.5px; font-weight:600; color:#fff; background:rgba(20,22,26,.96);
  border-left:3px solid #34d399; box-shadow:0 12px 34px rgba(0,0,0,.42); animation:mx-fade .18s ease; }
.mx-toast.bad{ border-left-color:#fb7185; }
@keyframes mx-fade{ from{ opacity:0 } to{ opacity:1 } }
@keyframes mx-slide{ from{ transform:translateX(22px); opacity:.4 } to{ transform:none; opacity:1 } }
@media (max-width:640px){
  .mx-top{ flex-wrap:wrap; row-gap:8px; }
  .mx-search{ order:3; flex-basis:100%; }
  .mx-sys{ display:none; }
  .mx-sheet{ border-left:0; }
  .mx-sheet-body{ padding:14px 14px 24px; }
}
@media (prefers-reduced-motion: reduce){
  .mx-sheet, .mx-sheet-mask, .mx-toast{ animation:none; transition:none; }
}
`

/** 时间：今天只显示时分，跨年才带年份 —— 极简列表里一眼看新旧。 */
function fmtTime(iso) {
  const t = new Date(iso || 0).getTime()
  if (!t) return ''
  const d = new Date(t)
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
  if (d.toDateString() === now.toDateString()) return hm
  const sameYear = d.getFullYear() === now.getFullYear()
  return (sameYear ? '' : d.getFullYear() + '-') + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm
}

/** 署名归一：与经典版同口径（session:xxx / agent / 空 → deepseek-harness）。 */
function normAgent(sub) {
  const s = String(sub || '')
  const l = s.toLowerCase()
  if (!s || s === 'agent' || s === 'unknown' || s.startsWith('session:')) return 'deepseek-harness'
  if (l.startsWith('claude-code')) return 'claude'
  if (l === 'deepseek harness') return 'deepseek-harness'
  return s.split(':')[0] || 'deepseek-harness'
}

/** 类型标签（知识类型:x / 技能类型:x）→ 只显示「:」后面的标签名。 */
function typeTagOf(tags) {
  const hit = (Array.isArray(tags) ? tags : []).find((x) => /^(知识类型|技能类型):/.test(String(x || '')))
  return hit ? String(hit).replace(/^(知识类型|技能类型):/, '').trim() : ''
}

/**
 * 列表里那两行摘要。
 *
 * 卡片的 summary 有相当一部分是**原样正文开头**（带 `#`、`**`、列表符号、代码标记），
 * 直接铺出来就是「机器输出」——极简版的意义正是把这些噪音收掉。
 * 这里只做纯文本清洗，不渲染 Markdown（列表要的是"一眼看懂"，不是排版）。
 */
function leadOf(card) {
  const raw = String((card && card.summary) || '').trim()
  if (!raw) return '—'
  const s = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')      // 图片
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')    // 链接 → 只留文字
    .replace(/^#{1,6}\s*/gm, '')                // 标题井号
    .replace(/^\s*[-*+]\s+/gm, '')              // 无序列表符号
    .replace(/^\s*\d+[.)]\s+/gm, '')            // 有序列表序号
    .replace(/^>\s?/gm, '')                     // 引用
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, ' ') // 分隔线
    .replace(/\*\*([^*]+)\*\*/g, '$1')          // 粗体
    .replace(/(^|\s)\*([^*]+)\*/g, '$1$2')      // 斜体
    .replace(/`([^`]+)`/g, '$1')                // 行内代码
    .replace(/\s+/g, ' ')
    .trim()
  return s || '—'
}

/** 来源筛选里生效中的条件数（「来源」按钮上的小角标）。 */
function activeSrcCount(f) {
  return Object.values(f || {}).filter(Boolean).length
}

/**
 * 极简版外壳。
 *
 * @param {{lang?:'zh'|'en', inModal?:boolean, uiMode?:'classic'|'minimal',
 *          onSwitchUiMode?:(m:string)=>void}} props
 */
export function MinimalLibrary({ lang = 'zh', inModal = false, uiMode = 'minimal', onSwitchUiMode = null, onSwitchLang = null, kit = null }) {
  const T = MX_TEXT[lang] || MX_TEXT.zh
  /**
   * 共享件由**入口注入**（`kit`），不从 `./index.tsx` import。
   *
   * 为什么要这样：极简版是独立 chunk（web/minimal.js）。如果它 import index.tsx，
   * 构建器会把整个经典版（React 组件 + 全部 CSS + 词典，约 1.3MB）再打一份进 chunk，
   * 拆包反而变成「经典版 2056KB + 极简版 1381KB = 3437KB」——比不拆更糟（实测）。
   * 现在 chunk 只含极简版自己的代码，卡片/图谱/样式表直接复用经典版**已经在内存里**的那份。
   */
  const { CardRow, GraphView, CardsSkeleton, CSS: CLASSIC_CSS, ZH, EN, getApiTarget, stripRepeatedTitle,
    brandIcon, renderMd, splitFrontmatter,
    uiState, patchUiState, putShellCache, readShellCache } = kit || {}
  // 版本错配兜底：极简版 chunk 依靠 app.js 注入的 kit（卡片/图谱/样式表…）。
  // 万一 chunk 被新壳配了旧壳（或反过来），不要白屏 + 一屏 React 报错，直接说清楚。
  if (!CardRow || !GraphView || !CLASSIC_CSS || !renderMd || !splitFrontmatter || !uiState || !patchUiState) {
    return (
      <div style={{ padding: '48px 20px', textAlign: 'center', font: '13px/1.7 system-ui, Segoe UI, sans-serif', color: '#9aa7b4' }}>
        <b style={{ color: '#e6edf3', display: 'block', marginBottom: 6 }}>极简版与当前页面版本不匹配</b>
        <span>请刷新页面；仍然如此说明安装包里的 web/app.js 与 web/minimal.js 不是同一次构建。</span>
      </div>
    )
  }
  /**
   * 宿主接入参数（做给「后面 autokill-purge 也接进来」这类复用场景）：
   *   ?title=<文本>     品牌名（默认「记忆库」）——别把别人的产品硬叫记忆库
   *   ?accent=<#rrggbb> 品牌主色（默认品牌橙）——跟宿主配色走
   *   ?hide=flow,graph  只保留需要的视图（列表页嵌入时把图谱/分流藏掉）
   * 三个参数都只影响**外观与可见性**，不动数据、不动接口。
   */
  const embed = useMemo(() => {
    try {
      const sp = new URLSearchParams(typeof location !== 'undefined' ? location.search : '')
      const title = String(sp.get('title') || '').trim().slice(0, 40)
      const accentRaw = String(sp.get('accent') || '').trim()
      const accent = /^#[0-9a-f]{6}$/i.test(accentRaw) ? accentRaw : ''
      const hide = String(sp.get('hide') || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => x === 'cards' || x === 'flow' || x === 'graph')
      return { title, accent, hide }
    } catch { return { title: '', accent: '', hide: [] } }
  }, [])
  // 图谱（GraphView）用的是经典版那套词条：极简词条优先，其余回落到 ZH/EN，绝不显示裸 key。
  const t = useCallback((k) => {
    const mine = MX_TEXT[lang] || MX_TEXT.zh
    if (mine && mine[k]) return mine[k]
    const dict = lang === 'en' ? EN : ZH
    return (dict && dict[k]) || (ZH && ZH[k]) || k
  }, [lang])

  const boot = useRef(null)
  if (boot.current === null) {
    // 只读一次：首屏数据 + 交接棒（另一套模板上次停在哪）。
    boot.current = { cache: readShellCache(), state: { ...uiState } }
  }
  const cache = boot.current.cache

  // 数据源徽章：云端切换是模块级异步生效的（bootstrapCloudMode / syncConnFromServer），
  // 订阅它们的同步完成事件 —— 否则云端模式下这里会一直写「本地」（骗人）。
  const [cloudOn, setCloudOn] = useState(() => !!getApiTarget())
  useEffect(() => {
    const sync = () => setCloudOn(!!getApiTarget())
    sync()
    try { window.addEventListener('me-cloud-resynced', sync) } catch { /* 非浏览器环境 */ }
    return () => { try { window.removeEventListener('me-cloud-resynced', sync) } catch { /* 忽略 */ } }
  }, [])

  // 深链：?tab=graph&q=xxx（宿主 iframe 与分享链接都可能带）
  const deep = useMemo(() => {
    try {
      const sp = new URLSearchParams(typeof location !== 'undefined' ? location.search : '')
      return { tab: sp.get('tab') || '', q: String(sp.get('q') || '').slice(0, 200) }
    } catch { return { tab: '', q: '' } }
  }, [])

  const [overview, setOverview] = useState(cache ? cache.overview : null)
  // rawCards = 服务端原始结果；cards = 过完来源筛选的结果（本地兜底用）。
  // 分成两层是因为：主干不支持服务端来源过滤（未知参数会被忽略），必须能在已加载结果里再筛一遍，
  // 否则用户点了「机器人 b1」看到的是全库（这比没有筛选更糟）。
  const [rawCards, setRawCards] = useState(cache ? cache.cards : [])
  const [srcFilters, setSrcFilters] = useState(EMPTY_FILTERS)
  const [srcOpen, setSrcOpen] = useState(false)
  const [srcServed, setSrcServed] = useState(true) // 服务端是否真的过滤了
  const cards = useMemo(() => filterCards(rawCards, srcFilters), [rawCards, srcFilters])
  const facets = useMemo(() => collectFacets(rawCards), [rawCards])
  const [total, setTotal] = useState(cache ? cache.total : 0)
  const [loading, setLoading] = useState(!(cache && cache.cards && cache.cards.length))
  const [error, setError] = useState('')
  // 三个视图：卡片 / 图谱 / 分流。深链 ?tab= 都认；从经典版切过来只接 cards/graph（经典版没有分流）。
  // `?hide=` 隐藏的视图不参与初始落点，也不能被深链落过去（否则会白屏在一个不存在的页签上）。
  const canView = (v) => !embed.hide.includes(v)
  const [view, setView] = useState(() => {
    if ((deep.tab === 'graph' || deep.tab === 'flow') && canView(deep.tab)) return deep.tab
    if (canView('cards')) return 'cards'
    return canView('flow') ? 'flow' : 'graph'
  })
  const [visited, setVisited] = useState(() => new Set([view]))
  const [query, setQuery] = useState(() => deep.q || boot.current.state.query || '')
  const [kind, setKind] = useState(() => boot.current.state.kind || 'all')
  const [tag, setTag] = useState(() => boot.current.state.tag || '')
  const [allKinds, setAllKinds] = useState(false)
  // 置顶：与经典版共用同一个 localStorage 键（切模板后置顶状态还是同一份）
  const [pinned, setPinned] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('me-pinned-v5') || '[]')) } catch { return new Set() }
  })
  const togglePin = useCallback((path) => {
    setPinned((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path); else next.add(path)
      try { localStorage.setItem('me-pinned-v5', JSON.stringify([...next])) } catch { /* 隐私模式 */ }
      return next
    })
  }, [])
  const [sheet, setSheet] = useState(() => (boot.current.state.cardPath ? { path: boot.current.state.cardPath, title: '', kind: 'knowledge', status: 'approved', loading: true, text: '', error: '' } : null))
  const [toast, setToast] = useState(null)

  // 卡片上的「连接数」：与经典版同口径（共享标签的张数）。只对已加载的这一页算，
  // O(n²) 在 200 张上是 4 万次比较，忽略不计；不要为了它去多拉一次全库。
  /**
   * 「N 连接」：按**用户标签**倒排桶算，不再是「每张卡跟其余所有卡比一遍」的 O(n²)。
   *
   * · 来源标签全部过滤掉（host:/bot:/person:/session:/memtype: 几乎每张卡都有，
   *   算进去等于所有卡互连 —— Chatbot 真实库上曾经每张卡都显示「84 连接」）；
   * · 命中超过 HOT_TAG 张卡的标签按「热度噪声」跳过：这种标签（比如一个大类的业务标签）
   *   连出来的是「全部都相关」，对用户没有信息量，还会把一次渲染拖成平方级；
   * · 结果仍是「与我有共同有用标签的卡数」，口径与卡片展示的标签一致。
   */
  const connMap = useMemo(() => {
    const HOT_TAG = 60
    const sets = cards.map((c) => ({ path: c.path, set: new Set(userTags(c)) }))
    const buckets = new Map()
    for (const x of sets) {
      for (const t of x.set) {
        let arr = buckets.get(t)
        if (!arr) { arr = []; buckets.set(t, arr) }
        arr.push(x.path)
      }
    }
    const m = {}
    for (const x of sets) {
      let n = 0
      const seen = new Set()
      for (const t of x.set) {
        const arr = buckets.get(t)
        if (!arr || arr.length > HOT_TAG) continue
        for (const p of arr) { if (p !== x.path && !seen.has(p)) { seen.add(p); n++ } }
      }
      m[x.path] = n
    }
    return m
  }, [cards])

  const seqRef = useRef(0)
  const searchTimer = useRef(null)
  const toastTimer = useRef(null)

  const notify = useCallback((ok, msg) => {
    setToast({ ok, msg })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2200)
  }, [])

  /** 拉列表 + 概览。quiet=true 时不出加载态（有缓存时的静默刷新）。 */
  const load = useCallback(async (opts = {}) => {
    const seq = ++seqRef.current
    const q = opts.query !== undefined ? opts.query : query
    const k = opts.kind !== undefined ? opts.kind : kind
    const tg = opts.tag !== undefined ? opts.tag : tag
    const sf = opts.srcFilters !== undefined ? opts.srcFilters : srcFilters
    const quiet = !!opts.quiet
    if (!quiet) { setLoading(true); setError('') }
    try {
      const qs = new URLSearchParams()
      if (k && k !== 'all') qs.set('kind', k)
      if (String(q).trim()) qs.set('q', String(q).trim())
      if (tg) qs.set('tag', tg)
      // 来源筛选：服务端支持的字段先发过去（分支认这些参数；主干会忽略 → 下面本地兜底）
      const extra = filterToQuery(sf)
      for (const key of Object.keys(extra)) qs.set(key, extra[key])
      qs.set('status', 'all')
      // 单页卡数：200 → 150。实测（docs/PERF.md）极简版单屏 200 张时 DOM 8.7k 节点，
      // 是低端机滚动唯一的风险点；150 张仍能铺满 3 列 × 2 屏，滚动更稳。
      qs.set('limit', String(PAGE_LIMIT))
      const [listRes, ovRes] = await Promise.all([
        fetch(`${API}/cards?${qs.toString()}`).then((r) => r.json()).catch(() => null),
        fetch(`${API}/overview`).then((r) => r.json()).catch(() => null),
      ])
      if (seq !== seqRef.current) return // 被更新的一次取代：丢弃旧结果
      if (listRes && listRes.ok) {
        setRawCards(Array.isArray(listRes.cards) ? listRes.cards : [])
        // serverFiltered:true 才是「服务端真按来源过滤了」；主干不回这个字段 → 视作没过滤
        setSrcServed(listRes.serverFiltered === true)
        setTotal(Number(listRes.total) || 0)
        setError('')
      } else if (!quiet) {
        setError((listRes && listRes.error) || 'HTTP')
      }
      if (ovRes && ovRes.ok) setOverview(ovRes)
    } catch (e) {
      if (seq === seqRef.current && !quiet) setError(String((e && e.message) || e))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [query, kind, tag, srcFilters])

  /**
   * 「加载更多」：服务端有 offset 分页（/cards?offset=&limit=），补上这一环才能浏览 1 万+ 张库。
   * 之前只拉一页 150 张就停 —— 超过 150 的卡只能靠搜索/筛选才看得到（这是个功能缺口，不是性能问题）。
   * DOM 控制：卡片用 content-visibility:auto（见 CSS），屏外卡片不参与布局/绘制；
   * 加载到 MORE_HINT 以上时给一句「建议用筛选」的提示，但不强制打断。
   */
  const [loadingMore, setLoadingMore] = useState(false)
  const loadMore = useCallback(async () => {
    if (loadingMore) return
    if (rawCards.length >= total) return
    const mySeq = seqRef.current
    setLoadingMore(true)
    try {
      const qs = new URLSearchParams()
      if (kind && kind !== 'all') qs.set('kind', kind)
      if (String(query).trim()) qs.set('q', String(query).trim())
      if (tag) qs.set('tag', tag)
      const extra = filterToQuery(srcFilters)
      for (const key of Object.keys(extra)) qs.set(key, extra[key])
      qs.set('status', 'all')
      qs.set('limit', String(PAGE_LIMIT))
      qs.set('offset', String(rawCards.length))
      const r = await fetch(`${API}/cards?${qs.toString()}`).then((x) => x.json()).catch(() => null)
      if (mySeq !== seqRef.current) return
      if (r && r.ok) {
        const more = Array.isArray(r.cards) ? r.cards : []
        setRawCards((prev) => {
          const seen = new Set(prev.map((c) => c.path))
          return prev.concat(more.filter((c) => !seen.has(c.path)))
        })
        if (typeof r.total === 'number') setTotal(r.total)
      }
    } finally {
      setLoadingMore(false)
    }
  }, [loadingMore, rawCards.length, total, kind, query, tag, srcFilters])

  // 改来源筛选：先重拉（让服务端有机会过滤），再靠本地兜底把结果收干净
  const applySrc = (next) => {
    setSrcFilters(next)
    load({ srcFilters: next })
  }
  const toggleSrc = (key, value) => {
    const cur = srcFilters[key]
    applySrc({ ...srcFilters, [key]: cur === value ? '' : value })
  }

  /**
   * 回填来源标签（Chatbot §4.5 的管理能力）。
   * 接口在 wip/source-governance 分支；主干没有这个路由 → 提示而不是静默失败。
   * 两段式：先 dryRun 拿统计 → 人确认 → 再执行（与需求一致，不替你直接改库）。
   */
  const [retagBusy, setRetagBusy] = useState(false)
  const runRetag = async () => {
    if (retagBusy) return
    setRetagBusy(true)
    try {
      const post = (body) => fetch(`${API}/cards/retag`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((x) => x.json()).catch(() => null)
      const preview = await post({ dryRun: true })
      if (!preview || preview.ok !== true) {
        // 主干没有这个路由时服务端会回「未知接口」/404 —— 对用户来说等于「这个后端不支持」，
        // 直接说人话，别把内部错误码丢给用户。
        const detail = String((preview && preview.error) || '')
        notify(false, /未知接口|unknown|not found|404/i.test(detail) || !detail ? T.retagUnsupported : detail)
        return
      }
      const changed = Number(preview.changed ?? preview.matched ?? 0)
      if (!changed) { notify(true, T.retagEmpty); return }
      const ask = lang !== 'zh' ? `Backfill source tags on ${changed} card(s)?` : `将回填 ${changed} 张卡的来源标签，继续？`
      if (typeof window !== 'undefined' && !window.confirm(ask)) return
      const done = await post({ dryRun: false })
      if (done && done.ok !== false) {
        const n = Number(done.changed ?? done.done ?? changed)
        notify(true, lang === 'zh' ? '已回填 ' + n + ' 张' : 'Backfilled ' + n + ' card(s)')
        load({ quiet: true })
      } else {
        notify(false, (done && done.error) || T.retagUnsupported)
      }
    } finally { setRetagBusy(false) }
  }

  // 首屏：有缓存就先用缓存铺满（白屏=0ms），再静默重取一次真数据。
  useEffect(() => {
    load({ quiet: !!(cache && cache.cards && cache.cards.length) })
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current)
      if (toastTimer.current) clearTimeout(toastTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 缓存给另一套模板的是**未筛选**的结果（否则切回经典版会只剩筛选后的那几张）
  useEffect(() => { putShellCache({ overview, cards: rawCards, total }) }, [overview, rawCards, total])
  // 打开中的卡片也是交接棒的一部分
  useEffect(() => { patchUiState({ cardPath: sheet ? sheet.path : null }) }, [sheet])

  const onSearch = (value) => {
    setQuery(value)
    patchUiState({ query: value })
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => load({ query: value }), 180)
  }

  const pickKind = (k) => {
    const next = k || 'all'
    setKind(next)
    patchUiState({ kind: next, tag: '' })
    if (next !== kind) setTag('')
    load({ kind: next, tag: '' })
  }

  const clearFilters = () => {
    setKind('all'); setTag(''); setQuery(''); setSrcFilters(EMPTY_FILTERS)
    patchUiState({ kind: 'all', tag: '', query: '' })
    load({ kind: 'all', tag: '', query: '', srcFilters: EMPTY_FILTERS })
  }

  // 点卡片上的标签芯片 → 按标签筛（与经典版同一套口径：选中「知识类型/技能类型」时把 kind 放宽到 all，
  // 否则 kind 芯片卡在某个形态上会直接筛空）
  const pickTag = (raw) => {
    const next = String(raw || '')
    const active = tag === next ? '' : next
    setTag(active)
    patchUiState({ tag: active })
    if (active && active.indexOf('知识类型:') === 0 && kind !== 'all') {
      setKind('all')
      patchUiState({ kind: 'all' })
      load({ kind: 'all', tag: active })
      return
    }
    load({ tag: active })
  }

  // 置顶/取消核心：调的是经典版同一批接口，成功后静默刷新这一页
  const changeKind = async (path, nextKind) => {
    if (!path || !nextKind) return
    try {
      const r = await fetch(`${API}/card-kind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, kind: nextKind }),
      }).then((x) => x.json()).catch(() => null)
      if (r && r.ok) {
        setRawCards((prev) => prev.map((c) => (c.path === path ? { ...c, kind: r.kind || nextKind } : c)))
        notify(true, nextKind === 'core' ? '已设为核心记忆' : '已取消核心记忆')
        load({ quiet: true })
      } else notify(false, (r && r.error) || '设置失败')
    } catch (e) { notify(false, (e && e.message) || '设置失败') }
  }

  const goView = (v) => {
    setView(v)
    setVisited((s) => (s.has(v) ? s : new Set(s).add(v)))
    patchUiState({ view: v })
  }

  // 分流视图里点列头的「→」：按分列维度把条件带回卡片视图（同一份数据 + 同一条筛选链路）
  const openColumnInList = (dim, key) => {
    if (dim === 'scene') {
      const scene = key === 'group' || key === 'private' ? key : ''
      applySrc({ ...srcFilters, scene })
      goView('cards')
      return
    }
    if (dim === 'bot') {
      const bot = key && key !== 'unknown' ? key : ''
      applySrc({ ...srcFilters, bot })
      goView('cards')
      return
    }
    pickKind(key)
    goView('cards')
  }

  /** 打开详情。图谱节点只会给 {path,title} —— 照样能开。 */
  const openCard = useCallback(async (card) => {
    const path = card && (card.path || card.id)
    if (!path) return
    const status = card.status || 'approved'
    // 把整张卡带上（tags/source/updated/submittedBy）：详情里的「来源」块直接从这里解析，
    // 不额外发请求；只有恢复到「只知道 path」的场景才没有来源信息。
    setSheet({ ...(card || {}), path, title: card.title || '', kind: card.kind || 'knowledge', status, loading: true, text: '', error: '' })
    try {
      const qs = '?path=' + encodeURIComponent(path) + (status !== 'approved' ? '&status=' + encodeURIComponent(status) : '')
      const r = await fetch(`${API}/card${qs}`).then((x) => x.json()).catch(() => null)
      setSheet((s) => {
        if (!s || s.path !== path) return s
        if (r && r.ok) return { ...s, loading: false, text: String(r.text || ''), status: r.status || s.status }
        return { ...s, loading: false, error: (r && r.error) || 'HTTP' }
      })
    } catch (e) {
      setSheet((s) => (s && s.path === path ? { ...s, loading: false, error: String((e && e.message) || e) } : s))
    }
  }, [])

  // 恢复上一次打开着的卡片（从经典版切过来时阅读器不会凭空消失）
  useEffect(() => {
    if (boot.current.state.cardPath && !sheet) openCard({ path: boot.current.state.cardPath })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const dropOne = (path) => {
    setRawCards((prev) => prev.filter((c) => c.path !== path))
    setTotal((n) => Math.max(0, n - 1))
  }

  /** 真正删除（不再二次确认：卡片行的删除按钮自己已经确认过，详情里的按钮也确认过）。 */
  const doDelete = async (path) => {
    if (!path) return
    try {
      const r = await fetch(`${API}/delete?path=${encodeURIComponent(path)}`).then((x) => x.json()).catch(() => null)
      if (r && r.ok) {
        dropOne(path)
        setSheet((s) => (s && s.path === path ? null : s))
        notify(true, T.delOk)
        load({ quiet: true })
      } else notify(false, (r && r.error) || T.delFail)
    } catch (e) { notify(false, (e && e.message) || T.delFail) }
  }

  // 卡片行传进来的 onDelete：经典版 CardRow 内部已经 window.confirm 过，这里不要再确认一次。
  const deleteCard = (path) => { doDelete(path) }

  // 详情抽屉里的删除：这里是**我们的**按钮，要自己确认。
  const removeCard = async (path) => {
    if (!path) return
    if (typeof window !== 'undefined' && !window.confirm(T.delConfirm)) return
    await doDelete(path)
  }

  const archiveCard = async (path) => {
    if (!path) return
    if (typeof window !== 'undefined' && !window.confirm(T.archiveConfirm)) return
    try {
      const r = await fetch(`${API}/cards/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'archive', paths: [path], dryRun: false }),
      }).then((x) => x.json()).catch(() => null)
      if (r && r.ok && !(Array.isArray(r.failed) && r.failed.length)) {
        dropOne(path)
        setSheet((s) => (s && s.path === path ? null : s))
        notify(true, T.archiveOk)
        load({ quiet: true })
      } else {
        const why = r && Array.isArray(r.failed) && r.failed[0] ? r.failed[0].reason : (r && r.error)
        notify(false, why || T.archiveFail)
      }
    } catch (e) { notify(false, (e && e.message) || T.archiveFail) }
  }

  // Esc 关详情
  useEffect(() => {
    if (!sheet) return undefined
    const onKey = (e) => { if (e && e.key === 'Escape') setSheet(null) }
    try { window.addEventListener('keydown', onKey) } catch { /* 忽略 */ }
    return () => { try { window.removeEventListener('keydown', onKey) } catch { /* 忽略 */ } }
  }, [sheet])

  // ---- 详情正文：frontmatter 拆掉再渲染，标题不重复显示 ----
  const sheetBody = useMemo(() => {
    if (!sheet || !sheet.text) return { html: '', meta: [] }
    const { meta, body } = splitFrontmatter(sheet.text)
    // 与经典版同一个口径：正文首行标题和卡片标题重复就去掉（不在详情里再念一遍标题）
    const clean = stripRepeatedTitle(body || '', sheet.title || '')
    return { html: renderMd(clean), meta }
  }, [sheet])

  // ---- 详情里的「来源」块：列出卡片能解析出来的全部来源字段（完整值，不脱敏） ----
  const sheetSrcRows = useMemo(() => {
    if (!sheet) return []
    const src = parseSource(sheet)
    const labelOf = {
      hostId: T.srcHostId, bot: T.srcBot, platform: T.srcPlatform, agent: T.srcAgent,
      person: T.srcPerson, nick: T.srcNick, session: T.srcSession, scope: T.srcScope,
      visibility: T.srcVisibility, group: T.srcGroup, replyTo: T.srcReply, memtype: T.srcMemtype,
    }
    return Object.keys(labelOf)
      .filter((k) => src[k])
      .map((k) => [labelOf[k], String(src[k])])
  }, [sheet, T])

  const kinds = allKinds ? KIND_IDS : KIND_PRIMARY
  const byKind = (overview && overview.byKind) || {}
  const knownTotal = Number(overview && overview.total)
  // 顶栏那枚「本地 · v…」：优先插件版本（= 磁盘上装的这份），没有再退回运行版本。
  const version = (overview && (overview.pkgVersion || overview.version)) || ''
  const hasNarrowing = !!(String(query || '').trim() || tag || (kind && kind !== 'all'))

  return (
    <div
      className="mx-root memory-eternal-root me-v5"
      data-skin="default"
      data-ui-mode="minimal"
      style={embed.accent ? { '--mx-accent': embed.accent, '--mx-accent-soft': embed.accent + '26' } : undefined}
    >
      {/* 卡片区 1:1 用经典版：同一份样式表（卡片 / 网格 / 皮肤变量都在里面）。只注入一次。
          ⚠ 顺序不能反：极简版对卡片/网格的覆盖（规范：360px 最小宽、16 间距、16/18 内边距…）
          必须排在经典 CSS **之后**，否则同特异性下会被经典版规则覆盖（实测被压回 297px/11px）。 */}
      <style>{CLASSIC_CSS}</style>
      <style>{MX_CSS}</style>

      {/* 顶部栏：LOGO + 记忆库 + [经典版|极简版] + 搜索 + 本地 · 版本 */}
      <header className="mx-top">
        <span className="mx-brand">
          <img className="mx-logo" src={brandIcon} alt="" />
          <span className="mx-brandname">{embed.title || T.brand}</span>
        </span>
        <UiModeSwitch mode={uiMode} onSwitch={onSwitchUiMode} lang={lang} hint={T.modeHint} />
        {/* issue #73：语言切换紧挨着界面模式切换 —— 极简版同样要能切语言 */}
        {onSwitchLang ? <LangSwitch lang={lang} onSwitch={onSwitchLang} hint={T.langHint} compact /> : null}
        <label className="mx-search">
          <svg className="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="7" cy="7" r="4.4" /><path d="M10.4 10.4 14 14" strokeLinecap="round" /></svg>
          <input
            type="text"
            value={query}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={T.search}
            aria-label={T.search}
            spellCheck="false"
          />
        </label>
        <span className="mx-sys" title={cloudOn ? T.cloud : T.local}>
          <i />
          {cloudOn ? T.cloud : T.local}{version ? ' · v' + String(version).replace(/^v/, '') : ''}
        </span>
      </header>

      {/* 视图 + 类型筛选 */}
      <div className="mx-bar">
        <div className="mx-seg" role="tablist" aria-label={embed.title || T.brand}>
          {[
            ['cards', '🗂️', T.viewCards],
            ['flow', '🔀', T.viewFlow],
            ['graph', '🕸️', T.viewGraph],
          ].filter(([k]) => canView(k)).map(([k, ico, label]) => (
            <button key={k} type="button" role="tab" data-view={k} aria-selected={view === k}
              className={'mx-segbtn' + (view === k ? ' on' : '')} onClick={() => goView(k)}>
              <span className="ico" aria-hidden="true">{ico}</span>{label}
            </button>
          ))}
        </div>
        {view === 'cards' && (
          <>
            <span className="mx-div" />
            <button type="button" className={'mx-chip' + (kind === 'all' ? ' on' : '')} onClick={() => pickKind('all')}>{T.kAll}<span className="mx-chip-n">{Number.isFinite(knownTotal) ? knownTotal : total}</span></button>
            {kinds.map((k) => (
              <button key={k} type="button" className={'mx-chip' + (kind === k ? ' on' : '')} onClick={() => pickKind(k)}>
                {T[T_LABEL_KEY[k]] || k}<span className="mx-chip-n">{byKind[k] ?? 0}</span>
              </button>
            ))}
            <button type="button" className="mx-chip" onClick={() => setAllKinds((v) => !v)}>{allKinds ? T.fewer : T.more}</button>
            {/* 来源筛选入口：Chatbot §5「按机器人 / 人 / 会话 / 群聊私聊筛」。
                不依赖后端版本：面板里的候选值来自已加载卡片解析出的来源标签。 */}
            <button
              type="button"
              className={'mx-chip' + (hasFilters(srcFilters) ? ' on' : '')}
              onClick={() => setSrcOpen((v) => !v)}
              aria-expanded={srcOpen}
              title={T.sourcePanel}
            >{T.source}{hasFilters(srcFilters) ? ' · ' + activeSrcCount(srcFilters) : ''}</button>
            {tag && <button type="button" className="mx-chip on" onClick={() => { setTag(''); patchUiState({ tag: '' }); load({ tag: '' }) }}>{tag} ✕</button>}
            <span className="mx-count">{cards.length}{(Math.max(knownTotal || 0, total || 0, cards.length)) ? ' / ' + Math.max(knownTotal || 0, total || 0, cards.length) : ''} {T.cardsUnit}</span>
          </>
        )}
      </div>

      {/* 来源筛选面板（展开在筛选条下面，不做浮层：窄屏也能用、不会被裁） */}
      {view === 'cards' && srcOpen && (
        <div className="mx-srcbar">
          {[
            ['bot', T.fBot, facets.bot || []],
            ['person', T.fPerson, facets.person || []],
            ['session', T.fSession, facets.session || []],
            ['memtype', T.fMemtype, facets.memtype || []],
          ].map(([key, label, list]) => (
            <div className="grp" key={key}>
              <span className="lbl">{label}</span>
              {list.length === 0 ? <span className="lbl">—</span> : list.slice(0, 8).map((x) => (
                <button key={x.value} type="button" className={'mx-chip' + (srcFilters[key] === x.value ? ' on' : '')}
                  title={x.value} onClick={() => toggleSrc(key, x.value)}>{maskId(x.value)}<span className="mx-chip-n">{x.n}</span></button>
              ))}
            </div>
          ))}
          <div className="grp">
            <span className="lbl">{T.fScene}</span>
            {[['group', T.sceneGroup], ['private', T.scenePrivate]].map(([v, label]) => (
              <button key={v} type="button" className={'mx-chip' + (srcFilters.scene === v ? ' on' : '')} onClick={() => toggleSrc('scene', v)}>{label}</button>
            ))}
          </div>
          {hasFilters(srcFilters) && (
            <button type="button" className="mx-chip" onClick={() => applySrc({ ...EMPTY_FILTERS })}>{T.clearSrc} ✕</button>
          )}
          <span style={{ flex: 1 }} />
          {/* 回填来源（Chatbot §4.5 的管理能力）：分支才有这个接口，主干会优雅提示 */}
          <button type="button" className="mx-btn ghost" style={{ padding: '3px 8px', fontSize: 11 }} onClick={runRetag}>{retagBusy ? T.retagPreviewing : T.retag}</button>
          {!facets.bot.length && !facets.person.length && !facets.session.length && (
            <span className="mx-src-note">{T.noSource}</span>
          )}
          {hasFilters(srcFilters) && !srcServed && <span className="mx-src-note">{T.localFilter}</span>}
        </div>
      )}

      <div className="mx-main">
        {/* 卡片区：1:1 经典版（同一份 CSS + 同一个 CardRow + 同一个 .mc-grid）。
            样式来自 CLASSIC_CSS 注入的 style 标签，这里不再有自己的卡片样式。 */}
        <div className="mx-cards" style={{ display: view === 'cards' ? 'block' : 'none' }}>
          {loading && !cards.length ? (
            <CardsSkeleton n={8} />
          ) : error && !cards.length ? (
            <div className="mx-empty">
              <b>⚠ {T.errorPrefix}</b>
              <p>{error}</p>
              <button type="button" className="mx-btn" onClick={() => load()}>{T.retry}</button>
            </div>
          ) : !cards.length ? (
            <div className="mx-empty">
              <b>{hasNarrowing ? T.noMatchTitle : T.emptyTitle}</b>
              <p>{hasNarrowing ? T.noMatchHint : T.emptyHint}</p>
              {hasNarrowing && <button type="button" className="mx-btn" onClick={clearFilters}>{T.clear}</button>}
            </div>
          ) : (
            <>
              <div className="mc-grid">
                {cards.map((card) => {
                  // 来源固定两行（规范 §6）：场景 · 发送者 · 机器人 / QQ · 会话|群
                  const srcLine = cardSourceLines(card, { zh: lang === 'zh' })
                  // 卡片上**不渲染来源标签**（规范 §7：不许出现 #host:bot_… / #memtype:daily），
                  // 但详情仍用原始 card（完整来源在详情里看）。这里只换一份投影给 CardRow。
                  const cardView = { ...card, tags: userTags(card) }
                  return (
                    <div className="mx-cardwrap" key={card.path}>
                      <CardRow
                        card={cardView}
                        t={t}
                        query={query.trim()}
                        onOpen={openCard}
                        onDelete={deleteCard}
                        onTagClick={pickTag}
                        pinned={pinned.has(card.path)}
                        onPin={togglePin}
                        onCore={changeKind}
                        links={connMap[card.path] || 0}
                      />
                      {/* 来源：有来源数据才占位（老库/未写来源标签时保持「和经典版一样」的观感）。
                          title 放完整串（含完整 session / person），卡片上只显示末尾 id —— 规范 §7。 */}
                      {srcLine.has && (
                        <div className="mx-src" title={[srcLine.line1Text, srcLine.line2Text].filter(Boolean).join(' / ')}>
                          <div className="mx-src-l1">
                            {srcLine.scopeLabel && (
                              <span className={'mx-src-scope ' + srcLine.tone}>
                                <span aria-hidden="true">{srcLine.tone === 'private' ? '💬' : '👥'}</span> {srcLine.scopeLabel}
                              </span>
                            )}
                            {srcLine.person && <><span className="mx-src-sep">·</span><b>{srcLine.person}</b></>}
                            {srcLine.bot && <><span className="mx-src-sep">·</span><span>{srcLine.bot}</span></>}
                          </div>
                          {srcLine.line2.length > 0 && (
                            <div className="mx-src-l2">
                              {srcLine.line2.map((seg, i) => (
                                <span key={seg} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                  {i > 0 && <span className="mx-src-sep">·</span>}
                                  <span>{seg}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {cards.length < total && (
                <div className="mx-more">
                  {/* 硬上限：追加到 MORE_HINT（600）张就不再无限追加 —— 实测 750 张时堆 27MB、
                      追加瞬间有一次 ~75ms 长任务；到量后引导用筛选，避免「越滚越卡」。 */}
                  {cards.length < MORE_HINT ? (
                    <button type="button" className="mx-btn" onClick={loadMore} disabled={loadingMore}>
                      {loadingMore
                        ? (lang === 'zh' ? '加载中…' : 'Loading…')
                        : (lang === 'zh' ? '加载更多（还有 ' + Math.max(0, total - cards.length) + ' 张）' : 'Load more (' + Math.max(0, total - cards.length) + ' left)')}
                    </button>
                  ) : (
                    <button type="button" className="mx-btn ghost" onClick={() => load()}>
                      {lang === 'zh' ? '回到第一页（' + PAGE_LIMIT + ' 张）' : 'Back to first page (' + PAGE_LIMIT + ')'}
                    </button>
                  )}
                  <span className="mx-more-n">{cards.length} / {total}</span>
                  {cards.length >= MORE_HINT && (
                    <span className="mx-more-hint">
                      {lang === 'zh' ? '已到浏览上限，继续请用搜索 / 类型 / 来源筛选（这样不会越滚越卡）' : 'Browsing cap reached — narrow with search / type / source filters'}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* 分流视图：把当前筛选结果按类型分成几大列（流程图形态），懒挂载。
            数据用**已经加载的 cards**，不额外发请求；列里放不下时由列头「→」跳回列表并按该类型筛。 */}
        <div className="mx-flowwrap" style={{ display: view === 'flow' ? 'flex' : 'none' }}>
          {visited.has('flow') && (
            <FlowView cards={cards} t={t} lang={lang} onOpen={openCard} onPick={openColumnInList} />
          )}
        </div>

        {/* 知识图谱：复用经典版 GraphView（懒挂载，不进这个 tab 就不加载） */}
        <div className="mx-graphwrap" style={{ display: view === 'graph' ? 'flex' : 'none' }}>
          {visited.has('graph') && (
            <GraphView
              t={t}
              onOpen={openCard}
              all={false}
              onAllChange={() => {}}
              onMutate={() => load({ quiet: true })}
              active={view === 'graph'}
              visible={view === 'graph'}
              skin="default"
              maxNodes={300}
            />
          )}
        </div>
      </div>

      {/* 详情抽屉 */}
      {sheet && (
        <div className="mx-sheet-mask" onClick={() => setSheet(null)}>
          <div className="mx-sheet" role="dialog" aria-modal="true" aria-label={sheet.title || T.open} onClick={(e) => e.stopPropagation()}>
            <div className="mx-sheet-head">
              <div className="t">
                <div className="mx-sheet-title">{sheet.title || (sheet.loading ? T.loading : '(untitled)')}</div>
                <div className="mx-sheet-sub">
                  {KIND_EMOJI[sheet.kind] || '📎'} {T[T_LABEL_KEY[sheet.kind] || 'kOther'] || sheet.kind}
                  {sheet.kind === 'core' ? ' · ⭐ ' + T.srcCore : ''}
                  {sheet.status && sheet.status !== 'approved' ? ' · ' + (sheet.status === 'pending' ? T.pending : T.rejected) : ''}
                  {sheet.updated ? ' · ' + fmtTime(sheet.updated) : ''}
                  {sheetBody.meta && sheetBody.meta.length ? ' · ' + sheetBody.meta.length + ' meta' : ''}
                </div>
              </div>
              <button type="button" className="mx-x" onClick={() => setSheet(null)} title={T.close} aria-label={T.close}>×</button>
            </div>
            <div className="mx-sheet-body">
              {/* 来源块（Chatbot §3「详情必须信息」）：有来源字段就列出来，QQ/会话这里显示完整值，
                  列表里才脱敏（§6「QQ 号可脱敏展示，详情可看完整」）。 */}
              {sheetSrcRows.length > 0 && (
                <div className="mx-md-src" aria-label={T.source}>
                  {sheetSrcRows.map(([label, value]) => (
                    <div className="mx-md-src-row" key={label}>
                      <span>{label}</span><b title={value}>{value}</b>
                    </div>
                  ))}
                </div>
              )}
              {sheet.loading ? (
                <div className="mx-md"><p className="md-p" style={{ opacity: 0.6 }}>{T.loading}</p></div>
              ) : sheet.error ? (
                <div className="mx-empty">
                  <b>⚠ {T.errorPrefix}</b>
                  <p>{sheet.error}</p>
                  <button type="button" className="mx-btn" onClick={() => openCard({ path: sheet.path, title: sheet.title, kind: sheet.kind, status: sheet.status })}>{T.retry}</button>
                </div>
              ) : (
                <div className="mx-md" dangerouslySetInnerHTML={{ __html: sheetBody.html || '<p class="md-p">—</p>' }} />
              )}
            </div>
            <div className="mx-sheet-foot">
              <span className="path" title={sheet.path}><b>{T.source}</b> {sheet.path}</span>
              <button
                type="button"
                className="mx-btn ghost"
                onClick={async () => {
                  try { await navigator.clipboard.writeText(String(sheet.path || '')); notify(true, T.copied) } catch { /* 剪贴板不可用 */ }
                }}
              >{T.copyPath}</button>
              <button type="button" className="mx-btn" onClick={() => archiveCard(sheet.path)}>{T.archive}</button>
              <button type="button" className="mx-btn danger" onClick={() => removeCard(sheet.path)}>{T.del}</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={'mx-toast' + (toast.ok ? '' : ' bad')}>{toast.ok ? '✓ ' : '⚠ '}{toast.msg}</div>}
    </div>
  )
}

export default MinimalLibrary
