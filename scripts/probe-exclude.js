// 验证 SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) 是否能把窗口从截屏中排除
const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '..', 'docs', 'shots');
const WDA_EXCLUDEFROMCAPTURE = 0x00000011;

app.whenReady().then(async () => {
  const display = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    x: 300, y: 200, width: 420, height: 260,
    frame: false, transparent: true, backgroundColor: '#00000000',
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false
  });

  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
    <html><body style="margin:0;background:rgba(255,120,0,0.85)">
      <div style="font:14px/1.7 Consolas;color:#fff;padding:16px">EXCLUDE TEST<br>这扇橙色窗口不应该出现在截图里</div>
    </body></html>`)}`);

  let res = 'not called';
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const SetWindowDisplayAffinity = user32.func('bool __stdcall SetWindowDisplayAffinity(intptr_t hwnd, uint32 dwAffinity)');
    const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
    res = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
  } catch (e) {
    res = 'ERR ' + e.message;
  }
  console.log('SetWindowDisplayAffinity =>', res);

  await new Promise((r) => setTimeout(r, 1200));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: display.size.width, height: display.size.height }
  });
  fs.writeFileSync(path.join(OUT, 'probe-exclude.png'), sources[0].thumbnail.toPNG());
  console.log('captured', sources[0].thumbnail.getSize());
  setTimeout(() => app.quit(), 300);
});
