'use strict';

/**
 * 同花顺行情（d.10jqka.com.cn）
 * ------------------------------------------------------------------
 * 同花顺的代码体系和别家不一样，统一按前缀区分：
 *   bk_881275  板块指数（881 行业 / 885 概念 / 886 特色）
 *   hs_600519  沪深个股、深证指数（399xxx 直接用原码）
 *   hs_1A0001  上证系指数（000001 上证 / 1B0016 上证50 / 1B0300 沪深300 …）
 * 这套 88xxxx 板块指数只有同花顺有，腾讯、新浪、东财都取不到。
 *
 * 接口形态（非官方，公开 JSONP）：
 *   实时   /v6/realhead/{code}/last.js   items 里是按编号存的字段（10 现价 / 6 昨收）
 *   分时   /v6/time/{code}/last.js       data 为 "HHMM,价格,成交额,均价,成交量;"
 *   K 线   /v6/line/{code}/{周期}/last.js data 为 "日期,开,高,低,收,量,额,…;"
 *
 * 几个坑（都踩过）：
 *   - 板块代码前缀必须是 bk_，用 hs_ 会直接 502；中证 930xxx 用同花顺这套取不到。
 *   - 周期号：01 日 / 11 周 / 31 月 / 52 六十分钟；120 分钟没有，靠 60 分钟两根合一根。
 *   - 返回值是 `quotebridge_xxx({...})`，不是纯 JSON，要先剥壳。
 *   - 分时的第 3 列是成交额不是成交量，成交量在第 5 列（早期版本取错过）。
 *   - 板块指数没有"开盘价"这个字段，items.7 是均价，别当开盘价用。
 */

const HOST = 'http://d.10jqka.com.cn/v6';
const WEB = 'http://q.10jqka.com.cn';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  Referer: 'http://q.10jqka.com.cn/',
  Accept: '*/*'
};

/**
 * 周期 → 同花顺周期号（实测：60 一分钟 / 40 三十分钟 / 50 六十分钟 / 01 日 / 11 周 / 21 月）
 * 60 分钟线分两套：个股和指数用 52，板块用 50（用错会 502 或返回 1 分钟线）。
 * 五分钟：板块用 30；个股/指数同花顺没有原生 5 分钟线，只能拿 1 分钟按 5 根合。
 */
const PERIOD = { m1: '60', m30: '40', day: '01', week: '11', month: '21' };
const M5 = { board: '30' };
const M60 = { board: '50', other: '52' };

/** 代码 → 周期号 */
function periodCode(code, period) {
  const board = String(code).startsWith('bk_');
  // 全球指数（gzs_/hk_）的 60 分钟线用 50，和板块一样；用 52 会 502
  const global = /^(gzs_|hk_)/.test(String(code));
  if (period === 'm60') return board || global ? M60.board : M60.other;
  if (period === 'm5') return board ? M5.board : PERIOD.m1;
  return PERIOD[period] || PERIOD.day;
}

/** 数字兜底：同花顺会把没有的字段给成空串 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 取 JSONP 并剥壳成对象；502/断连重试一次（同花顺偶尔抽风） */
async function getPayload(url, timeout = 8000, retry = 1) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) throw new Error(`ths ${res.status}`);
    const text = await res.text();
    const m = text.match(/^\s*[\w$.]+\((.*)\)\s*;?\s*$/s);
    return JSON.parse(m ? m[1] : text);
  } catch (e) {
    if (retry > 0) {
      clearTimeout(timer);
      return getPayload(url, timeout, retry - 1);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 板块代码解析 ----------------
 * 同花顺客户端里的板块代码（BK1184 人形机器人、H30690 机器人、800006 A股平均股价）
 * 和网页行情用的 88xxxx 不是一套：d.10jqka 只认 bk_88xxxx。
 * 这里按「名字」去同花顺网页的行业 / 概念列表里反查真实代码，查到的结果缓存一天。
 */
const NAME_TTL = 24 * 3600 * 1000;
const nameCache = new Map();     // 名称 → 88xxxx / null
let boardListPromise = null;     // Map<名称, 88xxxx>（行业页直接给代码）
let conceptListPromise = null;   // Map<名称, 详情页 id>

function normName(s) {
  return String(s || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（(].*?[）)]/g, '')
    .replace(/(板块|概念|行业|指数)$/g, '')
    .replace(/[ⅠⅡⅢⅣⅤⅥ]+$/g, '')
    .trim();
}

async function fetchText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) throw new Error(`ths ${res.status}`);
    // 同花顺网页是 GBK，直接 text() 会拿到乱码名字（代码不受影响，但按名字查就废了）
    const buf = Buffer.from(await res.arrayBuffer());
    return new TextDecoder('gbk').decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

/** 行业板块页：code/881155/ 银行 */
function industryList() {
  if (!boardListPromise) {
    boardListPromise = (async () => {
      const map = new Map();
      try {
        const html = await fetchText(`${WEB}/thshy/`);
        const re = /code\/(\d{6})\/[^>]*>([^<]{1,24})</g;
        let m;
        while ((m = re.exec(html))) map.set(normName(m[2]), { code: m[1], name: m[2] });
      } catch (e) { /* 页面挂了就走概念兜底 */ }
      return map;
    })();
  }
  return boardListPromise;
}

/** 概念板块页：只给详情 id（309119 人形机器人），详情页里才有 886069 */
function conceptList() {
  if (!conceptListPromise) {
    conceptListPromise = (async () => {
      const map = new Map();
      try {
        const html = await fetchText(`${WEB}/gn/`);
        const re = /gn\/detail\/code\/(\d+)\/"[^>]*>([^<]{1,24})</g;
        let m;
        while ((m = re.exec(html))) map.set(normName(m[2]), { id: m[1], name: m[2] });
      } catch (e) { /* ignore */ }
      return map;
    })();
  }
  return conceptListPromise;
}

/** 从概念详情页抠出报价代码（886069） */
async function conceptQuoteCode(detailId) {
  const html = await fetchText(`${WEB}/gn/detail/code/${detailId}/`);
  const m = html.match(/<h3>[^<]*<span>(88\d{4})<\/span>/);
  return m ? m[1] : null;
}

/** 名称 → 88xxxx；查不到返回 null */
async function resolveByName(name) {
  const key = normName(name);
  if (!key) return null;
  const hit = nameCache.get(key);
  if (hit !== undefined && Date.now() - hit.at < (hit.code ? NAME_TTL : 5 * 60 * 1000)) return hit.code;

  let code = null;
  const ind = await industryList();
  const indHit = ind.get(key);
  if (indHit) code = indHit.code;

  if (!code) {
    const gn = await conceptList();
    let hit = gn.get(key);
    // 模糊兜底：输入“机器人”能落到“机器人概念”，只在唯一命中时采用
    if (!hit) {
      const cands = [];
      for (const [n, info] of gn) if (n.includes(key) || key.includes(n)) cands.push([n, info]);
      if (cands.length === 1) hit = cands[0][1];
      else if (cands.length > 1) {
        cands.sort((a, b) => a[0].length - b[0].length);
        hit = cands[0][1];
      }
    }
    if (hit) code = await conceptQuoteCode(hit.id);
  }

  nameCache.set(key, { at: Date.now(), code });
  return code;
}

/** 名称是不是代码本身（用户直接敲 881155 / BK1184 时，不能拿它去和实时名称做相等校验） */
function isCodeLikeName(name) {
  return /^(?:\d{6}|BK\d{3,6}|H\d{4,6}|800\d{3})$/i.test(String(name || '').trim());
}

/**
 * 88xxxx 板块代码直接查：不经过 codeFor 的名称校验，直接拿实时返回的真实名称。
 * 只认网页行情用的 88xxxx；BK1184/H30590/800005 是客户端别名，交给上层用东财名称反查。
 */
async function fetchBoardByCode(raw) {
  const code = String(raw || '').replace(/^bk_/i, '').trim();
  if (!/^88\d{4}$/.test(code)) return null;
  try {
    const q = await fetchOneRealtime(`bk_${code}`);
    if (!q) return null;
    return { code, name: q.name || code, thscode: `bk_${code}`, quote: q };
  } catch (e) {
    return null;
  }
}

/**
 * 板块名称搜索：行业页直接有 88xxxx，概念页先拿详情 id，命中后再解析成 88xxxx。
 * 只给搜索用，不替代 resolveByName 的单结果反查。
 * @returns {Promise<Array<{code:string,name:string,thscode:string}>>}
 */
async function searchBoards(keyword, limit = 8) {
  const key = normName(keyword);
  if (!key || /^\d{6}$/.test(key)) return [];
  const [inds, cons] = await Promise.all([industryList(), conceptList()]);
  const out = [];
  const seen = new Set();

  const add = (name, info, kind) => {
    const n = normName(name);
    if (!n) return;
    let score = 3;
    if (n === key) score = 0;
    else if (n.startsWith(key)) score = 1;
    else if (n.includes(key) || key.includes(n)) score = 2;
    else return;
    const dedupe = info.code ? `i:${info.code}` : `c:${info.id}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    out.push({ name, code: info.code || null, detailId: info.id || null, kind, score, len: n.length });
  };

  for (const [n, info] of inds) add(info.name || n, info, 'industry');
  for (const [n, info] of cons) add(info.name || n, info, 'concept');

  out.sort((a, b) => a.score - b.score || a.len - b.len || a.name.localeCompare(b.name, 'zh'));
  const top = out.slice(0, Math.max(1, limit));
  const rows = await Promise.all(top.map(async (c) => {
    if (c.code) return { code: c.code, name: c.name, thscode: `bk_${c.code}` };
    if (!c.detailId) return null;
    const code = await conceptQuoteCode(c.detailId);
    return code ? { code, name: c.name, thscode: `bk_${code}` } : null;
  }));
  const uniq = new Map();
  for (const row of rows) if (row && !uniq.has(row.code)) uniq.set(row.code, row);
  return [...uniq.values()];
}

/** 两个名字是否指同一个板块（允许一边带“概念/板块”后缀） */
function sameName(a, b) {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return true;
  return x === y || x.includes(y) || y.includes(x);
}

/** 给一个标的算出可用的同花顺代码；板块会按名字纠偏，查不到返回 null */
const codeCache = new Map(); // `${code}:${name}` → { at, code }
async function codeFor(item) {
  if (!item) return null;
  if (item.market !== 'board') return item.thscode || null;

  const key = `${item.code}:${normName(item.name)}`;
  const hit = codeCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.code;

  let result = null;
  const direct = item.thscode;
  // 名称本身就是代码时（直接搜 881155），不做名称相等校验，直接信任这个代码；
  // 名称是中文时仍校验，防止旧配置里的代码已经改指到别的板块。
  if (direct && item.name && !isCodeLikeName(item.name)) {
    try {
      const q = await fetchOneRealtime(direct);
      if (q && sameName(q.name, item.name)) result = direct;
    } catch (e) { /* 直接代码 502，继续按名字找 */ }
  } else if (direct) {
    result = direct;
  }

  if (!result) {
    const alt = await resolveByName(item.name);
    result = alt ? `bk_${alt}` : null;
  }
  codeCache.set(key, { at: Date.now(), code: result });
  return result;
}

/** 单个代码的实时快照（板块或个股，字段编号通用） */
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
    open: 0,                       // 板块指数不提供开盘价，个股这里也不稳，统一按 0
    high: num(it['8']),
    low: num(it['9']),
    change,
    changePct,
    volume: num(it['527198']),
    amount: num(it['13']),
    time: it.updateTime || it.time || ''
  };
}

/**
 * 批量取实时快照（个股 / 指数 / 板块）
 * @param {object[]} items normalize() 之后的标的
 * @returns {Promise<Array<{id:string,quote?:object,unsupported?:string}>>}
 */
async function fetchRealtime(items) {
  if (!items || !items.length) return [];
  const out = [];
  await Promise.all(items.map(async (it) => {
    const code = await codeFor(it);
    if (!code) {
      out.push({ id: it.id, unsupported: '同花顺未收录该板块/指数，换腾讯或东财试试' });
      return;
    }
    try {
      const q = await fetchOneRealtime(code);
      if (q) out.push({ id: it.id, quote: q });
    } catch (e) { /* 单只失败交给上层标 stale */ }
  }));
  return out;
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
    // 列：时间, 价格, 成交额, 均价, 成交量
    const cols = row.split(',');
    const hm = cols[0];
    const hh = Number(hm.slice(0, 2));
    const mm = Number(hm.slice(2, 4));
    return {
      time: `${hm.slice(0, 2)}:${hm.slice(2, 4)}`,
      ts: new Date(y, mo, da, hh, mm).getTime(),
      price: num(cols[1]),
      volume: num(cols[4])
    };
  }).filter((p) => p.price > 0);
  return { points, preClose: num(d.pre), name: d.name || '' };
}

/** 把细周期按 n 根合成粗周期（跨交易日、跨午休自动断开） */
function mergeBars(bars, n) {
  const out = [];
  let bucket = [];
  let key = '';
  const flush = () => {
    if (!bucket.length) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    out.push({
      timestamp: last.timestamp,
      open: first.open,
      high: Math.max(...bucket.map((b) => b.high)),
      low: Math.min(...bucket.map((b) => b.low)),
      close: last.close,
      volume: bucket.reduce((s, b) => s + b.volume, 0),
      amount: bucket.reduce((s, b) => s + b.amount, 0)
    });
    bucket = [];
  };
  for (const b of bars) {
    const d = new Date(b.timestamp);
    const k = `${d.getFullYear()}${d.getMonth() + 1}${d.getDate()}-${d.getHours() < 12 ? 'am' : 'pm'}`;
    if (k !== key) {
      flush();
      key = k;
    }
    bucket.push(b);
    if (bucket.length >= n) flush();
  }
  flush();
  return out;
}

/**
 * K 线
 * @param {string} code bk_881275
 * @param {'m1'|'m5'|'m15'|'m30'|'m60'|'day'|'week'|'month'} period
 */
async function fetchKline(code, period) {
  // 同花顺没有原生 5/15 分钟：板块 5 分钟拿 30 号，其余全部由 1 分钟合成
  const synth = period === 'm15' ? (String(code).startsWith('bk_') ? [ 'm5', 3 ] : [ 'm1', 15 ])
    : period === 'm5' && !String(code).startsWith('bk_') ? [ 'm1', 5 ]
      : null;

  const j = await (async () => {
    const srcPeriod = synth ? synth[0] : period;
    const p = periodCode(code, srcPeriod);
    // 年度文件比 last.js 历史长得多：1 分钟 1.1 万根、30 分 1700+、日线整年；
    // 周/月与少数板块年度文件可能为空，空了再退回 last.js
    let year = null;
    if (['m1', 'm5', 'm30', 'm60', 'day'].includes(srcPeriod)) {
      try {
        year = await getPayload(`${HOST}/line/${code}/${p}/${new Date().getFullYear()}.js`);
      } catch (e) { /* 年度文件没有就走 last */ }
    }
    if (year && year.data) return year;
    return getPayload(`${HOST}/line/${code}/${p}/last.js`);
  })();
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
  return { name: j.name || '', bars: synth ? mergeBars(bars, synth[1]) : bars };
}

module.exports = {
  fetchRealtime, fetchTrend, fetchKline, codeFor, resolveByName,
  searchBoards, fetchBoardByCode, normName
};
