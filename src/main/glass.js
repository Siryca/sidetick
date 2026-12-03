'use strict';

/**
 * 环境模糊：定时截取桌面 → 缩放 0.5 → JPEG → 交给渲染层做背景
 * 依赖 win.setContentProtection(true)（WDA_EXCLUDEFROMCAPTURE）把自身从截屏里排除，
 * 这样截到的永远是"干净的桌面"，不会出现镜中镜。
 */
const { desktopCapturer, screen } = require('electron');
const crypto = require('crypto');

class CaptureService {
  constructor() {
    this.timer = null;
    this.running = false;
    this.busy = false;
    this.lastHash = '';
  }

  async grab(display, scale = 0.5, quality = 55) {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.max(320, Math.round(display.size.width * scale)),
        height: Math.max(200, Math.round(display.size.height * scale))
      },
      fetchWindowIcons: false
    });
    if (!sources.length) return null;
    const pick = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!pick || !pick.thumbnail || pick.thumbnail.isEmpty()) {
      console.log('[capture] empty thumbnail', display.id, sources.length);
      return null;
    }

    const size = pick.thumbnail.getSize();
    const buf = pick.thumbnail.toJPEG(quality);
    const hash = crypto.createHash('md5').update(buf).digest('hex');
    return {
      dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
      width: size.width,
      height: size.height,
      displayWidth: display.size.width,
      displayHeight: display.size.height,
      hash
    };
  }

  start(getDisplay, onFrame, interval = 1000) {
    this.stop();
    this.running = true;
    this.lastHash = '';
    const loop = async () => {
      if (!this.running) return;
      if (!this.busy) {
        this.busy = true;
        try {
          const display = getDisplay() || screen.getPrimaryDisplay();
          const frame = await this.grab(display);
          if (frame && frame.hash !== this.lastHash) {
            this.lastHash = frame.hash;
            console.log('[capture] frame', frame.width, frame.height, Math.round(frame.dataUrl.length / 1024) + 'KB');
            onFrame(frame);
          }
        } catch (e) {
          // 截屏失败时静默，界面会保留上一帧
          console.log('[capture] error', e.message);
        }
        this.busy = false;
      }
      if (this.running) this.timer = setTimeout(loop, interval);
    };
    loop();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { CaptureService };
