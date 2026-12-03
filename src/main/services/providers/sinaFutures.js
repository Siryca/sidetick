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

module.exports = { fetchRealtime, fetchTrend, fetchDailyKline, fetchMinKline, parseRealtime };
