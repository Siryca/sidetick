'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('path');
const { PANEL, CH } = require('../../shared/constants');

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * 面板窗口：自由拖拽 + 三边（左/上/右）吸附隐藏。
 * 位置模型：behavior.dock = right | left | top | null
 *   - 贴边时收起只留 hotzoneWidth 宽的一条热区，鼠标碰到就滑出
 *   - dock = null 表示自由摆放，此时不自动隐藏（等同常驻）
 */
class PanelWindow {
  constructor({ store }) {
    this.store = store;
    this.win = null;
    this.state = 'hidden';
    this.anim = null;
    this.animating = false;
    this.revealAt = 0;
    this.suppressMove = 0;
    this.moveTimer = null;
    this.saveTimer = null;
  }

  get cfg() {
    return this.store.get();
  }

  get width() {
    return clamp(this.cfg.appearance.width || PANEL.width, PANEL.minWidth, PANEL.maxWidth);
  }

  get height() {
    return clamp(this.cfg.appearance.height || PANEL.height, PANEL.minHeight, PANEL.maxHeight);
  }

  /** 当前吸附边；null = 自由摆放 */
  dock() {
    const d = this.cfg.behavior.dock;
    return d === 'left' || d === 'top' || d === 'right' ? d : null;
  }

  display() {
    if (this.win && !this.win.isDestroyed()) {
      const b = this.win.getBounds();
      return screen.getDisplayNearestPoint({ x: b.x, y: b.y });
    }
    return screen.getPrimaryDisplay();
  }

  workArea() {
    return this.display().workArea;
  }

  bounds() {
    if (!this.win || this.win.isDestroyed()) return null;
    return this.win.getBounds();
  }

  /** 展开态矩形：贴边的那一侧贴齐，另一轴沿用用户拖放的位置 */
  expandedBounds() {
    const wa = this.workArea();
    const w = this.width;
    const h = this.height;
    const gap = PANEL.edgeGap;
    const dock = this.dock();
    const px = this.cfg.behavior.posX;
    const py = this.cfg.behavior.posY;
    const userY = Number.isFinite(py) ? py : wa.y + Math.round((wa.height - h) / 2);
    const userX = Number.isFinite(px) ? px : wa.x + Math.round((wa.width - w) / 2);

    let x = userX;
    let y = userY;
    if (dock === 'right') {
      x = wa.x + wa.width - w - gap;
      y = userY;
    } else if (dock === 'left') {
      x = wa.x + gap;
      y = userY;
    } else if (dock === 'top') {
      y = wa.y + gap;
      x = userX;
    }
    x = clamp(x, wa.x, wa.x + wa.width - w);
    y = clamp(y, wa.y, wa.y + wa.height - h);
    return { x, y, width: w, height: h };
  }

  /** 收起态矩形：只留一条热区在屏幕边上 */
  hiddenBounds() {
    const wa = this.workArea();
    const b = this.expandedBounds();
    const hot = this.cfg.behavior.hotzoneWidth || 6;
    const dock = this.dock();
    if (dock === 'right') return { ...b, x: wa.x + wa.width - hot };
    if (dock === 'left') return { ...b, x: wa.x - b.width + hot };
    if (dock === 'top') return { ...b, y: wa.y - b.height + hot };
    return b;
  }

  centerY() {
    const b = this.expandedBounds();
    return b.y + Math.round(b.height / 2);
  }

  create() {
    const b = this.hiddenBounds();
    this.win = new BrowserWindow({
      width: b.width,
      height: b.height,
      x: b.x,
      y: b.y,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: true,
      minWidth: PANEL.minWidth,
      minHeight: PANEL.minHeight,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      title: 'SideTick',
      webPreferences: {
        preload: path.join(__dirname, '..', '..', 'preload', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false
      }
    });

    // 面板只加载本地页面，不允许被导航走或弹新窗
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.win.webContents.on('will-navigate', (e) => e.preventDefault());
    this.win.webContents.on('will-attach-webview', (e) => e.preventDefault());

    this.win.setAlwaysOnTop(true, 'floating');
    // 让窗口不被任何屏幕捕获/录制拍到，同时也保证截图背景里没有自己
    this.win.setContentProtection(true);
    this.win.loadFile(path.join(__dirname, '..', '..', '..', 'renderer', 'panel', 'index.html'));

    // 拖动：松手 220ms 后再判定吸附，避免拖动过程中反复写配置
    this.win.on('moved', () => {
      if (!this.win || this.win.isDestroyed()) return;
      if (this.animating || Date.now() < this.suppressMove) return;
      clearTimeout(this.moveTimer);
      this.moveTimer = setTimeout(() => this.resolveDock(), 220);
    });

    // 缩放：拖边结束后写回尺寸；宽度变化会重新对齐贴边位置
    this.win.on('resizing', () => {
      this.suppressMove = Date.now() + 120;
    });
    this.win.on('resized', () => {
      if (!this.win || this.win.isDestroyed()) return;
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        if (!this.win || this.win.isDestroyed()) return;
        const nb = this.win.getBounds();
        this.store.patch({
          appearance: { width: Math.round(nb.width), height: Math.round(nb.height) }
        });
        this.emitBounds();
      }, 320);
    });

    this.win.on('closed', () => {
      this.win = null;
    });

    return this.win;
  }

  /** 拖动结束后：贴边则吸附并收起，否则记成自由位置 */
  resolveDock() {
    if (!this.win || this.win.isDestroyed()) return;
    const b = this.win.getBounds();
    const wa = this.workArea();
    const snap = PANEL.snap;
    const rightEdge = wa.x + wa.width;

    let dock = null;
    if (b.x + b.width >= rightEdge - snap) dock = 'right';
    else if (b.x <= wa.x + snap) dock = 'left';
    else if (b.y <= wa.y + snap) dock = 'top';

    if (dock === 'right') {
      this.store.patch({ behavior: { dock: 'right', posY: b.y, posX: null } });
      this.state = 'hidden';
      this.revealAt = Date.now(); this.apply(this.hiddenBounds(), 180);
    } else if (dock === 'left') {
      this.store.patch({ behavior: { dock: 'left', posY: b.y, posX: null } });
      this.state = 'hidden';
      this.revealAt = Date.now(); this.apply(this.hiddenBounds(), 180);
    } else if (dock === 'top') {
      this.store.patch({ behavior: { dock: 'top', posX: b.x, posY: null } });
      this.state = 'hidden';
      this.revealAt = Date.now(); this.apply(this.hiddenBounds(), 180);
    } else {
      this.store.patch({ behavior: { dock: null, posX: b.x, posY: b.y } });
      this.state = 'pinned';
      this.win.webContents.send(CH.PANEL_STATE, { bounds: this.win.getBounds(), state: this.state, dock: null });
    }
    this.emitBounds();
  }

  ready() {
    if (!this.win) return;
    this.win.showInactive();
  }

  emitBounds() {
    if (!this.win || this.win.isDestroyed()) return;
    const b = this.win.getBounds();
    this.win.webContents.send(CH.PANEL_STATE, { bounds: b, state: this.state, dock: this.dock() });
  }

  /** 统一的位置/尺寸动画：x、y、w、h 一起插值 */
  apply(target, duration = 200) {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.anim) {
      clearInterval(this.anim);
      this.anim = null;
    }
    const from = this.win.getBounds();
    const same =
      Math.abs(from.x - target.x) < 1 &&
      Math.abs(from.y - target.y) < 1 &&
      Math.abs(from.width - target.width) < 1 &&
      Math.abs(from.height - target.height) < 1;

    if (duration <= 0 || same) {
      this.suppressMove = Date.now() + 80;
      this.win.setBounds({
        x: Math.round(target.x),
        y: Math.round(target.y),
        width: Math.round(target.width),
        height: Math.round(target.height)
      });
      this.emitBounds();
      return;
    }

    const t0 = Date.now();
    this.animating = true;
    this.anim = setInterval(() => {
      if (!this.win || this.win.isDestroyed()) {
        clearInterval(this.anim);
        this.anim = null;
        this.animating = false;
        return;
      }
      const t = Math.min(1, (Date.now() - t0) / duration);
      const e = 1 - Math.pow(1 - t, 3);
      const nx = Math.round(from.x + (target.x - from.x) * e);
      const ny = Math.round(from.y + (target.y - from.y) * e);
      const nw = Math.round(from.width + (target.width - from.width) * e);
      const nh = Math.round(from.height + (target.height - from.height) * e);
      this.suppressMove = Date.now() + 80;
      this.win.setBounds({ x: nx, y: ny, width: nw, height: nh });
      this.emitBounds();
      if (t >= 1) {
        this.suppressMove = Date.now() + 120;
        clearInterval(this.anim);
        this.anim = null;
        this.animating = false;
      }
    }, 16);
  }

  show({ animate = true, pinned = false } = {}) {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.setBounds({ width: this.width, height: this.height });
    this.win.showInactive();
    this.state = pinned ? 'pinned' : 'shown';
    this.revealAt = Date.now();
    this.apply(this.expandedBounds(), animate ? 220 : 0);
  }

  hide({ animate = true } = {}) {
    if (!this.win || this.win.isDestroyed()) return;
    // 自由摆放的面板不做贴边隐藏
    if (!this.dock()) {
      this.state = 'pinned';
      this.emitBounds();
      return;
    }
    this.state = 'hidden';
    this.apply(this.hiddenBounds(), animate ? 180 : 0);
  }

  /** 由渲染层/设置页请求的尺寸变更 */
  resizeTo(w, h) {
    if (!this.win || this.win.isDestroyed()) return;
    const patch = {};
    if (Number.isFinite(w)) patch.width = clamp(Math.round(w), PANEL.minWidth, PANEL.maxWidth);
    if (Number.isFinite(h)) patch.height = clamp(Math.round(h), PANEL.minHeight, PANEL.maxHeight);
    if (!Object.keys(patch).length) return;
    this.store.patch({ appearance: patch });
    this.apply(this.state === 'hidden' ? this.hiddenBounds() : this.expandedBounds(), 120);
  }

  setPinned(v) {
    this.state = v ? 'pinned' : 'shown';
    this.store.patch({ behavior: { pinned: !!v } });
    this.emitBounds();
  }

  /** 显示器变化 / 设置变更后重新对齐 */
  realign(animate = false) {
    if (!this.win || this.win.isDestroyed()) return;
    if (!this.dock()) return;
    this.apply(this.state === 'hidden' ? this.hiddenBounds() : this.expandedBounds(), animate ? 180 : 0);
  }

  send(channel, payload) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }
}

module.exports = { PanelWindow };
