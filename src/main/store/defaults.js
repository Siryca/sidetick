'use strict';

/** 默认自选：指数 / 个股 / 期货 各覆盖一点，方便首屏就能看到三类数据 */
const DEFAULT_WATCHLIST = [
  { market: 'index', code: '000001', name: '上证指数' },
  { market: 'index', code: '399006', name: '创业板指' },
  { market: 'index', code: '000300', name: '沪深300' },
  { market: 'stock', code: '600519', name: '贵州茅台' },
  { market: 'stock', code: '000858', name: '五粮液' },
  { market: 'stock', code: '300750', name: '宁德时代' },
  { market: 'futures', code: 'RB0', name: '螺纹钢主连' },
  { market: 'futures', code: 'IF0', name: '沪深300主连' }
];

const DEFAULT_CONFIG = {
  version: 2,
  onboarded: false,
  // 数据源：tencent | sina | eastmoney | ths，决定面板实时行情与详情分时/K线
  dataSource: 'tencent',
  appearance: {
    opacity: 45,          // 透明度 %：0 = 不透明，100 = 全透明
    blur: 0,              // 模糊度 %：0 = 不铺图（实时透明，默认），100 = 全模糊（0–40px）
    flash: true,          // 涨跌闪烁
    glassMode: 'capture', // capture（环境模糊）| solid（纯色）
    theme: 'system',      // dark（黑）| light（白）| system（跟随系统）
    scheme: 'red-up',     // red-up | green-up
    density: 'standard',  // compact | standard | comfort
    width: 173,           // 面板宽度（DIP），可拖拽改变
    height: 660           // 面板高度（DIP），可拖拽改变
  },
  behavior: {
    dock: 'right',        // right | left | top | null（自由摆放）
    posX: null,           // 自由摆放/贴合时的横坐标
    posY: null,           // 贴左/右时的纵坐标
    hotzoneWidth: 6,
    hotzoneHeight: 96,
    autoHideDelay: 900,
    pollInterval: 1500,
    launchAtLogin: false,
    pinned: false
  },
  shortcuts: {
    toggle: null,   // 启动时动态挑选可用组合
    pin: null
  },
  watchlist: DEFAULT_WATCHLIST.map((w, i) => ({ ...w, order: i })),
  // 指标参数：详情窗读取，设置页可改；均线想加几条就加几条（上限 8 条）
  indicators: {
    ma: [5, 10, 20, 60],
    macd: [12, 26, 9],
    kdj: [9, 3, 3],
    rsi: [6, 12, 24],
    boll: [20, 2],
    vol: [5, 10]
  },
  // 在线更新：只对 NSIS 安装版生效；portable 只保留检查/下载页
  updates: {
    autoCheck: true,
    autoDownload: true,
    installOnQuit: true,
    skippedVersion: ''
  },
  // 分组：watchlist 永远是「当前分组」的镜像，供行情层使用
  activeGroup: 'g1',
  groups: [
    { id: 'g1', name: '默认分组', items: DEFAULT_WATCHLIST.map((w, i) => ({ ...w, order: i })) }
  ]
};

module.exports = { DEFAULT_CONFIG, DEFAULT_WATCHLIST };
