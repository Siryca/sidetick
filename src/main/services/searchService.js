'use strict';

/**
 * 自选搜索（v1）
 * ------------------------------------------------------------------
 * 统一入口：东财负责通用搜索，同花顺负责板块字典。
 * 搜索结果是“候选”，不是最终自选；写配置前由 panel.addItem() 保存
 * emSecid / thscode / codes，normalize() 不再靠代码形态二次猜。
 *
 * auto 的含义：
 *   - 当前源是同花顺：同花顺板块结果优先，东财补股票/指数；
 *   - 当前源是其他：东财为主；板块/全球指数尽量补上同花顺代码；
 *   - 某一家超时/502 时返回另一家的部分结果，不把整个搜索清空。
 *
 * 为什么不做四家平级搜索：
 *   腾讯/新浪的搜索主要是股票/ETF，板块和 KOSPI 指数都没有；
 *   维护四套解析器的收益很低。它们的代码在写自选时由 normalize() 生成。
 */

const em = require('./providers/eastmoney');
const ths = require('./providers/ths');
const { marketFromClassify, isBoardCode, GLOBAL_INDICES } = require('./symbols');

const MAX = 8;

function cleanKeyword(keyword) {
  return String(keyword || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32);
}

/** 东财 JYS / Classify → 地理市场；仅用于搜索结果展示，不参与行情链路 */
function regionOf(exchange, classify) {
  const ex = String(exchange || '').toUpperCase();
  if (ex === 'QQZS' || /UniversalIndex/.test(String(classify || ''))) return 'GLOBAL';
  if (ex === 'KRX') return 'KR';
  if (/HK/.test(ex)) return 'HK';
  if (/NASDAQ|NYSE|AMEX|US/.test(ex)) return 'US';
  return 'CN';
}

function uniqueSource(a, b) {
  return [...new Set(`${a || ''}+${b || ''}`.split('+').filter(Boolean))].join('+');
}

/** 东财搜索结果 → 统一候选 */
function emCandidate(row) {
  const assetType = marketFromClassify(row.classify);
  let code = String(row.code || '').trim();
  let name = row.name || '';
  let emSecid = row.emSecid || null;
  let thscode = null;
  let tencent = null;
  let sina = null;

  if (assetType === 'index' && /^[A-Za-z]/.test(code)) {
    code = code.toUpperCase();
    const g = GLOBAL_INDICES[code];
    if (g) {
      name = name || g.name;
      emSecid = emSecid || g.eastmoney;
      thscode = g.ths;
      tencent = g.tencent;
      sina = g.sina;
    }
  }

  return {
    assetType,
    market: regionOf(row.exchange, row.classify),
    code,
    name,
    exchange: row.exchange || '',
    emSecid,
    thscode,
    tencent,
    sinaStock: sina,
    codes: { eastmoney: emSecid, ths: thscode, tencent, sina },
    source: 'eastmoney'
  };
}

/** 同花顺板块结果 → 统一候选 */
function thsCandidate(row) {
  const thscode = row.thscode || (row.code ? `bk_${row.code}` : null);
  return {
    assetType: 'board',
    market: 'CN',
    code: String(row.code || ''),
    name: row.name || row.code || '',
    exchange: '',
    emSecid: row.emSecid || null,
    thscode,
    tencent: null,
    sinaStock: null,
    codes: { eastmoney: row.emSecid || null, ths: thscode, tencent: null, sina: null },
    source: 'ths'
  };
}

function keyOf(c) {
  if (c.assetType === 'board') {
    // 只要一边有同花顺代码就用它做规范键：东财候选补上 thscode 后，
    // 必须和同花顺候选落到同一个 key；两边都没 thscode 时才按名称归一。
    if (c.codes.ths) return `board:ths:${c.codes.ths}`;
    const nameKey = ths.normName(c.name);
    if (nameKey) return `board:name:${nameKey}`;
    if (c.codes.eastmoney) return `board:em:${c.codes.eastmoney}`;
    return 'board:name:';
  }
  if (c.assetType === 'index' && c.market === 'GLOBAL') return `index:${c.code.toUpperCase()}`;
  return `${c.assetType}:${c.code}`;
}

/** 合并同一条标的的两套代码；当前源的结果优先保留 name/code */
function combine(a, b, sourceId) {
  const bPreferred = sourceId === 'ths'
    ? b.source === 'ths' && a.source !== 'ths'
    : sourceId === 'eastmoney'
      ? b.source === 'eastmoney' && a.source !== 'eastmoney'
      : false;
  const primary = bPreferred ? b : a;
  const secondary = bPreferred ? a : b;
  const codes = { ...secondary.codes, ...primary.codes };
  for (const k of Object.keys(codes)) if (!codes[k] && secondary.codes[k]) codes[k] = secondary.codes[k];
  return {
    ...secondary,
    ...primary,
    codes,
    emSecid: codes.eastmoney || null,
    thscode: codes.ths || null,
    tencent: codes.tencent || null,
    sinaStock: codes.sina || null,
    source: uniqueSource(a.source, b.source)
  };
}

/** 两家都没补齐时，按归一化名称兜底合并；两边都有同花顺代码且不同则不合并 */
function canMergeByName(a, b) {
  if (a.assetType !== 'board' || b.assetType !== 'board') return false;
  if (!a.name || !b.name) return false;
  if (a.codes.ths && b.codes.ths && a.codes.ths !== b.codes.ths) return false;
  return ths.normName(a.name) === ths.normName(b.name);
}

function merge(list, sourceId) {
  const map = new Map();
  for (const c of list) {
    const key = keyOf(c);
    if (!map.has(key)) map.set(key, c);
    else map.set(key, combine(map.get(key), c, sourceId));
  }
  // keyOf 可能因为一边补到 thscode、另一边没补到而分叉；再按名称兜底合一次
  const out = [];
  for (const c of map.values()) {
    const hit = out.find((x) => canMergeByName(x, c));
    if (hit) Object.assign(hit, combine(hit, c, sourceId));
    else out.push(c);
  }
  return out;
}

/** 东财板块 → 补同花顺 88xxxx（银行Ⅱ → 881155） */
async function attachThs(c) {
  if (c.assetType !== 'board' || c.codes.ths) return c;
  try {
    const code = await ths.resolveByName(c.name);
    if (code) {
      c.codes.ths = `bk_${code}`;
      c.thscode = c.codes.ths;
    }
  } catch (e) { /* 板块字典挂了就先保留东财代码 */ }
  return c;
}

/** 同花顺板块 → 补东财 90.BKxxxx（只在当前源是东财时需要，避免每次搜索都多打一轮） */
async function attachEm(c) {
  if (c.assetType !== 'board' || c.codes.eastmoney) return c;
  try {
    const rows = await em.search(c.name, MAX);
    const target = ths.normName(c.name);
    const hit = rows.find((r) => marketFromClassify(r.classify) === 'board'
      && ths.normName(r.name) === target);
    if (hit && hit.emSecid) {
      c.codes.eastmoney = hit.emSecid;
      c.emSecid = hit.emSecid;
    }
  } catch (e) { /* 东财搜索失败就保留同花顺代码 */ }
  return c;
}

/** 排序：当前源优先，精确代码/名称优先，其余保持适配器返回顺序 */
function rank(list, keyword, sourceId) {
  const kw = cleanKeyword(keyword);
  const kwNorm = ths.normName(kw);
  const kwUpper = kw.toUpperCase();
  return list
    .map((c, i) => {
      let score = i;
      if (sourceId === 'ths' && c.codes.ths) score -= 100;
      if (sourceId === 'eastmoney' && c.codes.eastmoney) score -= 100;
      if (String(c.code).toUpperCase() === kwUpper) score -= 50;
      const n = ths.normName(c.name);
      if (n === kwNorm) score -= 30;
      else if (n.startsWith(kwNorm)) score -= 10;
      if (c.assetType === 'board' || c.assetType === 'index') score -= 1;
      return { c, score };
    })
    .sort((a, b) => a.score - b.score)
    .map((x) => x.c);
}

/**
 * @param {string} keyword
 * @param {string} sourceId 当前 dataSource：tencent|sina|eastmoney|ths
 * @returns {Promise<object[]>} 统一候选，最多 8 条
 */
async function search(keyword, sourceId = 'eastmoney') {
  const kw = cleanKeyword(keyword);
  if (!kw) return [];

  const boardCode = kw.replace(/^bk_/i, '');
  const boardLike = isBoardCode(boardCode);
  const latin = /^[A-Za-z]/.test(kw);
  const jobs = [];

  // 同花顺板块字典只在当前源是 THS 或用户直接输板块代码时启用；
  // 普通股票名/英文全球指数不扫字典，省一次 GBK 页面请求。
  const wantsThsBoards = boardLike
    ? /^88\d{4}$/.test(boardCode) || !/^(?:BK|H|800)/i.test(boardCode)
    : sourceId === 'ths' && !latin;
  if (wantsThsBoards) {
    jobs.push(ths.searchBoards(kw, MAX).then((rows) => rows.map(thsCandidate)));
  }
  jobs.push(em.search(kw, MAX).then((rows) => rows.map(emCandidate)));

  const settled = await Promise.allSettled(jobs);
  let list = [];
  for (const r of settled) if (r.status === 'fulfilled') list.push(...r.value);

  // 88xxxx 代码：searchBoards 不按代码匹配，单独直查；顺便拿到真实名称
  if (boardLike) {
    const direct = await ths.fetchBoardByCode(kw);
    if (direct) list.unshift(thsCandidate(direct));
  }

  // 东财板块补同花顺代码（银行Ⅱ → 881155，BK1184 → 886069）
  await Promise.all(list.map((c) => attachThs(c)));
  // 同花顺板块补 90.BKxxxx：东财源下全补；直接输板块代码时也补一次，方便之后切源
  if (sourceId === 'eastmoney' || boardLike) await Promise.all(list.map((c) => attachEm(c)));

  list = merge(list, sourceId);
  return rank(list, kw, sourceId).slice(0, MAX);
}

module.exports = { search, emCandidate, thsCandidate, merge, keyOf, cleanKeyword };
