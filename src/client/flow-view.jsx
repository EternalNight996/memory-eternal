// 记忆核心 · 分流视图（Flow View）
//
// 业主 2026-12-02 的原话：「整个 UI 全屏展开密密麻麻，影响体验；知识卡片要不设计一个分流式的流程图，
// 分几大列分类，类似图谱一样做成新视图」。所以：
//   · 它是一个**新视图**（和「卡片 / 分流 / 图谱」并列），不改卡片视图、不改图谱；
//   · 形态是「流程图」：左上「源」→ 一条总线 → 分叉到几大列 → 每列一列纵向卡片流；
//   · 每列独立滚动、单列限流（默认 60 张），列头点「→」一键跳回列表并按该列条件筛 —— 不让人再滚 1 万张。
//
// 分列维度可切（2026-12-02 追加）：类型 / 场景（群聊·私聊）/ 机器人。
// 场景与机器人来自 source-view.js 的解析层（主干从 tags 解析、分支用结构化 source），
// 所以这两个维度**不依赖后端版本**；没有来源数据的卡统一落到「未标注」列，不会丢卡。
//
// 为什么走线用 SVG 而不是 CSS 拼：列数是动态的。viewBox=0 0 100 52 的百分比坐标 +
// preserveAspectRatio=none + vector-effect=non-scaling-stroke，列数变了走线自动对齐，
// 不依赖任何测量（不需要 ResizeObserver，首帧不会闪）。

import React, { useMemo, useState } from 'react'
import { parseSource, sceneLabel, maskId } from './source-view.js'

// 与经典版同色（卡片上的类型色）：两套视图对同一个类型必须是同一个颜色，否则像是两套数据。
const KIND_COLORS = {
  core: '#ff7a45', skill: '#8ba4f7', project: '#60a5fa', knowledge: '#34d399',
  content: '#fbbf24', prompt: '#c084fc', business: '#f472b6', tool: '#22b8cf',
  mistake: '#fb7185', other: '#8ca0b3',
}
const KIND_EMOJI = { core: '⭐', skill: '🧩', project: '📁', knowledge: '📚', content: '📝', prompt: '💬', business: '💼', tool: '🔧', mistake: '⚠️', other: '📎' }
// 列的先后顺序 = 认知顺序：核心 → 项目 → 知识 → 技能 → 内容 → 其余
const KIND_ORDER = ['core', 'project', 'knowledge', 'skill', 'content', 'prompt', 'business', 'tool', 'mistake', 'other']
const LABEL_KEY = { core: 'kCore', project: 'kProject', knowledge: 'kKnowledge', skill: 'kSkill', content: 'kContent', prompt: 'kPrompt', business: 'kBusiness', tool: 'kTool', mistake: 'kMistake', other: 'kOther' }

// 机器人维度：按 id 哈希取色（同一个 bot 永远同一个颜色），不用随机
const BOT_PALETTE = ['#60a5fa', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#22b8cf', '#fb7185', '#c084fc']
const botColor = (id) => {
  const s = String(id || '')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973
  return BOT_PALETTE[h % BOT_PALETTE.length]
}

const SCENE_ORDER = ['group', 'private', 'unknown']
const SCENE_COLORS = { group: '#60a5fa', private: '#fbbf24', unknown: '#8ca0b3' }
const SCENE_EMOJI = { group: '👥', private: '🔒', unknown: '❓' }

const PER_COLUMN = 60
const DIM_KEY = 'me-mx-flow-group'
const DIMENSIONS = ['kind', 'scene', 'bot']

const FLOW_CSS = `
.mxf{ flex:1; min-height:0; display:flex; flex-direction:column; padding:6px 12px 12px; }
/* 顶部：源节点 + 分流水管走线 */
.mxf-top{ flex:none; position:relative; display:flex; align-items:center; gap:10px; height:52px; padding:0 2px; }
.mxf-src{ position:relative; z-index:2; flex:none; display:inline-flex; align-items:center; gap:6px;
  padding:5px 12px; border-radius:999px; border:1px solid var(--mx-line); background:var(--mx-panel);
  font-size:12px; font-weight:650; color:var(--mx-text); white-space:nowrap; }
.mxf-src i{ width:8px; height:8px; border-radius:50%; background:var(--mx-accent); flex:none; }
.mxf-svg{ position:absolute; left:0; right:0; top:0; height:52px; width:100%; overflow:visible; pointer-events:none; }
.mxf-svg path{ fill:none; stroke-width:1.2; }
.mxf-svg .bus{ stroke:var(--mx-line); stroke-width:1.4; }
.mxf-svg .dot{ stroke:none; }
/* 分列维度切换（类型 / 场景 / 机器人） */
.mxf-dims{ position:relative; z-index:2; flex:none; display:inline-flex; gap:2px; padding:2px;
  border-radius:9px; border:1px solid var(--mx-line); background:var(--mx-panel-2); }
.mxf-dim{ border:0; background:transparent; color:var(--mx-dim); font:inherit; font-size:11.5px; font-weight:600;
  padding:3px 9px; border-radius:7px; cursor:pointer; white-space:nowrap; }
.mxf-dim:hover{ color:var(--mx-text); }
.mxf-dim.on{ background:var(--mx-panel); color:var(--mx-text); box-shadow:0 1px 3px rgba(0,0,0,.25); }
.mxf-hint{ position:relative; z-index:2; margin-left:auto; font-size:10.5px; color:var(--mx-faint); white-space:nowrap; }
/* 列区：横向可滚（列多时），每列独立纵向滚动 */
.mxf-cols{ flex:1; min-height:0; display:grid; grid-auto-flow:column; grid-auto-columns:minmax(164px, 1fr);
  gap:10px; overflow-x:auto; overflow-y:hidden; padding-bottom:2px; }
.mxf-col{ display:flex; flex-direction:column; min-width:0; min-height:0;
  border:1px solid var(--mx-line); border-radius:11px; background:var(--mx-panel); overflow:hidden; }
.mxf-head{ flex:none; display:flex; align-items:center; gap:6px; padding:7px 9px; border-bottom:1px solid var(--mx-line-soft);
  background:linear-gradient(180deg, var(--mx-panel-2), var(--mx-panel)); min-width:0; }
.mxf-head .ico{ flex:none; font-size:13px; line-height:1; }
.mxf-head .nm{ flex:1; min-width:0; font-size:12px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mxf-head .n{ flex:none; font-size:10.5px; color:var(--mx-dim); font-variant-numeric:tabular-nums;
  padding:0 6px; border-radius:999px; background:rgba(127,127,127,.14); }
.mxf-head .jump{ flex:none; border:0; background:transparent; color:var(--mx-faint); cursor:pointer; font-size:12px;
  padding:1px 3px; border-radius:5px; }
.mxf-head .jump:hover{ color:var(--mx-accent); background:var(--mx-accent-soft); }
.mxf-list{ flex:1; min-height:0; overflow-y:auto; padding:6px; display:flex; flex-direction:column; gap:5px; }
/* 必须 flex:0 0 auto：滚动容器（overflow:auto）里 flex 列的自动最小尺寸是 0，
   默认 flex-shrink:1 会把几十张卡压成十几像素、标题全被裁掉（踩过两次，别再删）。 */
.mxf-list > *{ flex:0 0 auto; }
.mxf-card{ position:relative; display:block; width:100%; text-align:left; cursor:pointer;
  /* 屏外卡片不参与布局/绘制：分流列最多 60 张 × 7 列，大库上滚动更稳（同极简版卡片列表的做法） */
  content-visibility:auto; contain-intrinsic-size:auto 47px;
  padding:6px 8px 6px 10px; border-radius:8px; border:1px solid var(--mx-line-soft);
  background:var(--mx-panel-2); color:inherit; font:inherit; overflow:hidden; }
.mxf-card::before{ content:''; position:absolute; left:0; top:0; bottom:0; width:2px; background:var(--c, var(--mx-accent)); opacity:.85; }
.mxf-card:hover{ border-color:var(--mx-accent); background:var(--mx-panel); }
.mxf-card:focus-visible{ outline:2px solid var(--mx-accent); outline-offset:1px; }
.mxf-card .t{ font-size:12px; font-weight:600; line-height:1.35; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.mxf-card .m{ margin-top:2px; font-size:10px; color:var(--mx-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mxf-card .badge{ display:inline-block; margin-left:4px; padding:0 5px; border-radius:999px; border:1px solid currentColor; font-size:9.5px; }
.mxf-card .badge.pending{ color:#fbbf24; }
.mxf-card .badge.rejected{ color:#fb7185; }
.mxf-more{ flex:none; margin:2px 6px 6px; border:1px dashed var(--mx-line); border-radius:8px; background:transparent;
  color:var(--mx-dim); font:inherit; font-size:10.5px; padding:4px 6px; cursor:pointer; }
.mxf-more:hover{ color:var(--mx-accent); border-color:var(--mx-accent); }
.mxf-empty{ padding:14px 8px; text-align:center; color:var(--mx-faint); font-size:11px; }
.mxf-none{ margin:30px auto; max-width:420px; text-align:center; color:var(--mx-dim);
  border:1px dashed var(--mx-line); border-radius:12px; padding:24px 18px; font-size:12px; line-height:1.6; }
`

/** 时间：今天只给时分，跨年才带年份（与极简版其它视图同口径）。 */
function fmtTime(iso) {
  const t = new Date(iso || 0).getTime()
  if (!t) return ''
  const d = new Date(t)
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
  if (d.toDateString() === now.toDateString()) return hm
  return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '-') + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm
}

function agentOf(card) {
  const s = String((card && card.submittedBy) || '')
  const l = s.toLowerCase()
  if (!s || s === 'agent' || s === 'unknown' || s.startsWith('session:')) return 'deepseek-harness'
  if (l.startsWith('claude-code')) return 'claude'
  return s.split(':')[0] || 'deepseek-harness'
}

const byRecent = (a, b) => new Date(b.updated || 0).getTime() - new Date(a.updated || 0).getTime()

/** 按维度分列。返回统一的列结构：{ key, name, emoji, color, total, shown } */
function buildColumns(cards, dim, zh, t) {
  const list = Array.isArray(cards) ? cards : []
  if (dim === 'scene') {
    const buckets = { group: [], private: [], unknown: [] }
    for (const c of list) {
      const sc = sceneLabel(parseSource(c), zh)
      const key = sc.tone === 'private' ? 'private' : sc.tone === 'group' ? 'group' : 'unknown'
      buckets[key].push(c)
    }
    return SCENE_ORDER.filter((k) => buckets[k].length).map((k) => ({
      key: k,
      dim,
      name: k === 'unknown' ? (zh ? '未标注' : 'unlabeled') : k === 'group' ? (zh ? '群聊' : 'group') : (zh ? '私聊' : 'private'),
      emoji: SCENE_EMOJI[k],
      color: SCENE_COLORS[k],
      total: buckets[k].length,
      shown: buckets[k].slice().sort(byRecent).slice(0, PER_COLUMN),
    }))
  }
  if (dim === 'bot') {
    const map = new Map()
    for (const c of list) {
      const bot = String(parseSource(c).bot || '')
      const key = bot || 'unknown'
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(c)
    }
    const keys = [...map.keys()].sort((a, b) => {
      if (a === 'unknown') return 1
      if (b === 'unknown') return -1
      return a.localeCompare(b)
    })
    return keys.map((k) => ({
      key: k,
      dim,
      name: k === 'unknown' ? (zh ? '未标注' : 'unlabeled') : maskId(k),
      title: k === 'unknown' ? '' : k,
      emoji: k === 'unknown' ? '❓' : '🤖',
      color: k === 'unknown' ? '#8ca0b3' : botColor(k),
      total: map.get(k).length,
      shown: map.get(k).slice().sort(byRecent).slice(0, PER_COLUMN),
    }))
  }
  // 默认：按类型
  const by = new Map()
  for (const c of list) {
    const k = KIND_ORDER.includes(c && c.kind) ? c.kind : 'other'
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(c)
  }
  return KIND_ORDER.filter((k) => by.has(k)).map((k) => ({
    key: k,
    dim: 'kind',
    name: t(LABEL_KEY[k] || 'kOther') || k,
    emoji: KIND_EMOJI[k] || '📎',
    color: KIND_COLORS[k] || KIND_COLORS.other,
    total: by.get(k).length,
    shown: by.get(k).slice().sort(byRecent).slice(0, PER_COLUMN),
  }))
}

/**
 * 分流视图。
 * @param {{cards?:any[], t:Function, onOpen?:Function,
 *          onPick?:(dim:'kind'|'scene'|'bot', key:string)=>void, lang?:'zh'|'en'}} props
 */
export function FlowView({ cards = [], t, onOpen, onPick, lang = 'zh' }) {
  const zh = lang !== 'en'
  const [dim, setDim] = useState(() => {
    try {
      const v = localStorage.getItem(DIM_KEY)
      return DIMENSIONS.includes(v) ? v : 'kind'
    } catch { return 'kind' }
  })
  const changeDim = (next) => {
    setDim(next)
    try { localStorage.setItem(DIM_KEY, next) } catch { /* 隐私模式 */ }
  }

  const cols = useMemo(() => buildColumns(cards, dim, zh, t), [cards, dim, zh, t])
  const total = Array.isArray(cards) ? cards.length : 0
  const n = cols.length

  // 走线：一条总线 + 每列一根下垂线。坐标用 0..100 的百分比，列数变化自动重排。
  const svg = n > 0 ? (() => {
    const y0 = 26
    const cx = (i) => ((i + 0.5) / n) * 100
    return {
      bus: `M${Math.max(4, cx(0) - 3)},${y0} H${Math.min(96, cx(n - 1) + 3)}`,
      stems: cols.map((c, i) => ({ d: `M${cx(i)},${y0} V46`, color: c.color, x: cx(i) })),
    }
  })() : null

  return (
    <div className="mxf">
      <style>{FLOW_CSS}</style>
      <div className="mxf-top">
        <span className="mxf-src"><i />{zh ? '全部' : 'All'} {total}</span>
        <div className="mxf-dims" role="tablist" aria-label={zh ? '分列维度' : 'Group by'}>
          {[
            ['kind', zh ? '类型' : 'Type'],
            ['scene', zh ? '场景' : 'Scene'],
            ['bot', zh ? '机器人' : 'Bot'],
          ].map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={dim === k}
              className={'mxf-dim' + (dim === k ? ' on' : '')} onClick={() => changeDim(k)}>{label}</button>
          ))}
        </div>
        {svg && (
          <svg className="mxf-svg" viewBox="0 0 100 52" preserveAspectRatio="none" aria-hidden="true">
            <path className="bus" d={svg.bus} vectorEffect="non-scaling-stroke" />
            {svg.stems.map((s, i) => (
              <g key={i}>
                <path d={s.d} stroke={s.color} vectorEffect="non-scaling-stroke" opacity="0.85" />
                <circle className="dot" cx={s.x} cy="46" r="0.9" fill={s.color} vectorEffect="non-scaling-stroke" />
              </g>
            ))}
          </svg>
        )}
        <span className="mxf-hint">{zh ? '每列独立滚动 · 列头 → 回到列表' : 'Each column scrolls · → opens it in the list'}</span>
      </div>

      {n === 0 ? (
        <div className="mxf-none">{zh ? '当前筛选下没有卡片。清空搜索 / 类型 / 来源筛选后再看。' : 'No cards under the current filters. Clear search / type / source filters.'}</div>
      ) : (
        <div className="mxf-cols">
          {cols.map((col) => {
            const rest = col.total - col.shown.length
            return (
              <section className="mxf-col" key={col.dim + ':' + col.key} aria-label={col.name}>
                <div className="mxf-head">
                  <span className="ico" aria-hidden="true">{col.emoji}</span>
                  <span className="nm" title={col.title || col.name}>{col.name}</span>
                  <span className="n">{col.total}</span>
                  {onPick && (
                    <button type="button" className="jump" title={zh ? '在卡片视图里看这一列' : 'Open this column in the list view'}
                      onClick={() => onPick(col.dim, col.key)}>→</button>
                  )}
                </div>
                <div className="mxf-list">
                  {col.shown.map((card) => {
                    const status = card.status || 'approved'
                    return (
                      <div
                        key={card.path}
                        className="mxf-card"
                        style={{ '--c': col.color }}
                        role="button"
                        tabIndex={0}
                        onClick={() => onOpen && onOpen(card)}
                        onKeyDown={(e) => { if (e && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen && onOpen(card) } }}
                      >
                        <div className="t">{card.title || '(untitled)'}</div>
                        <div className="m">
                          {fmtTime(card.updated)} · {agentOf(card)}
                          {status === 'pending' && <span className="badge pending">{zh ? '待审' : 'pending'}</span>}
                          {status === 'rejected' && <span className="badge rejected">{zh ? '驳回' : 'rejected'}</span>}
                        </div>
                      </div>
                    )
                  })}
                  {col.shown.length === 0 && <div className="mxf-empty">—</div>}
                </div>
                {rest > 0 && (
                  <button type="button" className="mxf-more" onClick={() => onPick && onPick(col.dim, col.key)}>
                    {zh ? `还有 ${rest} 张 →` : `${rest} more →`}
                  </button>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default FlowView
