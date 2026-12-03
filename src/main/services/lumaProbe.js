'use strict';

/**
 * 背景亮度探针：只为"文字该用深色还是浅色"采一个样本，不参与任何画面绘制。
 *
 * 卡片是全透明的，字直接浮在桌面上；壁纸可能是纯白、纯黑或者一张高反差照片。
 * 固定字色在某一端必然失效，所以这里定时（默认 1.6s）把面板所在区域截成很小的一格，
 * 按行算出平均亮度交给渲染层，由渲染层决定每条卡片用深字还是浅字。
 *
 * 因为面板开了 setContentProtection(true)（WDA_EXCLUDEFROMCAPTURE），
 * 截出来的永远是不带本程序画面的干净桌面，不存在"自己的字影响自己亮度"的反馈。
 */

const { desktopCapturer, screen } = require('electron');

const ROWS = 96;          // 竖向切成多少行（面板高约 800，1 行 ≈ 8px）
const H_STEP = 3;         // 横向采样步长（px，缩略图坐标系）
const SCALE = 0.1;        // 缩略图相对屏幕的比例

class LumaProbe {
  constructor() {
    this.timer = null;
    this.running = false;
    this.busy = false;
  }

  /** 采样一次，返回 { rows: number[ROWS] }（0-255） */
  async sample(bounds, display) {
    const db = display.bounds;
    const size = display.size;
    const src = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.max(80, Math.round(size.width * SCALE)),
        height: Math.max(80, Math.round(size.height * SCALE))
      },
      fetchWindowIcons: false
    });
    if (!src || !src.length) return null;
    const pick = src.find((s) => String(s.display_id) === String(display.id)) || src[0];
    if (!pick || !pick.thumbnail || pick.thumbnail.isEmpty()) return null;

    const thumb = pick.thumbnail.getSize();
    const buf = pick.thumbnail.toBitmap(); // BGRA
    const stride = thumb.width * 4;

    // 面板矩形 → 缩略图坐标
    const x0 = Math.max(0, Math.round(((bounds.x - db.x) / size.width) * thumb.width));
    const x1 = Math.min(thumb.width, Math.round(((bounds.x + bounds.width - db.x) / size.width) * thumb.width));
    const y0 = Math.max(0, Math.round(((bounds.y - db.y) / size.height) * thumb.height));
    const y1 = Math.min(thumb.height, Math.round(((bounds.y + bounds.height - db.y) / size.height) * thumb.height));
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;

    const rows = new Array(ROWS).fill(128);
    for (let r = 0; r < ROWS; r++) {
      const ya = y0 + Math.floor(((y1 - y0) * r) / ROWS);
      const yb = Math.max(ya + 1, y0 + Math.floor(((y1 - y0) * (r + 1)) / ROWS));
      let sum = 0;
      let n = 0;
      for (let y = ya; y < Math.min(yb, y1); y++) {
        const base = y * stride;
        for (let x = x0; x < x1; x += H_STEP) {
          const i = base + x * 4;
          sum += 0.2126 * buf[i + 2] + 0.7152 * buf[i + 1] + 0.0722 * buf[i];
          n++;
        }
      }
      rows[r] = n ? Math.round(sum / n) : 128;
    }
    return { rows };
  }

  /**
   * @param {() => {bounds: object, display: object}|null} getTarget
   * @param {(payload: {rows: number[]}) => void} onRows
   */
  start(getTarget, onRows, interval = 1600) {
    this.stop();
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      if (!this.busy) {
        this.busy = true;
        try {
          const target = getTarget();
          if (target && target.bounds && target.display) {
            const out = await this.sample(target.bounds, target.display);
            if (out && this.running) onRows(out);
          }
        } catch (e) {
          console.log('[luma] error', e.message);
        }
        this.busy = false;
      }
      if (this.running) this.timer = setTimeout(loop, interval);
    };
    setTimeout(loop, 120);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { LumaProbe, LUMA_ROWS: ROWS };
