'use strict';

/**
 * 行情调度中枢
 * ------------------------------------------------------------------
 * 一条链路：取当前自选 → 按数据源分组（A股/指数走腾讯，期货走新浪，
 * 同花顺板块走 d.10jqka）→ 并发拉取 → 归一化成统一结构 → 只把"变了的那几条"推给界面。
 *
 * 几个刻意的设计：
 *   - 轮询间隔跟着交易时段走（盘中 1.5s、午休 30s、收盘 60s），收盘后不空转；
 *     面板蛰伏（收起）时翻倍，进一步省电。
 *   - 用 setTimeout 串行而不是 setInterval：上一次没回来就不会堆请求；
 *     `busy` 再兜一层并发保护。
 *   - 某个源挂了不清空数据，只把缓存标 `stale`，界面显示"离线"而不是一串空价格。
 */

const tencent = require('./providers/tencent');
const sina = require('./providers/sinaFutures');
const ths = require('./providers/ths');
const { normalize, marketPhase } = require('./symbols');

/** 腾讯返回的是 yyyyMMddHHmmss 串，这里只取时分秒 */
function fmtClock(raw) {
  if (!raw || raw.length < 14) return '';
  return `${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}`;
}

class QuoteService {
  /**
   * @param {{store: import('../store/config').ConfigStore, onUpdate: (payload:any)=>void}} opts
   */
  constructor({ store, onUpdate }) {
    this.store = store;
    this.onUpdate = onUpdate;
    this.snapshot = new Map();
    this.timer = null;
    this.running = false;
    this.busy = false;
    this.failCount = 0;
    this.phase = 'closed';
    this.idle = false; // 面板是否处于蛰伏
  }

  getItems() {
    return (this.store.get().watchlist || []).map(normalize);
  }

  interval() {
    const { pollInterval } = this.store.get().behavior;
    // 蛰伏态（贴边收起）没必要高频刷新
    if (this.idle) return Math.max(3000, pollInterval * 2);
    const phase = marketPhase();
    this.phase = phase;
    switch (phase) {
      case 'trading': return pollInterval;      // 盘中
      case 'night': return pollInterval + 600;  // 夜盘（期货），稍微放慢
      case 'auction': return 3000;              // 集合竞价
      case 'lunch': return 30000;               // 午休
      default: return 60000;                    // 收盘/休市
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  setIdle(idle) {
    this.idle = !!idle;
  }

  schedule(delay) {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.refresh().finally(() => this.schedule(this.interval()));
    }, delay);
  }

  loop() {
    this.refresh().finally(() => this.schedule(this.interval()));
  }

  getSnapshot() {
    return Array.from(this.snapshot.values());
  }

  /**
   * 拉一次全量自选
   * @param {{broadcastAll?: boolean}} opts broadcastAll = 强制全量推送（切分组、改自选后要用）
   * @returns {Promise<object[]>} 本次有变化的行情
   */
  async refresh({ broadcastAll = false } = {}) {
    if (this.busy) return [];
    this.busy = true;
    const items = this.getItems();
    const stockItems = items.filter((i) => i.tencent);   // A股 + 指数
    const futureItems = items.filter((i) => i.sinaSymbol); // 期货
    const boardItems = items.filter((i) => i.thscode);   // 同花顺板块指数

    const changed = [];
    try {
      const [stockRes, futureRes, boardRes] = await Promise.allSettled([
        stockItems.length ? tencent.fetchRealtime(stockItems.map((i) => i.tencent)) : Promise.resolve([]),
        futureItems.length ? sina.fetchRealtime(futureItems.map((i) => i.sinaSymbol)) : Promise.resolve([]),
        boardItems.length ? ths.fetchRealtime(boardItems.map((i) => i.thscode)) : Promise.resolve([])
      ]);

      const apply = (item, q, source) => {
        if (!q) return;
        const next = {
          id: item.id,
          market: item.market,
          code: item.code,
          name: q.name || item.name,
          price: q.price,
          preClose: q.preClose || 0,
          open: q.open || 0,
          high: q.high || 0,
          low: q.low || 0,
          change: q.change,
          changePct: q.changePct,
          volume: q.volume || 0,
          amount: q.amount || 0,
          clock: source === 'tencent'
            ? fmtClock(q.time)
            : source === 'ths' ? String(q.time).slice(11, 16) : '',
          source,
          status: 'ok',
          at: Date.now()
        };
        const prev = this.snapshot.get(item.id);
        const isChanged = broadcastAll || !prev ||
          prev.price !== next.price || prev.changePct !== next.changePct || prev.status !== next.status;
        const keep = prev ? { ...prev, ...next, status: 'ok', stale: false } : { ...next, stale: false };
        this.snapshot.set(item.id, keep);
        if (isChanged) changed.push(keep);
      };

      if (stockRes.status === 'fulfilled') {
        const byTencent = new Map(stockRes.value.map((q) => [q.tencent, q]));
        for (const item of stockItems) apply(item, byTencent.get(item.tencent), 'tencent');
      }
      if (futureRes.status === 'fulfilled') {
        const bySymbol = new Map(futureRes.value.map((q) => [q.symbol.toUpperCase(), q]));
        for (const item of futureItems) apply(item, bySymbol.get(item.sinaSymbol), 'sina');
      }
      if (boardRes.status === 'fulfilled') {
        const byCode = new Map(boardRes.value.map((q) => [q.thscode, q]));
        for (const item of boardItems) apply(item, byCode.get(item.thscode), 'ths');
      }

      const okCount = (stockRes.status === 'fulfilled' ? stockRes.value.length : 0) +
        (futureRes.status === 'fulfilled' ? futureRes.value.length : 0) +
        (boardRes.status === 'fulfilled' ? boardRes.value.length : 0);

      if (okCount === 0) {
        this.failCount += 1;
        // 保留上次缓存，标记为 stale
        for (const item of items) {
          const prev = this.snapshot.get(item.id);
          if (prev) {
            prev.stale = true;
            prev.status = 'stale';
            if (broadcastAll) changed.push(prev);
          }
        }
        this.onUpdate({ type: 'status', online: false, phase: this.phase, failCount: this.failCount });
      } else {
        this.failCount = 0;
        this.onUpdate({ type: 'status', online: true, phase: this.phase, failCount: 0 });
      }

      // 清理已移除的自选
      const ids = new Set(items.map((i) => i.id));
      for (const key of this.snapshot.keys()) if (!ids.has(key)) this.snapshot.delete(key);

      if (changed.length) this.onUpdate({ type: 'quotes', list: changed });
      return changed;
    } catch (e) {
      this.failCount += 1;
      this.onUpdate({ type: 'status', online: false, phase: this.phase, failCount: this.failCount, error: e.message });
      return changed;
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { QuoteService };
