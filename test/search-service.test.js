'use strict';

/**
 * 搜索结果的合并契约：同一板块/指数在两家源里的代码不同，但必须合并成一条。
 * 不访问网络，直接调纯函数。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { merge, keyOf, cleanKeyword } = require('../src/main/services/searchService');

function board(over) {
  return {
    assetType: 'board',
    market: 'CN',
    code: '',
    name: '',
    exchange: '',
    emSecid: null,
    thscode: null,
    tencent: null,
    sinaStock: null,
    codes: { eastmoney: null, ths: null, tencent: null, sina: null },
    source: 'test',
    ...over
  };
}

test('同花顺 881155 与东财 BK0475 合并成一条，两套代码都保留', () => {
  const ths = board({
    code: '881155',
    name: '银行',
    thscode: 'bk_881155',
    codes: { eastmoney: null, ths: 'bk_881155', tencent: null, sina: null },
    source: 'ths'
  });
  const em = board({
    code: 'BK0475',
    name: '银行Ⅱ',
    emSecid: '90.BK0475',
    codes: { eastmoney: '90.BK0475', ths: null, tencent: null, sina: null },
    source: 'eastmoney'
  });
  const rows = merge([ths, em], 'ths');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, '银行');
  assert.equal(rows[0].emSecid, '90.BK0475');
  assert.equal(rows[0].thscode, 'bk_881155');
  assert.equal(rows[0].codes.eastmoney, '90.BK0475');
  assert.equal(rows[0].codes.ths, 'bk_881155');
});

test('东财源优先保留东财名称，但同花顺代码仍然在', () => {
  const ths = board({
    code: '886069', name: '人形机器人', thscode: 'bk_886069',
    codes: { eastmoney: null, ths: 'bk_886069', tencent: null, sina: null }, source: 'ths'
  });
  const em = board({
    code: 'BK1184', name: '人形机器人', emSecid: '90.BK1184',
    codes: { eastmoney: '90.BK1184', ths: null, tencent: null, sina: null }, source: 'eastmoney'
  });
  const rows = merge([ths, em], 'eastmoney');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, 'BK1184');
  assert.equal(rows[0].emSecid, '90.BK1184');
  assert.equal(rows[0].thscode, 'bk_886069');
});

test('全球指数按代码合并，不因来源不同拆成两条', () => {
  const em = {
    assetType: 'index', market: 'GLOBAL', code: 'KS11', name: '韩国KOSPI',
    codes: { eastmoney: '100.KS11', ths: 'gzs_KS11', tencent: null, sina: null },
    emSecid: '100.KS11', thscode: 'gzs_KS11', source: 'eastmoney'
  };
  const ths = { ...em, name: '韩国综合指数', source: 'ths', codes: { ...em.codes } };
  assert.equal(keyOf(em), keyOf(ths));
  assert.equal(merge([em, ths], 'ths').length, 1);
});

test('搜索词清理控制字符并截断', () => {
  assert.equal(cleanKeyword('  银\u0000行  '), '银行');
  assert.equal(cleanKeyword('x'.repeat(50)).length, 32);
});
