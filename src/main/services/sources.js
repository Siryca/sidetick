'use strict';

/**
 * 数据源注册表
 * ------------------------------------------------------------------
 * 设置里的「数据源」决定两件事：面板实时行情、详情窗分时与 K 线。
 * 四家的能力并不对称，这里把差异集中成一张表，界面按它做提示与禁用，
 * 避免"选了源却静默空白"。
 *
 * 能力矩阵（stock=个股 / index=指数 / board=同花顺板块 / futures=期货）：
 *   腾讯      stock ✓  index ✓  board ✗  futures ✗   实时·分时·K线齐全
 *   新浪      stock ✓  index ✓  board ✗  futures ✓   个股分时只有 5 分钟粒度
 *   东方财富  stock ✓  index ✓  board ✗  futures ✗   实时只有分钟级快照
 *   同花顺    stock ✓  index ✓  board ✓  futures ✗   板块只有它有，60 分钟线也支持
 *
 * 期货没有任何一家能全包，实际只有新浪有，所以期货固定走新浪，与所选源无关；
 * 这条规则在设置页的说明里明写，面板与详情都按它走，不做静默回退。
 */

const tencent = require('./providers/tencent');
const sina = require('./providers/sinaFutures');
const em = require('./providers/eastmoney');
const ths = require('./providers/ths');

const DEFS = [
  {
    id: 'tencent',
    label: '腾讯',
    note: '个股 / 指数：实时、分时、K 线齐全',
    limit: '不支持板块指数；期货固定走新浪',
    markets: { stock: true, index: true, board: false, futures: false }
  },
  {
    id: 'sina',
    label: '新浪',
    note: '个股 / 指数 / 期货：实时、K 线；个股分时为 5 分钟粒度',
    limit: '不支持板块指数',
    markets: { stock: true, index: true, board: false, futures: true }
  },
  {
    id: 'eastmoney',
    label: '东方财富',
    note: '个股 / 指数：实时为分钟级快照，分时与 K 线齐全',
    limit: '实时接口在本网络不可达，只取分时最后一点；不支持板块与期货',
    markets: { stock: true, index: true, board: false, futures: false }
  },
  {
    id: 'ths',
    label: '同花顺',
    note: '个股 / 指数 / 板块：实时、分时、K 线齐全',
    limit: '不支持期货；上证系指数用同花顺自己的短码',
    markets: { stock: true, index: true, board: true, futures: false }
  }
];

const MAP = new Map(DEFS.map((d) => [d.id, d]));
const DEFAULT_ID = 'tencent';

function list() {
  return DEFS.map((d) => ({ ...d }));
}

function get(id) {
  return MAP.get(id) || MAP.get(DEFAULT_ID);
}

function supports(source, market) {
  return !!source.markets[market];
}

/** 该标的在当前数据源下能不能取实时/分时/K线 */
function unsupportedReason(source, market) {
  if (supports(source, market)) return '';
  if (market === 'board') return '当前数据源不支持同花顺板块指数，请切到「同花顺」';
  if (market === 'futures') return '当前数据源不支持期货';
  return '当前数据源不支持该品种';
}

/* ---------------- 实时 ---------------- */

/**
 * 拉一批标的的实时快照
 * @param {object} source 数据源定义
 * @param {object[]} items normalize() 之后的标的（不含期货）
 * @returns {Promise<Map<string, object>>} key = item.id
 */
async function fetchRealtime(source, items) {
  const out = new Map();
  if (!items.length) return out;

  if (source.id === 'tencent') {
    const codes = items.map((i) => i.tencent).filter(Boolean);
    const rows = await tencent.fetchRealtime(codes);
    const by = new Map(rows.map((r) => [r.tencent, r]));
    for (const it of items) {
      const q = by.get(it.tencent);
      if (q) out.set(it.id, q);
    }
    return out;
  }

  if (source.id === 'sina') {
    const codes = items.map((i) => i.sinaStock).filter(Boolean);
    const rows = await sina.fetchStockRealtime(codes);
    const by = new Map(rows.map((r) => [r.tencent, r]));
    for (const it of items) {
      const q = by.get(it.sinaStock);
      if (q) out.set(it.id, q);
    }
    return out;
  }

  if (source.id === 'eastmoney') {
    const settled = await Promise.allSettled(items.map((it) => em.fetchSnapshot(it.emSecid)));
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value) out.set(items[i].id, r.value);
    });
    return out;
  }

  // 同花顺
  const rows = await ths.fetchRealtime(items.map((i) => i.thscode).filter(Boolean));
  const by = new Map(rows.map((r) => [r.thscode, r]));
  for (const it of items) {
    const q = by.get(it.thscode);
    if (q) out.set(it.id, q);
  }
  return out;
}

/* ---------------- 分时 / K 线 ---------------- */

async function fetchTrend(source, item) {
  if (!supports(source, item.market)) {
    const err = new Error(unsupportedReason(source, item.market));
    err.code = 'UNSUPPORTED';
    throw err;
  }
  if (source.id === 'tencent') return tencent.fetchTrend(item.tencent);
  if (source.id === 'sina') {
    return item.market === 'futures'
      ? sina.fetchTrend(item.sinaSymbol)
      : sina.fetchStockTrend(item.sinaStock);
  }
  if (source.id === 'eastmoney') return em.fetchTrend(item.emSecid);
  return ths.fetchTrend(item.thscode);
}

async function fetchKline(source, item, period) {
  if (!supports(source, item.market)) {
    const err = new Error(unsupportedReason(source, item.market));
    err.code = 'UNSUPPORTED';
    throw err;
  }
  if (source.id === 'tencent') return tencent.fetchKline(item.tencent, period);
  if (source.id === 'sina') {
    if (item.market === 'futures') {
      if (period === 'day') return { bars: await sina.fetchDailyKline(item.sinaSymbol) };
      if (period === 'week' || period === 'month') return { bars: await sina.fetchDailyKline(item.sinaSymbol) };
      if (period === 'm60' || period === 'm120') return { bars: await sina.fetchMinKline(item.sinaSymbol, 60) };
      return { bars: [] };
    }
    return sina.fetchStockKline(item.sinaStock, period);
  }
  if (source.id === 'eastmoney') {
    const klt = { day: 101, week: 102, month: 103, m60: 60 }[period] || 101;
    const limit = period === 'm60' ? 320 : period === 'day' ? 320 : 200;
    return em.fetchKline(item.emSecid, klt, limit);
  }
  return ths.fetchKline(item.thscode, period);
}

module.exports = { list, get, supports, unsupportedReason, fetchRealtime, fetchTrend, fetchKline, DEFAULT_ID };
