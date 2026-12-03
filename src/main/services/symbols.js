'use strict';

/** 常见指数（用于区分 000001 这类与个股同码的标的） */
const KNOWN_INDEX = {
  '000001': '上证指数',
  '000016': '上证50',
  '000300': '沪深300',
  '000688': '科创50',
  '000852': '中证1000',
  '000905': '中证500',
  '399001': '深证成指',
  '399005': '中小100',
  '399006': '创业板指',
  '399300': '沪深300'
};

/**
 * 同花顺板块指数：881xxx 行业 / 885xxx 概念 / 886xxx 特色，统一 88 开头 6 位。
 * 这套代码腾讯、新浪、东财都没有，只能走 d.10jqka.com.cn（见 providers/ths.js）。
 */
const BOARD_RE = /^88\d{4}$/;

/** 同花顺客户端的板块代码还有 BK1184 / H30690 / 800005 这几种形态；只认 800xxx，别把北交所 83/87 开头的股票误判成板块 */
const THS_BOARD_RE = /^(BK\d{3,6}|H\d{4,6}|800\d{3})$/i;

/**
 * 上证系指数在同花顺是另一套短码（实测）：
 *   000001 → 1A0001，000016 → 1B0016，000300 → 1B0300，
 *   000688 → 1B0688，000852 → 1B0852，000905 → 1B0905。
 * 深证 399xxx 直接用原码；中证 930xxx 同花顺这套接口取不到。
 */
const INDEX_THS = {
  '000001': '1A0001',
  '000016': '1B0016',
  '000300': '1B0300',
  '000688': '1B0688',
  '000852': '1B0852',
  '000905': '1B0905'
};

function isBoardCode(code) {
  const c = String(code || '').trim();
  return BOARD_RE.test(c) || THS_BOARD_RE.test(c);
}

function isShanghai(code, market) {
  if (market === 'index') return !String(code).startsWith('399');
  return /^[69]/.test(code);
}

function isBeijing(code) {
  return /^[48]/.test(String(code));
}

/** 期货代码：rb → RB0（主力连续），rb2612 → RB2612 */
function futuresSymbol(raw) {
  let c = String(raw || '').trim().toUpperCase().replace(/^NF_/, '');
  if (/^[A-Z]+$/.test(c)) c += '0';
  return c;
}

/**
 * 把 { market, code, name } 归一成完整描述
 * @returns {{id,market,code,name,tencent,emSecid,sinaSymbol,thscode,pricePrecision}}
 */
function normalize(item) {
  const code = String(item.code || '').trim();
  // 93xxxx 是中证指数（港股创新药 931787 等），用户在搜索里点进来常被标成 stock
  const csi = /^93\d{4}$/.test(code) && item.market !== 'board' && item.market !== 'futures';
  const market = csi
    ? 'index'
    : item.market === 'index' || item.market === 'futures' || item.market === 'board'
      ? item.market
      : 'stock';
  let name = item.name || '';
  if (!name && market === 'index') name = KNOWN_INDEX[code] || '';

  // 同花顺板块：既认显式 market=board，也认 88 开头的裸代码（用户直接敲 881275）
  const board = market === 'board' || (market !== 'futures' && isBoardCode(code));
  if (board) {
    return {
      id: `board:${code}`,
      market: 'board',
      code,
      name,
      tencent: null,
      emSecid: null,
      sinaSymbol: null,
      sinaStock: null,
      thscode: `bk_${code}`,
      pricePrecision: 2
    };
  }

  let tencent = null;
  let emSecid = item.emSecid || null;
  let sinaSymbol = null;
  let sinaStock = null;

  if (market === 'futures') {
    sinaSymbol = futuresSymbol(code);
  } else if (market === 'index' && /^93\d{4}$/.test(code)) {
    // 中证 930/931 系列：腾讯、新浪都没有，东财的 market 位是 2
    tencent = null;
    sinaStock = null;
    emSecid = `2.${code}`;
  } else {
    const prefix = isBeijing(code) ? 'bj' : isShanghai(code, market) ? 'sh' : 'sz';
    tencent = prefix + code;
    sinaStock = prefix + code;
    emSecid = `${prefix === 'sh' ? 1 : 0}.${code}`;
  }

  const pricePrecision = market === 'futures' ? 1 : market === 'index' ? 2 : 2;

  // 同花顺代码：个股 hs_600519；指数 hs_1A0001 / hs_399006；
  // 它没收录的指数（中证 930/931 等）留空，界面据此上锁而不是发一个必然 404 的请求
  let thscode = null;
  if (market === 'index') {
    const mapped = INDEX_THS[code] || (/^399\d{3}$/.test(code) ? code : null);
    thscode = mapped ? `hs_${mapped}` : null;
  } else if (market === 'stock') {
    thscode = `hs_${code}`;
  }

  return {
    id: `${market}:${sinaSymbol || code}`,
    market,
    code: sinaSymbol || code,
    name,
    tencent,
    emSecid,
    sinaSymbol,
    sinaStock,
    thscode,
    pricePrecision
  };
}

/** 从任意输入猜一个标的（手动输入代码时的兜底） */
function guess(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // 同花顺板块：88xxxx / BK1184 / H30690 / 800005，先于期货字母判断
  if (isBoardCode(s.replace(/^bk_/i, ''))) {
    return normalize({ market: 'board', code: s.replace(/^bk_/i, ''), name: '' });
  }
  if (/^[a-zA-Z]/.test(s)) {
    return normalize({ market: 'futures', code: s, name: s.toUpperCase() });
  }
  const digits = s.replace(/(sh|sz|bj|bk_)/i, '');
  if (!/^\d{6}$/.test(digits)) return null;
  if (isBoardCode(digits)) {
    return normalize({ market: 'board', code: digits, name: '' });
  }
  if (KNOWN_INDEX[digits] && /^(sh)/i.test(s)) {
    return normalize({ market: 'index', code: digits, name: KNOWN_INDEX[digits] });
  }
  return normalize({ market: 'stock', code: digits, name: digits });
}

/** 东财搜索结果的 Classify → market */
function marketFromClassify(classify) {
  const c = String(classify || '');
  if (/Futures|期货/.test(c)) return 'futures';
  if (/Index|指数/.test(c)) return 'index';
  return 'stock';
}

/** 按当前时间判断 A 股/期货是否处于交易时段 */
function marketPhase(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return 'closed';
  const hm = now.getHours() * 60 + now.getMinutes();
  if (hm >= 555 && hm <= 570) return 'auction';        // 09:15-09:30 集合竞价
  if (hm >= 570 && hm <= 690) return 'trading';        // 09:30-11:30
  if (hm > 690 && hm < 780) return 'lunch';            // 11:30-13:00
  if (hm >= 780 && hm <= 900) return 'trading';        // 13:00-15:00
  if (hm > 900 && hm < 1260) return 'after';           // 15:00-21:00
  if (hm >= 1260 && hm <= 1380) return 'night';        // 21:00-23:00 夜盘
  if (hm > 1380 || hm < 555) return 'after';
  return 'after';
}

module.exports = { normalize, guess, futuresSymbol, marketFromClassify, marketPhase, isBoardCode, KNOWN_INDEX };
