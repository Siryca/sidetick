'use strict';

/**
 * 腾讯行情（股票 / 指数）
 * ------------------------------------------------------------------
 * 实时：https://qt.gtimg.cn/q=sh600519      GBK 文本，可批量
 * 分时：https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=...
 * K 线：fqkline（日/周/月，前复权） + mkline（60 分钟）
 */
const { TextDecoder } = require('util');

const BASE = 'https://qt.gtimg.cn/q=';
const WEB = 'https://web.ifzq.gtimg.cn/appstock/app';
const IFZQ = 'https://ifzq.gtimg.cn/appstock/app';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  Referer: 'https://gu.qq.com/'
};

const gbk = new TextDecoder('gbk');

async function request(url, timeout = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    const buf = await res.arrayBuffer();
    return gbk.decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

function parse(text) {
  const out = [];
  const re = /v_([a-z]{2}\d+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const f = m[2].split('~');
    if (f.length < 35) continue;
    const price = Number(f[3]);
    const preClose = Number(f[4]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const change = Number(f[31]) || (price - preClose);
    const changePct = Number(f[32]) || (preClose ? (change / preClose) * 100 : 0);
    out.push({
      tencent: m[1],
      code: f[2],
      name: f[1],
      price,
      preClose,
      open: Number(f[5]),
      high: Number(f[33]),
      low: Number(f[34]),
      change,
      changePct,
      volume: Number(f[6]) * 100,
      amount: Number(f[37]) * 10000,
      time: f[30],
      status: 'ok'
    });
  }
  return out;
}

/** @param {string[]} codes 形如 ['sh600519','sz399006'] */
async function fetchRealtime(codes) {
  if (!codes.length) return [];
  const list = await request(BASE + codes.join(','));
  return parse(list);
}

/* ---------------- 分时 / K 线 ---------------- */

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

function tsOfDay(str) {
  const d = new Date(`${str.slice(0, 4)}/${str.slice(5, 7)}/${str.slice(8, 10)} 00:00`);
  return d.getTime();
}

/** 当日分时：行格式 "HHMM 价格 成交量 成交额" */
async function fetchTrend(code) {
  const [min, rt] = await Promise.all([
    getJSON(`${WEB}/minute/query?code=${code}`),
    fetchRealtime([code]).catch(() => [])
  ]);
  const d = min && min.data && min.data[code];
  const rows = d && d.data && d.data.data;
  if (!Array.isArray(rows)) return { points: [], preClose: 0 };
  const date = String(d.data.date || '');
  const y = Number(date.slice(0, 4));
  const mo = Number(date.slice(4, 6)) - 1;
  const da = Number(date.slice(6, 8));
  const points = rows.map((row) => {
    const [hm, price, volume] = String(row).split(' ');
    return {
      time: `${hm.slice(0, 2)}:${hm.slice(2, 4)}`,
      ts: new Date(y, mo, da, Number(hm.slice(0, 2)), Number(hm.slice(2, 4))).getTime(),
      price: Number(price),
      volume: Number(volume)
    };
  }).filter((p) => Number.isFinite(p.price) && p.price > 0);
  return { points, preClose: rt[0] ? rt[0].preClose : 0 };
}

const PERIOD_PARAM = { day: ['day', 320], week: ['week', 200], month: ['month', 120] };
const MINUTE_PERIOD = new Set(['m1', 'm5', 'm15', 'm30', 'm60', 'm120']);

/** 分钟线统一走 mkline，周期直接写 m1/m5/m15/m30/m60 */
async function fetchMinuteKline(code, period) {
  const p = period === 'm120' ? 'm60' : period;
  const j = await getJSON(`${IFZQ}/kline/mkline?param=${code},${p},,320`);
  const d = (j && j.data && j.data[code]) || {};
  const rows = d[p] || [];
  let bars = rows.map((r) => {
    const t = String(r[0]);
    return {
      timestamp: new Date(Number(t.slice(0, 4)), Number(t.slice(4, 6)) - 1, Number(t.slice(6, 8)),
        Number(t.slice(8, 10)), Number(t.slice(10, 12))).getTime(),
      open: Number(r[1]),
      close: Number(r[2]),
      high: Number(r[3]),
      low: Number(r[4]),
      volume: Number(r[5])
    };
  }).filter((b) => b.timestamp && b.close > 0);
  // 120 分钟：同一天内两根 60 分钟合一根
  if (period === 'm120') bars = mergeByDay(bars, 2);
  return { name: '', bars };
}

/** 按 n 根合一根，跨日和午休断开 */
function mergeByDay(bars, n) {
  const out = [];
  let bucket = [];
  let key = '';
  const flush = () => {
    if (!bucket.length) return;
    out.push({
      timestamp: bucket[bucket.length - 1].timestamp,
      open: bucket[0].open,
      high: Math.max(...bucket.map((b) => b.high)),
      low: Math.min(...bucket.map((b) => b.low)),
      close: bucket[bucket.length - 1].close,
      volume: bucket.reduce((s, b) => s + b.volume, 0)
    });
    bucket = [];
  };
  for (const b of bars) {
    const d = new Date(b.timestamp);
    const k = `${d.getFullYear()}${d.getMonth() + 1}${d.getDate()}-${d.getHours() < 12 ? 'am' : 'pm'}`;
    if (k !== key) { flush(); key = k; }
    bucket.push(b);
    if (bucket.length >= n) flush();
  }
  flush();
  return out;
}

/**
 * 五日分时：每一天一段 {"date":"20261203","data":["0930 价 量 额",…],"prec":"昨收"}
 * 返回把 5 天拼成一条线，时间用 MMDD HHMM 标注
 */
async function fetchFiveDay(code) {
  const j = await getJSON(`${WEB}/day/query?code=${code}`);
  const d = (j && j.data && j.data[code]) || {};
  const days = (Array.isArray(d.data) ? d.data : []).slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date))); // 接口给的是倒序，画图要正序
  const points = [];
  let preClose = 0;
  for (const day of days) {
    const ds = String(day.date || '');
    if (ds.length !== 8) continue;
    if (!preClose) preClose = Number(day.prec) || 0;
    for (const row of day.data || []) {
      const [hm, price, volume] = String(row).split(' ');
      const hh = Number(hm.slice(0, 2));
      const mm = Number(hm.slice(2, 4));
      // 收盘后接口会补 15:00 以后的脏数据，直接丢掉
      if (!(hh === 9 || hh === 10 || hh === 11 || (hh >= 13 && hh <= 15)) || (hh === 15 && mm > 0)) continue;
      const p = Number(price);
      if (!Number.isFinite(p) || p <= 0) continue;
      points.push({
        time: `${ds.slice(4, 6)}/${ds.slice(6, 8)} ${hm.slice(0, 2)}:${hm.slice(2, 4)}`,
        ts: new Date(Number(ds.slice(0, 4)), Number(ds.slice(4, 6)) - 1, Number(ds.slice(6, 8)), hh, mm).getTime(),
        price: p,
        volume: Number(volume) || 0
      });
    }
  }
  return { points, preClose, name: '' };
}

/**
 * K 线：日/周/月走 fqkline（前复权），分钟线走 mkline
 * 行格式：K 线 [日期, 开, 收, 高, 低, 量]；分钟 [YYYYMMDDHHMM, 开, 收, 高, 低, 量, ...]
 */
async function fetchKline(code, period) {
  if (MINUTE_PERIOD.has(period)) return fetchMinuteKline(code, period);

  const [p, limit] = PERIOD_PARAM[period] || PERIOD_PARAM.day;
  const j = await getJSON(`${WEB}/fqkline/get?param=${code},${p},,,${limit},qfq`);
  const d = (j && j.data && j.data[code]) || {};
  const rows = d[`qfq${p}`] || d[p] || [];
  const bars = rows.map((r) => ({
    timestamp: tsOfDay(r[0]),
    open: Number(r[1]),
    close: Number(r[2]),
    high: Number(r[3]),
    low: Number(r[4]),
    volume: Number(r[5])
  })).filter((b) => b.timestamp && b.close > 0);
  return { name: '', bars };
}

module.exports = { fetchRealtime, parse, fetchTrend, fetchKline, fetchFiveDay };
