// 给极简版 chunk 用的 React 代理：运行时直接拿 app.js 已经加载的那份 React。
// 目的：chunk 不重复打一份 React（否则裸 chunk 143KB，其中 ~130KB 是 React）。
const R = (typeof window !== 'undefined' && window.__ME_React) || {}
export default R
export const createElement = (...a) => R.createElement(...a)
export const Fragment = R.Fragment
export const useCallback = (...a) => R.useCallback(...a)
export const useEffect = (...a) => R.useEffect(...a)
export const useMemo = (...a) => R.useMemo(...a)
export const useRef = (...a) => R.useRef(...a)
export const useState = (...a) => R.useState(...a)
export const useLayoutEffect = (...a) => (R.useLayoutEffect || R.useEffect)(...a)
