'use strict';

/**
 * 同花顺板块指数（d.10jqka.com.cn）
 * ------------------------------------------------------------------
 * 为什么单独做一家：
 *   同花顺的 88xxxx 板块指数（881 行业 / 885 概念 / 886 特色）是它自己用成分股
 *   加权算出来的，腾讯、新浪、东财都没有这套代码。想在 SideTick 里看到和手机
 *   同花顺一模一样的点位，只能直接问同花顺要。
 *
 * 接口形态（非官方，公开 JSONP）：
 *   实时   /v6/realhead/{bk_881275}/last.js   items 里是按编号存的字段
 *   分时   /v6/time/{bk_881275}/last.js       data 为 "HHMM,价格,成交量,...;"
 *   K 线   /v6/line/{bk_881275}/{周期}/last.js data 为 "日期,开,高,低,收,量,额;"
 *
 * 几个坑（都踩过）：
 *   - 代码前缀必须是 bk_，用 hs_ 会直接 502；中证 930xxx 用同花顺这套取不到。
 *   - 周期号：01 日 / 11 周 / 31 月 / 60 六十分钟；120 分钟没有，靠 60 分钟两根合一根。
 *   - 返回值是 `quotebridge_xxx({...})`，不是纯 JSON，要先剥壳。
 *   - 板块指数没有"开盘价"这个字段，items.7 是均价，别当开盘价用。
 */

const HOST = 'http://d.10jqka.com.cn/v6';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  Referer: 'http://q.10jqka.com.cn/',
  Accept: '*/*'
};

/** 周期 → 同花顺周期号（实测：01 日 / 11 周 / 31 月 / 52 六十分钟；30 是五分钟，60 是一分钟） */
const PERIOD = { day: '01', week: '11', month: '31', m60: '52' };

/** 数字兜底：同花顺会把没有的字段给成空串 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 取 JSONP 并剥壳成对象 */
async function getPayload(url, timeout = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) throw new Error(`ths ${res.status}`);
    const text = await res.text();
    const m = text.match(/^\s*[\w$.]+\((.*)\)\s*;?\s*$/s);
    return JSON.parse(m ? m[1] : text);
  } finally {
    clearTimeout(timer);
  }
}

/** 单个板块的实时快照 */
async function fetchOneRealtime(code) {
  const j = await getPayload(`${HOST}/realhead/${code}/last.js`);
  const it = (j && j.items) || {};
  const price = num(it['10']);
  if (!price) return null;
  const preClose = num(it['6']);
  const change = it['264648'] !== undefined ? num(it['264648']) : price - preClose;
  const changePct = it['199112'] !== undefined
    ? num(it['199112'])
    : (preClose ? (change / preClose) * 100 : 0);
  return {
    thscode: code,
    name: it.name || '',
    price,
    preClose,
    open: 0,                       // 板块指数不提供开盘价
    high: num(it['8']),
    low: num(it['9']),
    change,
    changePct,
    volume: num(it['527198']),
    amount: num(it['13']),
    time: it.updateTime || ''
  };
}

/**
 * 批量取板块快照
 * @param {string[]} codes 形如 bk_881275
 * @returns {Promise<object[]>} 只返回取到的，取不到的由上层标 stale
 */
async function fetchRealtime(codes) {
  if (!codes || !codes.length) return [];
  const settled = await Promise.allSettled(codes.map((c) => fetchOneRealtime(c)));
  return settled.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
}

/** 当日分时 */
async function fetchTrend(code) {
  const j = await getPayload(`${HOST}/time/${code}/last.js`);
  const d = j && j[code];
  if (!d || !d.data) return { points: [], preClose: 0, name: '' };
  const day = String(d.date || '');
  const y = Number(day.slice(0, 4));
  const mo = Number(day.slice(4, 6)) - 1;
  const da = Number(day.slice(6, 8));
  const points = d.data.split(';').filter(Boolean).map((row) => {
    const [hm, price, volume] = row.split(',');
    const hh = Number(hm.slice(0, 2));
    const mm = Number(hm.slice(2, 4));
    return {
      time: `${hm.slice(0, 2)}:${hm.slice(2, 4)}`,
      ts: new Date(y, mo, da, hh, mm).getTime(),
      price: num(price),
      volume: num(volume)
    };
  }).filter((p) => p.price > 0);
  return { points, preClose: num(d.pre), name: d.name || '' };
}

/**
 * K 线
 * @param {string} code bk_881275
 * @param {'day'|'week'|'month'|'m60'} period
 */
async function fetchKline(code, period) {
  const p = PERIOD[period] || PERIOD.day;
  const j = await getPayload(`${HOST}/line/${code}/${p}/last.js`);
  if (!j || !j.data) return { name: '', bars: [] };
  const bars = j.data.split(';').filter(Boolean).map((row) => {
    const [dt, open, high, low, close, volume, amount] = row.split(',');
    // 日线是 YYYYMMDD，分钟线是 YYYYMMDDHHMM，长度不同要分开解
    const s = String(dt);
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(4, 6)) - 1;
    const d = Number(s.slice(6, 8));
    const hh = s.length >= 12 ? Number(s.slice(8, 10)) : 0;
    const mm = s.length >= 12 ? Number(s.slice(10, 12)) : 0;
    return {
      timestamp: new Date(y, m, d, hh, mm).getTime(),
      open: num(open),
      high: num(high),
      low: num(low),
      close: num(close),
      volume: num(volume),
      amount: num(amount)
    };
  }).filter((b) => b.timestamp && b.close > 0);
  return { name: j.name || '', bars };
}

module.exports = { fetchRealtime, fetchTrend, fetchKline };
