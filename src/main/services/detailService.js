'use strict';

/**
 * 详情数据服务：分时 / K 线 / 指标
 * ------------------------------------------------------------------
 * 对外只有 load(item, period)：返回统一结构的走势数组，页面只负责画。
 *   - 数据来自「设置 → 数据源」选中的那一家（sources.js 统一分发）
 *   - 该源不支持的品种/周期直接抛 UNSUPPORTED，界面据此上锁并给提示，不出空白图
 *   - 30 秒内存缓存（缓存键带数据源 id，切源立刻失效）
 */

const sources = require('./sources');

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
  /** @param {{store: import('../store/config').ConfigStore}} opts */
  constructor({ store } = {}) {
    this.store = store;
    this.cache = new Map();
  }

  _cached(key) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;
    return null;
  }

  source() {
    const id = this.store ? this.store.get().dataSource : sources.DEFAULT_ID;
    return sources.get(id);
  }

  async load(item, period) {
    let source = this.source();
    // 期货与面板保持同一条规则：所选源没有期货时固定走新浪，不锁功能
    let note = '';
    if (item.market === 'futures' && !sources.supports(source, 'futures')) {
      source = sources.get('sina');
      note = '期货固定走新浪，与所选数据源无关';
    }
    const key = `${source.id}:${item.id}:${period}`;
    const hit = this._cached(key);
    if (hit) return hit;

    let value;
    if (period === 'trend') {
      const res = await sources.fetchTrend(source, item);
      value = {
        type: 'trend',
        points: res.points || [],
        preClose: res.preClose || 0,
        granularity: res.granularity || '',
        note
      };
    } else if (period === 'fiveday') {
      const res = await sources.fetchFiveDay(source, item);
      value = {
        type: 'trend',
        points: res.points || [],
        preClose: res.preClose || 0,
        fiveDay: true,
        note
      };
    } else {
      let bars = [];
      if (period === 'm120') {
        const base = (await sources.fetchKline(source, item, 'm60')).bars;
        // 板块的 60 分钟线跨午休，按交易日合并；其余源已经是连续交易时段
        bars = item.market === 'board' ? mergeIntraday(base, 2) : mergeBars(base, 2);
      } else if (item.market === 'futures' && (period === 'week' || period === 'month')) {
        const daily = (await sources.fetchKline(source, item, 'day')).bars;
        bars = groupBars(daily, period);
      } else {
        try {
          bars = (await sources.fetchKline(source, item, period)).bars;
        } catch (e) {
          // 同花顺的指数/板块月线偶发 502：退回日线按自然月聚合，别让整块图空掉
          if (period !== 'month' || source.id !== 'ths' || item.market === 'stock') throw e;
          const daily = (await sources.fetchKline(source, item, 'day')).bars;
          bars = groupBars(daily, 'month');
        }
      }
      value = { type: 'kline', bars: bars.slice(-300), note };
    }

    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  clear() {
    this.cache.clear();
  }
}

module.exports = { DetailService };
