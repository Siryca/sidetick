'use strict';

const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, nativeImage, ipcMain, nativeTheme, session, powerMonitor, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');

// 旧版 pack.ps1 目录绿色包不带 node_modules；延迟 require，避免绿色版启动直接崩。
// NSIS / portable 正式包由 electron-builder 自动带入生产依赖。
let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (error) {
  console.warn('[update] electron-updater unavailable:', error.message);
}

const DEMO = process.env.SIDETICK_DEMO === '1';

const { CH, PERIODS } = require('../shared/constants');
const { ConfigStore } = require('./store/config');
const { PanelWindow } = require('./windows/panelWindow');
const { DetailWindow } = require('./windows/detailWindow');
const { GroupsWindow } = require('./windows/groupsWindow');
const { QuoteService } = require('./services/quoteService');
const { DetailService } = require('./services/detailService');
const { CaptureService } = require('./glass');
const { LumaProbe } = require('./services/lumaProbe');
const { UpdateService } = require('./services/updateService');
const { normalize, guess } = require('./services/symbols');
const sources = require('./services/sources');
const searchService = require('./services/searchService');

// 防止窗口被判定为"被遮挡"而降帧
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setAppUserModelId('com.siryca.sidetick');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let store;
let panel;
let detail;
let groups;
let quotes;
let detailService;
let capture;
let luma;
let updates;
let updateState = null;
let tray = null;
let leaveAt = 0;
let cursorTimer = null;
let lastFrame = null;

function buildTrayIcon() {
  const w = 16;
  const h = 16;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const on = x >= 7 && x <= 8 && y >= 3 && y <= 13;
      buf[i] = 255;
      buf[i + 1] = 255;
      buf[i + 2] = 255;
      buf[i + 3] = on ? 235 : 0;
    }
  }
  return nativeImage.createFromBuffer(buf, { width: w, height: h });
}

function openUpdateRelease() {
  const url = updates ? updates.getReleaseUrl() : 'https://github.com/Siryca/sidetick/releases/latest';
  shell.openExternal(url).catch((e) => console.log('[update] open release failed', e.message));
}

/** 托盘菜单同时承担「静默更新」的提示与动作入口 */
function rebuildTray() {
  if (!tray) return;
  const pinned = store.get().behavior.pinned;
  const u = updateState;
  const items = [
    { label: panel.state === 'hidden' ? '显示面板' : '隐藏面板', click: () => togglePanel() },
    { label: pinned ? '取消钉住' : '钉住面板', click: () => setPinned(!pinned) },
    { type: 'separator' }
  ];

  if (!u) {
    items.push({ label: '检查更新…', click: () => { if (updates) updates.check({ manual: true }).catch(() => {}); openSettings(); } });
  } else if (u.status === 'ready') {
    items.push({ label: `重启并更新到 v${u.latestVersion || ''}`, click: () => updates.install() });
  } else if (u.status === 'available') {
    items.push({ label: `下载更新 v${u.latestVersion || ''}`, click: () => updates.download().catch(() => {}) });
  } else if (u.status === 'downloading') {
    items.push({ label: `正在下载更新 ${u.progress || 0}%`, enabled: false });
  } else if (u.status === 'checking') {
    items.push({ label: '正在检查更新…', enabled: false });
  } else if (u.status === 'installing') {
    items.push({ label: '正在安装更新…', enabled: false });
  } else if (u.portable) {
    items.push({ label: '下载新版本…', click: () => openUpdateRelease() });
  } else if (u.status === 'disabled') {
    items.push({ label: u.disabledReason === 'dev' ? '检查更新（开发模式不可用）' : '检查更新（当前版本不支持）', enabled: false });
  } else {
    items.push({ label: '检查更新…', click: () => { if (updates) updates.check({ manual: true }).catch(() => {}); openSettings(); } });
  }

  items.push(
    { type: 'separator' },
    { label: '设置…', click: () => openSettings() },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } }
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
  const tip = u && u.latestVersion && (u.status === 'available' || u.status === 'ready')
    ? `SideTick · 新版本 v${u.latestVersion}`
    : `SideTick · 侧影盯盘 v${app.getVersion()}`;
  tray.setToolTip(tip);
}

function createTray() {
  tray = new Tray(buildTrayIcon());
  tray.setToolTip('SideTick · 侧影盯盘');
  rebuildTray();
  tray.on('click', () => togglePanel());
  tray.on('right-click', rebuildTray);
}

function isInside(p, b, pad = 2) {
  return p.x >= b.x - pad && p.x <= b.x + b.width + pad && p.y >= b.y - pad && p.y <= b.y + b.height + pad;
}

function inHotzone(p) {
  if (!panel.dock()) return false;
  const b = panel.hiddenBounds();
  return isInside(p, b, 2);
}

function startCursorWatch() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => {
    if (!panel || !panel.win || panel.win.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    const cfg = store.get().behavior;

    if (panel.state === 'hidden') {
      // 刚拖到边上收起时，光标通常还停在热区里，给 600ms 冷却，避免又立刻弹回来
      if (inHotzone(p) && Date.now() - panel.revealAt > 600) {
        panel.show({ animate: true });
        detail.close();
      }
      return;
    }

    if (panel.state === 'pinned') return;
    // 自由摆放（未贴边）时常驻，不做自动收起
    if (!panel.dock()) return;

    const b = panel.win.getBounds();
    const insidePanel = isInside(p, b);
    const insideDetail = detail.isVisible() && isInside(p, detail.win.getBounds());
    if (insidePanel || insideDetail || (Date.now() - panel.revealAt < 300)) {
      leaveAt = 0;
      return;
    }
    if (!leaveAt) leaveAt = Date.now();
    if (Date.now() - leaveAt > cfg.autoHideDelay) {
      leaveAt = 0;
      detail.close();
      panel.hide({ animate: true });
    }
  }, 120);
}

function togglePanel() {
  if (!panel.win) return;
  if (panel.state === 'hidden') {
    panel.show({ animate: true, pinned: store.get().behavior.pinned });
  } else {
    detail.close();
    panel.hide({ animate: true });
  }
}

function setPinned(v) {
  store.patch({ behavior: { pinned: !!v } });
  panel.setPinned(!!v);
  if (v) panel.show({ animate: true, pinned: true });
  broadcastConfig();
}

function openSettings() {
  if (panel.state === 'hidden') panel.show({ animate: true });
  panel.send(CH.WINDOW_ACTION, 'open-settings');
}

/**
 * 主题解析：theme = dark | light | system
 * system 时按 Windows 应用主题实时解析，并把结果一起下发，
 * 渲染层只认 resolvedTheme，避免各端各算一遍。
 */
function themeIsDark(theme) {
  if (theme === 'light') return false;
  if (theme === 'dark') return true;
  return nativeTheme.shouldUseDarkColors;
}

function configPayload() {
  const cfg = store.get();
  const a = cfg.appearance || {};
  return {
    ...cfg,
    // 数据源清单与能力说明交给界面渲染，避免前后端各写一份四家说明
    sourceList: sources.list(),
    appearance: {
      ...a,
      theme: a.theme || 'system',
      resolvedTheme: themeIsDark(a.theme) ? 'dark' : 'light'
    }
  };
}

function broadcastConfig() {
  const cfg = configPayload();
  panel.send(CH.CONFIG_UPDATE, cfg);
  detail.send(CH.CONFIG_UPDATE, cfg);
  if (groups) groups.send(CH.CONFIG_UPDATE, cfg);
}

/** 更新状态只发给面板设置页；同时刷新托盘菜单里的提示 */
function broadcastUpdate(state) {
  updateState = state;
  if (panel) panel.send(CH.UPDATE_STATE, state);
  rebuildTray();
}

/** 系统深浅色变化时，跟随模式要立刻重绘 */
function watchSystemTheme() {
  nativeTheme.on('updated', () => {
    const theme = store.get().appearance?.theme || 'system';
    if (theme === 'system') broadcastConfig();
  });
}

/**
 * 开机自启
 * ------------------------------------------------------------------
 * 只有打包后的 exe 才注册（开发模式下注册的是 electron.exe，属于污染启动项）。
 * 写入的是 HKCU\...\Run，键值指向 SideTick.exe 本体，不需要管理员权限。
 * 返回真实生效状态，界面按返回值回显，避免开关和系统状态对不上。
 */
function applyLoginItem(enabled) {
  const want = !!enabled;
  if (!app.isPackaged) {
    console.log('[login-item] dev mode, skip', want);
    return want;
  }
  try {
    // electron-builder 的 portable 版会带上这个变量，指向用户双击的那个 exe
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({ openAtLogin: want, path: exe, args: [] });
    return app.getLoginItemSettings({ path: exe }).openAtLogin;
  } catch (e) {
    console.log('[login-item] error', e.message);
    return want;
  }
}

function registerIpc() {
  ipcMain.handle(CH.CONFIG_GET, () => configPayload());

  // 配置写入的唯一入口：先落盘，再按受影响的模块做副作用，最后广播给所有窗口
  ipcMain.handle(CH.CONFIG_SET, (_e, patch) => {
    // 入参只接受普通对象，顺便挡掉超大 payload（渲染进程被注入时的第一道闸）
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return configPayload();
    if (JSON.stringify(patch).length > 256 * 1024) return configPayload();
    const ALLOWED = new Set(['dataSource', 'appearance', 'behavior', 'indicators', 'shortcuts', 'watchlist', 'groups', 'activeGroup', 'onboarded', 'updates']);
    for (const key of Object.keys(patch)) if (!ALLOWED.has(key)) delete patch[key];
    // 数据源只认注册表里有的 id，脏值直接丢掉，避免界面下拉框回显成空
    if (patch && patch.dataSource !== undefined && !sources.list().some((s) => s.id === patch.dataSource)) {
      delete patch.dataSource;
    }
    const before = store.get();
    const next = store.patch(patch || {});
    if (patch && patch.appearance && patch.appearance.width !== before.appearance.width) {
      panel.resizeTo(next.appearance.width);
      if (panel.state !== 'hidden') panel.show({ animate: false, pinned: next.behavior.pinned });
    }
    if (patch && patch.behavior && patch.behavior.pinned !== undefined) {
      panel.setPinned(!!next.behavior.pinned);
    }
    if (patch && patch.behavior && patch.behavior.launchAtLogin !== undefined) {
      // 以系统真实状态为准回写，避免界面开关和注册表不一致
      const real = applyLoginItem(next.behavior.launchAtLogin);
      if (real !== next.behavior.launchAtLogin) store.patch({ behavior: { launchAtLogin: real } });
    }
    if (patch && patch.behavior && patch.behavior.pollInterval !== undefined) {
      quotes.schedule(0);
    }
    // 切数据源：详情缓存作废、行情立刻全量重拉一次，避免旧源的数据留在面板上
    if (patch && patch.dataSource !== undefined && patch.dataSource !== before.dataSource) {
      detailService.clear();
      quotes.refresh({ broadcastAll: true });
    }
    if (patch && patch.appearance && patch.appearance.blur !== undefined) syncCapture();
    // 更新设置由 UpdateService 自己收敛到 updater，并广播新的状态
    if (patch && patch.updates) updates?.refreshConfig();
    broadcastConfig();
    return configPayload();
  });

  ipcMain.handle(CH.UPDATE_GET_STATE, () => updates?.getState() || null);
  ipcMain.handle(CH.UPDATE_CHECK, () => updates?.check({ manual: true }) || null);
  ipcMain.handle(CH.UPDATE_DOWNLOAD, () => updates?.download() || null);
  ipcMain.handle(CH.UPDATE_INSTALL, () => (updates ? updates.install() : false));
  ipcMain.handle(CH.UPDATE_SKIP, (_e, version) => {
    const v = typeof version === 'string' ? version.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32) : '';
    return updates?.skipVersion(v) || null;
  });
  ipcMain.handle(CH.UPDATE_OPEN_RELEASE, () => {
    openUpdateRelease();
    return true;
  });

  ipcMain.handle(CH.QUOTES_SNAPSHOT, () => quotes.getSnapshot());
  ipcMain.handle(CH.QUOTES_REQUEST, async () => {
    await quotes.refresh({ broadcastAll: true });
    return quotes.getSnapshot();
  });

  ipcMain.handle(CH.GROUPS_OPEN, () => groups.open(panel.win.getBounds()));
  ipcMain.handle(CH.GROUPS_CLOSE, () => { groups.close(); return true; });

  ipcMain.handle(CH.DETAIL_OPEN, async (_e, payload) => {
    const raw = payload && payload.item;
    if (!raw) return null;
    const item = normalize(raw);
    const b = panel.win.getBounds();
    const anchor = payload.anchor
      ? { x: b.x + payload.anchor.x, y: b.y + payload.anchor.y }
      : null;
    detail.open(item, anchor, b);
    return { id: item.id };
  });

  ipcMain.handle(CH.DETAIL_CLOSE, () => {
    detail.close();
    return true;
  });

  ipcMain.handle('detail:context', () => {
    console.log('[detail:context]', detail.currentItem ? detail.currentItem.id : 'none', !!detail.win);
    return detail.context();
  });
  ipcMain.handle('glass:last', () => lastFrame);
  ipcMain.handle('panel:bounds', () => panel.bounds());

  ipcMain.handle(CH.DETAIL_REQUEST, async (_e, payload) => {
    const raw = payload && payload.item;
    if (!raw) return null;
    const item = normalize(raw);
    const asked = String(payload.period || 'trend');
    // 周期只认常量表里的值，挡掉奇怪入参（也是安全审查里补的一项）
    const period = PERIODS.some((p) => p.key === asked) ? asked : 'trend';
    try {
      const data = await detailService.load(item, period);
      const out = { id: item.id, period, ...data, pricePrecision: item.pricePrecision };
      detail.send(CH.DETAIL_DATA, out);
      return out;
    } catch (e) {
      const out = { id: item.id, period, type: 'error', code: e.code || 'ERROR', message: e.message };
      detail.send(CH.DETAIL_DATA, out);
      return out;
    }
  });

  ipcMain.handle(CH.SEARCH, async (_e, keyword) => {
    // 搜索词限长并去掉控制字符，避免把奇怪内容拼进第三方 URL
    const kw = String(keyword || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32);
    if (!kw) return [];
    const fallbackRows = () => {
      const g = guess(kw);
      return g ? [{
        code: g.code,
        name: g.name,
        assetType: g.assetType,
        market: 'CN',
        exchange: '',
        emSecid: g.emSecid,
        thscode: g.thscode,
        codes: g.codes,
        source: 'fallback'
      }] : [];
    };
    try {
      const rows = await searchService.search(kw, store.get().dataSource);
      return rows.length ? rows : fallbackRows();
    } catch {
      return fallbackRows();
    }
  });

  ipcMain.handle(CH.WINDOW_ACTION, (_e, type, payload) => {
    switch (type) {
      case 'hide':
        detail.close();
        panel.hide({ animate: true });
        break;
      case 'resize': {
        // 尺寸只认合理范围，NaN / 负数 / 超大值一律按边界处理
        const w = Math.max(120, Math.min(600, Math.round(Number(payload && payload.width) || 0)));
        const h = Math.max(120, Math.min(2000, Math.round(Number(payload && payload.height) || 0)));
        if (w >= 120 && h >= 120) panel.resizeTo(w, h);
        break;
      }
      case 'pin':
        setPinned(!store.get().behavior.pinned);
        break;
      case 'open-settings':
        openSettings();
        break;
      case 'quit':
        app.isQuitting = true;
        app.quit();
        break;
      case 'refresh':
        quotes.refresh({ broadcastAll: true });
        break;
      default:
        break;
    }
    return true;
  });
}

function registerShortcuts() {
  // 逐组尝试，避开被其它软件注册的组合
  const toggleKeys = ['Control+Alt+Shift+S', 'Control+Alt+Shift+M', 'Control+Alt+Shift+F9'];
  const pinKeys = ['Control+Alt+Shift+P', 'Control+Alt+Shift+K', 'Control+Alt+Shift+F10'];

  let toggleKey = null;
  for (const k of toggleKeys) {
    if (globalShortcut.register(k, () => togglePanel())) { toggleKey = k; break; }
  }
  let pinKey = null;
  for (const k of pinKeys) {
    if (globalShortcut.register(k, () => setPinned(!store.get().behavior.pinned))) { pinKey = k; break; }
  }

  store.patch({ shortcuts: { toggle: toggleKey, pin: pinKey } });
  if (!toggleKey) console.warn('[shortcut] 显示/隐藏快捷键全部被占用');
  if (!pinKey) console.warn('[shortcut] 钉住快捷键全部被占用');
  console.log('[shortcut] toggle=' + (toggleKey || 'none') + ' pin=' + (pinKey || 'none'));
}

/** 模糊度 >= 5 才启用抓屏磨砂；0 附近保持「实时透明」，不抓屏 */
function blurEnabled() {
  return (store.get().appearance.blur ?? 0) >= 5;
}

/** 磨砂要采样桌面，模糊度 ≥ 5 才抓屏 */
function syncCapture() {
  const idle = panel.state === 'hidden' && !detail.isVisible();
  if (idle) {
    if (capture.running) capture.stop();
    return;
  }
  if (blurEnabled()) {
    if (!capture.running) startCapture();
  } else if (capture.running) {
    capture.stop();
  }
}

/** 背景亮度采样：面板可见时才有意义；只给文字定深浅，不参与绘制 */
function syncLuma() {
  const idle = panel.state === 'hidden' || (panel.win && !panel.win.isVisible());
  if (idle) {
    if (luma.running) luma.stop();
    return;
  }
  if (!luma.running) {
    luma.start(
      () => {
        const b = panel.bounds();
        if (!b) return null;
        return { bounds: b, display: panel.display() };
      },
      (payload) => {
        if (DEMO) return; // 演示里用合成曲线，避免被真实桌面覆盖
        panel.send(CH.INK_LUMA, payload);
      },
      1600
    );
  }
}

function startCapture() {
  capture.start(
    () => panel.display(),
    (frame) => {
      lastFrame = frame;
      if (DEMO) {
        const p = path.join(app.getPath('userData'), 'shots', 'frame.jpg');
        try { fs.writeFileSync(p, Buffer.from(frame.dataUrl.split(',')[1], 'base64')); } catch { /* ignore */ }
      }
      panel.send('glass:frame', frame);
      if (detail.isVisible()) detail.send('glass:frame', frame);
    },
    1000
  );
}

app.whenReady().then(async () => {
  // 应用只读公开行情接口，不需要摄像头/麦克风/通知；仅放行"导出配置"要用的剪贴板写
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'clipboard-sanitized-write' || permission === 'clipboard-write');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) =>
    permission === 'clipboard-sanitized-write' || permission === 'clipboard-write');

  store = new ConfigStore(app.getPath('userData'));
  panel = new PanelWindow({ store });
  detail = new DetailWindow({ store });
  groups = new GroupsWindow({ store });
  detailService = new DetailService({ store });
  capture = new CaptureService();
  luma = new LumaProbe();
  updates = new UpdateService({
    app,
    autoUpdater,
    store,
    net,
    onState: broadcastUpdate
  });

  watchSystemTheme();

  panel.create();
  panel.win.webContents.on('console-message', (_e, level, message, line, source) => {
    console.log('[renderer]', level, message, `${source}:${line}`);
  });
  panel.win.webContents.on('preload-error', (_e, p, err) => {
    console.log('[preload-error]', p, err && err.message);
  });
  panel.win.once('ready-to-show', () => {
    panel.win.showInactive();
    if (store.get().behavior.pinned) {
      panel.show({ animate: false, pinned: true });
    } else {
      panel.hide({ animate: false });
    }
    panel.send(CH.CONFIG_UPDATE, configPayload());
    if (DEMO) runDemo();
  });

  quotes = new QuoteService({
    store,
    onUpdate: (payload) => {
      if (payload.type === 'quotes') panel.send(CH.QUOTES_UPDATE, payload.list);
      else if (payload.type === 'status') panel.send(CH.QUOTES_UPDATE, { status: payload });
    }
  });

  registerIpc();
  createTray();
  updates.init();
  powerMonitor.on('resume', () => updates?.onResume());
  registerShortcuts();
  startCursorWatch();
  quotes.start();
  // 启动时对齐一次：配置说要自启就补写（exe 可能挪过位置），配置说不要就清掉残留项
  if (app.isPackaged) applyLoginItem(!!store.get().behavior.launchAtLogin);

  screen.on('display-removed', () => panel.realign(false));
  screen.on('display-added', () => panel.realign(false));

  // 面板与详情窗默认实时透明；只有把模糊度拉起来才启动抓屏做磨砂
  const origShow = panel.show.bind(panel);
  panel.show = (opts) => {
    origShow(opts);
    syncCapture();
    setTimeout(syncLuma, 350);
  };
  const origHide = panel.hide.bind(panel);
  panel.hide = (opts) => {
    origHide(opts);
    setTimeout(syncCapture, 400);
    setTimeout(syncLuma, 400);
  };
});

app.on('second-instance', () => {
  if (panel && panel.win) panel.show({ animate: true });
});

app.on('window-all-closed', () => {
  // 托盘常驻，不随窗口关闭退出
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (updates) updates.dispose();
  if (capture) capture.stop();
  if (luma) luma.stop();
  if (cursorTimer) clearInterval(cursorTimer);
  if (tray) tray.destroy();
});

/** 自检模式：展开面板、截取自身渲染结果、打开详情再截一张，然后退出 */
async function runDemo() {
  const out = path.join(app.getPath('userData'), 'shots');
  fs.mkdirSync(out, { recursive: true });
  try {
    panel.show({ animate: false, pinned: true });
    await new Promise((r) => setTimeout(r, 4500));
    // 演示用一条合成亮度曲线（上亮下暗），用于验收"文字翻深浅"；
    // 真实探针仍跑一次并打点，确认这台机器能采到桌面亮度
    if (DEMO) {
      const rows = [];
      for (let i = 0; i < 96; i++) rows.push(i < 26 ? 236 : i < 40 ? 168 : i < 54 ? 84 : 16);
      let demoRows = rows;
      // 可以指定一条真实亮度曲线（JSON: {rows:[...]}），用来对着真实壁纸截图验收
      const lumaFile = process.env.SIDETICK_DEMO_LUMA;
      if (lumaFile) {
        try {
          const parsed = JSON.parse(fs.readFileSync(lumaFile, 'utf8'));
          if (Array.isArray(parsed.rows) && parsed.rows.length) demoRows = parsed.rows;
        } catch (e) {
          console.log('LUMA FILE ERR', e.message);
        }
      }
      panel.send(CH.INK_LUMA, { rows: demoRows });
      await new Promise((r) => setTimeout(r, 400));
      try {
        const probe = await luma.sample(panel.bounds(), panel.display());
        const avg = probe ? Math.round(probe.rows.reduce((a, c) => a + c, 0) / probe.rows.length) : null;
        console.log('LUMA REAL', avg);
      } catch (e) {
        console.log('LUMA ERR', e.message);
      }
    }
    const info = await panel.win.webContents.executeJavaScript(
      "JSON.stringify({hasApi: !!window.sideTick, cards: document.querySelectorAll('.card').length, count: document.getElementById('count').textContent, err: window.__err || null, bg: window.__bg || null, inks: [...document.querySelectorAll('.card')].map(c => c.dataset.ink || '-').join(',')})"
    );
    console.log('PANEL INFO', info);
    const img = await panel.win.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'panel.png'), img.toPNG());
    console.log('SHOT panel', path.join(out, 'panel.png'));

    // 移到屏幕左侧亮色区域，验证毛玻璃在浅底上的表现
    panel.win.setBounds({ x: 180, y: 300 });
    await new Promise((r) => setTimeout(r, 1800));
    const imgGlass = await panel.win.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'panel-glass.png'), imgGlass.toPNG());
    console.log('SHOT panel-glass', path.join(out, 'panel-glass.png'));
    panel.show({ animate: false, pinned: true });
    await new Promise((r) => setTimeout(r, 1200));

    await panel.win.webContents.executeJavaScript(
      "document.querySelector('.card') && document.querySelector('.card').click()"
    );
    await new Promise((r) => setTimeout(r, 4500));
    if (detail.win) {
      const dinfo = await detail.win.webContents.executeJavaScript(
        "JSON.stringify({err: window.__err || null, item: window.__item || null, ctx: window.__ctx || null, probe: window.__probe || null})"
      );
      console.log('DETAIL INFO', dinfo);
      const img2 = await detail.win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'detail.png'), img2.toPNG());
      console.log('SHOT detail', path.join(out, 'detail.png'));

      for (const p of ['fiveday', 'm1', 'm5', 'm15', 'm30', 'm60', 'm120', 'day', 'week', 'month']) {
        await detail.win.webContents.executeJavaScript(
          `document.querySelector('[data-period="${p}"]').click()`
        );
        await new Promise((r) => setTimeout(r, 2400));
        const pinfo = await detail.win.webContents.executeJavaScript(
          "JSON.stringify({p: window.__lastPeriod || null, err: window.__lastErr || null, bars: window.__lastBars || null, sub: document.getElementById('sub-val').textContent, wrap: Math.round(document.getElementById('kline-wrap').getBoundingClientRect().height), canvases: [...document.querySelectorAll('#kline-wrap canvas')].map(c => Math.round(c.getBoundingClientRect().height))})"
        );
        console.log('PERIOD', p, pinfo);
        const ip = await detail.win.webContents.capturePage();
        fs.writeFileSync(path.join(out, `detail-${p}.png`), ip.toPNG());
      }

      // 指标回归：KDJ / VOL / RSI 副图与 BOLL 主图叠加各点一遍
      for (const ind of ['KDJ', 'VOL', 'RSI']) {
        await detail.win.webContents.executeJavaScript(
          `document.querySelector('[data-ind="${ind}"]').click()`
        );
        await new Promise((r) => setTimeout(r, 700));
        const iinfo = await detail.win.webContents.executeJavaScript(
          "JSON.stringify({sub: document.getElementById('sub-val').textContent, err: window.__err || null})"
        );
        console.log('IND', ind, iinfo);
      }
      await detail.win.webContents.executeJavaScript(
        "document.querySelector('[data-ind=\"BOLL\"]').click()"
      );
      await new Promise((r) => setTimeout(r, 900));
      console.log('IND BOLL', await detail.win.webContents.executeJavaScript(
        "JSON.stringify({on: document.querySelector('[data-ind=\"BOLL\"]').classList.contains('on'), sub: document.getElementById('sub-val').textContent})"
      ));
      if (process.env.SIDETICK_DEMO_IND === '1') {
        const ib = await detail.win.webContents.capturePage();
        fs.writeFileSync(path.join(out, 'detail-boll.png'), ib.toPNG());
        console.log('SHOT detail-boll', path.join(out, 'detail-boll.png'));
      }
    }

    // 自检用：SIDETICK_DEMO_LOCK=market:code 时额外打开该标的详情，
    // 用来验收"当前数据源不支持"时的提示与按钮锁定（正常点击不会进不支持的品种）
    const lock = process.env.SIDETICK_DEMO_LOCK;
    if (lock) {
      const [market, code] = String(lock).split(':');
      const item = normalize({ market, code, name: code });
      detail.open(item, null, panel.win.getBounds());
      await new Promise((r) => setTimeout(r, 2600));
      if (detail.win) {
        const linfo = await detail.win.webContents.executeJavaScript(
          "JSON.stringify({err: window.__lastErr || null, notice: document.getElementById('notice').textContent, hidden: document.getElementById('notice').hidden, disabled: [...document.querySelectorAll('[data-period]')].filter(b => b.disabled).length})"
        );
        console.log('LOCK INFO', linfo);
        const il = await detail.win.webContents.capturePage();
        fs.writeFileSync(path.join(out, 'detail-lock.png'), il.toPNG());
        console.log('SHOT detail-lock', path.join(out, 'detail-lock.png'));
      }
    }

    await panel.win.webContents.executeJavaScript(
      "document.getElementById('btn-settings').click()"
    );
    await new Promise((r) => setTimeout(r, 600));
    const img3 = await panel.win.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'settings.png'), img3.toPNG());
    console.log('SHOT settings', path.join(out, 'settings.png'));

    // 设置页很长，额外截一张滚到底部的更新分组，方便验收
    await panel.win.webContents.executeJavaScript(
      "(() => { const b = document.querySelector('#sheet-settings .sheet-body'); b.scrollTop = b.scrollHeight; })()"
    );
    await new Promise((r) => setTimeout(r, 350));
    const img3b = await panel.win.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'settings-update.png'), img3b.toPNG());
    console.log('SHOT settings-update', path.join(out, 'settings-update.png'));

    // 自检用：SIDETICK_DEMO_SWITCH=ths 模拟在设置里切数据源，验证配置落盘与行情重拉
    const sw = process.env.SIDETICK_DEMO_SWITCH;
    if (sw) {
      await panel.win.webContents.executeJavaScript(
        `(() => { const el = document.getElementById('s-source'); el.value = '${sw}'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`
      );
      await new Promise((r) => setTimeout(r, 4200));
      const swInfo = await panel.win.webContents.executeJavaScript(
        "JSON.stringify({ds: window.__ds || null, hint: document.getElementById('h-source').textContent, cards: [...document.querySelectorAll('.card')].map(c => c.dataset.id + ':' + (c.classList.contains('locked') ? 'locked' : 'ok')).join(',')})"
      );
      console.log('SWITCH INFO', swInfo, 'cfg=', store.get().dataSource);
      // 关掉设置页再截，确认卡片上的"不支持"确实解开了
      await panel.win.webContents.executeJavaScript("document.querySelector('[data-close]').click()");
      await new Promise((r) => setTimeout(r, 900));
      const isw = await panel.win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'panel-switch.png'), isw.toPNG());
      console.log('SHOT panel-switch', path.join(out, 'panel-switch.png'));
    }

    // 分组管理窗口（只截图，不改数据）
    try {
      groups.open(panel.win.getBounds());
      await new Promise((r) => setTimeout(r, 1500));
      const imgG = await groups.win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'groups.png'), imgG.toPNG());
      console.log('SHOT groups', path.join(out, 'groups.png'));
      groups.close();
    } catch (e) {
      console.log('GROUPS ERR', e.message);
    }

    // 添加自选回归（会改动自选清单，默认不跑）：SIDETICK_DEMO_ADD=1
    if (process.env.SIDETICK_DEMO_ADD === '1') {
      await panel.win.webContents.executeJavaScript("document.querySelector('[data-close]').click()");
      await new Promise((r) => setTimeout(r, 700));
      await panel.win.webContents.executeJavaScript("document.getElementById('btn-add').click()");
      await new Promise((r) => setTimeout(r, 700));
      await panel.win.webContents.executeJavaScript(
        "(() => { const el = document.getElementById('search-input'); el.value = '平安银行'; el.dispatchEvent(new Event('input', { bubbles: true })); })()"
      );
      await new Promise((r) => setTimeout(r, 1800));
      await panel.win.webContents.executeJavaScript(
        "document.querySelector('.res:not(.done)') && document.querySelector('.res:not(.done)').click()"
      );
      await new Promise((r) => setTimeout(r, 1600));
      console.log('AFTER ADD bounds', JSON.stringify(panel.win.getBounds()));
      const imgAdd = await panel.win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'add-after.png'), imgAdd.toPNG());
      console.log('SHOT add-after', path.join(out, 'add-after.png'));
    }
  } catch (e) {
    console.log('DEMO ERR', e.message, e.stack);
  }
  setTimeout(() => {
    app.isQuitting = true;
    app.quit();
  }, 600);
}
