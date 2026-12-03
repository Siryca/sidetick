# SideTick 代码安全性审查（v0.3.0）

- 审查日期：2026-12-04
- 审查对象：`D:\workspace\sidetick`，版本 `0.3.0`（在 `v0.2.7` 基础上新增周期与指标配置）
- 审查方式：静态阅读主进程 / preload / 渲染层代码 + `npm audit` + 实际启动自检
- 适用边界：Windows 绿色版本地工具，无服务端、无账号体系、不执行交易

## 一、结论

没有发现可被远程利用的高危漏洞。桌面端最关键的三条边界（渲染进程不能碰 Node、页面不能被导航走、外部输入不能直接拼 HTML）本次全部收紧；剩余风险集中在**构建工具链的依赖漏洞**与**行情接口明文 HTTP**，均不影响本机文件与账号安全。

本次已修的问题：

| 编号 | 问题 | 处理 |
| --- | --- | --- |
| S1 | `webPreferences` 没显式开 `sandbox` | 三个窗口（面板 / 详情 / 分组）统一 `sandbox: true` |
| S2 | 三个 HTML 都没有 CSP | 加 `default-src 'self'`，脚本只允许本地文件，禁止内联脚本、`connect-src 'none'` |
| S3 | 没有导航拦截，没有 `setWindowOpenHandler` | 所有窗口禁止 `window.open`、`will-navigate`、`will-attach-webview` |
| S4 | IPC 入参没有形状/长度校验 | `CONFIG_SET` 只收白名单键且限 256KB；`SEARCH` 限 32 字并去控制字符；详情周期只认常量表；窗口 resize 夹到 120–600 × 120–2000 |
| S5 | 搜索结果名字直接进 `innerHTML` | `core.js` 新增 `esc()`，搜索结果的代码/名字/标签全部转义；详情提示条改为 `textContent` |
| S6 | 没有权限策略 | `session` 默认拒绝摄像头/麦克风/通知等权限，只放行导出配置需要的剪贴板写 |

## 二、桌面端攻击面

### 2.1 渲染进程隔离

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`（本次补）
- 渲染层拿不到 `require` / `process` / `fs`，只能调用 preload 白名单里的 20 个方法（`getSnapshot`、`requestDetail`、`setConfig` 等）
- preload 通过 `contextBridge.exposeInMainWorld` 暴露，未暴露 `ipcRenderer` 本体，不能任意发频道

### 2.2 页面加载与导航

- 三个页面都从本地 `file://` 加载，仓库内自带 `klinecharts 9.8.12`，不拉远端脚本
- 已禁止新窗口、页面跳转、`<webview>` 挂载；即使行情接口返回的内容里带链接也点不出去
- CSP 禁止内联脚本，XSS 即使注入 `<script>` 或 `onerror` 也不会执行

### 2.3 IPC 输入

| 频道 | 现状 |
| --- | --- |
| `config:set` | 只接受普通对象、限 256KB、只保留 `dataSource / appearance / behavior / indicators / shortcuts / watchlist / groups / activeGroup / onboarded` |
| `search` | 去控制字符、截断 32 字，再拼第三方搜索 URL |
| `detail:request` | 标的走 `normalize()`，周期必须是 `PERIODS` 里的 key，否则回落 `trend` |
| `window:action` | `resize` 宽高先 `Number()` 再夹范围，NaN / 负数 / 超大值不会传进 `setBounds` |
| 其余 | 分组增删改都走 `config:set`，没有独立的文件路径 / 命令执行类 IPC |

没有发现 `shell.openExternal`、`child_process`、动态 `require`、`eval`、`new Function` 调用。

### 2.4 本地数据

- 配置在 `%APPDATA%\SideTick\config.json`，只存自选、主题、指标参数，**不含任何 token / 密码 / 账号**
- 原子写（临时文件 + rename），损坏自动回默认值
- 开机自启只写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，指向当前 exe，不需要管理员权限

## 三、数据与网络

| 项 | 说明 | 风险 |
| --- | --- | --- |
| 行情接口 | 腾讯 / 新浪 / 东财 / 同花顺均为公开只读 HTTP(S) 接口 | 中低 |
| 同花顺 | `d.10jqka.com.cn`、`q.10jqka.com.cn` 只有 HTTP，没有 HTTPS | 明文传输，可被中间人篡改显示价格；不涉及交易与账号 |
| JSONP 解析 | 用正则剥 `quotebridge_xxx({...})` 外壳后 `JSON.parse`，不执行返回脚本 | 低 |
| 东财 `push2` | 本机 TLS 被重置，只用 `push2his` 历史接口 | 低 |
| 自动更新 | 未实现自动更新，不会下载执行远端代码 | 低 |
| 发布包 | Release 附 `SHA256SUMS.txt`，可校验完整性 | 低 |

## 四、依赖审计

命令：

```powershell
npm audit --registry=https://registry.npmjs.org --json
```

结果：**7 个漏洞（1 high / 6 moderate / 0 critical）**，全部来自打包工具链 `electron-builder@26.18.0` 及其传递依赖：

- `tar@7.5.24`（high）：一组解压路径逃逸 / PAX 头注入问题，当前最新版仍在受影响区间，上游暂无修复版本
- `minimatch`、`@electron/universal`、`app-builder-lib`、`dmg-builder`、`electron-builder-squirrel-windows`（moderate）：随 `electron-builder` 升级才能解

这些包只在 `npm run pack` 时使用，**不会打进 `SideTick.exe` 的运行目录**，普通用户运行绿色版不加载它们。`electron@45.5.0` 本身本次审计未报漏洞。

建议：打包只在可信机器上执行，不拿来源不明的工程目录跑 `npm run pack`；等 `electron-builder` 上游升级后再跟进。

## 五、未覆盖 / 已知边界

1. **没有代码签名**：SmartScreen 会提示"未知发布者"，这是发布成本问题，不是代码漏洞；校验请以 GitHub Release 的 SHA-256 为准。
2. **同花顺 HTTP 明文**：没有可用的 HTTPS 端点，属于数据源限制；只影响行情显示。
3. **不做进程加固**：没有 ASAR 加密、没有反调试，本地工具默认用户可信。
4. **未做渗透测试**：本次是白盒代码审查 + 依赖扫描，没有对 Electron 运行时做 fuzz。

## 六、复现

```powershell
cd D:\workspace\sidetick
npm audit --registry=https://registry.npmjs.org
node --check src\main\main.js
$env:SIDETICK_DEMO='1'; npm start   # 三个页面正常渲染即说明 CSP / sandbox 没误伤
```

截图落在 `%APPDATA%\SideTick\shots\`，可对照 `panel.png`、`detail.png`、`groups.png` 检查页面是否正常。
