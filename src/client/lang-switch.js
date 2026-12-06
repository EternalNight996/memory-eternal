// 界面语言切换控件（中文 / English）—— issue #73。
//
// 与 ui-switch.jsx 同一套视觉语言与实现约定：**样式全内联**，不依赖任何一套模板的 CSS，
// 因此经典版与极简版可以共用同一个控件而互不污染。
//
// 为什么这个文件是 .js 而不是 .jsx：它要能被 tests/i18n-lang.test.mjs 直接 import
// （Node 原生不认 .jsx），而这里只有一个很短的纯展示组件 —— 用 createElement 写反而更短，
// 也让「切语言控件的契约」能被单测钉住。
//
// 行为：
//   · 点一下立即切换，不刷新页面、不动数据、不丢当前搜索与所在页；
//   · 选择经 i18n-lang.js 落到 localStorage(me-ui-lang) + URL(?lang=)，下次打开沿用；
//   · 按钮文案**两种语言下都写死**（中文 / English）—— 否则切错语言后用户找不到切回来的路。

import React from 'react'

const LABELS = {
  zh: { zh: '中文', en: 'English', hint: '界面语言' },
  en: { zh: '中文', en: 'English', hint: 'UI language' },
}

/**
 * @param {{lang?:'zh'|'en', onSwitch?:(l:'zh'|'en')=>void, hint?:string, compact?:boolean}} props
 */
export function LangSwitch({ lang = 'zh', onSwitch = null, hint = '', compact = false }) {
  const L = LABELS[lang] || LABELS.zh
  const langs = ['zh', 'en']
  return React.createElement(
    'div',
    {
      className: 'me-langswitch',
      // data-i18n="off"：控件自己**不许被渲染层补丁翻译**。
      // 否则英文模式下「中文」会被字典反查成 Chinese，用户就找不到切回中文的按钮了
      // （实测踩到：反查表里正好有 中文 → Chinese）。
      'data-i18n': 'off',
      role: 'group',
      'aria-label': hint || L.hint,
      title: hint || L.hint,
      style: {
        display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, flex: 'none',
        borderRadius: 9, border: '1px solid rgba(140,148,160,.38)', background: 'rgba(127,127,127,.10)',
      },
    },
    langs.map((l) => {
      const on = lang === l
      return React.createElement(
        'button',
        {
          key: l,
          type: 'button',
          'aria-pressed': on,
          lang: l === 'zh' ? 'zh-CN' : 'en',
          'data-ui-lang': l,
          title: hint || L.hint,
          onClick: () => { if (!on && typeof onSwitch === 'function') onSwitch(l) },
          style: {
            border: 0, cursor: on ? 'default' : 'pointer', borderRadius: 7,
            padding: compact ? '3px 8px' : '4px 11px',
            fontSize: 12, lineHeight: 1.45, fontWeight: on ? 700 : 500, whiteSpace: 'nowrap',
            transition: 'background .14s ease, color .14s ease',
            background: on ? '#3b82f6' : 'transparent',
            color: on ? '#fff' : 'inherit',
          },
        },
        L[l],
      )
    }),
  )
}
