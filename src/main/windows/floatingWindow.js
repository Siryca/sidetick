'use strict';

/**
 * 浮层小窗基类
 * ------------------------------------------------------------------
 * 详情窗（420×540）和分组管理窗（400×560）除了尺寸、页面和落位偏移以外
 * 其余行为完全一致，这里统一收口：
 *
 *   1. 无边框 + 透明 + 置顶 + 不进任务栏（transparent / frame:false / skipTaskbar）
 *   2. `setContentProtection(true)`：任何截屏、录屏都拍不到它，
 *      顺带保证「桌面亮度采样」拿到的是干净桌面（见 services/lumaProbe.js）
 *   3. 贴着主面板左右择空弹出：左边放不下就翻到右边，纵向夹在工作区内
 *   4. 统一的 show / hide / send / isVisible 生命周期
 *
 * 子类只需要：传尺寸和页面目录名，然后按需覆写 open()。
 */

const { BrowserWindow, screen } = require('electron');
const path = require('path');

const PRELOAD = path.join(__dirname, '..', '..', 'preload', 'preload.js');
const RENDERER = path.join(__dirname, '..', '..', '..', 'renderer');

class FloatingWindow {
  /**
   * @param {object} opts
   * @param {number} opts.width   窗口宽（DIP）
   * @param {number} opts.height  窗口高（DIP）
   * @param {number} [opts.gap]   与面板之间的水平间距
   * @param {number} [opts.offsetY] 相对面板顶部的纵向偏移
   * @param {string} opts.page    renderer 下的页面目录名，如 'detail'
   * @param {string} opts.title   窗口标题（任务管理器里可见）
   * @param {boolean} [opts.resizable]
   */
  constructor({ width, height, gap = 12, offsetY = 40, page, title, resizable = false }) {
    this.width = width;
    this.height = height;
    this.gap = gap;
    this.offsetY = offsetY;
    this.page = page;
    this.title = title;
    this.resizable = resizable;
    this.win = null;
  }

  /** 懒创建：第一次打开时才建窗口，之后复用（隐藏而不是销毁，重新打开更快） */
  create() {
    if (this.win && !this.win.isDestroyed()) return this.win;

    this.win = new BrowserWindow({
      width: this.width,
      height: this.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: this.resizable,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      title: this.title,
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false
      }
    });

    // 只允许加载本地页面：外链、window.open、webview 一律拒绝（详情窗/分组窗共用）
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.win.webContents.on('will-navigate', (e) => e.preventDefault());
    this.win.webContents.on('will-attach-webview', (e) => e.preventDefault());

    this.win.setAlwaysOnTop(true, 'floating');
    this.win.setContentProtection(true);
    this.win.loadFile(path.join(RENDERER, this.page, 'index.html'));
    this.win.on('closed', () => {
      this.win = null;
    });
    return this.win;
  }

  /**
   * 落位：优先贴在面板左侧，左侧空间不足时翻到右侧；纵向夹在任务栏以内。
   * @param {{x:number,y:number,width:number,height:number}} panelBounds
   * @param {number} [anchorY] 纵向锚点（屏幕绝对坐标），默认用面板顶部 + offsetY
   */
  placeNear(panelBounds, anchorY) {
    if (!this.win || this.win.isDestroyed()) return;
    const wa = screen.getDisplayNearestPoint({ x: panelBounds.x, y: panelBounds.y }).workArea;

    let x = panelBounds.x - this.width - this.gap;
    if (x < wa.x + 8) x = panelBounds.x + panelBounds.width + this.gap;

    let y = Math.round(Number.isFinite(anchorY) ? anchorY : panelBounds.y + this.offsetY);
    y = Math.max(wa.y + 8, Math.min(y, wa.y + wa.height - this.height - 8));

    this.win.setBounds({ x, y, width: this.width, height: this.height });
  }

  /** 打开：建窗 → 落位 → 显示（不吃焦点，不打断当前操作） */
  open(panelBounds) {
    this.create();
    this.placeNear(panelBounds);
    this.win.showInactive();
    return this.win.getBounds();
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  /** 语义化别名：浮层窗口"关"就是藏起来，下次打开更快 */
  close() {
    this.hide();
  }

  isVisible() {
    return !!(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  bounds() {
    if (!this.win || this.win.isDestroyed()) return null;
    return this.win.getBounds();
  }

  send(channel, payload) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }
}

module.exports = { FloatingWindow };
