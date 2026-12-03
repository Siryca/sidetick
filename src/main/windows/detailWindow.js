'use strict';

/**
 * 详情窗：点卡片后弹出的 420×540 小窗（分时 / K 线 / 副图指标）
 * 窗口本体交给 FloatingWindow，这里只负责"谁被点开、贴着哪张卡、开着哪个周期"。
 */

const { DETAIL, CH } = require('../../shared/constants');
const { FloatingWindow } = require('./floatingWindow');

class DetailWindow extends FloatingWindow {
  constructor({ store }) {
    super({
      width: DETAIL.width,
      height: DETAIL.height,
      gap: DETAIL.gap,
      offsetY: 120,
      page: 'detail',
      title: 'SideTick Detail'
    });
    this.store = store;
    this.currentId = null;
    this.currentItem = null;
  }

  /**
   * 打开 / 切换到另一个标的
   * @param {object} item   规范化后的自选条目
   * @param {{x:number,y:number}|null} anchor 被点卡片在屏幕上的锚点（已换成绝对坐标）
   * @param {object} panelBounds
   */
  open(item, anchor, panelBounds) {
    this.create();
    this.currentId = item.id;
    this.currentItem = item;

    // 纵向锚点：跟被点的那张卡对齐（绝对坐标），没给就退回默认偏移
    this.placeNear(panelBounds, anchor ? anchor.y : undefined);
    this.win.showInactive();

    const b = this.win.getBounds();
    this.send(CH.DETAIL_READY, { item, bounds: b });
    return b;
  }

  close() {
    this.currentId = null;
    this.hide();
  }

  /** 详情页刷新（或重开）时用来还原上下文 */
  context() {
    if (!this.currentItem || !this.win || this.win.isDestroyed()) return null;
    return { item: this.currentItem, bounds: this.win.getBounds() };
  }
}

module.exports = { DetailWindow };
