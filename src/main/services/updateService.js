'use strict';

/**
 * 在线更新服务
 * ------------------------------------------------------------------
 * 只负责「检查 / 下载 / 安装 NSIS 更新」这一条链路，不碰窗口和 IPC。
 *
 * 设计边界：
 *   - NSIS 安装版：electron-updater + GitHub Releases，完整自动更新；
 *   - portable 绿色版：不静默自替换，只允许打开下载页；
 *   - 开发模式 / 未打包：禁用更新，避免误触发。
 *
 * 主进程负责把本服务的状态广播给渲染层，并处理 shell.openExternal。
 * 这样 updater 的依赖可以被注入，单元测试不需要真的启动 Electron。
 */

const fs = require('fs');
const path = require('path');

const UPDATE_DEFAULTS = Object.freeze({
  autoCheck: true,
  autoDownload: true,
  installOnQuit: true,
  skippedVersion: ''
});

const FIRST_CHECK_DELAY = 15 * 1000;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const PROGRESS_THROTTLE = 400;
const MAX_LOG_BYTES = 1024 * 1024;
const RELEASE_BASE = 'https://github.com/Siryca/sidetick/releases';

const VERSION_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function normalizeVersion(value) {
  return String(value == null ? '' : value).trim().replace(/^v/i, '');
}

function parseVersion(value) {
  const clean = normalizeVersion(value).split('-')[0];
  return clean.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

/** 只比较数字段，稳定版场景足够；不依赖额外 semver 包 */
function compareVersions(a, b) {
  const av = parseVersion(a);
  const bv = parseVersion(b);
  const len = Math.max(av.length, bv.length);
  for (let i = 0; i < len; i++) {
    const x = av[i] || 0;
    const y = bv[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function isVersionString(value) {
  return VERSION_RE.test(String(value == null ? '' : value).trim());
}

function normalizeConfig(raw) {
  const u = raw && typeof raw === 'object' ? raw : {};
  const skipped = normalizeVersion(u.skippedVersion);
  return {
    autoCheck: u.autoCheck !== false,
    autoDownload: u.autoDownload !== false,
    installOnQuit: u.installOnQuit !== false,
    skippedVersion: isVersionString(skipped) ? skipped : ''
  };
}

function normalizeReleaseNotes(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item : item && item.note ? item.note : ''))
      .join('\n');
  }
  return String(value == null ? '' : value);
}

function plainText(value, max = 4000) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function friendlyError(error) {
  const code = String((error && (error.code || error.errno)) || '').toUpperCase();
  const message = String((error && error.message) || error || '').trim();
  const netText = `${code} ${message}`;
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i.test(netText)) {
    return '网络连接失败，请检查网络后重试';
  }
  if (/ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_ABORTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT/i.test(netText)) {
    return '网络连接被中断，请检查网络或代理后重试';
  }
  if (code === '404' || /404/.test(message)) return '更新源暂不可用，请稍后重试';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限写入更新文件，请检查安装目录权限';
  if (code === 'ENOENT' || /app-update\.yml/i.test(message)) return '当前安装包缺少更新配置，请重新安装 SideTick';
  if (code.startsWith('ERR_UPDATER')) return '更新源返回异常，请稍后重试';
  if (!message) return '检查更新失败，请稍后重试';
  return message.slice(0, 160);
}

function readPackageInfo(app) {
  try {
    const root = app && typeof app.getAppPath === 'function' ? app.getAppPath() : '';
    if (!root) return {};
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

class UpdateService {
  constructor({ app, autoUpdater, store, net, logger, onState, packageInfo } = {}) {
    this.app = app;
    this.autoUpdater = autoUpdater;
    this.store = store;
    this.net = net;
    this.logger = logger || console;
    this.onState = typeof onState === 'function' ? onState : () => {};
    this.packageInfo = packageInfo || readPackageInfo(app);
    this.currentVersion = normalizeVersion(
      app && typeof app.getVersion === 'function' ? app.getVersion() : (this.packageInfo.version || '0.0.0')
    );
    this.config = normalizeConfig(UPDATE_DEFAULTS);
    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      latestVersion: null,
      releaseDate: null,
      releaseNotes: '',
      releaseUrl: '',
      progress: 0,
      error: null,
      skipped: false,
      portable: false,
      disabledReason: null,
      autoCheck: this.config.autoCheck,
      autoDownload: this.config.autoDownload,
      installOnQuit: this.config.installOnQuit,
      lastCheckedAt: null
    };
    this._timer = null;
    this._firstTimer = null;
    this._checkPromise = null;
    this._downloadPromise = null;
    this._manualCheck = false;
    this._lastProgressAt = 0;
    this._handlers = [];
    this._initialized = false;
    this._logFile = this._resolveLogFile();
  }

  _resolveLogFile() {
    try {
      const root = this.app && typeof this.app.getPath === 'function' ? this.app.getPath('userData') : '';
      return root ? path.join(root, 'logs', 'update.log') : '';
    } catch {
      return '';
    }
  }

  /** 开发模式和 portable 都不进入电子更新链路 */
  _detectPortable() {
    if (!this.app || this.app.isPackaged !== true) return false;
    if (this.packageInfo && this.packageInfo.autoUpdate !== true) return true;
    return Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR);
  }

  isSupported() {
    return Boolean(
      this.app
      && this.app.isPackaged === true
      && this.packageInfo
      && this.packageInfo.autoUpdate === true
      && !this.state.portable
      && this.autoUpdater
      && typeof this.autoUpdater.checkForUpdates === 'function'
    );
  }

  init() {
    this.state.portable = this._detectPortable();
    this.currentVersion = normalizeVersion(
      this.app && typeof this.app.getVersion === 'function' ? this.app.getVersion() : this.currentVersion
    );
    this.state.currentVersion = this.currentVersion;
    this.config = this._readConfig();
    this._applyConfigToState();

    if (!this.isSupported()) {
      const reason = !this.app || this.app.isPackaged !== true
        ? 'dev'
        : !this.autoUpdater ? 'unavailable' : 'portable';
      this._set({ status: 'disabled', disabledReason: reason });
      this._log('info', `update disabled (${reason})`);
      return this.getState();
    }

    this._configureUpdater();
    this._bind();
    this._initialized = true;
    this.schedule();
    this._log('info', `update enabled: ${this.currentVersion}`);
    this._emit();
    return this.getState();
  }

  _readConfig() {
    try {
      const cfg = this.store && typeof this.store.get === 'function' ? this.store.get() : {};
      return normalizeConfig(cfg && cfg.updates);
    } catch {
      return normalizeConfig(UPDATE_DEFAULTS);
    }
  }

  _applyConfigToState() {
    this._set({
      autoCheck: this.config.autoCheck,
      autoDownload: this.config.autoDownload,
      installOnQuit: this.config.installOnQuit
    });
  }

  _configureUpdater() {
    const au = this.autoUpdater;
    if (!au) return;
    // 下载时机由本服务决定：自动检查命中后，按用户设置决定是否自动下载
    au.autoDownload = false;
    au.autoInstallOnAppQuit = this.config.installOnQuit;
    au.allowDowngrade = false;
    au.allowPrerelease = false;
    if ('channel' in au) au.channel = 'latest';
  }

  _bind() {
    const au = this.autoUpdater;
    if (!au || typeof au.on !== 'function') return;
    const add = (event, fn) => {
      au.on(event, fn);
      this._handlers.push([event, fn]);
    };

    add('checking-for-update', () => {
      this._set({ status: 'checking', error: null, progress: 0 });
    });

    add('update-available', (info) => {
      this._handleAvailable(info);
    });

    add('update-not-available', (info) => {
      this._handleNotAvailable(info);
    });

    add('download-progress', (progress) => {
      this._handleProgress(progress);
    });

    add('update-downloaded', (info, releaseNotes, releaseDate) => {
      this._handleDownloaded(info, releaseNotes, releaseDate);
    });

    add('error', (error) => {
      this._handleError(error);
    });
  }

  _normalizeInfo(info, releaseNotes, releaseDate) {
    const raw = info && typeof info === 'object' ? info : {};
    const version = normalizeVersion(raw.version || (raw.updateInfo && raw.updateInfo.version) || '');
    return {
      version,
      releaseDate: raw.releaseDate || releaseDate || null,
      releaseNotes: plainText(normalizeReleaseNotes(raw.releaseNotes || releaseNotes)),
      releaseUrl: isVersionString(version) ? `${RELEASE_BASE}/tag/v${version}` : `${RELEASE_BASE}/latest`
    };
  }

  _handleAvailable(info) {
    const next = this._normalizeInfo(info);
    if (!isVersionString(next.version) || compareVersions(next.version, this.currentVersion) <= 0) {
      this._handleNotAvailable(info);
      return;
    }
    const skipped = Boolean(this.config.skippedVersion && compareVersions(next.version, this.config.skippedVersion) === 0);
    this.lastCheckedAt = Date.now();
    this._set({
      status: skipped && !this._manualCheck ? 'idle' : 'available',
      latestVersion: next.version,
      releaseDate: next.releaseDate,
      releaseNotes: next.releaseNotes,
      releaseUrl: next.releaseUrl,
      skipped,
      progress: 0,
      error: null,
      lastCheckedAt: this.lastCheckedAt
    });
    this._log('info', `update available: ${next.version}${skipped ? ' (skipped)' : ''}`);

    if (!skipped && this.config.autoDownload) {
      // 让 available 状态先发出去，设置页能显示「发现新版本」再切到下载进度
      setTimeout(() => {
        if (this.state.status === 'available' || this.state.status === 'downloading') this.download();
      }, 0);
    }
  }

  _handleNotAvailable(info) {
    const raw = info && typeof info === 'object' ? info : {};
    this.lastCheckedAt = Date.now();
    this._set({
      status: 'idle',
      latestVersion: normalizeVersion(raw.version) || null,
      releaseDate: raw.releaseDate || null,
      releaseNotes: '',
      progress: 0,
      error: null,
      skipped: false,
      lastCheckedAt: this.lastCheckedAt
    });
    this._log('info', 'update not available');
  }

  _handleProgress(progress) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(progress && progress.percent) || 0)));
    const now = Date.now();
    if (percent !== 100 && now - this._lastProgressAt < PROGRESS_THROTTLE) return;
    this._lastProgressAt = now;
    this._set({
      status: 'downloading',
      progress: percent,
      error: null
    });
  }

  _handleDownloaded(info, releaseNotes, releaseDate) {
    const next = this._normalizeInfo(info, releaseNotes, releaseDate);
    const version = next.version || this.state.latestVersion;
    if (!version) {
      this._handleError(new Error('更新包缺少版本信息'));
      return;
    }
    if (this.autoUpdater) this.autoUpdater.autoInstallOnAppQuit = this.config.installOnQuit;
    this._set({
      status: 'ready',
      latestVersion: version,
      releaseDate: next.releaseDate || this.state.releaseDate,
      releaseNotes: next.releaseNotes || this.state.releaseNotes,
      releaseUrl: next.releaseUrl,
      progress: 100,
      error: null,
      skipped: false
    });
    this._log('info', `update downloaded: ${version}`);
  }

  _handleError(error) {
    const message = friendlyError(error);
    // updater 会同时 emit error 并 reject checkForUpdates；同一个错误只记一次
    if (this.state.status === 'error' && this.state.error && this.state.error.message === message) return;
    this._set({
      status: 'error',
      error: { code: String((error && (error.code || error.errno)) || 'UPDATE_ERROR'), message },
      progress: 0
    });
    this._log('error', `update error: ${message}`);
  }

  async check({ manual = false } = {}) {
    if (!this.isSupported()) {
      this._emit();
      return this.getState();
    }
    if (this._checkPromise) return this._checkPromise;

    if (this.net && typeof this.net.isOnline === 'function' && !this.net.isOnline()) {
      this._manualCheck = !!manual;
      this._handleError(Object.assign(new Error('当前网络不可用'), { code: 'OFFLINE' }));
      this._manualCheck = false;
      return this.getState();
    }

    this._manualCheck = !!manual;
    this._set({ status: 'checking', error: null, progress: 0, skipped: false });
    this._log('info', manual ? 'manual update check' : 'scheduled update check');

    const task = Promise.resolve()
      .then(() => this.autoUpdater.checkForUpdates())
      .then((result) => {
        // 某些 provider 只返回结果不抛事件，兜底一次，避免状态永远停在 checking
        if (this.state.status === 'checking') {
          const info = result && result.updateInfo;
          if (info && compareVersions(info.version, this.currentVersion) > 0) this._handleAvailable(info);
          else this._handleNotAvailable(info);
        }
        return result;
      })
      .catch((error) => this._handleError(error))
      .finally(() => {
        this._checkPromise = null;
        this._manualCheck = false;
        this.lastCheckedAt = Date.now();
        this._set({ lastCheckedAt: this.lastCheckedAt });
      });

    this._checkPromise = task;
    await task;
    return this.getState();
  }

  async download() {
    if (!this.isSupported()) return this.getState();
    if (this._downloadPromise) return this._downloadPromise;
    if (this.state.status === 'ready') return this.getState();
    if (!this.state.latestVersion) return this.getState();
    // skipped 只阻止「自动下载」；用户手动点「下载此版本」仍然要放行
    const downloadable = ['available', 'error'].includes(this.state.status)
      || (this.state.status === 'idle' && this.state.skipped);
    if (!downloadable) return this.getState();

    this._set({ status: 'downloading', progress: 0, error: null });
    this._log('info', `download update: ${this.state.latestVersion}`);
    const task = Promise.resolve()
      .then(() => this.autoUpdater.downloadUpdate())
      .catch((error) => this._handleError(error))
      .finally(() => {
        this._downloadPromise = null;
      });
    this._downloadPromise = task;
    await task;
    return this.getState();
  }

  install() {
    if (!this.isSupported() || this.state.status !== 'ready') return false;
    this._set({ status: 'installing' });
    this._log('info', 'quit and install update');
    try {
      // 静默安装，并在安装完成后重新启动 SideTick；不会弹出 NSIS 向导
      this.autoUpdater.quitAndInstall(false, true);
      return true;
    } catch (error) {
      this._handleError(error);
      return false;
    }
  }

  skipVersion(version) {
    const latest = this.state.latestVersion;
    const target = normalizeVersion(version || latest);
    if (!latest || !isVersionString(target) || compareVersions(target, latest) !== 0) return this.getState();
    try {
      if (this.store && typeof this.store.patch === 'function') {
        this.store.patch({ updates: { skippedVersion: target } });
      }
    } catch (error) {
      this._log('error', `save skipped version failed: ${friendlyError(error)}`);
      return this.getState();
    }
    this.config.skippedVersion = target;
    this._set({ skipped: true, status: this.state.status === 'available' ? 'idle' : this.state.status });
    this._log('info', `skip update: ${target}`);
    return this.getState();
  }

  /** 设置页改了开关后调用；保持 updater 与配置一致 */
  refreshConfig() {
    const previous = this.config;
    this.config = this._readConfig();
    this._applyConfigToState();
    if (this.autoUpdater && this.isSupported()) {
      this.autoUpdater.autoInstallOnAppQuit = this.config.installOnQuit;
    }
    if (this._initialized && previous.autoCheck !== this.config.autoCheck) this.schedule();
    if (this.config.autoDownload && !this.state.skipped && this.state.status === 'available') {
      void this.download();
    }
    return this.getState();
  }

  schedule() {
    this._clearTimers();
    if (!this.isSupported() || !this.config.autoCheck) return;
    this._firstTimer = setTimeout(() => {
      this.check({ manual: false }).catch(() => {});
    }, FIRST_CHECK_DELAY);
    this._timer = setInterval(() => {
      this.check({ manual: false }).catch(() => {});
    }, CHECK_INTERVAL);
  }

  onResume() {
    if (!this.isSupported() || !this.config.autoCheck) return;
    if (!this.lastCheckedAt || Date.now() - this.lastCheckedAt >= CHECK_INTERVAL) {
      this.check({ manual: false }).catch(() => {});
    }
  }

  getReleaseUrl() {
    const v = this.state.latestVersion;
    const tagged = ['available', 'downloading', 'ready'].includes(this.state.status)
      || (this.state.skipped && Boolean(v));
    return tagged && isVersionString(v) ? `${RELEASE_BASE}/tag/v${v}` : `${RELEASE_BASE}/latest`;
  }

  getState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  _set(patch) {
    Object.assign(this.state, patch);
    this._emit();
  }

  _emit() {
    try {
      this.onState(this.getState());
    } catch (error) {
      this._log('error', `state listener failed: ${friendlyError(error)}`);
    }
  }

  _clearTimers() {
    if (this._firstTimer) {
      clearTimeout(this._firstTimer);
      this._firstTimer = null;
    }
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _log(level, message) {
    const line = `[${new Date().toISOString()}] [${level}] ${message}`;
    const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
    if (this.logger && typeof this.logger[method] === 'function') this.logger[method](line);
    if (!this._logFile) return;
    try {
      fs.mkdirSync(path.dirname(this._logFile), { recursive: true });
      try {
        if (fs.statSync(this._logFile).size > MAX_LOG_BYTES) {
          fs.renameSync(this._logFile, `${this._logFile}.1`);
        }
      } catch { /* 文件还不存在 */ }
      fs.appendFileSync(this._logFile, `${line}\n`, 'utf8');
    } catch {
      // 日志失败不能影响更新流程
    }
  }

  dispose() {
    this._clearTimers();
    if (this.autoUpdater && typeof this.autoUpdater.removeListener === 'function') {
      for (const [event, fn] of this._handlers) this.autoUpdater.removeListener(event, fn);
    }
    this._handlers = [];
    this._initialized = false;
  }
}

module.exports = {
  UpdateService,
  UPDATE_DEFAULTS,
  FIRST_CHECK_DELAY,
  CHECK_INTERVAL,
  normalizeConfig,
  normalizeVersion,
  compareVersions,
  isVersionString,
  friendlyError
};
