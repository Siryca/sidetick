# SideTick · 侧影盯盘

上班时贴在屏幕边缘的极简行情小工具。不抢焦点、不进任务栏、不被截屏录到，鼠标移过去才亮。

> 只做一件事：用最低的视觉噪音，让你随时瞄一眼自选指数 / 个股 / 期货的**价格**和**涨跌幅**。

![AI 全流程开发](https://img.shields.io/badge/开发方式-AI%20全流程-6f42c1)
![平台](https://img.shields.io/badge/platform-Windows%20x64-0078d6)
![运行时](https://img.shields.io/badge/Electron-45-47848f)
![License](https://img.shields.io/badge/license-MIT-green)
![Release](https://img.shields.io/github/v/release/Siryca/sidetick?color=2ea44f)

> **本项目从第一行代码到最后一次打包，全部由 AI 完成。**
> 需求澄清、视觉方案取舍、代码实现、踩坑排查、文档撰写、打包发布都由 AI 代理与用户对话推进，用户负责提需求、验收和拍板。仓库内所有代码、注释与文档均为 AI 产出，未经人工逐行重写；遇到问题请按 Issue 反馈，AI 会继续维护。

---

## 1. 它长什么样

- **贴边蛰伏**：拖到屏幕右 / 左 / 上任意一边，松手即吸附，只露 6px 窄条（几乎看不出是个窗口），鼠标碰到就滑出
- **自由摆放**：不贴边就停在原地常驻，不会自动收起
- **可拖可缩**：拖标题栏或底部条移动；拖窗口边缘改宽高（150–420 × 200–1400），卡片随宽度自适应
- **详情**：点任意一张卡，左侧弹出 420×540 小窗，看分时 / 60分 / 120分 / 日K / 周K / 月K；副图可切 MACD / KDJ / VOL / RSI，主图可叠 BOLL
- **隐身**：移开鼠标 900ms 自动收起；可一键钉住不收起
- **分组**：顶部一行 `【分组1】【分组2】… ＋`，点一下换组，`＋` 打开分组管理小窗（新建 / 改名 / 删除分组，逐条删组内自选）
- **删除自选**：鼠标悬停卡片，右上角浮出 `×`，点掉即从当前组移除
- **开机自启**：设置里一键开关，写入 `HKCU\...\Run`，只指向打包后的 exe
- **卡死也看得清**：卡片完全透明、字直接浮在桌面上，程序会按桌面亮度自动在深字/浅字之间切换，复杂壁纸上也不会糊

背景用「实时透明」实现：窗口本身 `transparent: true`，模糊度为 0 时不抓屏、不铺背景图，桌面是什么样就什么样，零延迟无缝。把模糊度拉到 5 以上才切到抓屏磨砂（40px 高斯），代价是约 1 秒延迟。

---

## 2. 快速开始

```powershell
cd D:\workspace\sidetick
npm install        # 若 Electron 二进制下载失败，见下方"常见问题"
npm start
```

**绿色版（免安装）**

```powershell
npm run pack       # 产物：dist\SideTick-win32-x64\SideTick.exe
```

双击 `SideTick.exe` 即可运行，不需要 Node 环境。

**直接下载（只想用、不想构建）**：到 [Releases](https://github.com/Siryca/sidetick/releases/latest) 取 `SideTick-v0.2.5-win32-x64.zip`，解压即用，附 `SHA256SUMS.txt` 校验。

**自检模式（开发用）**

```powershell
$env:SIDETICK_DEMO='1'; npm start
```

自动展开面板 → 截图 → 点第一张卡片 → 依次切 6 个周期截图 → 打开设置 → 退出。截图落在 `%APPDATA%\SideTick\shots\`。

---

## 3. 快捷键

启动时自动从候选组合里挑一个没被其它软件占用的（结果写进配置 `shortcuts`）：

| 动作 | 候选顺序 |
| --- | --- |
| 显示 / 隐藏面板 | `Ctrl+Alt+Shift+S` → `M` → `F9` |
| 钉住 / 取消钉住 | `Ctrl+Alt+Shift+P` → `K` → `F10` |

本机实测 `S` / `P` 已被占用，最终落在 `M` / `K`。日志会打印 `[shortcut] toggle=... pin=...`。

托盘菜单里也能完成同样的操作（显示面板 / 钉住 / 设置 / 退出）。

---

## 4. 数据来源

全部走公开行情接口，主进程统一调度，前端只吃快照：

| 品类 | 实时行情 | K 线 / 分时 |
| --- | --- | --- |
| 指数 / 个股 | 腾讯 `qt.gtimg.cn`（GBK，支持批量） | 东方财富 `push2his` |
| 商品期货 | 新浪 `hq.sinajs.cn`（`nf_` 前缀，需 Referer） | 东方财富 / 新浪 |
| 中金所期货 | 新浪（独立字段顺序，按首字段是否为数字判定） | 东方财富 |

- 120 分钟 K 由 60 分钟两根合成（东财无 120 分粒度）
- 轮询按交易时段自动降频：连续竞价 1.5s（可调）／集合竞价 3s／午休 30s／盘后 60s
- 请求失败自动标记 `stale`，状态点转黄，不弹窗打扰

---

## 5. 目录结构

文档与代码分开存放：代码在 `src/` 与 `renderer/`，设计稿和开发文档全部在 `docs/` 下（见 [docs/README.md](docs/README.md)）。

```
sidetick/
├── src/
│   ├── main/                  主进程
│   │   ├── main.js            生命周期、托盘、快捷键、IPC、自启、自检
│   │   ├── glass.js           桌面抓帧（环境模糊数据源）
│   │   ├── windows/           panelWindow / floatingWindow（基类）/ detailWindow / groupsWindow
│   │   ├── services/          行情轮询、详情数据、亮度采样、代码规范化、三家 provider
│   │   └── store/             配置读写（原子写 + 分组规整）
│   ├── preload/preload.js     内联频道常量的安全桥
│   └── shared/constants.js    频道、周期、窗口尺寸
├── renderer/
│   ├── panel/                 主面板（卡片列表、分组条、设置、添加自选）
│   ├── detail/                详情窗（分时 canvas + klinecharts K 线）
│   ├── groups/                分组管理窗
│   ├── shared/core.js         三个页面共用的小工具（$ / itemId / 格式化 / 主题）
│   ├── styles/                设计 token 与基础样式
│   └── vendor/                klinecharts 9.8.12 UMD
├── docs/
│   ├── design/                产品设计：DESIGN.md、ui-preview.html、shots/
│   └── dev/                   开发文档：ARCHITECTURE.md（结构、链路、踩坑）
├── scripts/
│   ├── pack.ps1               绿色版打包（语言包裁剪 + 改名）
│   └── probe-*.js             毛玻璃三次探针（可复现）
└── dist/                      打包产物（不入库）
```

程序结构、数据流、IPC 清单、改代码注意事项见 **[docs/dev/ARCHITECTURE.md](docs/dev/ARCHITECTURE.md)**；设计取舍与视觉规范见 **[docs/design/DESIGN.md](docs/design/DESIGN.md)**。

---

## 6. 配置

路径：`%APPDATA%\SideTick\config.json`（原子写，损坏会自动回落默认值）

主要字段：

```jsonc
{
  "version": 2,
  "appearance": { "opacity": 100, "blur": 0, "flash": true,
                  "theme": "light", "scheme": "red-up", "density": "comfort",
                  "width": 214, "height": 801 },
  "behavior":   { "dock": "right", "posX": null, "posY": null, "hotzoneWidth": 6,
                  "autoHideDelay": 900, "pollInterval": 1500, "pinned": false,
                  "launchAtLogin": false },
  "shortcuts":  { "toggle": "Control+Alt+Shift+M", "pin": "Control+Alt+Shift+K" },
  "groups":     [ { "id": "g1", "name": "默认分组", "items": [ ... ] } ],
  "activeGroup": "g1",
  "watchlist":  [ { "market": "index", "code": "000001", "name": "上证指数", "order": 0 }, ... ]
}
```

- `opacity`：**透明度**，0 = 不透明，100 = 全透明（默认 45）
- `blur`：0 = 实时透明、不抓屏（默认）；≥ 5 启用抓屏磨砂，满格映射 40px 高斯
- `width` / `height`：面板尺寸，拖窗口边缘会自动写回（默认 173×660）
- `dock`：`right` / `left` / `top` / `null`。拖到哪边就吸附哪边；`null` 表示自由摆放、常驻不收起
- `posX` / `posY`：贴边时另一轴的位置（拖拽结束后写回）
- `launchAtLogin`：开机自启。开启后写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，指向当前 exe；开发模式不写注册表
- `groups` / `activeGroup`：自选分组与当前组；`watchlist` 是当前组 `items` 的镜像，给行情层直接用
- `flash`：涨跌闪烁开关，关掉后价格/涨跌幅照常刷新，只是不闪
- `version`：配置版本。v0.1.3 把透明度/模糊度换成 0–100 语义，旧配置（`version < 2`）启动时自动迁移；v0.2.3 起旧配置里的单条 `watchlist` 会自动包装成「默认分组」

---

## 7. 改动记录

### v0.2.5

**自启 · 瘦身 · 工程整理**

- **开机自启**：设置 → 行为 → 开机自启。开启写 `HKCU\...\Run`（只写打包后的 exe，开发模式跳过），关闭即删；启动时按配置对齐一次：配开而注册表缺失（比如 exe 挪了位置）自动补写，配关而注册表还留着旧项则清掉。开关状态以系统真实返回值为准，不会出现"界面亮了、实际没生效"。
- **打包瘦身 357 MB → 310 MB**：语言包只保留 `zh-CN` / `en-US`（其余 53 种删掉，省 47MB）；`docs`、`scripts` 不再打进包里；清掉 `default_app.asar`、`debug.log`。Electron 运行时（`SideTick.exe` ~239MB）本身是体积下限，不再做无意义拆包。
- **公共代码收口**：
  - `FloatingWindow` 窗口基类 —— 详情窗与分组窗原本各写一遍"无边框透明置顶 + 贴面板落位 + send/hide"，现在合成一处，子类只写差异。
  - `renderer/shared/core.js` —— `$` / `itemId` / 数字格式化 / 主题解析从三个页面抽出来共用。
- **注释补齐**：行情调度、配置仓库（分组镜像规则）、详情数据服务、preload 能力边界、亮度采样等关键模块都加了「这个文件为什么这么写」的说明，而不是复述代码。
- **文档与代码分开**：文档收进 `docs/`（`design/` 产品设计、`dev/` 开发文档），代码只在 `src/` 与 `renderer/`。新增 [docs/dev/ARCHITECTURE.md](docs/dev/ARCHITECTURE.md) 讲清目录分层、窗口、配置模型、行情链路、IPC 与踩坑清单。
- **开源**：仓库按 MIT 协议公开，README 标注全流程 AI 开发。

### v0.2.4

**文字不再被复杂壁纸吃掉**

- **自动翻深浅**：主进程每 1.6s 把面板所在区域截一小格（缩略图 1/10，只算亮度不画图），按行算出背景亮度交给界面；浅色主题在很暗的背景上自动换浅字，深色主题在很亮的背景上自动换深字，中间区域保持主题原样。阈值留了死区（96 / 166），不会来回跳。
- **描边换成细硬边**：原来是 `0 0 3px` 的大半径白色光晕，会把深色字糊成一团白、在白背景上整片消失；现在改成 1px 零模糊的反色细边，笔画不动、字重不变，只在撞色时把轮廓划出来。
- **小字补偿**：浅色主题的二级/三级灰在亮背景上太淡，整体压深一档（`#464C55` / `#646B74`）；深色主题相应提亮。
- 翻面有 0.22s 淡变，窗口缩放、列表滚动后都会重算，不会停在旧判断上。

### v0.2.3

**分组 · 删除 · 可读性**

- **分组**：面板顶部新增一行分组 pill。点一下切组，列表立刻换成该组的自选，行情随之刷新；末尾 `＋` 打开分组管理窗口。数据模型是 `config.groups[]` + `activeGroup`，`watchlist` 始终是当前组的镜像，所以行情层一行没动。
- **分组管理窗口**：400×560 独立小窗（贴着面板弹出，不进任务栏）。可以新建、重命名、删除分组，也能一条条删掉组内自选；只剩一个分组时不允许删。
- **删除自选**：卡片 hover 时右上角浮出 `×`（涨跌幅暂时让位），点掉即从当前组移除；右键菜单里的删除照旧保留。
- **文字可读性**：卡片不再有底色，字改成**双向描边** —— 浅色主题是深字 + 白色外晕，深色主题是浅字 + 黑色外晕。纯白文档和纯黑终端下都能看清字轮廓，不会出现"白底白字"。

### v0.2.2

**无填充玻璃卡片**

- 卡片内部**一个像素都不铺**：`background: transparent`，液面高光压到 `opacity 0.12`，没有内发光、没有白底 —— 窗口那片就是透明窗口本身，桌面画什么就实时显示什么，零抓屏、零延迟
- 让边界成立只靠三样：顶部 `inset 0 1px 0 rgba(255,255,255,.34)` 的方向反光、底部 `inset 0 -1px 0 rgba(0,0,0,.10)` 的薄暗边、外面 `0 6px 18px rgba(0,0,0,.14)` 的扩散阴影
- 面板外框的色罩 `.tint` 与斜光 `.sheen` 关闭，卡片之间、卡片与面板边缘之间直接露出桌面；实测卡片中心像素 `alpha ≈ 1`
- 没有底色兜底，文字用 1px `text-shadow` 保证对比
- 圆角：面板 24px、卡片 18px，`overflow: clip` 不裁字
- 曾经的抓屏折射方案（`desktopCapturer` + 像素重映射 + 边缘色散）已移除：卡片只有 48px 高，内容级放大必然糊成墨块；只画边缘一圈又会被读成"描边"，与"极简隐蔽"的目标冲突。`renderer/lens.js` 与"透镜"滑块一并不再存在

验证：`SIDETICK_DEMO=1` 自检，面板叠到彩底后背景渐变从每张卡片中间连续穿过，没有白色蒙层；设置页只剩"透明度 / 模糊度"两个滑块。

### v0.2.1

**视觉**（按「液态玻璃卡片」参考重做卡片光影）

- 卡片从「实色玻璃片」改成「液态玻璃」：底色降到 22% 白（浅色）/ 11% 白（深色），壁纸颜色能透上来，卡片会随背景偏色
- 加了一层左上斜射的**液面高光**（`radial-gradient` 伪元素，从卡片上沿 14% 位置散射到中部），再叠一道 103° 的斜切淡光
- 边缘是 88% 白描边（浅色）/ 34% 白（深色）+ 顶部 1px 内高光；底部加 `inset -9px` 的暗边模拟玻璃厚度
- 外阴影改成大扩散（`0 8px 26px`），卡片像浮在桌面上而不是贴在桌面
- 圆角：面板 22 → 24px，卡片 13 → 18px；卡片间距 6 → 8px
- 头尾两条控件条同步成同一套光影
- **卡片不再画 1px 描边线**：参考图里卡片之间是靠光影分开的，没有硬边。现在浅色/深色都去掉 ring，改成「顶部 1px 白高光 + 上淡下透的自体渐变 + 底部内暗 + 扩散外阴影」四层叠出轮廓；白底办公界面（Excel / 网页）下靠柔和阴影照样能分辨每张卡，但不会出现一条生硬的线
- **页面滚动条隐藏**：面板只有 173 宽，右侧一条竖纹太抢眼；`scrollbar-width: none` + `::-webkit-scrollbar` 宽度 0，滚轮照常滚

验证方式：`capturePage()` 只拍窗口自身（透明底的 alpha 图），把面板 PNG 叠到一张粉紫渐变壁纸上合成看效果——卡片上部亮、下部透、边缘有一圈亮线，浅色和深色主题各验一遍。

### v0.2.0

**新增**（按本轮五条使用反馈）

- **拖拽 + 三边吸附**：整条标题栏和底部条都能拖（`-webkit-app-region: drag`，内部按钮 `no-drag`），松手 220ms 后判断是否贴到屏幕左 / 上 / 右，贴上就吸附成 6px 热区；没贴边则原地常驻（`dock: null`，不自动收起）。位置模型改成 `dock / posX / posY`，窗口动画统一成 x / y / w / h 四件套插值
- **手动缩放**：`resizable: true`，150–420 宽、200–1400 高；拖完 320ms 写回配置。卡片宽度随窗口自适应，`.p-body` 改成滚动容器，去掉了原来按内容自动改高度的 `scheduleFit`（它会和手动缩放打架）
- **卡片圆角框**：每张卡片内再套一层 13px 圆角玻璃框（`--card-bg` + 1px 内描边 + 顶部内高光 + 轻投影）；头尾也做成同款玻璃条，中间留空全透明
- **指标补齐**：副图新增 RSI(14)（分时和 K 线都能画，Wilder 平滑）、分时成交量沿用 VOL；主图新增 BOLL 布林带叠加（仅 K 线周期）。**KDJ 变灰的原因**：`setMode()` 里把 KDJ 在分时模式下 `disabled = true`，而详情页默认打开就是分时——分时用价格序列滑动窗口近似 high/low 也能算，已解除禁用
- **字体美化**：数字/英文换 `Bahnschrift`（Windows 自带，DIN 风格），中文 `Microsoft YaHei UI`；价格 13.5px/600、涨跌幅 11px/600、名称 11.5px/500，全部 `tabular-nums`
- **液态玻璃**：面板 22px 圆角、卡片 13px 圆角；描边与内高光强度跟随透明度，透明度 100 时自然消失，不会在桌面上留一圈白线
- 默认尺寸 173×660（9 张卡刚好放下）；拖到边上收起有 180ms 动画，并用 600ms 热区冷却避免刚吸附就被光标弹回来

### v0.1.3

**调整**（按使用反馈的一轮集中优化）

- **透明度语义反转**：滑块改成 0–100，0 不透明、100 完全透明；渲染层 `--tint-alpha = 1 - opacity/100`，色罩、压暗渐变、高光层全部按这个系数缩放，拉到 100 时面板一个像素的填充都不剩（抓屏验证：卡片间隙 RGBA 全为 `0/0/0/0`）
- **改成实时透明，不再铺抓屏背景**：之前面板与详情窗都在贴一张 1 秒前的 `desktopCapturer` 截图（`0.5x` + JPEG + `brightness(0.9)`），展开瞬间图还没就位、随后才贴上——这就是「从侧边展开后逐渐变灰」的根因。现在两处都不再铺图，窗口本身透明，桌面是什么样就什么样，无缝且零延迟
- **模糊度回到 0–100，但默认 0**：0 = 实时透明（不抓屏、零延迟）；拉到 5 以上才启用抓屏磨砂，满格 40px 高斯。抓屏本身有约 1 秒延迟和 3–5% CPU，所以只在想要磨砂时才开，平时保持 0
- **浅色底色改纯白**：浅色主题的 `--tint-rgb` 从 `242,243,245` 调到 `255,255,255`，不透明端就是纯白
- **旧配置自动迁移**：`version < 2` 时按新语义换算（`opacity' = 100 - opacity`、`blur' = blur/40*100`），老用户不用手动重设
- **涨跌闪烁加开关**：设置页「涨跌闪烁」，关掉后价格、涨跌幅照常实时刷新，只是不再闪背景
- **面板宽度收窄 40%**：288 → 173（`PANEL.width`，最小 150 / 最大 260），卡片字号同步压到 name 11 / 涨跌幅 10.5 / 价格 13，长名称（如「沪深300指数期货连续」）会以省略号截断
- **字体统一微软雅黑**：`--font-cn` 与 `--font-num` 都改成 `Microsoft YaHei UI`，中文和数字用同一套字形
- **去掉所有文字阴影**：面板卡片与详情页标题的 `text-shadow` 全部移除
- 设置页窄宽度适配：滑块改成「标签+数值」一行、轨道独占一行，避免 173 宽下滑块撑破面板；滑块轨道改用主题 token（浅色主题下原来几乎看不见）；设置页遮罩提到 0.98，面板全透明时也不会透出下层文字

### v0.1.2

**修复**

- **添加自选后整个面板横向跑偏**（左边文字被裁、右边露白）：`.root` 用 `overflow: hidden` 时仍是可滚动容器，而 `.bg` 的 `inset: -32px` 让容器产生了横向溢出空间；搜索框/结果按钮获得焦点时，浏览器自动 `scrollIntoView` 把面板横向滚走了约 25px。改成 `overflow: clip`（只裁剪、不产生滚动容器）后不再发生
- 高 DPI（1.5x）下窗口宽度随每次「自适应高度」漂移（288 → 289 → 292）：`resize()` 只传 `height`，Windows 取整会把宽度误差累积下来；改为显式传 `x` / `width`
- 窗口回读尺寸比目标多 1px，导致 `resize` 反复触发（620 ↔ 621 抖动）：判断条件改用记录的目标高度，不再拿 `getBounds()` 回读值做比较
- 自检里的「添加自选」回归改为可选（`SIDETICK_DEMO_ADD=1`），避免默认自检改动用户自选清单

### v0.1.1

**新增**

- 主题增加「跟随系统」：`appearance.theme` 支持 `dark`（黑）/ `light`（白）/ `system`，新装默认 `system`
- 主进程用 `nativeTheme.shouldUseDarkColors` 解析出 `resolvedTheme` 一并下发，渲染层不再各算一遍
- 监听 `nativeTheme.updated`：系统切深浅色时面板与详情窗自动换肤，不用重启
- 设置页「主题」改为三项：跟随系统 / 深色（黑）/ 浅色（白）

**修复**

- 浅色下卡片名称、设置项标签用的是硬编码浅灰，白底几乎看不见；统一改走 `--text-primary` / `--text-secondary`
- 浅色下详情窗被深色可读性渐变压成脏灰：`.content` 与 `.tint` 增加浅色分支（白色微光层 + 0.94 白罩）
- 分时与 K 线的网格、坐标轴、刻度在浅色下仍是白色系：抽出 `themeInk()`，canvas 与 klinecharts 共用一套供色
- K 线柱宽随数据量浮动，MACD 柱在根数多时细成虚线：固定 `setBarSpace(11)`

### v0.1.0

**新增**

- 完整工程骨架：Electron 45.5.0 + 原生 ES Module，无构建步骤，`npm start` 直接跑
- 三源行情适配（腾讯 / 新浪 / 东方财富），股票·指数·商品期货·中金所期货统一成同一种快照结构
- 「环境模糊」毛玻璃：`transparent` 窗口 + `setContentProtection(true)` + 桌面抓帧铺底，透明度与模糊度可在设置里实时调
- 主面板：8 行自选卡片、价格脉冲动画、右键删除、添加自选搜索、设置抽屉、托盘常驻
- 详情窗：分时图（价格线 + 累计均价线 + MACD 副图）、60/120/日/周/月 K（klinecharts），MACD/KDJ/VOL 副图切换
- 窗口按内容自适应高度，收起时不留大片空白
- 绿色版打包脚本 `scripts/pack.ps1`

**修复**

- `detail.js` 多处 `forEach((v,i)=>(cond?a():b());` 漏右括号，导致整个详情页脚本不执行（表现是头部全 "—"、图表空白）
- 分时「均价线」原先直接取接口的分钟均价，毛刺严重；改为按价格序列累计平均，线条平滑
- MACD 副图的 y 轴量程只看柱值，DIF/DEA 会被裁出画面；改为三者取最大绝对值
- 副图柱状图只描边不填充；补 `style: 'fill'` 并关掉边框
- klinecharts 默认弹窗遮挡图表：关闭 `candle.tooltip` / `indicator.tooltip`，均线换成低饱和四色
- 详情窗底色过浅导致图表对比度低：`tint` 在面板基础上 +16%，背景亮度降到 0.78
- preload 在沙箱里不能 `require` 本地模块，频道常量改为内联
- 首帧背景拿不到（`glass:frame` 早于渲染层监听）：补 `glass:last` / `panel:bounds` 两个 invoke 兜底
- 快捷键硬编码被占用：改为多组候选自动挑选，并把结果写进配置
- 移除不再需要的 `koffi` 依赖（Acrylic 方案已废弃，改用 Electron 原生 `setContentProtection`）

**已知限制**

- 环境模糊依赖每秒截屏，4K 屏下 CPU 占用会上升；不适时可切 `glassMode: solid`
- 东财 `push2.eastmoney.com` 在部分网络不可达，实时行情已全部绕开该域名
- 期货合约过期后东财 secid 会返回空，代码里按合约有效性做兜底

---

## 8. 常见问题

**Electron 装不上**（`npm install` 卡在 postinstall 下载）

```powershell
curl -L -o electron.zip https://npmmirror.com/mirrors/electron/45.5.0/electron-v45.5.0-win32-x64.zip
tar -xf electron.zip -C node_modules\electron\dist
"electron.exe" | Out-File node_modules\electron\path.txt -Encoding ascii -NoNewline
```

**面板后面一片黑**：正常。环境模糊是把你屏幕该区域的真实内容模糊后铺底，背后是什么颜色就偏什么色。想要稳定的浅色玻璃可以把「毛玻璃」切到纯色。

**为什么不做系统 Acrylic**：本机是 Windows Server 2022（Win10 内核）+ RDP，`SetWindowCompositionAttribute` 返回成功但材质不生效，还会破坏透明窗口。详见 [docs/design/DESIGN.md](docs/design/DESIGN.md) 第 4 章与 `scripts/probe-*.js`。

**开机自启开了但没生效**：先确认用的是打包后的 `SideTick.exe`（开发模式下不写注册表）；再看任务管理器 → 启动 里有没有被手动禁用；exe 换过目录时重新开关一次即可补写路径。

---

## 9. 开发与贡献

- 程序结构、数据流、IPC、改代码注意事项：[docs/dev/ARCHITECTURE.md](docs/dev/ARCHITECTURE.md)
- 产品设计与视觉规范：[docs/design/DESIGN.md](docs/design/DESIGN.md)
- 文档索引：[docs/README.md](docs/README.md)

提 Issue 时请附上版本号（设置页右上角）、Windows 版本、复现步骤；如果涉及行情，请说明是哪个品类（指数 / 个股 / 期货）。

---

## 10. 开源协议

[MIT](LICENSE) © 2026 SideTick

你可以自由使用、修改、分发，包括商用，保留版权声明即可。

---

## 11. 免责

行情来自公开接口，可能延迟或中断，仅用于个人观察，不构成任何投资建议。
