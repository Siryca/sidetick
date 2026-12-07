'use strict';

/** 主进程 ↔ 渲染进程 频道名 */
const CH = {
  QUOTES_UPDATE: 'quotes:update',
  QUOTES_REQUEST: 'quotes:request',
  QUOTES_SNAPSHOT: 'quotes:snapshot',
  CONFIG_GET: 'config:get',
  CONFIG_SET: 'config:set',
  CONFIG_UPDATE: 'config:update',
  DETAIL_OPEN: 'detail:open',
  DETAIL_CLOSE: 'detail:close',
  DETAIL_DATA: 'detail:data',
  DETAIL_REQUEST: 'detail:request',
  DETAIL_READY: 'detail:ready',
  WINDOW_ACTION: 'window:action',
  PANEL_STATE: 'panel:state',
  SEARCH: 'search:query',
  TOAST: 'ui:toast',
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

/** 详情周期枚举（顺序即按钮顺序） */
const PERIODS = [
  { key: 'trend', label: '分时' },
  { key: 'fiveday', label: '五日' },
  { key: 'm1', label: '1分' },
  { key: 'm5', label: '5分' },
  { key: 'm15', label: '15分' },
  { key: 'm30', label: '30分' },
  { key: 'm60', label: '60分' },
  { key: 'm120', label: '120分' },
  { key: 'day', label: '日K' },
  { key: 'week', label: '周K' },
  { key: 'month', label: '月K' }
];

/** 面板尺寸（DIP） */
const PANEL = {
  width: 173,   // 默认宽度，可拖拽改变
  height: 660,  // 默认高度，可拖拽改变
  edgeGap: 8,
  minWidth: 150,
  maxWidth: 420,
  minHeight: 200,
  maxHeight: 1400,
  snap: 12      // 贴边吸附判定距离
};

const DETAIL = {
  width: 420,
  height: 540,
  gap: 12
};

/** 分组管理窗口（独立小窗） */
const GROUPS = {
  width: 400,
  height: 560,
  gap: 12
};

module.exports = { CH, PERIODS, PANEL, DETAIL, GROUPS };
