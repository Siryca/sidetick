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
 * 全球指数：各源代码完全不是一套，必须显式映射，不能按代码前缀猜。
 * 东财的 QuoteID 形如 100.KS11；同花顺全球指数是 gzs_，恒生是 hk_。
 * 腾讯/新浪只覆盖其中一部分，没有的留 null，界面据此上锁。
 */
const GLOBAL_INDICES = {
  KS11: { name: '韩国KOSPI', eastmoney: '100.KS11', ths: 'gzs_KS11', tencent: null, sina: null },
  DJIA: { name: '道琼斯', eastmoney: '100.DJIA', ths: 'gzs_DJI', tencent: 'usDJI', sina: 'int_dji' },
  IXIC: { name: '纳斯达克综合', eastmoney: '100.NDX', ths: 'gzs_IXIC', tencent: 'usIXIC', sina: 'int_nasdaq' },
  HSI: { name: '恒生指数', eastmoney: '100.HSI', ths: 'hk_HSI', tencent: 'hkHSI', sina: 'int_hangseng' },
  N225: { name: '日经225', eastmoney: '100.N225', ths: 'gzs_N225', tencent: null, sina: 'int_nikkei' }
};

/** 用户可能只记得中文名/英文别名，fallback 时也能认出来 */
const GLOBAL_ALIASES = {
  KOSPI: 'KS11',
  KOSPI200: 'KS11'
};

function isGlobalIndexCode(code) {
  return /^[A-Za-z][A-Za-z0-9.]{1,9}$/.test(String(code || '').trim());
}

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
 * 把 { market|assetType, code, name, codes, emSecid, thscode } 归一成完整描述。
 *
 * 说明：返回的 `market` 仍表示品种类型（stock/index/board/futures），
 * 这是为了兼容现有行情链路；同时给出 `assetType` 别名和各源代码 `codes`。
 * 搜索层可以带地理 market（CN/HK/US/GLOBAL），但写进自选前会转成这里的结构。
 *
 * @returns {{id,assetType,market,code,name,tencent,emSecid,sinaSymbol,sinaStock,thscode,codes,pricePrecision}}
 */
function normalize(item = {}) {
  const rawCode = String(item.code || '').trim();
  // 全球指数代码统一大写（ks11 / KS11 视为同一个）；A 股/期货保持原逻辑
  const code = isGlobalIndexCode(rawCode) && /[A-Za-z]/.test(rawCode)
    ? rawCode.toUpperCase()
    : rawCode;
  const inputType = item.assetType || item.market;
  const codes = item.codes && typeof item.codes === 'object' ? item.codes : {};
  // 93xxxx 是中证指数（港股创新药 931787 等），用户在搜索里点进来常被标成 stock
  const csi = /^93\d{4}$/.test(code) && inputType !== 'board' && inputType !== 'futures';
  const market = csi
    ? 'index'
    : inputType === 'index' || inputType === 'futures' || inputType === 'board'
      ? inputType
      : 'stock';
  const global = market === 'index' && isGlobalIndexCode(code);
  let name = item.name || '';
  if (!name && market === 'index') name = KNOWN_INDEX[code] || (GLOBAL_INDICES[code] && GLOBAL_INDICES[code].name) || '';

  // 同花顺板块：既认显式 market=board，也认 88/88xxxx、BK1184、H30590、800005
  const board = market === 'board' || (market !== 'futures' && isBoardCode(code));
  if (board) {
    const thscode = item.thscode || codes.ths || (/^88\d{4}$/.test(code) ? `bk_${code}` : null);
    const emSecid = item.emSecid || codes.eastmoney || null;
    return {
      id: `board:${code}`,
      assetType: 'board',
      market: 'board',
      code,
      name,
      tencent: null,
      emSecid,
      sinaSymbol: null,
      sinaStock: null,
      thscode,
      codes: { eastmoney: emSecid, ths: thscode, tencent: null, sina: null },
      pricePrecision: 2
    };
  }

  let tencent = item.tencent || codes.tencent || null;
  let emSecid = item.emSecid || codes.eastmoney || null;
  let sinaSymbol = null;
  let sinaStock = item.sinaStock || codes.sina || null;

  if (market === 'futures') {
    sinaSymbol = futuresSymbol(code);
  } else if (market === 'index' && /^93\d{4}$/.test(code)) {
    // 中证 930/931 系列：腾讯、新浪都没有，东财的 market 位是 2
    tencent = null;
    sinaStock = null;
    emSecid = item.emSecid || codes.eastmoney || `2.${code}`;
  } else if (global) {
    // 全球指数：只认显式映射，绝不按 A 股前缀补 sh/sz
    const preset = GLOBAL_INDICES[code] || {};
    tencent = item.tencent || codes.tencent || preset.tencent || null;
    sinaStock = item.sinaStock || codes.sina || preset.sina || null;
    emSecid = item.emSecid || codes.eastmoney || preset.eastmoney || null;
    if (!name) name = preset.name || code;
  } else {
    const aShare = /^\d{6}$/.test(code);
    const prefix = isBeijing(code) ? 'bj' : isShanghai(code, market) ? 'sh' : 'sz';
    // 非 A 股 6 位码（港股/美股/韩股 ETF）当前链路不支持，宁可为空也不要拼出必然 404 的代码
    tencent = item.tencent || codes.tencent || (aShare ? prefix + code : null);
    sinaStock = item.sinaStock || codes.sina || (aShare ? prefix + code : null);
    emSecid = item.emSecid || codes.eastmoney || (aShare ? `${prefix === 'sh' ? 1 : 0}.${code}` : null);
  }

  const pricePrecision = market === 'futures' ? 1 : market === 'index' ? 2 : 2;

  // 同花顺代码：个股 hs_600519；指数 hs_1A0001 / hs_399006；全球指数 gzs_/hk_；
  // 它没收录的指数（中证 930/931 等）留空，界面据此上锁而不是发一个必然 404 的请求
  let thscode = item.thscode || codes.ths || null;
  if (!thscode && market === 'index') {
    const mapped = INDEX_THS[code] || (/^399\d{3}$/.test(code) ? code : null);
    const globalCode = global && GLOBAL_INDICES[code] ? GLOBAL_INDICES[code].ths : null;
    if (mapped) thscode = `hs_${mapped}`;
    else if (globalCode) thscode = globalCode;
  } else if (!thscode && market === 'stock') {
    thscode = /^\d{6}$/.test(code) ? `hs_${code}` : null;
  }

  return {
    id: `${market}:${sinaSymbol || code}`,
    assetType: market,
    market,
    code: sinaSymbol || code,
    name,
    tencent,
    emSecid,
    sinaSymbol,
    sinaStock,
    thscode,
    codes: { eastmoney: emSecid, ths: thscode, tencent, sina: sinaStock },
    pricePrecision
  };
}

/** 从任意输入猜一个标的（手动输入代码时的兜底） */
function guess(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  // 全球指数：KOSPI / KS11 / DJIA 等，必须先于“字母开头=期货”的判断
  const globalCode = GLOBAL_ALIASES[upper] || (GLOBAL_INDICES[upper] ? upper : null);
  if (globalCode) {
    return normalize({ market: 'index', code: globalCode, name: GLOBAL_INDICES[globalCode].name });
  }
  // 同花顺板块：88xxxx / BK1184 / H30690 / 800005，先于期货字母判断
  if (isBoardCode(s.replace(/^bk_/i, ''))) {
    return normalize({ market: 'board', code: s.replace(/^bk_/i, ''), name: '' });
  }
  if (/^[a-zA-Z]/.test(s)) {
    return normalize({ market: 'futures', code: s, name: upper });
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

/** 东财搜索结果的 Classify → 品种类型 */
function marketFromClassify(classify) {
  const c = String(classify || '');
  if (/Futures|期货/.test(c)) return 'futures';
  if (/^BK$|Board|板块/.test(c)) return 'board';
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

module.exports = {
  normalize, guess, futuresSymbol, marketFromClassify, marketPhase, isBoardCode,
  isGlobalIndexCode, KNOWN_INDEX, GLOBAL_INDICES, GLOBAL_ALIASES
};
