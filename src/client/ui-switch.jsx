// 经典版 / 极简版 的分段切换控件。
//
// 这个控件是**两套模板唯一的共享 UI 元素**（切换入口本身必须两边都在，且长得一样，
// 否则用户会以为是两个不同的开关）。样式全部内联：不依赖任何一套模板的 CSS，
// 既不会污染经典版的皮肤，也不会被极简版的自有样式改掉。

import React from 'react'

const LABELS = {
  zh: { classic: '经典版', minimal: '极简版' },
  en: { classic: 'Classic', minimal: 'Minimal' },
}

/**
 * @param {{mode?:'classic'|'minimal', onSwitch?:(m:'classic'|'minimal')=>void,
 *          lang?:'zh'|'en', hint?:string, compact?:boolean}} props
 */
export function UiModeSwitch({ mode = 'classic', onSwitch = null, lang = 'zh', hint = '', compact = false }) {
  const L = LABELS[lang] || LABELS.zh
  const modes = ['classic', 'minimal']
  return (
    <div
      className="me-uimode"
      role="group"
      aria-label={hint || 'classic / minimal'}
      title={hint || ''}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, flex: 'none',
        borderRadius: 9, border: '1px solid rgba(140,148,160,.38)', background: 'rgba(127,127,127,.10)',
      }}
    >
      {modes.map((m) => {
        const on = mode === m
        return (
          <button
            key={m}
            type="button"
            aria-pressed={on}
            title={hint || ''}
            data-ui-mode={m}
            onClick={() => { if (!on && typeof onSwitch === 'function') onSwitch(m) }}
            style={{
              border: 0, cursor: on ? 'default' : 'pointer', borderRadius: 7,
              padding: compact ? '3px 8px' : '4px 11px',
              fontSize: 12, lineHeight: 1.45, fontWeight: on ? 700 : 500, whiteSpace: 'nowrap',
              transition: 'background .14s ease, color .14s ease',
              background: on ? '#ff7a45' : 'transparent',
              color: on ? '#fff' : 'inherit',
            }}
          >{L[m]}</button>
        )
      })}
    </div>
  )
}
