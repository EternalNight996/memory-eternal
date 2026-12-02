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

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryLibrary, ZH, EN } from '../client/index.tsx'
import { MinimalLibrary } from '../client/minimal.tsx'
import { readUiMode, writeUiMode } from '../client/ui-mode.js'

function initialLang() {
  try {
    const q = new URLSearchParams(window.location.search).get('lang')
    if (q === 'zh' || q === 'en') return q
  } catch {}
  return (typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh')) ? 'zh' : 'en'
}

function WebApp() {
  const [lang, setLang] = useState(initialLang)
  // 模式：首屏按 URL > localStorage > 默认 算一次；之后由分段控件驱动
  const [mode, setMode] = useState(readUiMode)
  // client 壳在 DSH 系统语言切换时经 postMessage 推送 { source, type: 'locale', lang }
  useEffect(() => {
    const onMsg = (e) => {
      const d = e && e.data
      if (d && d.source === 'memory-eternal' && d.type === 'locale' && (d.lang === 'zh' || d.lang === 'en')) setLang(d.lang)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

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

  const t = useMemo(() => (key) => (lang === 'zh' ? ZH : EN)[key] ?? ZH[key] ?? key, [lang])
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'

  if (mode === 'minimal') {
    return <MinimalLibrary lang={lang} uiMode="minimal" onSwitchUiMode={switchMode} />
  }
  return <MemoryLibrary t={t} inModal={false} uiMode={mode} onSwitchUiMode={switchMode} uiLang={lang} />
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
