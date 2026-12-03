# SideTick 程序结构

> 面向要改代码的人。设计取舍、视觉规范见 [`../design/DESIGN.md`](../design/DESIGN.md)；这里只讲"东西在哪、怎么串起来、改哪会不会炸"。

## 1. 目录怎么分

```
sidetick/
├── src/                  主进程 + 预加载（Node 侧）
│   ├── main/
│   │   ├── main.js           应用入口：生命周期、IPC 注册、托盘、快捷键、自检
│   │   ├── windows/          三个窗口
│   │   ├── services/         行情、详情、亮度采样、数据源适配
│   │   └── store/            配置读写与默认值
│   ├── preload/preload.js    渲染层唯一能力出口
│   └── shared/constants.js   频道名、周期枚举、窗口尺寸（主进程与 preload 都引它）
├── renderer/             渲染进程（纯前端，无 Node 权限）
│   ├── panel/            主面板
│   ├── detail/           详情窗
│   ├── groups/           分组管理窗
│   ├── shared/core.js    三个页面共用的小工具
│   ├── styles/           token 与基础样式
│   └── vendor/           klinecharts
├── scripts/pack.ps1      绿色版打包（裁剪 + 改名）
├── docs/
│   ├── design/           产品设计稿与 UI 规范
│   └── dev/              你正在看的这份 + 其他开发文档
└── dist/                 打包产物（不入库）
```

**分层原则**：`src/` 只管系统能力与数据，`renderer/` 只管画。两边不许互相 require，全部经过 `preload.js` 暴露的白名单方法。

## 2. 进程与窗口

```
主进程 (main.js)
├── PanelWindow      173×660，贴边吸附，透明常驻，内容不参与录屏
├── DetailWindow     420×540，点卡片弹出，FloatingWindow 子类
├── GroupsWindow     400×560，分组管理，FloatingWindow 子类
└── Tray             托盘菜单：显示/隐藏、钉住、设置、退出
```

`DetailWindow` 和 `GroupsWindow` 的窗口创建、置顶、`setContentProtection`、贴面板落位、`send/hide` 生命周期全部继承自 [`floatingWindow.js`](../../src/main/windows/floatingWindow.js)，子类只写"打开谁、锚在哪"。

三个窗口都开了 `setContentProtection(true)`：截屏/录屏拍不到，同时保证亮度采样看到的是干净桌面。

## 3. 配置模型（最容易改错的地方）

`%APPDATA%\SideTick\config.json`，唯一读写入口是 `src/main/store/config.js`。

```jsonc
{
  "appearance": { "opacity": 100, "blur": 0, "theme": "light", "scheme": "red-up",
                  "density": "comfort", "width": 214, "height": 801 },
  "behavior":   { "dock": "right", "pollInterval": 1500, "autoHideDelay": 900,
                  "pinned": false, "launchAtLogin": false },
  "groups":     [ { "id": "g1", "name": "默认分组", "items": [ ... ] } ],
  "activeGroup": "g1",
  "watchlist":  [ ... ]        // 当前分组 items 的镜像，不要直接当独立数据源
}
```

规则：
- 写自选一律写 `groups`（或走 `watchlist`，`patch()` 会自动写回当前组）。
- `_normalizeGroups()` 在每次加载和写入后跑一遍：保证 `groups` 合法、`activeGroup` 存在、`watchlist` 与当前组一致；老配置（只有 `watchlist`）会自动包装成一个分组。
- 行情层只认 `watchlist`，所以给分组加功能时不需要动 `quoteService`。

## 4. 行情链路

```
QuoteService.refresh()
  ├── watchlist → normalize() → { tencent, sinaStock, emSecid, thscode ... }
  ├── sources.get(config.dataSource) → 选中的 provider
  ├── 期货 → providers/sinaFutures.js（四家只有新浪有，固定走它）
  ├── 不支持的品种 → 写 { status: 'unsupported', message } 快照
  ├── 归一化 → snapshot(Map: id → quote)
  └── 只把变化的条目 IPC 推给面板 (quotes:update)
```

### 4.1 数据源注册表（sources.js）

四家 provider 的能力并不对称，这些差异只能收在一处，否则界面会各写一套判断：

| id | 个股 | 指数 | 板块 | 期货 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `tencent` | ✓ | ✓ | — | — | 默认；分时走 `web.ifzq`，60 分走 `ifzq` 的 `mkline`（`web` 那条 301） |
| `sina` | ✓ | ✓ | — | ✓ | A 股分时接口已下线，用 5 分钟 K 近似，返回 `granularity:'5m'` |
| `eastmoney` | ✓ | ✓ | — | — | `push2` 实时被 TLS 重置，只能取 `trends2` 最后一点（`granularity:'1m'`） |
| `ths` | ✓ | ✓ | ✓ | — | `hs_` 个股指数 / `bk_` 板块；上证系指数要短码映射 |

- `sources.fetchRealtime(source, items)` / `fetchTrend` / `fetchKline` 是唯一入口，provider 只负责解析；不支持时抛 `err.code = 'UNSUPPORTED'`。
- `quoteService` 把被锁的品种写成 `status:'unsupported'`，面板据此压暗并拦截点击；`detailService` 把错误原样抛给 `main.js`，再带 `code` 回给详情窗，详情窗显示提示、禁用按钮、清空旧图。
- 期货固定新浪：`quoteService` 单独走 `futureItems`，`detailService` 在源不支持期货时切到 `sina` 并附 `note`。
- 缓存键都带 `source.id`，切源时 `detailService.clear()` + 全量重拉，不会把旧源的数据留在界面上。

### 4.2 同花顺代码体系

`symbols.normalize()` 同时产出腾讯 / 新浪 / 东财 / 同花顺四套代码：

- 个股：`hs_600519`；深证指数：`hs_399006`；上证系指数用短码：`000001→1A0001`、`000016→1B0016`、`000300→1B0300`、`000688→1B0688`、`000852→1B0852`、`000905→1B0905`。
- 板块（`881/885/886` 开头）用 `bk_881275`，`id: 'board:881275'`，不拼腾讯/东财代码。
- 实时 `realhead/{code}/last.js`，字段按编号存：`10` 现价、`6` 昨收、`8/9` 高/低、`264648` 涨跌额、`199112` 涨跌幅。
- 分时 `time/...` 的列是「时间, 价格, 成交额, 均价, 成交量」，成交量在第 5 列；K 线 `line/.../{01|11|21}`（日/周/月），60 分个股指数用 `52`、板块用 `50`。
- 120 分由 60 分按**同一交易日**两根合一，避免跨午休拼出假 K。
- 要求 `Referer: q.10jqka.com.cn`；接口偶尔 502，`getPayload` 会重试一次；中证 930xxx 与 `830000` 取不到。

- 轮询节奏跟着交易时段走，收盘后 60s 一次，面板蛰伏时翻倍。
- 某个源失败不清空数据，只标 `stale`，界面显示离线角标。
- 详情/历史数据在 `detailService.js`，30s 缓存，周/月由日线合成。

## 5. 文字深浅（透明窗口的可读性）

面板不铺任何底色，字直接浮在桌面上，所以字色不能写死：

1. `services/lumaProbe.js` 每 1.6s 截一张 1/10 缩略图，只算面板矩形内 96 段平均亮度，**不存图、不绘制**。
2. `panel.js` 按每条卡片的 y 区间取亮度，浅色主题遇暗背景翻浅字、深色主题遇亮背景翻深字，96–166 是死区。
3. CSS 侧两套字色各带一圈 1px 零模糊描边（`.content [data-ink=...]`）。

改这块之前先读 `DESIGN.md` F4.2，那里记了为什么不能用 `0 0 3px` 大光晕。

## 6. IPC 频道

全部在 `src/shared/constants.js` 的 `CH` 里，`preload.js` 内联同一份名字（沙箱里不能 require）。加频道三步：`CH` 登记 → `main.js` `ipcMain.handle` → `preload.js` 暴露方法。

| 频道 | 方向 | 用途 |
| --- | --- | --- |
| `quotes:update` / `quotes:snapshot` / `quotes:request` | 主 ↔ 面板 | 行情推送与快照 |
| `config:get` / `config:set` / `config:update` | 主 ↔ 各窗 | 配置读写与广播 |
| `detail:open` / `detail:ready` / `detail:data` | 主 ↔ 详情 | 打开、初始化、数据回传 |
| `groups:open` / `groups:close` | 主 ↔ 面板 | 分组窗开关 |
| `ink:luma` | 主 → 面板 | 桌面亮度曲线 |
| `glass:frame` | 主 → 面板/详情 | 磨砂帧（仅 blur ≥ 5） |
| `window:action` | 各窗 → 主 | hide / pin / quit / refresh |

## 7. 构建与自检

```powershell
npm start          # 开发运行
npm run pack       # 绿色版：dist\SideTick-win32-x64\SideTick.exe
```

`scripts/pack.ps1` 会：复制 Electron 运行时 → 只放 `src`/`renderer`/`package.json` → **语言包只留 zh-CN 与 en-US**（省约 47MB）→ 清掉 demo 包与调试残留 → 改名 `SideTick.exe`，最后打印裁剪前后体积。

自检模式（截图回归）：

```powershell
$env:SIDETICK_DEMO='1'; .\node_modules\.bin\electron.cmd .
```

会依次截图面板 / 详情各周期 / 设置 / 分组窗到 `%APPDATA%\SideTick\shots\`，并打印 `PANEL INFO`、`DETAIL INFO`。可选开关：`SIDETICK_DEMO_ADD=1`（跑添加自选回归）、`SIDETICK_DEMO_LUMA=<json>`（用指定亮度曲线验收字色翻面）、`SIDETICK_DEMO_LOCK=board:881275`（打开被锁品种详情，验证提示与按钮禁用）、`SIDETICK_DEMO_SWITCH=ths`（在设置里切数据源，验证配置落盘与行情重拉）。

## 8. 改代码时的几个坑

- **禁用 `-replace` 批量改文档**：PowerShell 正则会吃掉中文，改文档用 `[System.IO.File]::ReadAllText` + `.Replace()` 字面替换。
- **demo 前先清残留进程**：`Get-Process SideTick | Stop-Process -Force`，否则缓存被占用，`panel.png` 出不来。
- **透明窗口不做真折射**：`backdrop-filter` 在 Electron 透明窗口里采不到桌面，抓屏贴图会延迟且不可避免要"填色"，已被用户否掉，别再实现。
- **卡片不要加背景**：任何 `background` 都会被读成"灰白底板"，视觉基线见 `DESIGN.md` F4.1。
