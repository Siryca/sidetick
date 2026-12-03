'use strict';

/**
 * 腾讯行情（股票 / 指数实时）
 * 接口：https://qt.gtimg.cn/q=sh600519,sz000858
 * 返回 GBK 编码的 v_xxx="..." 文本
 */
const { TextDecoder } = require('util');

const BASE = 'https://qt.gtimg.cn/q=';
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

module.exports = { fetchRealtime, parse };
