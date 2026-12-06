// 记忆核心 · Web UI 入口（浏览器/iframe 独立挂载）。
//
// 这里是**两套 UI 模板的唯一裁决点**：
//   · classic → src/client/index.tsx 的 MemoryLibrary（现有完整版，模块一个不少）
//   · minimal → src/client/minimal.tsx 的 MinimalLibrary（搜索 / 列表 / 详情 / 图谱）
// 切换只改本地 state（不刷新页面、不动数据），选择写进 localStorage(me-ui-mode) 与
// URL(?ui=)，下次打开/刷新自动沿用。优先级：URL > localStorage > 默认（见 ui-mode.js）。
//
// API 走同源相对路径 /memory-eternal/api/*，由 lib/web.js 的独立 server 提供。
//
// 语言判定：URL ?lang=（DSH 内嵌 iframe 由 client 壳传入，首屏即正确；后续
// 语言变化经 postMessage 实时推送）> navigator.language（独立浏览器访问兜底）。

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MemoryLibrary, ZH, EN,
  CardRow, GraphView, CardsSkeleton, CSS as CLASSIC_CSS, getApiTarget, stripRepeatedTitle,
} from '../client/index.tsx'
import { readUiMode, writeUiMode, uiState, patchUiState, putShellCache, readShellCache } from '../client/ui-mode.js'
// 界面语言（issue #73）：URL(?lang=) > localStorage(me-ui-lang 手动选择) > navigator.language。
// 手动选过之后，DSH 系统语言再变化不会把用户改回去（见 i18n-lang.js 的优先级说明）。
import { readLang, writeLang, readLangChoice, LANG_EVENT } from '../client/i18n-lang.js'
// 渲染层英文补丁：反查字典 + 额外表，把「没走 t() 的硬编码中文」在显示阶段替换掉。
import { buildCnEn, addDicts, installTranslator } from '../client/i18n-overlay.js'
import { CN_EN_EXTRA } from '../client/i18n-cn-en.js'
import { renderMd, splitFrontmatter } from '../client/markdown.js'
import brandIcon from '../../assets/icon.png'

// 极简版 chunk（web/minimal.js）要复用经典版**已经在内存里**的这组共享件。
// 挂在 window 上而不是再 import 一遍：避免 chunk 把整个经典版重新打一份（实测 1381KB）。
window.__ME_ClassicKit = {
  CardRow, GraphView, CardsSkeleton, CSS: CLASSIC_CSS, ZH, EN, getApiTarget, stripRepeatedTitle,
  brandIcon, renderMd, splitFrontmatter,
  // 交接棒必须是**同一个模块实例**：chunk 自己 import 会得到第二份（搜索词/当前卡就丢了）
  uiState, patchUiState, putShellCache, readShellCache,
}
// 同上：极简版 chunk 的 react / jsx-runtime 也直接代理到这里（否则 chunk 自带一份 React，+130KB）。
window.__ME_React = React
// 注意：这里**不要** import MinimalLibrary。极简版是独立 chunk（web/minimal.js），
// 只在切到极简版时才动态加载 —— 经典版用户不该为它付下载与解析成本（见 docs/PERF.md）。

/**
 * 加载一个 <script>，返回是否 load 成功（不抛异常、不 block）。
 */
function loadScript(src) {
  return new Promise((resolve) => {
    const s = document.createElement('script')
    s.src = src
    s.async = true
    s.onload = () => resolve(true)
    s.onerror = () => resolve(false)
    document.head.appendChild(s)
  })
}

/**
 * 极简版 chunk 的候选地址（按优先级）：
 *  1. 加载本页那支 app.js 的同目录 —— 独立 Web 是 /minimal.js，宿主内嵌面板是 /memory-eternal/api/ui/minimal.js
 *  2. 站点根 /minimal.js —— 有些宿主把 UI 挂在子路径但静态资源仍在根
 *  3. 本地常驻实例（/api/web-info 会报 port，通常是 7999）—— 插件路由还没重启生效时的兜底
 * 用 Set 去重；拿不到 web-info 就跳过第 3 条。
 */
async function chunkCandidates() {
  const list = []
  const dir = (() => {
    try {
      const self = [...document.scripts].find((s) => /(^|\/)app\.js(\?|#|$)/.test(s.src || ''))
      if (self && self.src) return self.src.replace(/[?#].*$/, '').replace(/[^/]*$/, '')
    } catch { /* 忽略 */ }
    return ''
  })()
  if (dir) list.push(dir + 'minimal.js')
  list.push('minimal.js', '/minimal.js')
  try {
    const r = await fetch('/memory-eternal/api/web-info', { headers: { accept: 'application/json' } })
    const j = await r.json()
    const port = Number(j && (j.port || j.webPort))
    const url = j && j.url ? String(j.url).replace(/\/+$/, '') : ''
    if (port > 0) list.push('http://127.0.0.1:' + port + '/minimal.js')
    if (url && !list.some((x) => x.startsWith(url))) list.push(url + '/minimal.js')
  } catch { /* 老宿主没有 web-info：跳过兜底 */ }
  return [...new Set(list)]
}

function WebApp() {
  const [lang, setLang] = useState(readLang)
  // 模式：首屏按 URL > localStorage > 默认 算一次；之后由分段控件驱动
  const [mode, setMode] = useState(readUiMode)
  // client 壳在 DSH 系统语言切换时经 postMessage 推送 { source, type: 'locale', lang }。
  // issue #73：用户手动点过「中文 / English」之后就不再跟随宿主 —— 否则刚切完又被系统语言拽回去。
  useEffect(() => {
    const onMsg = (e) => {
      const d = e && e.data
      if (d && d.source === 'memory-eternal' && d.type === 'locale' && (d.lang === 'zh' || d.lang === 'en')) {
        if (readLangChoice()) return
        setLang((cur) => (cur === d.lang ? cur : d.lang))
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  // 顶栏分段控件换语言（同一页多实例 / 极简版 chunk 也能跟着）
  useEffect(() => {
    const onLang = (e) => { const v = e && e.detail; if (v === 'zh' || v === 'en') setLang((cur) => (cur === v ? cur : v)) }
    window.addEventListener(LANG_EVENT, onLang)
    return () => window.removeEventListener(LANG_EVENT, onLang)
  }, [])
  const switchLang = useCallback((next) => { setLang(writeLang(next)) }, [])

  const switchMode = useCallback((next) => {
    const applied = writeUiMode(next) // 写 localStorage + 就地改 URL，不刷新
    setMode((cur) => (cur === applied ? cur : applied))
  }, [])

  // 同一页面被宿主用不同 ?ui= 重新指向 / 用户手改地址栏时跟着走（不重载 iframe）
  useEffect(() => {
    const onPop = () => { const m = readUiMode(); setMode((cur) => (cur === m ? cur : m)) }
    const onMode = (e) => { const m = e && e.detail; if (m === 'classic' || m === 'minimal') setMode((cur) => (cur === m ? cur : m)) }
    window.addEventListener('popstate', onPop)
    window.addEventListener('me-ui-mode', onMode)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('me-ui-mode', onMode)
    }
  }, [])

  const t = useMemo(() => {
    const dict = lang === 'zh' ? ZH : EN
    // t('中文原句') 也认：先把中文原句当键查（字典里本来就有这类键），再由 CN 反查兜底。
    return (key) => dict[key] ?? ZH[key] ?? key
  }, [lang])
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'

  // 渲染层英文补丁（issue #73）：英文模式下把「没走 t() 的硬编码中文」在 DOM 上替换掉。
  // 切回中文时 installTranslator 的 destroy() 会按记录还原原始文案。
  const cnEn = useMemo(() => buildCnEn(ZH, EN, CN_EN_EXTRA), [])
  const translatorRef = useRef(null)
  // 极简版是独立 chunk，自己那套 MX_TEXT 建好时才登记进来（见 minimal.tsx 末尾）。
  // 用 ref 而不是 window 全局变量持有 translator，避免和别的实例互相顶掉。
  useEffect(() => {
    window.__ME_i18nAddDict = (zh, en) => {
      addDicts(cnEn, zh, en)
      if (translatorRef.current) translatorRef.current.refresh()
    }
    return () => { try { delete window.__ME_i18nAddDict } catch { /* 忽略 */ } }
  }, [cnEn])
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const tr = installTranslator({ root: document.body, map: cnEn, lang: () => lang })
    translatorRef.current = tr
    return () => { translatorRef.current = null; tr.destroy() }
  }, [lang, cnEn])

  // 极简版 chunk 的按需加载：只有模式是 minimal 且组件还没就绪时才去拉 minimal.js。
  // 失败/缺文件时**不白屏**：给出「重试 / 切回经典版」，并在控制台留原因。
  const [Minimal, setMinimal] = useState(() => (typeof window !== 'undefined' && window.__MX_Minimal) || null)
  const [chunkState, setChunkState] = useState('idle') // idle | loading | error
  useEffect(() => {
    if (mode !== 'minimal' || Minimal) return undefined
    let dead = false
    setChunkState('loading')
    ;(async () => {
      // 逐个候选地址试（同目录 → 站点根 → web-info 报出来的本地实例）。
      // 为什么要链式兜底：宿主插件是**进程内代码**，新路由要重启宿主才生效；
      // 但 app.js 是每次请求从磁盘读的。于是会出现「页面是新版、路由是旧版」的窗口期 ——
      // 这时同目录 404，退到本地常驻实例（web-info 给的 7999）就能正常把极简版挂起来。
      const urls = await chunkCandidates()
      for (const url of urls) {
        if (dead || window.__MX_Minimal) break
        const ok = await loadScript(url)
        if (!ok) { console.warn('[memory-eternal] 加载极简版 chunk 失败：' + url); continue }
        if (window.__MX_Minimal) {
          if (!dead) { setMinimal(() => window.__MX_Minimal); setChunkState('idle') }
          return
        }
        console.warn('[memory-eternal] 这个地址的 minimal.js 没注册组件（版本不匹配？）：' + url)
      }
      if (!dead) {
        setChunkState('error')
        console.warn('[memory-eternal] 所有候选地址都拿不到极简版 chunk：' + urls.join(' , '))
      }
    })()
    return () => { dead = true }
  }, [mode, Minimal])

  if (mode === 'minimal') {
    if (Minimal) return <Minimal lang={lang} uiMode="minimal" onSwitchUiMode={switchMode} onSwitchLang={switchLang} />
    // 加载中 / 失败：一个极轻的占位（不引入任何极简版组件，否则又回到「经典版用户也要下」）
    return (
      <div style={{ minHeight: '40vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, font: '13px/1.6 system-ui, Segoe UI, sans-serif', color: '#9aa7b4' }}>
        {chunkState === 'error' ? (
          <>
            <b style={{ color: '#e6edf3' }}>极简版没能加载</b>
            <span>界面代码（web/minimal.js）缺失，重装或重新构建即可。</span>
            <button type="button" onClick={() => { setChunkState('idle'); setMinimal(null); switchMode('classic') }} style={{ marginTop: 4, padding: '5px 12px', borderRadius: 8, border: '1px solid #3a4450', background: 'transparent', color: '#e6edf3', cursor: 'pointer' }}>切回经典版</button>
          </>
        ) : (
          <span>正在加载极简版…</span>
        )}
      </div>
    )
  }
  return <MemoryLibrary t={t} inModal={false} uiMode={mode} onSwitchUiMode={switchMode} uiLang={lang} onSwitchLang={switchLang} />
}

const root = createRoot(document.getElementById('root'))
root.render(<WebApp />)

// 首帧真的提交之后再撤掉 index.html 里的静态加载提示（#boot）。
// 不用固定 setTimeout：app.js 执行完 → React 提交首帧之间还有渲染调度，慢机上会提前撤掉又露出白屏。
let bootTries = 0
const dropBoot = () => {
  const rootEl = document.getElementById('root')
  if (rootEl && rootEl.childElementCount > 0) {
    const boot = document.getElementById('boot')
    if (boot) boot.remove()
    return
  }
  if (++bootTries < 900) requestAnimationFrame(dropBoot) // 最多等 ~15s；真等不到就保留提示，总比白屏强
}
requestAnimationFrame(dropBoot)
