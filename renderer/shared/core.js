/**
 * 渲染层公共小工具
 * ------------------------------------------------------------------
 * 三个页面（面板 / 详情 / 分组管理）都会用到的东西集中在这里，
 * 避免每份脚本各写一套 $ / itemId / 数字格式化 / 主题解析。
 */

export const $ = (id) => document.getElementById(id);

/** HTML 转义：搜索结果 / 远端返回的名字在拼 innerHTML 前必须过一遍 */
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

/**
 * 自选条目的唯一键：品种 + 代码
 * 期货代码统一大写（rb0 / RB0 视为同一个）
 * assetType 是搜索候选的新字段；自选配置里仍用 market 表示品种类型，两者兼容。
 */
export function itemId(w) {
  const type = w.assetType || w.market;
  const code = type === 'futures' ? String(w.code).toUpperCase() : String(w.code);
  return `${type}:${code}`;
}

/** 配置里 theme 可能是 dark | light | system，实际生效值由主进程算好放在 resolvedTheme */
export function resolvedTheme(cfg) {
  const a = (cfg && cfg.appearance) || {};
  return a.resolvedTheme || (a.theme === 'light' ? 'light' : 'dark');
}

/** 把主题/配色写到 <html> 上，tokens.css 靠这两个 data 属性切换变量 */
export function applyTheme(cfg) {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme(cfg);
  root.dataset.scheme = ((cfg && cfg.appearance && cfg.appearance.scheme) || 'red-up');
  return root.dataset.theme;
}

export function fmtPrice(v, market) {
  if (!Number.isFinite(v)) return '—';
  if (market === 'futures') return v >= 1000 ? v.toFixed(1) : v.toFixed(2);
  return v.toFixed(2);
}

export function fmtPct(v) {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

/** 涨跌色调：up / down / flat，具体红绿由 data-scheme 决定 */
export function toneOf(v) {
  if (!Number.isFinite(v) || v === 0) return 'flat';
  return v > 0 ? 'up' : 'down';
}
