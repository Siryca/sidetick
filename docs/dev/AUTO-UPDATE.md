# SideTick 自动更新设计方案

> 状态：v1 已实现（`0.4.0`，Windows x64）
> 目标读者：维护主进程、打包脚本和发布流程的人
> 关联文档：[ARCHITECTURE.md](ARCHITECTURE.md)、[SECURITY-AUDIT.md](SECURITY-AUDIT.md)

---

## 1. 结论

SideTick 的自动更新采用：

**NSIS 安装版 + electron-updater + GitHub Releases（v1 稳定通道）**

具体边界：

- **NSIS 安装版**：支持自动检查、后台下载、退出时安装、下次启动生效。
- **portable 绿色版**：不启用自动替换，只提供“检查更新 → 打开下载页”，用户手动替换 exe。
- **v1 只做 stable 通道**，不做 beta/灰度百分比；灰度用独立测试 Release 验证，后续接自有 CDN 时再扩展。
- **更新过程不抢焦点、不弹模态框**，状态只出现在托盘和设置页；SideTick 的核心体验是“安静”，更新不能破坏这一点。
- **先做代码签名再做公开自动更新**。没有 Authenticode 签名时，自动更新技术上能跑，但 SmartScreen 和杀毒软件会显著增加失败率，不建议直接对公众开放。

### 1.1 落地文件（v1 已实现）

| 文件 | 作用 |
| --- | --- |
| `src/main/services/updateService.js` | 检查 / 下载 / 安装状态机，配置收敛，日志，跳过版本 |
| `src/main/main.js` | 初始化 updater、IPC、托盘入口、状态广播、`powerMonitor` 恢复补查 |
| `src/preload/preload.js` | 暴露 `sideTick.updates` 白名单 API |
| `renderer/panel/index.html` / `panel.js` / `panel.css` | 设置页「软件更新」分组 |
| `electron-builder.base.yml` / `electron-builder.nsis.yml` / `electron-builder.portable.yml` | NSIS 与 portable 两套构建配置 |
| `.github/workflows/release.yml` | `v*` tag 自动构建、发布、生成 SHA256SUMS |
| `test/update-service.test.js` | 离线状态机与跳过版本测试 |

---

## 2. 背景与约束

### 2.1 当前状态

| 项 | 现状 |
| --- | --- |
| 运行时 | Electron 45.5.0 |
| 打包 | `npm run dist` → NSIS；`npm run pack` / `npm run dist:portable` → 绿色版 |
| 发布 | GitHub Releases，仓库公开，当前版本 `0.4.0` |
| 安装方式 | NSIS 安装版；配置在 `%APPDATA%\SideTick\config.json` |
| 更新能力 | 已接入 `electron-updater`；NSIS 支持自动检查 / 下载 / 退出时安装，portable 只打开下载页 |
| 窗口形态 | 侧边吸附、托盘常驻、面板可隐身；不能因为更新弹窗打断盯盘 |
| 配置 | 分组、自选、指标、窗口位置都在 AppData，更新不能丢 |

### 2.2 关键约束

1. **portable exe 不能稳定地自己替换自己**：进程占用文件，替换必须等进程退出；electron-updater 的标准安装链路是 NSIS，不是 portable。
2. **SideTick 是常驻小工具**：用户可能几天不退出，更新要支持“下载完成，退出时安装”；不能强制重启。
3. **配置必须在升级后原样保留**：NSIS 卸载/升级不能删除 AppData。
4. **更新是远程代码执行**：必须走 HTTPS、校验 sha512、尽量做代码签名、禁止降级。
5. **国内网络**：GitHub Releases 在部分网络下慢；v1 先接受，后续可切 `generic` 到对象存储/CDN。

---

## 3. 方案选择

### 3.1 三种可选方案

| 方案 | 自动安装 | 维护成本 | 适用场景 |
| --- | --- | --- | --- |
| A. NSIS + electron-updater | 支持，退出时安装 | 低 | **推荐，v1 主方案** |
| B. portable + 自写 helper 替换 | 支持，但需 helper | 高 | 必须保持绿色版且愿意承担风险 |
| C. 只检查更新，打开下载页 | 不支持 | 最低 | 绿色版兜底、过渡版本 |

### 3.2 为什么不选 B 作为 v1

portable 自动替换需要：

1. 下载新 exe 到临时目录；
2. 启动 helper，等待当前进程退出；
3. helper 把旧 exe 改名备份，把新 exe 放到原路径；
4. 重新启动；
5. 启动成功后清理备份。

这条链路要处理写权限、杀毒软件拦截、更新中断电、回滚、U 盘/只读目录等问题，而且没有官方差分更新支持。SideTick 当前没有专门的更新运维人力，v1 不值得为绿色版单独维护一套替换器。

### 3.3 选定边界

- **NSIS 安装版**：完整自动更新。
- **portable 绿色版**：检测到 portable 环境时禁用自动安装，只保留“检查更新 / 打开下载页”。
- **开发模式 / 未打包**：完全禁用更新检查。
- **v1 不做**：beta 通道、灰度百分比、自动降级、portable 静默替换。

---

## 4. 总体架构

```text
┌──────────────────────┐
│ GitHub Releases      │
│  latest.yml          │
│  SideTick-Setup.exe  │
│  *.blockmap          │
└──────────┬───────────┘
           │ HTTPS
           ▼
┌──────────────────────┐
│ electron-updater     │  NSIS 下载/校验/安装
└──────────┬───────────┘
           │ events
           ▼
┌──────────────────────┐
│ UpdateService        │  状态机、检查策略、跳过版本、错误映射
│ (main process)       │
└──────────┬───────────┘
           │ IPC: update:state / update:check / ...
           ▼
┌──────────────────────┐
│ preload              │  最小 API
└──────────┬───────────┘
           ▼
┌──────────────────────┐
│ 设置页 / 托盘菜单     │  非模态提示、进度、重启安装
└──────────────────────┘
```

职责划分：

- **electron-updater**：只负责与更新源通信、下载、sha512 校验、调用 NSIS 安装。
- **UpdateService**：决定“什么时候检查、是否自动下载、是否跳过、状态怎么给界面”，隔离 electron-updater 的事件细节，便于测试。
- **main.js**：初始化、托盘菜单、窗口广播、退出流程。
- **preload/renderer**：只消费状态和发命令，不直接接触文件系统或更新源。

---

## 5. 发布模型

### 5.1 版本规则

- 使用 semver：`0.3.0` → `0.3.1` → `0.4.0`。
- `package.json` 的 `version` 是唯一版本源；Git tag 用 `v` 前缀，例如 `v0.4.0`。
- tag、`package.json`、`latest.yml` 的版本必须一致。
- 不允许用 build number 代替版本号；不使用带 `+` 的 build metadata。
- 自动更新只接受“远端版本 > 本地版本”；`allowDowngrade = false`。

### 5.2 发布物

每次正式发布至少包含：

| 文件 | 用途 |
| --- | --- |
| `SideTick-Setup-0.4.0.exe` | NSIS 安装包 |
| `latest.yml` | 版本、文件名、sha512、发布日期 |
| `SideTick-Setup-0.4.0.exe.blockmap` | 差分更新 |
| `SHA256SUMS.txt` | 手动下载校验 |
| Release Notes | 更新说明，设置页只显示纯文本/链接 |

`electron-builder --publish always` 会自动生成并上传 `latest.yml` 和 blockmap，不需要手写。

### 5.3 latest.yml 示例

```yaml
version: 0.4.0
files:
  - url: SideTick-Setup-0.4.0.exe
    sha512: <base64-sha512>
    size: 98765432
path: SideTick-Setup-0.4.0.exe
sha512: <base64-sha512>
releaseDate: '2026-12-07T12:00:00.000Z'
```

客户端以 `latest.yml` 为准，不从 Release 页面标题猜版本。

### 5.4 更新源

**v1：GitHub Releases**

```jsonc
"publish": [
  {
    "provider": "github",
    "owner": "Siryca",
    "repo": "sidetick"
  }
]
```

- 仓库公开，客户端不需要 GitHub token。
- 不使用私有仓库 + 内置 token 的方式；token 泄露等于更新链路被接管。
- GitHub API 有限流，正常 6 小时检查一次足够；不要分钟级轮询。

**v2 可选：自有 CDN**

如果国内下载体验差，把发布物同步到阿里云 OSS / 腾讯 COS / Cloudflare R2，客户端改用：

```jsonc
"publish": [
  {
    "provider": "generic",
    "url": "https://dl.example.com/sidetick/"
  }
]
```

目录结构保持：

```text
https://dl.example.com/sidetick/
  latest.yml
  SideTick-Setup-0.4.0.exe
  SideTick-Setup-0.4.0.exe.blockmap
```

GitHub Releases 继续作为镜像和变更记录；`generic` 源可以后续做灰度、回滚和访问控制。

### 5.5 构建配置

建议在项目中拆成两份 electron-builder 配置，避免 portable 和 NSIS 互相污染：

- `electron-builder.nsis.yml`：正式自动更新包，`extraMetadata.autoUpdate = true`
- `electron-builder.portable.yml`：绿色版，`extraMetadata.autoUpdate = false`

两份配置的差异只有 `win.target` 和构建标记，示意如下：

```yaml
# electron-builder.nsis.yml
appId: com.siryca.sidetick
productName: SideTick
directories:
  output: dist
files:
  - src/**
  - renderer/**
  - package.json
extraMetadata:
  autoUpdate: true
win:
  target:
    - target: nsis
      arch: [x64]
nsis:
  oneClick: false
  allowToChangeInstallationDirectory: true
  perMachine: false
  selectPerMachineByDefault: false
  allowElevation: true
  deleteAppDataOnUninstall: false
  createDesktopShortcut: false
  createStartMenuShortcut: true
  runAfterFinish: true
  artifactName: SideTick-Setup-${version}.${ext}
publish:
  - provider: github
    owner: Siryca
    repo: sidetick
```

```yaml
# electron-builder.portable.yml
extends: ./electron-builder.nsis.yml
extraMetadata:
  autoUpdate: false
win:
  target:
    - target: portable
      arch: [x64]
```

说明：

- `oneClick: false` 走安装向导，允许用户选择安装目录；`allowToChangeInstallationDirectory: true` 明确打开目录选择页。
- `perMachine: false` + `selectPerMachineByDefault: false` 默认仅当前用户安装；向导仍提供“所有用户”选项，选择受保护目录时可触发 UAC（`allowElevation: true`）。
- `deleteAppDataOnUninstall: false` 保证配置和分组不被卸载器删除。
- 桌面快捷方式默认关闭，开始菜单保留；如果产品决定要桌面图标，再改 `createDesktopShortcut`。

`package.json` 脚本建议：

```jsonc
"scripts": {
  "dist:nsis": "electron-builder --config electron-builder.nsis.yml --win nsis --x64",
  "release": "electron-builder --config electron-builder.nsis.yml --win nsis --x64 --publish always",
  "dist:portable": "electron-builder --config electron-builder.portable.yml --win portable --x64"
}
```

### 5.6 CI 发布流程

GitHub Actions，tag 触发：

```yaml
name: release
on:
  push:
    tags: ['v*']

permissions:
  contents: write

jobs:
  build:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm test
      - run: npm run dist:portable
      - run: npm run release
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          # 有代码签名证书时再加：
          # CSC_LINK: ${{ secrets.CSC_LINK }}
          # CSC_KEY_PASSWORD: ${{ secrets.CSC_KEY_PASSWORD }}
```

发布纪律：

1. 先在本地/测试仓库用 `0.3.0 → 0.3.1` 做一次完整升级演练。
2. 正式 Release 不要用 draft 作为“已发布”状态；electron-updater 读不到 draft。
3. 发布后先在一台干净 Windows 机器上验证旧版本能升级。
4. 发布失败时保留上一版安装包和 `latest.yml`，不要删掉唯一可回滚的资产。
5. portable 包在 NSIS 发布后由 `gh release upload` 补传，`SHA256SUMS.txt` 同时覆盖 Setup 与 portable。

---

## 6. 客户端设计

### 6.1 模块

新增 `src/main/services/updateService.js`，对外暴露：

```js
class UpdateService {
  constructor({ app, autoUpdater, store, logger, openExternal });
  init();                    // 绑定事件、启动定时器
  getState();                // 返回当前状态快照
  check({ manual });         // 手动/自动检查
  download();                // 手动下载
  install();                 // 退出并安装
  skipVersion();             // 跳过当前最新版
  dispose();                 // 退出时清理定时器
}
```

设计原则：

- 不把 electron-updater 直接散落在 `main.js`。
- 所有状态变化先更新内存状态，再通过 `update:state` 广播。
- 所有外部调用（`checkForUpdates`、`downloadUpdate`、`quitAndInstall`）都做去重和异常捕获。
- 对渲染层只暴露“状态 + 命令”，不暴露文件路径和更新源细节。

### 6.2 状态机

```text
disabled
  └─ 开发模式 / portable / 构建标记 autoUpdate=false

idle
  ├─ check() → checking
  └─ 手动检查 → checking

checking
  ├─ 无更新 → idle（lastCheckedAt 更新）
  ├─ 有更新 → available
  └─ 失败 → error（自动检查静默，手动检查提示）

available
  ├─ autoDownload=true 且未跳过 → downloading
  ├─ 用户点“下载” → downloading
  └─ 用户点“跳过此版本” → idle + skippedVersion

downloading
  ├─ 进度 → downloading（progress 0–100）
  ├─ 完成 → ready
  └─ 失败 → error

ready
  ├─ installOnQuit=true → 退出时自动安装
  ├─ 用户点“重启并更新” → installing
  └─ 用户点“稍后” → ready（不改变状态）

installing
  └─ app.quit() / quitAndInstall()

error
  ├─ 手动重试 → checking / downloading
  └─ 自动检查失败 → 保留状态，等下一轮
```

状态对象：

```ts
{
  status: 'disabled' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'error',
  currentVersion: string,
  latestVersion?: string,
  releaseDate?: string,
  releaseNotes?: string,
  releaseUrl?: string,
  progress?: number,
  error?: { code: string, message: string },
  skipped: boolean,
  portable: boolean,
  autoCheck: boolean,
  autoDownload: boolean,
  installOnQuit: boolean,
  lastCheckedAt?: number
}
```

### 6.3 检查策略

| 场景 | 行为 |
| --- | --- |
| 开发模式 `!app.isPackaged` | `disabled`，不请求网络 |
| portable / 非 NSIS 构建 | `disabled`，只允许打开下载页 |
| 启动 | 延迟 15 秒检查一次，避开行情首屏 |
| 常驻 | 每 6 小时检查一次 |
| 系统休眠恢复 | 若距上次检查超过 6 小时，补一次 |
| 手动检查 | 立即执行，忽略“启动延迟”，但不绕过“开发/portable 禁用” |
| 离线 | 不请求；等 `net.isOnline()` 或下一轮 |
| 检查进行中 | 复用同一个 Promise，不并发发请求 |
| 自动检查失败 | 只写日志；30 分钟后重试一次，仍失败则回到 6 小时节律；不弹窗、不改变面板状态 |
| 手动检查失败 | 设置页显示“检查失败，请稍后重试”，提供重试 |

延迟和间隔做成常量，便于测试：

```js
const FIRST_CHECK_DELAY = 15_000;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const RETRY_DELAY = 30 * 60 * 1000;
```

### 6.4 下载与安装策略

- `autoUpdater.autoDownload = false`：由 UpdateService 决定是否下载，避免 electron-updater 在“用户已跳过”时仍然下载。
- `autoUpdater.autoInstallOnAppQuit` 跟随配置 `updates.installOnQuit`，默认 `true`：下载完成后，正常退出即安装。
- 默认 `autoDownload = true`，设置页可关闭；关闭后只显示“发现新版本”，由用户点下载。
- 下载只在 `available` 状态触发；同一时间只允许一个下载任务。
- 下载进度节流到约 2 次/秒，避免 IPC 和渲染层抖动。
- v1 不提供“取消下载”：用户点“稍后”只收起界面，后台继续下载；这样避免 electron-updater 半包缓存和下次启动状态不一致。
- 下载完成后：
  - 托盘菜单出现“重启并更新到 x.y.z”；
  - 设置页显示“已下载，退出 SideTick 时自动安装”；
  - 不自动重启，不抢焦点。
- 用户点“重启并更新”时调用：

```js
autoUpdater.quitAndInstall(false, true);
```

`false` 表示不静默安装（保留 NSIS 的安装过程），`true` 表示安装后重新启动。如果希望完全静默，可以改为 `true, true`，但 v1 建议保留可见安装过程，便于用户感知和排错。

### 6.5 跳过版本

- 配置项 `updates.skippedVersion` 保存用户跳过的版本，例如 `0.4.0`。
- 自动检查发现 `latestVersion` 与 `skippedVersion` 相同时（按 semver 比较）不提示、不自动下载。
- 用户主动点“检查更新”时仍然显示该版本，允许重新下载。
- 发布更高版本后，旧 `skippedVersion` 自动失效（比较版本号，不做字符串相等）。
- “跳过”只影响提示和自动下载，不删除已经下载好的安装包；如果已经 `ready`，按钮改为“稍后”。

### 6.6 portable 分支

检测：

```js
const path = require('path');
const appPackage = require(path.join(app.getAppPath(), 'package.json'));

const isPortable = Boolean(
  !app.isPackaged ||
  process.env.PORTABLE_EXECUTABLE_FILE ||
  process.env.PORTABLE_EXECUTABLE_DIR ||
  appPackage.autoUpdate !== true
);
```

行为：

- `status = 'disabled'`
- 设置页显示：“绿色版不支持自动安装，请下载新版本后手动替换。”
- 托盘菜单“检查更新…”打开 `https://github.com/Siryca/sidetick/releases/latest`
- 不调用 `autoUpdater.checkForUpdates()`，避免 electron-updater 在 portable 环境下产生不可预期的安装行为。
- 未来如果要做 portable 静默更新，另开设计，不复用 NSIS 链路。

---

## 7. 配置设计

在现有配置中增加 `updates`，不改变 `version: 2`，缺省合并：

```jsonc
{
  "updates": {
    "autoCheck": true,
    "autoDownload": true,
    "installOnQuit": true,
    "skippedVersion": ""
  }
}
```

规则：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `autoCheck` | boolean | `true` | 启动和每 6 小时自动检查；手动检查不受影响 |
| `autoDownload` | boolean | `true` | 发现新版本后自动后台下载 |
| `installOnQuit` | boolean | `true` | 下载完成后，正常退出时安装 |
| `skippedVersion` | string | `""` | 用户主动跳过的版本，空表示不跳过 |

实现注意：

- 在 `main.js` 的 `ALLOWED` 配置白名单加入 `updates`。
- 在 `store/config.js` 读取时做类型收敛：布尔值强转，`skippedVersion` 只保留 semver 形态，最长 32 字符。
- 更新配置写入不能触发行情重拉；它和 `dataSource`、`watchlist` 无关。
- `autoCheck` 变更时主进程要清掉旧定时器并按新值重新安排，不能只改配置不生效。
- `installOnQuit` 变更时同步更新 `autoUpdater.autoInstallOnAppQuit`，已经下载好的包不需要重新下载。
- `autoDownload` 从关切到开且当前是 `available` 时，立即开始下载；从开切到关不取消正在进行的下载（避免半包）。
- 配置损坏时沿用现有回落逻辑，不影响启动。
- 更新过程绝不能写 `watchlist` / `groups` / `indicators`。

---

## 8. IPC 与 preload

### 8.1 频道

| 频道 | 方向 | 说明 |
| --- | --- | --- |
| `update:get-state` | renderer → main (invoke) | 获取当前状态 |
| `update:check` | renderer → main (invoke) | 手动检查 |
| `update:download` | renderer → main (invoke) | 开始下载 |
| `update:install` | renderer → main (invoke) | 退出并安装 |
| `update:skip` | renderer → main (invoke) | 跳过当前最新版 |
| `update:open-release` | renderer → main (invoke) | 打开 Release 页面 |
| `update:state` | main → renderer (send) | 状态广播 |

### 8.2 preload 暴露

```js
updates: {
  getState: () => ipcRenderer.invoke('update:get-state'),
  check: () => ipcRenderer.invoke('update:check'),
  download: () => ipcRenderer.invoke('update:download'),
  install: () => ipcRenderer.invoke('update:install'),
  skip: (version) => ipcRenderer.invoke('update:skip', version),
  openRelease: () => ipcRenderer.invoke('update:open-release'),
  onState: (cb) => {
    const fn = (_e, state) => cb(state);
    ipcRenderer.on('update:state', fn);
    return () => ipcRenderer.removeListener('update:state', fn);
  }
}
```

约束：

- `skip` 只接受字符串版本号，主进程再次校验 semver；不要接受任意对象。
- `openRelease` 由主进程拼接受信任的 GitHub 地址，不把渲染层传来的 URL 直接交给 `shell.openExternal`。
- `install` 不需要返回值给界面；调用后主进程负责退出，避免渲染层等待一个永远不会回来的 Promise。

---

## 9. UI / UX

### 9.1 设置页

在“设置 → 通用”或新增“软件更新”分组：

```text
软件更新
当前版本 v0.4.0
[检查]

自动检查更新   [开关]
自动下载更新   [开关]
退出时安装     [开关]

状态：发现新版本 0.4.0
[下载] [跳过此版本] [查看更新说明]

下载中：32%  [稍后]
已下载：退出 SideTick 时自动安装
[重启并更新]
```

文案原则：

- 不出现“立即重启否则……”这类威胁式提示。
- 不用模态对话框，不抢焦点。
- 错误只显示一行，例如“检查失败，请稍后重试”，不展开堆栈。
- 更新说明只显示纯文本摘要；完整内容通过“查看更新说明”打开浏览器。
- Release Notes 来自远端，渲染前必须转义；不能直接 `innerHTML`。

### 9.2 托盘

托盘菜单增加：

```text
显示面板
钉住
---
检查更新…
发现新版本 0.4.0        （有更新时）
重启并更新到 0.4.0      （下载完成后）
---
设置
退出
```

托盘 tooltip 可显示：

```text
SideTick 0.4.0
有新版本 0.5.0，退出时安装
```

### 9.3 面板

v1 不在主面板加更新横幅，保持极简。最多在设置入口图标上放一个小圆点，或者只在托盘提示。原因是面板宽度只有 150–420px，更新提示会挤压行情卡片。

### 9.4 更新时机

- 不在启动后立即弹提示；至少等行情首屏稳定。
- 用户正在看详情、拖拽窗口、分组管理时不弹任何东西。
- 下载完成也不自动重启；用户退出时安装。
- 如果用户选择“重启并更新”，才主动退出。

---

## 10. 安全设计

### 10.1 传输与校验

- 只允许 HTTPS 更新源。
- `electron-updater` 默认校验 `latest.yml` 里的 sha512；不要关闭。
- 发布资产和 `latest.yml` 必须来自同一个 Release，避免版本与文件错配。
- 保留 `SHA256SUMS.txt` 给手动下载用户二次校验。

### 10.2 代码签名

- 公开自动更新前，Windows 安装包应做 Authenticode 签名。
- 签名证书通过 CI secret 注入，不写进仓库。
- 未签名版本的后果：SmartScreen 警告、部分杀毒软件拦截、企业环境无法安装。
- 如果暂时没有证书，自动更新只对内部测试开放，不做公开默认开启。

### 10.3 防降级与来源固定

```js
autoUpdater.allowDowngrade = false;
autoUpdater.allowPrerelease = false;
```

- 客户端不提供“自定义更新 URL”入口。
- 更新源在构建配置中固定，运行时不接受用户输入。
- 公开仓库不使用内置 GitHub token；私有源必须通过服务端代理，不能把 token 打进客户端。
- 发布仓库开启分支保护、2FA；CI 使用最小权限 `contents: write`。

### 10.4 渲染层安全

- Release Notes、版本号、错误信息全部按不可信文本处理。
- 更新状态通过 `textContent` 写入，禁止 `innerHTML`。
- 打开外链只允许白名单前缀：

```js
const ALLOWED = 'https://github.com/Siryca/sidetick/releases/';
if (url.startsWith(ALLOWED)) shell.openExternal(url);
```

### 10.5 安装权限

- NSIS `perMachine: false`，安装到当前用户目录，不要求管理员权限。
- 不写 `Program Files`，避免更新时权限失败。
- 更新不动 `%APPDATA%\SideTick`，配置、分组、自选、指标参数全部保留。

---

## 11. 异常与回滚

| 场景 | 处理 |
| --- | --- |
| 无网络 / DNS 失败 | 自动检查静默失败，下轮重试；手动检查提示 |
| GitHub 限流 / 404 | 记录错误，30 分钟后重试；不反复弹窗 |
| 下载中断 | 状态 `error`，提供“重试”；下次启动重新检查 |
| 磁盘空间不足 | 捕获错误，提示清理空间；不进入安装 |
| 用户下载中退出 | 下次启动重新检查；electron-updater 缓存按自身策略处理 |
| 安装失败 | 应用保持旧版本；记录日志；提示手动下载 |
| 安装后启动失败 | 保留上一版安装包；发布页回滚；用户可手动重装旧版 |
| 发布坏版本 | 将 Release 标记为 draft/删除，恢复上一版 `latest.yml`；已升级用户需手动降级（客户端禁止自动降级） |
| 配置迁移失败 | 沿用现有配置回落默认值；更新流程不参与配置迁移 |
| portable 用户点更新 | 只打开下载页，不调用 electron-updater |
| 多实例 | 现有单实例锁保证只有一个主进程执行更新 |

回滚原则：

- 自动更新只前进，不自动后退；`allowDowngrade=false` 是安全边界。
- 坏版本通过“撤下 Release + 发布更高修复版”解决，而不是让客户端降级。
- 保留最近 2–3 个版本的安装包和 `latest.yml`，便于人工回滚和用户手动重装。

---

## 12. 日志与可观测性

v1 只做本地日志，不做遥测：

- 路径：`%APPDATA%\SideTick\logs\update.log`
- 记录：检查时间、当前版本、远端版本、状态迁移、错误码、下载进度节点（10% 步进）、安装调用。
- 不记录：用户自选、分组、配置内容、GitHub token。
- 日志按大小轮转（例如 1MB × 3），避免常驻应用写满磁盘。
- 设置页提供“打开日志目录”，方便用户反馈。

如果未来要统计更新成功率，只上报匿名事件（版本、平台、状态码），默认关闭或明确告知；不要采集自选和行情数据。

---

## 13. 测试与验收

### 13.1 单元测试

对 `UpdateService` 注入 fake `autoUpdater`（EventEmitter）和 fake store：

- 开发模式 → `disabled`，不调用 check。
- portable → `disabled`，只允许打开下载页。
- 自动检查失败 → 不抛到主进程，状态 `error` 且不弹窗。
- 有更新且 `autoDownload=true` → 调用 `downloadUpdate()`。
- `skippedVersion` 等于远端版本 → 不自动下载。
- `download-progress` → 进度节流、0–100 收敛。
- `update-downloaded` → `ready`，`autoInstallOnAppQuit` 设置正确。
- 手动 `install()` → 调用 `quitAndInstall`。
- 版本比较：`0.10.0 > 0.9.0`，不能用字符串比较。

### 13.2 集成测试

- 用本地静态服务器模拟 `latest.yml` + 测试安装包，通过 `dev-app-update.yml` 或测试构建触发。
- 验证从 `0.3.0` 升级到 `0.3.1` 后：
  - 版本号变化；
  - `%APPDATA%\SideTick\config.json` 仍在；
  - 分组、自选、指标参数不变；
  - 托盘和设置页状态正确。
- 验证差分更新：连续两个版本安装后，第二次下载体积明显小于完整包（blockmap 生效）。

### 13.3 手工验收清单

- [ ] 安装 0.3.0 NSIS 版，发布 0.3.1，启动后 15 秒内出现“发现新版本”
- [ ] 自动下载完成后，退出 SideTick，重新启动为 0.3.1
- [ ] 下载完成但不退出，面板/托盘不抢焦点
- [ ] 关闭自动下载后，只提示不下载
- [ ] 跳过 0.3.1 后，自动检查不再提示；手动检查仍可见
- [ ] 断网启动不报错，恢复网络后下一轮检查正常
- [ ] 下载中退出，重新启动可继续/重新检查
- [ ] 安装路径无写权限时给出可理解错误，不崩溃
- [ ] portable 版点“检查更新”只打开下载页
- [ ] 升级后配置、分组、自选、指标完全保留
- [ ] 签名版在干净 Windows 机器上无 SmartScreen 阻断
- [ ] 卸载重装不会删除 AppData 配置（除非用户明确勾选）

### 13.4 验收标准

1. NSIS 安装版能在一个发布周期内自动发现并安装新版本。
2. 更新全过程不弹模态框、不抢焦点、不强制重启。
3. 更新失败不影响旧版本继续使用。
4. 更新后配置零丢失。
5. portable 版本明确提示手动更新，不产生“检查得到但装不上”的困惑。
6. 更新包通过 sha512 校验；公开版本有代码签名。

---

## 14. 实施计划

### 阶段 0：打包链路（0.5 天）

- 增加 `electron-builder.nsis.yml` / `electron-builder.portable.yml`
- 确认 NSIS 安装路径、开始菜单、AppData 保留
- 本地构建 `0.3.0` 和 `0.3.1` 两个安装包，手工验证覆盖安装

### 阶段 1：更新服务（1 天）

- 安装 `electron-updater`
- 新增 `src/main/services/updateService.js`
- 接入 `app.whenReady()`、`powerMonitor`、`before-quit`
- 实现状态机、检查定时器、下载/安装/跳过
- 增加日志

### 阶段 2：UI 与 IPC（0.5 天）

- preload 暴露 `updates`
- 设置页增加“软件更新”分组
- 托盘菜单增加“检查更新 / 重启并更新”
- 状态文案、进度、错误提示

### 阶段 3：发布与签名（1 天）

- GitHub Actions `release.yml`
- `GH_TOKEN` / 签名证书 secrets
- 生成 `latest.yml`、blockmap、SHA256SUMS
- 在干净 Windows 机器做一次真实升级

### 阶段 4：测试与文档（0.5 天）

- 单元测试 + 手工验收清单
- 更新 `README.md`、`docs/dev/ARCHITECTURE.md`、本文件
- 记录已知限制（portable 手动更新、GitHub 网络）

### 阶段 5（可选）：国内 CDN / 灰度

- `generic` provider 指向对象存储
- 通过 CDN 目录切换 `latest.yml` 做小范围灰度
- 观察一周后再全量

---

## 15. 风险与开放问题

| 问题 | 建议 |
| --- | --- |
| 没有代码签名证书 | 先内部测试；公开前补证书，或明确告知 SmartScreen 风险 |
| GitHub 在国内不稳定 | v1 接受；v2 切 `generic` + 对象存储/CDN |
| 自动下载默认开还是关 | 建议默认开，设置可关；SideTick 常驻，静默下载体验更好 |
| 是否保留桌面快捷方式 | 建议默认关，开始菜单保留；托盘应用不需要桌面图标 |
| portable 是否要静默更新 | v1 不做；如必须做，另写 helper 方案并单独评估杀毒软件兼容性 |
| 是否做 beta 通道 | v1 不做；先用测试 Release 验证，后续再引入 |
| 更新失败如何反馈 | 只写本地日志 + 设置页一行提示；不弹窗、不采集隐私数据 |

---

## 附录 A：主进程接入伪代码

```js
const { app, powerMonitor } = require('electron');
const { autoUpdater } = require('electron-updater');
const { UpdateService } = require('./services/updateService');

let updateService;

app.whenReady().then(() => {
  updateService = new UpdateService({
    app,
    autoUpdater,
    store,
    logger,
    openExternal: shell.openExternal
  });
  updateService.init();

  powerMonitor.on('resume', () => updateService.onResume());
});

app.on('before-quit', () => {
  updateService?.dispose();
});
```

`UpdateService.init()` 内部：

```js
if (!this.isSupported()) {
  this.setState({ status: 'disabled', portable: this.isPortable() });
  return;
}

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = this.config.updates.installOnQuit;
autoUpdater.allowDowngrade = false;
autoUpdater.allowPrerelease = false;

autoUpdater.on('checking-for-update', () => this.setState({ status: 'checking' }));
autoUpdater.on('update-available', (info) => this.onAvailable(info));
autoUpdater.on('update-not-available', () => this.setState({ status: 'idle' }));
autoUpdater.on('download-progress', (p) => this.onProgress(p));
autoUpdater.on('update-downloaded', (info) => this.onDownloaded(info));
autoUpdater.on('error', (e) => this.onError(e));

setTimeout(() => this.check({ manual: false }), FIRST_CHECK_DELAY);
this.timer = setInterval(() => this.check({ manual: false }), CHECK_INTERVAL);
```

## 附录 B：状态广播示例

```js
this.broadcast({
  status: 'ready',
  currentVersion: app.getVersion(),
  latestVersion: '0.4.0',
  progress: 100,
  autoCheck: true,
  autoDownload: true,
  installOnQuit: true,
  portable: false,
  lastCheckedAt: Date.now()
});
```

## 附录 C：portable 自定义更新（不在 v1 范围）

如果未来必须让绿色版也自动更新，建议单独设计：

1. 只支持“用户目录下、有写权限”的 portable 目录。
2. 下载新 exe 到 `%LOCALAPPDATA%\SideTick\updates\`。
3. 校验 SHA256 + 可选 Authenticode。
4. 启动 `updater.ps1` helper，等待当前 PID 退出。
5. 旧 exe 改名为 `SideTick.exe.bak`，新 exe 替换，启动新进程。
6. 启动成功后清理备份；失败则恢复 `.bak`。
7. 必须有“更新失败自动回滚”和日志，否则不要发布。

该方案不阻塞本设计落地；v1 的 portable 行为就是“检查 + 打开下载页”。

---

## 16. 决策记录

| 决策 | 结论 | 原因 |
| --- | --- | --- |
| 主分发格式 | NSIS 安装版 | electron-updater 官方链路，支持差分和退出安装 |
| portable | 手动更新 | 避免自替换风险和维护成本 |
| 更新源 | GitHub Releases | 仓库公开、零服务端成本；后续可切 CDN |
| 检查频率 | 启动后 15s + 每 6h | 不抢行情首屏，又能及时更新 |
| 自动下载 | 默认开，可关 | 常驻工具，减少用户操作 |
| 安装时机 | 退出时默认安装 | 不打断盯盘 |
| 灰度 | v1 不做 | 先保证单版本链路稳定 |
| 签名 | 公开前必须 | 降低 SmartScreen/杀毒软件失败率 |
