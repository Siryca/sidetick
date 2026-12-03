// 透明能力探针：分别验证 ①纯透明窗口 ②Acrylic 叠加 ③BlurBehind
const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '..', 'docs', 'shots');
const MODE = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'transparent';

function applyAccent(win, state) {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const SetWindowCompositionAttribute = user32.func(
    'bool __stdcall SetWindowCompositionAttribute(intptr_t hwnd, void* data)'
  );
  koffi.struct('ACCENT_POLICY', {
    AccentState: 'int', AccentFlags: 'int', GradientColor: 'uint32', AnimationId: 'int'
  });
  koffi.struct('WINDOWCOMPOSITIONATTRIBDATA', { Attrib: 'int', pvData: 'void*', cbData: 'uint32' });
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
  const policy = { AccentState: state, AccentFlags: 2, GradientColor: 0x8C2A2D32, AnimationId: 0 };
  const data = { Attrib: 19, pvData: koffi.as(policy, 'ACCENT_POLICY*'), cbData: koffi.sizeof('ACCENT_POLICY') };
  return SetWindowCompositionAttribute(hwnd, koffi.as(data, 'WINDOWCOMPOSITIONATTRIBDATA*'));
}

app.whenReady().then(async () => {
  const display = screen.getPrimaryDisplay();
  console.log('mode', MODE, 'size', JSON.stringify(display.size), 'work', JSON.stringify(display.workArea), 'scale', display.scaleFactor);

  const win = new BrowserWindow({
    x: 80, y: 80, width: 420, height: 300,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false
  });

  // 纯色半透明背景，若窗口透明生效，应该能透出下方文档文字
  const html = `data:text/html;charset=utf-8,${encodeURIComponent(`
    <html><body style="margin:0;background:rgba(240,60,60,0.45)">
      <div style="font: 14px/1.6 Consolas;color:#fff;padding:16px">
        TRANSPARENT TEST / ${MODE}<br>如果背景透出下方文档，说明透明窗口可用。
      </div>
    </body></html>`)}`;
  await win.loadURL(html);

  if (MODE === 'acrylic') {
    console.log('accent(4)', applyAccent(win, 4));
  } else if (MODE === 'blur') {
    console.log('accent(3)', applyAccent(win, 3));
  }

  await new Promise((r) => setTimeout(r, 1600));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: display.size.width, height: display.size.height }
  });
  const img = sources[0].thumbnail;
  console.log('thumb', img.getSize());
  fs.writeFileSync(path.join(OUT, `probe-${MODE}.png`), img.toPNG());

  setTimeout(() => app.quit(), 300);
});
