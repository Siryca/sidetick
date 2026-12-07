'use strict';

/**
 * 数据源注册表
 * ------------------------------------------------------------------
 * 设置里的「数据源」决定两件事：面板实时行情、详情窗分时与 K 线。
 * 四家的能力并不对称，这里把差异集中成一张表，界面按它做提示与禁用，
 * 避免"选了源却静默空白"。
 *
 * 能力矩阵（stock=个股 / index=指数 / board=板块 / futures=期货）：
 *   腾讯      stock ✓  index ✓  board ✗  futures ✗   实时·分时·K线齐全
 *   新浪      stock ✓  index ✓  board ✗  futures ✓   个股分时只有 5 分钟粒度
 *   东方财富  stock ✓  index ✓  board ✓  futures ✗   板块用 90.BKxxxx；实时只有分钟级快照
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
    note: '个股 / 指数：实时、分时、五日、1/5/15/30/60 分与日周月 K 齐全',
    limit: '不支持板块指数；期货固定走新浪',
    markets: { stock: true, index: true, board: false, futures: false }
  },
  {
    id: 'sina',
    label: '新浪',
    note: '个股 / 指数 / 期货：实时、1/5/15/30/60 分与日周月 K；个股分时为 5 分钟粒度',
    limit: '不支持板块指数与五日分时',
    markets: { stock: true, index: true, board: false, futures: true }
  },
  {
    id: 'eastmoney',
    label: '东方财富',
    note: '个股 / 指数 / 板块：实时为分钟级快照，分时、五日、全部分钟周期与日周月 K 齐全',
    limit: '实时接口在本网络不可达，只取分时最后一点；板块用东财 90.BKxxxx；不支持期货',
    markets: { stock: true, index: true, board: true, futures: false }
  },
  {
    id: 'ths',
    label: '同花顺',
    note: '个股 / 指数 / 板块：实时、分时、1/5/30/60 分与日周月 K；15 分由 5 分合成',
    limit: '不支持期货与五日分时；上证系指数用短码；800005 等未收录板块会锁',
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
function unsupportedReason(source, market, item) {
  if (supports(source, market)) {
    if (source.id === 'ths' && item && item.market === 'index' && !item.thscode) {
      return '同花顺未收录该指数，或该代码不是同花顺格式，请切到东财';
    }
    if (source.id === 'tencent' && item && !item.tencent) {
      return '腾讯没有收录这只指数，请切到东方财富';
    }
    if (source.id === 'sina' && item && !item.sinaStock && item.market !== 'futures') {
      return '新浪没有收录这只指数，请切到东方财富';
    }
    if (source.id === 'eastmoney' && item && !item.emSecid) {
      return '东方财富没有这只标的的代码';
    }
    return '';
  }
  if (market === 'board') return '当前数据源不支持该板块，请切到「东方财富」或「同花顺」';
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
  const rows = await ths.fetchRealtime(items);
  for (const r of rows) {
    if (r.quote) out.set(r.id, r.quote);
    else if (r.unsupported) out.set(r.id, { unsupported: r.unsupported });
  }
  return out;
}

/* ---------------- 分时 / K 线 ---------------- */

async function fetchTrend(source, item) {
  const why = unsupportedReason(source, item.market, item);
  if (why) {
    const err = new Error(why);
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
  const code = await ths.codeFor(item);
  if (!code) {
    const err = new Error('同花顺未收录该板块，换「东方财富」试试');
    err.code = 'UNSUPPORTED';
    throw err;
  }
  return ths.fetchTrend(code);
}

async function fetchKline(source, item, period) {
  const why = unsupportedReason(source, item.market, item);
  if (why) {
    const err = new Error(why);
    err.code = 'UNSUPPORTED';
    throw err;
  }
  if (source.id === 'tencent') return tencent.fetchKline(item.tencent, period);
  if (source.id === 'sina') {
    if (item.market === 'futures') {
      if (period === 'day') return { bars: await sina.fetchDailyKline(item.sinaSymbol) };
      if (period === 'week' || period === 'month') return { bars: await sina.fetchDailyKline(item.sinaSymbol) };
      if (period === 'm60' || period === 'm120') return { bars: await sina.fetchMinKline(item.sinaSymbol, 60) };
      if (period === 'm5') return { bars: await sina.fetchMinKline(item.sinaSymbol, 5) };
      if (period === 'm15') return { bars: await sina.fetchMinKline(item.sinaSymbol, 15) };
      if (period === 'm30') return { bars: await sina.fetchMinKline(item.sinaSymbol, 30) };
      return { bars: await sina.fetchMinKline(item.sinaSymbol, 1) };
    }
    return sina.fetchStockKline(item.sinaStock, period);
  }
  if (source.id === 'eastmoney') {
    const klt = { day: 101, week: 102, month: 103, m1: 1, m5: 5, m15: 15, m30: 30, m60: 60 }[period] || 101;
    const limit = period === 'day' ? 320 : 320;
    return em.fetchKline(item.emSecid, klt, limit);
  }
  const code = await ths.codeFor(item);
  if (!code) {
    const err = new Error('同花顺未收录该板块，换「东方财富」试试');
    err.code = 'UNSUPPORTED';
    throw err;
  }
  return ths.fetchKline(code, period);
}

/** 五日分时：只有腾讯与东财有原生接口，新浪/同花顺直接说明不支持 */
async function fetchFiveDay(source, item) {
  const why = unsupportedReason(source, item.market, item);
  if (why) {
    const err = new Error(why);
    err.code = 'UNSUPPORTED';
    throw err;
  }
  if (source.id === 'tencent') return tencent.fetchFiveDay(item.tencent);
  if (source.id === 'eastmoney') return em.fetchTrend(item.emSecid, 5);
  const err = new Error('五日分时只有腾讯、东财提供，换个数据源试试');
  err.code = 'UNSUPPORTED';
  throw err;
}

module.exports = {
  list, get, supports, unsupportedReason, fetchRealtime, fetchTrend, fetchKline, fetchFiveDay, DEFAULT_ID
};
