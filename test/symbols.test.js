'use strict';

/**
 * 标的解析的离线契约测试。
 * 这些用例覆盖搜索层最容易回归的几条：全球指数、板块双代码、A 股、中证指数。
 * 不访问网络，CI/本机都可以直接跑：npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalize, guess, isBoardCode, isGlobalIndexCode, GLOBAL_INDICES
} = require('../src/main/services/symbols');

test('KOSPI 归一化：东财 100.KS11 + 同花顺 gzs_KS11，不再补成 shKS11', () => {
  const item = normalize({
    market: 'index',
    code: 'KS11',
    name: '韩国KOSPI',
    emSecid: '100.KS11',
    thscode: 'gzs_KS11'
  });
  assert.equal(item.assetType, 'index');
  assert.equal(item.code, 'KS11');
  assert.equal(item.emSecid, '100.KS11');
  assert.equal(item.thscode, 'gzs_KS11');
  assert.equal(item.tencent, null);
  assert.equal(item.sinaStock, null);
  assert.equal(item.id, 'index:KS11');
  assert.equal(item.codes.eastmoney, '100.KS11');
  assert.equal(item.codes.ths, 'gzs_KS11');
});

test('KOSPI 从小写/别名也能落同一个全球指数', () => {
  assert.equal(guess('kospi').code, 'KS11');
  assert.equal(guess('KS11').emSecid, '100.KS11');
  assert.equal(guess('KOSPI200').code, 'KS11');
  assert.equal(isGlobalIndexCode('KS11'), true);
  assert.equal(GLOBAL_INDICES.KS11.ths, 'gzs_KS11');
});

test('同花顺板块 881155：保留东财 90.BK0475，不被当成 A 股', () => {
  const item = normalize({
    market: 'board',
    code: '881155',
    name: '银行',
    emSecid: '90.BK0475',
    thscode: 'bk_881155'
  });
  assert.equal(item.assetType, 'board');
  assert.equal(item.market, 'board');
  assert.equal(item.code, '881155');
  assert.equal(item.emSecid, '90.BK0475');
  assert.equal(item.thscode, 'bk_881155');
  assert.equal(item.tencent, null);
  assert.equal(item.sinaStock, null);
} );

test('东财板块 BK0475：保留同花顺 bk_881155', () => {
  const item = normalize({
    assetType: 'board',
    code: 'BK0475',
    name: '银行Ⅱ',
    emSecid: '90.BK0475',
    thscode: 'bk_881155'
  });
  assert.equal(item.assetType, 'board');
  assert.equal(item.code, 'BK0475');
  assert.equal(item.thscode, 'bk_881155');
  assert.equal(item.id, 'board:BK0475');
});

test('A 股个股仍按 sh/sz 补源代码', () => {
  const sh = normalize({ market: 'stock', code: '600000', name: '浦发银行' });
  assert.equal(sh.emSecid, '1.600000');
  assert.equal(sh.tencent, 'sh600000');
  assert.equal(sh.sinaStock, 'sh600000');
  assert.equal(sh.thscode, 'hs_600000');

  const sz = normalize({ market: 'stock', code: '000001', name: '平安银行' });
  assert.equal(sz.emSecid, '0.000001');
  assert.equal(sz.tencent, 'sz000001');
  assert.equal(sz.thscode, 'hs_000001');
});

test('中证 931787：走东财 2.931787，腾讯/新浪留空', () => {
  const item = normalize({ market: 'stock', code: '931787', name: '港股创新药' });
  assert.equal(item.assetType, 'index');
  assert.equal(item.emSecid, '2.931787');
  assert.equal(item.tencent, null);
  assert.equal(item.sinaStock, null);
  assert.equal(item.thscode, null);
});

test('板块代码识别覆盖 88xxxx / BK / H / 800', () => {
  assert.equal(isBoardCode('881155'), true);
  assert.equal(isBoardCode('BK1184'), true);
  assert.equal(isBoardCode('H30690'), true);
  assert.equal(isBoardCode('800006'), true);
  assert.equal(isBoardCode('600000'), false);
});
