# SideTick 文档索引

代码在 `src/` 与 `renderer/`，文档全部收在这里，互不混放。

## design/ 产品与视觉

| 文件 | 内容 |
| --- | --- |
| [DESIGN.md](design/DESIGN.md) | 完整设计方案：定位、窗口模型、视觉规范、功能清单、配置项、里程碑 |
| [ui-preview.html](design/ui-preview.html) | 8 画板 UI 设计稿，浏览器直接打开 |
| [shots/](design/shots/) | 设计稿导出图与三次毛玻璃探针对照截图 |

## dev/ 开发与维护

| 文件 | 内容 |
| --- | --- |
| [ARCHITECTURE.md](dev/ARCHITECTURE.md) | 程序结构：目录分层、窗口、配置模型、行情链路、IPC、构建与踩坑 |
| [AUTO-UPDATE.md](dev/AUTO-UPDATE.md) | 自动更新设计：NSIS + electron-updater、状态机、IPC、UI、发布与回滚 |

## 根目录

- [README.md](../README.md) — 项目说明、快速开始、配置字段、改动记录
- [LICENSE](../LICENSE) — MIT

## 阅读顺序建议

1. 想知道这东西长什么样、为什么这么设计 → `design/DESIGN.md` 第 1–3 章
2. 想改代码 → `dev/ARCHITECTURE.md`，再按里面的链接跳到具体文件
3. 想知道某个版本改了什么 → `README.md` 第 7 章改动记录
