'use strict';

/**
 * 更新服务离线契约测试：
 *   - 开发 / portable 不进入 updater；
 *   - NSIS 能按状态机推进 available → downloading → ready；
 *   - 跳过版本会落盘，并阻止自动下载。
 * 不访问 GitHub，也不启动 Electron。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { UpdateService, compareVersions, normalizeConfig, friendlyError } = require('../src/main/services/updateService');

class FakeUpdater extends EventEmitter {
  constructor() {
    super();
    this.autoDownload = true;
    this.autoInstallOnAppQuit = true;
    this.allowDowngrade = true;
    this.allowPrerelease = true;
    this.checkCalls = 0;
    this.downloadCalls = 0;
    this.quitCalls = 0;
    this.updateInfo = { version: '0.5.0', releaseNotes: '<p>修复更新</p>' };
  }

  checkForUpdates() {
    this.checkCalls++;
    return Promise.resolve({ updateInfo: this.updateInfo });
  }

  downloadUpdate() {
    this.downloadCalls++;
    return Promise.resolve();
  }

  quitAndInstall() {
    this.quitCalls++;
  }
}

function makeApp({ packaged = true, version = '0.4.0', appPath = process.cwd() } = {}) {
  return {
    isPackaged: packaged,
    getVersion: () => version,
    getAppPath: () => appPath,
    getPath: () => appPath
  };
}

function makeStore(updates = {}) {
  const state = {
    updates: {
      autoCheck: false,
      autoDownload: false,
      installOnQuit: true,
      skippedVersion: '',
      ...updates
    }
  };
  return {
    state,
    get() { return JSON.parse(JSON.stringify(state)); },
    patch(patch) {
      state.updates = { ...state.updates, ...(patch.updates || {}) };
      return this.get();
    }
  };
}

function makeService({ packaged = true, updates = {}, packageInfo = { autoUpdate: true }, appPath = process.cwd() } = {}) {
  const updater = new FakeUpdater();
  const store = makeStore(updates);
  const emitted = [];
  const service = new UpdateService({
    app: makeApp({ packaged, appPath }),
    autoUpdater: updater,
    store,
    packageInfo,
    net: { isOnline: () => true },
    logger: { log() {}, warn() {}, error() {} },
    onState: (state) => emitted.push(state)
  });
  return { service, updater, store, emitted };
}

test('版本比较按数字段而不是字符串', () => {
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('0.5.0', '0.5.0'), 0);
  assert.equal(compareVersions('v0.4.0', '0.4.1'), -1);
});

test('配置只接受布尔开关和合法跳过版本', () => {
  const cfg = normalizeConfig({ autoCheck: false, autoDownload: 'no', installOnQuit: 0, skippedVersion: 'v0.5.0' });
  assert.deepEqual(cfg, {
    autoCheck: false,
    autoDownload: true,
    installOnQuit: true,
    skippedVersion: '0.5.0'
  });
});

test('开发模式禁用更新，不会调用 updater', async (t) => {
  const { service, updater } = makeService({ packaged: false });
  t.after(() => service.dispose());
  service.init();
  assert.equal(service.getState().status, 'disabled');
  assert.equal(service.getState().disabledReason, 'dev');
  assert.equal(updater.checkCalls, 0);
});

test('portable 禁用静默更新，并标记 portable', (t) => {
  const { service } = makeService({ packageInfo: { autoUpdate: false } });
  t.after(() => service.dispose());
  service.init();
  const state = service.getState();
  assert.equal(state.status, 'disabled');
  assert.equal(state.portable, true);
});

test('缺少 electron-updater 时安全禁用，不会在 check 时崩溃', async (t) => {
  const { service } = makeService();
  service.autoUpdater = null;
  t.after(() => service.dispose());
  service.init();
  assert.equal(service.getState().status, 'disabled');
  assert.equal(service.getState().disabledReason, 'unavailable');
  await service.check({ manual: true });
  assert.equal(service.getState().status, 'disabled');
});

test('NSIS 状态机：检查 → 发现新版本 → 下载进度 → 已下载 → 安装', async (t) => {
  const { service, updater } = makeService({ updates: { autoCheck: false, autoDownload: false } });
  t.after(() => service.dispose());
  service.init();

  const available = await service.check({ manual: true });
  assert.equal(available.status, 'available');
  assert.equal(available.latestVersion, '0.5.0');
  assert.equal(available.releaseNotes, '修复更新');

  await service.download();
  assert.equal(service.getState().status, 'downloading');
  updater.emit('download-progress', { percent: 42.6 });
  assert.equal(service.getState().progress, 43);

  updater.emit('update-downloaded', { version: '0.5.0' });
  assert.equal(service.getState().status, 'ready');
  assert.equal(service.getState().progress, 100);

  assert.equal(service.install(), true);
  assert.equal(updater.quitCalls, 1);
  assert.equal(service.getState().status, 'installing');
});

test('跳过版本会写配置，手动下载仍然放行', async (t) => {
  const { service, store, updater } = makeService({ updates: { autoCheck: false, autoDownload: false } });
  t.after(() => service.dispose());
  service.init();
  await service.check({ manual: true });
  service.skipVersion('0.5.0');
  assert.equal(store.state.updates.skippedVersion, '0.5.0');
  assert.equal(service.getState().status, 'idle');
  assert.equal(service.getState().skipped, true);

  // 跳过只应阻止自动下载；设置页的「下载此版本」必须有效
  await service.download();
  assert.equal(updater.downloadCalls, 1);
  assert.equal(service.getState().status, 'downloading');
});

test('发布页地址在跳过版本时仍指向具体 tag', async (t) => {
  const { service } = makeService({ updates: { autoCheck: false, autoDownload: false } });
  t.after(() => service.dispose());
  service.init();
  await service.check({ manual: true });
  assert.match(service.getReleaseUrl(), /\/tag\/v0\.5\.0$/);

  service.skipVersion('0.5.0');
  assert.match(service.getReleaseUrl(), /\/tag\/v0\.5\.0$/);
});

test('更新错误不把本地绝对路径直接暴露给用户', () => {
  const friendly = friendlyError(Object.assign(
    new Error("ENOENT: no such file or directory, open 'C:\\Users\\me\\AppData\\Local\\SideTick\\app-update.yml'"),
    { code: 'ENOENT' }
  ));
  assert.equal(friendly, '当前安装包缺少更新配置，请重新安装 SideTick');
  assert.ok(!friendly.includes('C:\\Users'));
});

test('网络重置错误显示为可读提示', () => {
  const friendly = friendlyError(new Error('net::ERR_CONNECTION_RESET'));
  assert.equal(friendly, '网络连接被中断，请检查网络或代理后重试');
});

test('自动检查命中已跳过版本时不会自动下载', async (t) => {
  const { service, updater } = makeService({
    updates: { autoCheck: false, autoDownload: true, skippedVersion: '0.5.0' }
  });
  t.after(() => service.dispose());
  service.init();
  await service.check({ manual: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(updater.downloadCalls, 0);
  assert.equal(service.getState().status, 'idle');
});

test('自动下载开启时，发现新版本后调用 downloadUpdate', async (t) => {
  const { service, updater } = makeService({ updates: { autoCheck: false, autoDownload: true } });
  t.after(() => service.dispose());
  service.init();
  await service.check({ manual: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(updater.downloadCalls, 1);
  assert.equal(service.getState().status, 'downloading');
});
