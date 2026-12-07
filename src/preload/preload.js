'use strict';

/**
 * preload：渲染层能碰到的全部能力都在这里，没有别的口子。
 * 渲染进程跑在 contextIsolation 下，拿不到 require / fs / ipcRenderer 本体，
 * 只能调下面这张白名单：行情、配置、详情、搜索、分组、窗口动作、抓屏帧、亮度。
 * 加新能力时先在 shared/constants.js 登记频道，再来这里暴露方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

/**
 * preload 运行在沙箱里，只能 require electron 本身，
 * 所以频道名在这里内联，保持与 src/shared/constants.js 一致。
 */
const CH = {
  QUOTES_UPDATE: 'quotes:update',
  QUOTES_SNAPSHOT: 'quotes:snapshot',
  QUOTES_REQUEST: 'quotes:request',
  CONFIG_GET: 'config:get',
  CONFIG_SET: 'config:set',
  CONFIG_UPDATE: 'config:update',
  DETAIL_OPEN: 'detail:open',
  DETAIL_CLOSE: 'detail:close',
  DETAIL_REQUEST: 'detail:request',
  DETAIL_READY: 'detail:ready',
  DETAIL_DATA: 'detail:data',
  WINDOW_ACTION: 'window:action',
  PANEL_STATE: 'panel:state',
  SEARCH: 'search:query',
  GLASS_FRAME: 'glass:frame',
  GROUPS_OPEN: 'groups:open',
  GROUPS_CLOSE: 'groups:close',
  UPDATE_GET_STATE: 'update:get-state',
  UPDATE_CHECK: 'update:check',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_INSTALL: 'update:install',
  UPDATE_SKIP: 'update:skip',
  UPDATE_OPEN_RELEASE: 'update:open-release',
  UPDATE_STATE: 'update:state',
  INK_LUMA: 'ink:luma'
};

const on = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('sideTick', {
  // 行情
  getSnapshot: () => ipcRenderer.invoke(CH.QUOTES_SNAPSHOT),
  requestQuotes: () => ipcRenderer.invoke(CH.QUOTES_REQUEST),
  onQuotes: on(CH.QUOTES_UPDATE),

  // 配置
  getConfig: () => ipcRenderer.invoke(CH.CONFIG_GET),
  setConfig: (patch) => ipcRenderer.invoke(CH.CONFIG_SET, patch),
  onConfig: on(CH.CONFIG_UPDATE),

  // 详情
  openDetail: (payload) => ipcRenderer.invoke(CH.DETAIL_OPEN, payload),
  closeDetail: () => ipcRenderer.invoke(CH.DETAIL_CLOSE),
  requestDetail: (payload) => ipcRenderer.invoke(CH.DETAIL_REQUEST, payload),
  getDetailContext: () => ipcRenderer.invoke('detail:context'),
  onDetailInit: on(CH.DETAIL_READY),
  onDetailData: on(CH.DETAIL_DATA),

  // 搜索
  search: (keyword) => ipcRenderer.invoke(CH.SEARCH, keyword),

  // 分组
  openGroups: () => ipcRenderer.invoke(CH.GROUPS_OPEN),
  closeGroups: () => ipcRenderer.invoke(CH.GROUPS_CLOSE),

  // 在线更新（NSIS 安装版）；portable 只会打开下载页
  updates: {
    getState: () => ipcRenderer.invoke(CH.UPDATE_GET_STATE),
    check: () => ipcRenderer.invoke(CH.UPDATE_CHECK),
    download: () => ipcRenderer.invoke(CH.UPDATE_DOWNLOAD),
    install: () => ipcRenderer.invoke(CH.UPDATE_INSTALL),
    skip: (version) => ipcRenderer.invoke(CH.UPDATE_SKIP, version),
    openRelease: () => ipcRenderer.invoke(CH.UPDATE_OPEN_RELEASE),
    onState: on(CH.UPDATE_STATE)
  },

  // 窗口
  action: (type, payload) => ipcRenderer.invoke(CH.WINDOW_ACTION, type, payload),
  onPanelState: on(CH.PANEL_STATE),
  getPanelBounds: () => ipcRenderer.invoke('panel:bounds'),

  // 毛玻璃背景帧
  onFrame: on(CH.GLASS_FRAME),
  getLastFrame: () => ipcRenderer.invoke('glass:last'),

  // 桌面亮度采样（只用来决定文字深浅，不画任何东西）
  onLuma: on(CH.INK_LUMA)
});
