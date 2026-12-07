'use strict';

/**
 * 配置仓库
 * ------------------------------------------------------------------
 * 全程序只有这一处读写 %APPDATA%\SideTick\config.json。
 *
 * 数据模型要点（v0.2.3 起）：
 *   groups[]      [{ id, name, items[] }]，分组本身持有自选
 *   activeGroup   当前分组 id
 *   watchlist     当前分组 items 的**镜像**，供行情层/旧代码零改动地继续用
 * 任何写入都会被 _normalizeGroups() 兜一遍：保证 groups 合法、activeGroup 有值、
 * watchlist 与当前组一致，老配置文件（只有 watchlist）也能自动迁移成一个分组。
 */

const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG } = require('./defaults');

/** 深合并：对象递归，数组整体替换（自选、分组这类列表不做逐项合并） */
function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch;
  if (patch === null || typeof patch !== 'object') return patch;
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(out[k], v) : v;
  }
  return out;
}

class ConfigStore {
  constructor(userDataDir) {
    this.dir = userDataDir;
    this.file = path.join(userDataDir, 'config.json');
    this.data = DEFAULT_CONFIG;
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        const rawVersion = raw.version || 1;
        this.data = deepMerge(DEFAULT_CONFIG, raw);
        if (rawVersion < 2) this._migrateV2(raw);
        // 分组：老配置没有 groups 时用现有 watchlist 建「默认分组」
        this._normalizeGroups();
        this._normalizeIndicators();
        this._normalizeUpdates();
      } else {
        this.data = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
        this.save();
      }
    } catch (e) {
      this.data = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    }
  }

  /**
   * v1 → v2：
   * - opacity 语义反转（原来是「不透明度」，现在「0 不透明 / 100 全透明」）
   * - blur 从 px(0–40) 改成百分比(0–100)
   */
  _migrateV2(raw) {
    const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));
    const ra = (raw && raw.appearance) || {};
    if (typeof ra.opacity === 'number') this.data.appearance.opacity = clamp(100 - ra.opacity);
    if (typeof ra.blur === 'number') this.data.appearance.blur = clamp((ra.blur / 40) * 100);
    if (!this.data.appearance.width || this.data.appearance.width > 260) this.data.appearance.width = 173;
    this.data.version = 2;
    this.save();
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[config] save failed', e.message);
    }
  }

  get() {
    return JSON.parse(JSON.stringify(this.data));
  }

  /** 分组规整：保证 groups 存在、activeGroup 合法、watchlist 是当前组的镜像 */
  _normalizeGroups() {
    const d = this.data;
    if (!Array.isArray(d.groups) || !d.groups.length) {
      d.groups = [{
        id: 'g1',
        name: '默认分组',
        items: (d.watchlist || []).map((w, i) => ({ ...w, order: i }))
      }];
      d.activeGroup = 'g1';
    }
    d.groups = d.groups.map((g, i) => ({
      id: g.id || `g${i + 1}`,
      name: (g.name || `分组 ${i + 1}`).slice(0, 12),
      items: (g.items || []).map((w, j) => ({ ...w, order: j }))
    }));
    if (!d.groups.some((g) => g.id === d.activeGroup)) d.activeGroup = d.groups[0].id;
    const active = d.groups.find((g) => g.id === d.activeGroup);
    d.watchlist = active.items.map((w, i) => ({ ...w, order: i }));
  }

  /** 指标参数兜底：设置页允许手打，脏值在这里截断，渲染层拿到的永远是合法数组 */
  _normalizeIndicators() {
    const d = this.data;
    const ind = d.indicators && typeof d.indicators === 'object' ? d.indicators : {};
    const seq = (v, fallback, min, max, maxLen, sort = false, dedupe = true) => {
      let arr = Array.isArray(v) ? v : fallback;
      arr = arr.map(Number).filter((n) => Number.isFinite(n)).map((n) => Math.min(max, Math.max(min, n)));
      if (sort) arr.sort((a, b) => a - b);
      if (dedupe) arr = [...new Set(arr)];
      arr = arr.slice(0, maxLen);
      return arr.length ? arr : fallback.slice();
    };
    d.indicators = {
      ma: seq(ind.ma, [5, 10, 20, 60], 1, 500, 8, true),
      // MACD 快慢与 KDJ 的 3,3 允许重复，不能去重，也不能排序
      macd: seq(ind.macd, [12, 26, 9], 2, 200, 3, false, false),
      kdj: seq(ind.kdj, [9, 3, 3], 2, 100, 3, false, false),
      rsi: seq(ind.rsi, [6, 12, 24], 2, 200, 3, true),
      boll: seq(ind.boll, [20, 2], 2, 500, 2, false, false),
      vol: seq(ind.vol, [5, 10], 1, 500, 4, true)
    };
    this.data.indicators = d.indicators;
  }

  /** 更新开关兜底：只接受布尔值，跳过版本只接受稳定 semver，避免脏配置传进 updater */
  _normalizeUpdates() {
    const d = this.data;
    const u = d.updates && typeof d.updates === 'object' ? d.updates : {};
    const skipped = String(u.skippedVersion == null ? '' : u.skippedVersion).trim().replace(/^v/i, '');
    d.updates = {
      autoCheck: u.autoCheck !== false,
      autoDownload: u.autoDownload !== false,
      installOnQuit: u.installOnQuit !== false,
      skippedVersion: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(skipped) ? skipped : ''
    };
    this.data.updates = d.updates;
  }

  patch(partial) {
    const next = { ...partial };
    // 兼容旧调用：直接改 watchlist 时写进当前分组
    if (Array.isArray(next.watchlist) && !next.groups) {
      const active = (this.data.groups || []).find((g) => g.id === this.data.activeGroup);
      if (active) {
        active.items = next.watchlist;
        delete next.watchlist;
      }
    }
    this.data = deepMerge(this.data, next);
    this._normalizeGroups();
    this._normalizeIndicators();
    this._normalizeUpdates();
    this.save();
    return this.get();
  }

  setWatchlist(list) {
    const active = (this.data.groups || []).find((g) => g.id === this.data.activeGroup);
    if (active) active.items = list.map((w, i) => ({ ...w, order: i }));
    this.data.watchlist = list.map((w, i) => ({ ...w, order: i }));
    this.save();
    return this.get();
  }
}

module.exports = { ConfigStore, deepMerge };
