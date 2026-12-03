'use strict';

/**
 * 详情数据服务：分时 / K 线 / 指标
 * ------------------------------------------------------------------
 * 对外只有 load(item, period)：返回统一结构的走势数组，页面只负责画。
 *   - 分时（trend）走东财，期货走新浪
 *   - K 线按周期取，周/月由日线合成（接口不提供时退化为本地聚合）
 *   - 30 秒内存缓存，切周期来回点不重复打接口
 */

const em = require('./providers/eastmoney');
const sina = require('./providers/sinaFutures');
const ths = require('./providers/ths');

const CACHE_TTL = 30 * 1000;

/** 每 n 根合成一根 */
function mergeBars(bars, n) {
  const out = [];
  for (let i = 0; i < bars.length; i += n) {
    const chunk = bars.slice(i, i + n);
    if (!chunk.length) continue;
    out.push({
      timestamp: chunk[0].timestamp,
      open: chunk[0].open,
      close: chunk[chunk.length - 1].close,
      high: Math.max(...chunk.map((b) => b.high)),
      low: Math.min(...chunk.map((b) => b.low)),
      volume: chunk.reduce((a, b) => a + (b.volume || 0), 0),
      amount: chunk.reduce((a, b) => a + (b.amount || 0), 0)
    });
  }
  return out;
}

/** 按自然周 / 自然月聚合 */
function groupBars(bars, unit) {
  const keyOf = (ts) => {
    const d = new Date(ts);
    if (unit === 'month') return `${d.getFullYear()}-${d.getMonth()}`;
    const day = d.getDay() === 0 ? 7 : d.getDay();
    const monday = new Date(ts - (day - 1) * 86400000);
    return `${monday.getFullYear()}-${monday.getMonth()}-${monday.getDate()}`;
  };
  const groups = new Map();
  for (const b of bars) {
    const k = keyOf(b.timestamp);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(b);
  }
  return Array.from(groups.values()).map((chunk) => ({
    timestamp: chunk[0].timestamp,
    open: chunk[0].open,
    close: chunk[chunk.length - 1].close,
    high: Math.max(...chunk.map((x) => x.high)),
    low: Math.min(...chunk.map((x) => x.low)),
    volume: chunk.reduce((a, x) => a + (x.volume || 0), 0),
    amount: chunk.reduce((a, x) => a + (x.amount || 0), 0)
  }));
}

/** 分钟线两两合并，但只在同一交易日内合并——跨午休/跨天合会造出一根假 K */
function mergeIntraday(bars, n) {
  const byDay = new Map();
  for (const b of bars) {
    const d = new Date(b.timestamp);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(b);
  }
  const out = [];
  for (const dayBars of byDay.values()) out.push(...mergeBars(dayBars, n));
  return out;
}

class DetailService {
  constructor() {
    this.cache = new Map();
  }

  _cached(key) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;
    return null;
  }

  async load(item, period) {
    const key = `${item.id}:${period}`;
    const hit = this._cached(key);
    if (hit) return hit;

    let value;
    if (period === 'trend') {
      let res;
      if (item.market === 'futures') res = await sina.fetchTrend(item.sinaSymbol);
      else if (item.market === 'board') res = await ths.fetchTrend(item.thscode);
      else res = await em.fetchTrend(item.emSecid);
      value = { type: 'trend', points: res.points || [], preClose: res.preClose || 0 };
    } else {
      let bars = [];
      if (item.market === 'board') {
        // 同花顺直接给日/周/月/60分，120分没有就两根合一
        if (period === 'm120') bars = mergeIntraday((await ths.fetchKline(item.thscode, 'm60')).bars, 2);
        else bars = (await ths.fetchKline(item.thscode, period)).bars;
      } else if (item.market === 'futures') {
        if (period === 'day') bars = await sina.fetchDailyKline(item.sinaSymbol);
        else if (period === 'week') bars = groupBars(await sina.fetchDailyKline(item.sinaSymbol), 'week');
        else if (period === 'month') bars = groupBars(await sina.fetchDailyKline(item.sinaSymbol), 'month');
        else if (period === 'm60') bars = await sina.fetchMinKline(item.sinaSymbol, 60);
        else if (period === 'm120') bars = mergeBars(await sina.fetchMinKline(item.sinaSymbol, 60), 2);
      } else {
        if (period === 'day') bars = (await em.fetchKline(item.emSecid, 101, 260)).bars;
        else if (period === 'week') bars = (await em.fetchKline(item.emSecid, 102, 200)).bars;
        else if (period === 'month') bars = (await em.fetchKline(item.emSecid, 103, 120)).bars;
        else if (period === 'm60') bars = (await em.fetchKline(item.emSecid, 60, 320)).bars;
        else if (period === 'm120') bars = mergeBars((await em.fetchKline(item.emSecid, 60, 640)).bars, 2);
      }
      value = { type: 'kline', bars: bars.slice(-300) };
    }

    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  clear() {
    this.cache.clear();
  }
}

module.exports = { DetailService };
