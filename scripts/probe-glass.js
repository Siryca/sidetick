// 毛玻璃能力探针：验证 Win10/Server 上 Acrylic 是否生效、desktopCapturer 是否可用
const { app, BrowserWindow, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '..', 'docs', 'shots');

function applyAcrylic(win) {
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const SetWindowCompositionAttribute = user32.func(
      'bool __stdcall SetWindowCompositionAttribute(intptr_t hwnd, void* data)'
    );
    koffi.struct('ACCENT_POLICY', {
      AccentState: 'int',
      AccentFlags: 'int',
      GradientColor: 'uint32',
      AnimationId: 'int'
    });
    koffi.struct('WINDOWCOMPOSITIONATTRIBDATA', {
      Attrib: 'int',
      pvData: 'void*',
      cbData: 'uint32'
    });
    const buf = win.getNativeWindowHandle();
    const hwnd = buf.readBigUInt64LE(0);
    const policy = { AccentState: 4, AccentFlags: 2, GradientColor: 0x8C2A2D32, AnimationId: 0 };
    const data = {
      Attrib: 19,
      pvData: koffi.as(policy, 'ACCENT_POLICY*'),
      cbData: koffi.sizeof('ACCENT_POLICY')
    };
    const ok = SetWindowCompositionAttribute(hwnd, koffi.as(data, 'WINDOWCOMPOSITIONATTRIBDATA*'));
    return { ok, hwnd: String(hwnd) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const display = screen.getPrimaryDisplay();
  console.log('display', JSON.stringify(display.workArea), 'scale', display.scaleFactor);

  const win = new BrowserWindow({
    x: 80, y: 80, width: 420, height: 320,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false
  });

  const html = `data:text/html;charset=utf-8,${encodeURIComponent(`
    <html><body style="margin:0;background:rgba(20,24,30,0.55);font-family:Consolas;color:#fff">
      <div style="padding:18px;font-size:13px;line-height:1.7">
        <div style="font-size:16px">SideTick glass probe</div>
        <div>如果这一块能透出并模糊后面的桌面，说明 Acrylic 生效。</div>
        <div>否则说明退化为纯半透明。</div>
      </div>
      <div style="margin:18px;height:60px;border-radius:8px;background:rgba(255,255,255,0.10)"></div>
    </body></html>`)}`;
  await win.loadURL(html);

  const res = applyAcrylic(win);
  console.log('acrylic result', JSON.stringify(res));

  await new Promise(r => setTimeout(r, 1800));

  // 尝试截屏，看得到的是不是真实桌面
  let shotPath = null;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: display.size.width, height: display.size.height }
    });
    console.log('sources', sources.length, sources.map(s => s.name).join('|'));
    const img = sources[0].thumbnail;
    console.log('thumbnail size', img.getSize(), 'empty?', img.isEmpty());
    shotPath = path.join(OUT, 'probe-desktop.png');
    fs.writeFileSync(shotPath, img.toPNG());
  } catch (e) {
    console.log('capture error', e.message);
  }

  console.log('shot', shotPath);
  setTimeout(() => app.quit(), 500);
});
