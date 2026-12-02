// 给极简版 chunk 用的 jsx-runtime 代理（JSX 自动运行时）。
// 用 createElement 实现 jsx/jsxs：key 在自动运行时是单独参数，塞回 props 即可。
const R = (typeof window !== 'undefined' && window.__ME_React) || {}
export const Fragment = R.Fragment
const el = (type, props, key) => R.createElement(type, key === undefined ? props : { ...props, key })
export const jsx = (type, props, key) => el(type, props, key)
export const jsxs = (type, props, key) => el(type, props, key)
export const jsxDEV = (type, props, key) => el(type, props, key)
