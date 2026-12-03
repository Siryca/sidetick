'use strict';

/**
 * 新浪期货：实时 / 分时 / 日K / 分钟K
 * 实测：hq.sinajs.cn 与 stock2.finance.sina.com.cn 均可用
 */
const { TextDecoder } = require('util');
const gbk = new TextDecoder('gbk');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  Referer: 'https://finance.sina.com.cn/'
};

async function getText(url, timeout = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    return gbk.decode(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** 从 JSONP 文本里截出数组 */
function jsonpToArray(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < 0) return [];
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
}

/** 解析实时行情 */
function parseRealtime(text) {
  const out = [];
  const re = /var hq_str_nf_([A-Za-z0-9]+)="([^"]*)";/g;
  let m;
  while ((m = re.exec(text))) {
    const symbol = m[1].toUpperCase();
    const f = m[2].split(',');
    if (!f.length) continue;

    let name, price, preSettle, open, high, low, volume, openInterest;

    if (Number.isNaN(Number(f[0]))) {
      // 商品期货：名称,时间,开,高,低,?,买,卖,最新,?,昨结算,...
      name = f[0];
      open = Number(f[2]);
      high = Number(f[3]);
      low = Number(f[4]);
      price = Number(f[8]);
      preSettle = Number(f[10]);
      openInterest = Number(f[13]);
      volume = Number(f[14]);
    } else {
      // 中金所：开,高,低,最新,量,额,持仓,?,?,涨停,跌停,...,昨结算(14),...,日期(30),时间(31)
      open = Number(f[0]);
      high = Number(f[1]);
      low = Number(f[2]);
      price = Number(f[3]);
      volume = Number(f[4]);
      openInterest = Number(f[6]);
      const up = Number(f[9]);
      const down = Number(f[10]);
      preSettle = Number(f[14]) || (up && down ? (up + down) / 2 : 0);
      name = f[f.length - 1] || symbol;
    }

    if (!Number.isFinite(price) || price <= 0) continue;
    const change = preSettle ? price - preSettle : 0;
    const changePct = preSettle ? (change / preSettle) * 100 : 0;

    out.push({
      symbol,
      name,
      price,
      preClose: preSettle,
      open,
      high,
      low,
      volume,
      openInterest,
      change,
      changePct,
      status: 'ok'
    });
  }
  return out;
}

async function fetchRealtime(symbols) {
  if (!symbols.length) return [];
  const text = await getText(`https://hq.sinajs.cn/list=${symbols.map((s) => `nf_${s}`).join(',')}`);
  return parseRealtime(text);
}

/** 分时：getMinLine → [["21:00", price, avg, vol, oi, ?, date], ...] */
async function fetchTrend(symbol) {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_${symbol}=/InnerFuturesNewService.getMinLine?symbol=${symbol}`;
  const rows = jsonpToArray(await getText(url));
  const points = rows.map((r) => ({
    time: r[0],
    price: Number(r[1]),
    avg: Number(r[2]),
    volume: Number(r[3]),
    ts: 0
  })).filter((p) => Number.isFinite(p.price) && p.price > 0);
  return { points, preClose: 0, name: '' };
}

/** 日 K：getDailyKLine → [{d,o,h,l,c,v,p}] */
async function fetchDailyKline(symbol) {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_${symbol}=/InnerFuturesNewService.getDailyKLine?symbol=${symbol}`;
  const rows = jsonpToArray(await getText(url, 12000));
  return rows.map((r) => ({
    timestamp: new Date(String(r.d).replace(/-/g, '/') + ' 00:00').getTime(),
    open: Number(r.o),
    close: Number(r.c),
    high: Number(r.h),
    low: Number(r.l),
    volume: Number(r.v),
    amount: 0
  })).filter((b) => b.timestamp && Number.isFinite(b.close));
}

/** 分钟 K：getFewMinLine?type=5|15|30|60 → [{d,o,h,l,c,v,p}] */
async function fetchMinKline(symbol, type = 60) {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_${symbol}=/InnerFuturesNewService.getFewMinLine?symbol=${symbol}&type=${type}`;
  const rows = jsonpToArray(await getText(url, 12000));
  return rows.map((r) => ({
    timestamp: new Date(String(r.d).replace(/-/g, '/')).getTime(),
    open: Number(r.o),
    close: Number(r.c),
    high: Number(r.h),
    low: Number(r.l),
    volume: Number(r.v),
    amount: 0
  })).filter((b) => b.timestamp && Number.isFinite(b.close));
}

module.exports = { fetchRealtime, fetchTrend, fetchDailyKline, fetchMinKline, parseRealtime, fetchStockRealtime, fetchStockTrend, fetchStockKline };

/* ================= 股票 / 指数（新浪） =================
 * 新浪的 A 股分时接口（getMinLine）已经下线，只剩 K 线接口，
 * 所以股票"分时"用 5 分钟 K 拼出来，粒度写进返回值供界面提示。
 */

/** 批量实时：var hq_str_sh600519="名称,开,昨收,现价,高,低,..." */
async function fetchStockRealtime(codes) {
  if (!codes || !codes.length) return [];
  const text = await getText(`https://hq.sinajs.cn/list=${codes.join(',')}`);
  const out = [];
  const re = /var hq_str_([a-z]{2}\d+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const f = m[2].split(',');
    if (f.length < 32) continue;
    const price = Number(f[3]);
    const preClose = Number(f[2]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const change = price - preClose;
    out.push({
      tencent: m[1],
      code: m[1].slice(2),
      name: f[0],
      price,
      preClose,
      open: Number(f[1]),
      high: Number(f[4]),
      low: Number(f[5]),
      volume: Number(f[8]),
      amount: Number(f[9]),
      change,
      changePct: preClose ? (change / preClose) * 100 : 0,
      time: `${f[30]} ${f[31]}`,
      status: 'ok'
    });
  }
  return out;
}

const STOCK_SCALE = { day: 240, week: 1200, month: 7200, m1: 1, m5: 5, m15: 15, m30: 30, m60: 60 };

/** 股票 K 线（日/周/月/60 分/5 分） */
async function fetchStockKline(symbol, period) {
  const scale = STOCK_SCALE[period] || 240;
  const len = scale === 240 ? 320 : scale === 1200 ? 200 : scale === 7200 ? 120 : 320;
  const url = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData' +
    `?symbol=${symbol}&scale=${scale}&ma=no&datalen=${len}`;
  const rows = jsonpToArray(await getText(url, 12000));
  const bars = rows.map((r) => ({
    timestamp: new Date(String(r.day).replace(/-/g, '/')).getTime(),
    open: Number(r.open),
    close: Number(r.close),
    high: Number(r.high),
    low: Number(r.low),
    volume: Number(r.volume),
    amount: Number(r.amount || 0)
  })).filter((b) => b.timestamp && Number.isFinite(b.close) && b.close > 0);
  return { name: '', bars };
}

/** 股票"分时"：用 5 分钟 K 线代替，返回 granularity 让界面标注 */
async function fetchStockTrend(symbol) {
  const [{ bars }, rt] = await Promise.all([
    fetchStockKline(symbol, 'm5'),
    fetchStockRealtime([symbol]).catch(() => [])
  ]);
  // 5 分钟 K 会带出前几天，只留最后一个交易日
  const lastBar = bars[bars.length - 1];
  const sameDay = (ts) => {
    const a = new Date(ts);
    const b = new Date(lastBar ? lastBar.timestamp : ts);
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  };
  const points = bars.filter((b) => sameDay(b.timestamp)).map((b) => {
    const d = new Date(b.timestamp);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return { time: `${hh}:${mm}`, ts: b.timestamp, price: b.close, volume: b.volume, avg: 0 };
  });
  return {
    points,
    preClose: rt[0] ? rt[0].preClose : 0,
    name: rt[0] ? rt[0].name : '',
    granularity: '5m'
  };
}
