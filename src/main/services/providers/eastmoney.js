'use strict';

/**
 * 东方财富：分时 / 历史K线 / 标的搜索
 * 实测：push2his 可用；push2（实时）在本机不可达，实时行情由腾讯与新浪承担
 */
const HIS = 'https://push2his.eastmoney.com';
const SEARCH = 'https://searchapi.eastmoney.com/api/suggest/get';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/'
};

async function getJSON(url, timeout = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 把 "YYYY-MM-DD" / "YYYY-MM-DD HH:mm" 转成毫秒时间戳 */
function toTs(str) {
  if (!str) return 0;
  const s = str.length <= 10 ? `${str} 00:00` : str;
  const d = new Date(s.replace(/-/g, '/'));
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

/**
 * 历史 K 线
 * @param {string} secid 形如 1.600519
 * @param {number} klt 101日 102周 103月 60小时 30/15/5分钟
 * @param {number} limit 取最后 N 根
 */
async function fetchKline(secid, klt, limit = 260) {
  const url = `${HIS}/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58` +
    `&klt=${klt}&fqt=1&beg=0&end=20500101&lmt=${limit}`;
  const j = await getJSON(url);
  const d = j && j.data;
  if (!d || !Array.isArray(d.klines)) return { name: d && d.name, bars: [] };
  const bars = d.klines.map((line) => {
    const [t, o, c, h, l, v, a] = line.split(',');
    return {
      timestamp: toTs(t),
      open: Number(o),
      close: Number(c),
      high: Number(h),
      low: Number(l),
      volume: Number(v),
      amount: Number(a)
    };
  }).filter((b) => b.timestamp && Number.isFinite(b.close));
  return { name: d.name, bars: bars.slice(-limit), preClose: d.preKPrice };
}

/** 分时（1 分钟粒度）；ndays=5 即五日分时 */
async function fetchTrend(secid, ndays = 1) {
  const url = `${HIS}/api/qt/stock/trends2/get?secid=${secid}` +
    `&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13` +
    `&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=${ndays}&iscr=0`;
  const j = await getJSON(url);
  const d = j && j.data;
  if (!d || !Array.isArray(d.trends)) return { points: [], preClose: 0 };
  const points = d.trends.map((line) => {
    const [t, , close, , , vol, , avg] = line.split(',');
    const hm = t.slice(11, 16);
    return {
      time: ndays > 1 ? `${t.slice(5, 7)}/${t.slice(8, 10)} ${hm}` : hm,
      ts: toTs(t),
      price: Number(close),
      avg: Number(avg),
      volume: Number(vol)
    };
  }).filter((p) => Number.isFinite(p.price) && p.price > 0);
  return { points, preClose: Number(d.preClose || d.prePrice || 0), name: d.name };
}

/** 标的搜索 */
async function search(keyword, count = 8) {
  const url = `${SEARCH}?input=${encodeURIComponent(keyword)}&type=14` +
    `&token=D43BF722C8E33BDC906FB84D85E326E8&count=${count}`;
  const j = await getJSON(url);
  const rows = (j && j.QuotationCodeTable && j.QuotationCodeTable.Data) || [];
  return rows
    .filter((r) => /AStock|Index|Futures|基金|港股|美股/.test(`${r.Classify}`) || true)
    .map((r) => ({
      code: r.Code,
      name: r.Name,
      classify: r.Classify,
      marketType: r.SecurityTypeName,
      exchange: r.JYS || '',
      mktNum: r.MktNum,
      emSecid: r.QuoteID,
      unifiedCode: r.UnifiedCode
    }));
}

/* ---------------- 实时快照（东财的 push2 实时接口在本网络不通，
 * 只能取分时曲线的最后一点，粒度是 1 分钟，界面会标注「分钟级」） ---------------- */
const snapCache = new Map();

async function fetchSnapshot(secid) {
  const hit = snapCache.get(secid);
  if (hit && Date.now() - hit.at < 3000) return hit.v;

  const t = await fetchTrend(secid);
  const pts = t.points || [];
  const last = pts[pts.length - 1];
  let v = null;
  if (last) {
    const prices = pts.map((p) => p.price).filter((n) => Number.isFinite(n));
    v = {
      name: t.name || '',
      price: last.price,
      preClose: t.preClose || 0,
      high: Math.max(...prices),
      low: Math.min(...prices),
      open: pts[0].price,
      volume: last.volume || 0,
      change: last.price - (t.preClose || last.price),
      changePct: t.preClose ? ((last.price - t.preClose) / t.preClose) * 100 : 0,
      granularity: '1m'
    };
  }
  snapCache.set(secid, { at: Date.now(), v });
  return v;
}

module.exports = { fetchKline, fetchTrend, fetchSnapshot, search, toTs };
