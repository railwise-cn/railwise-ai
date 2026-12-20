# RailWise AI 0.6.4 验收台账

本台账记录 `v0.6.4` 精确包（源码提交 `5ac228c13958b4c78984f436a1006fd1b2da2cc5`，树摘要 `291b7b907d1386a887bc9b530df1b71f88e84ff3`）的构建、签名公证、更新器实装冒烟、三端 11 项必跑核心旅程以及视觉与实机交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.6.4` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#50592525801` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#50592580882` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `17353759409` | `sha256:cd7f9b09e4e793707e5bf77c412aaee2d5bb43014f92b5fb97fcfa1b1c73529d`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `17352897209` | `sha256:795031b308ef5e0ac55d472c4c7fe351611ebcecc6c41ba4ff09843939bd8c29`（含 `RailWise-AI-0.6.4-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.6.4-mac-arm64.dmg`（417,903,875 bytes，SHA-256 `4ef5d22425fdda37f09a6164c4ff106715a08dc3f13c09e786130c973a68dace`）
  - 实装 `app.asar` SHA-256：`4eb49d274b9c79fecb13c154b42800f0548ab49bc5473a6f34871d35d75b56ce`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.6.4-mac-x64.dmg`（426,039,983 bytes，SHA-256 `6f41ae36fcbd073629161af7fd442858ec93df841108bb9c8a9b6d41493d3da2`）
  - 实装 `app.asar` SHA-256：`c8931332d13f1d871232d024e486a81d83ed1061cdcb0184c9225d8d7470f8c4`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.6.4-win-x64.exe`（338,443,221 bytes，SHA-256 `55e252d9d397e44b74e6fffa552376b6a5e583ef4c9647f3f554cedc4c28f820`）
  - 实装 `app.asar` SHA-256：`de862f5d9ca40c8dfd1eba21e7b7a771f2aa13a55c24ea908dea986e09606526`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（11/11 通过）

所有回执均绑定同一冻结包 `#50592580882`（`sourceHead=5ac228c13958b4c78984f436a1006fd1b2da2cc5`），所有旅程及安装/更新器验证均在同一提交上一次通过，未改动任何应用或打包字节。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.6.3 → 0.6.4` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#50592580882` | `17354701420` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 系统移交） | `#50601510629` | `17356168436` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#50601510629` | `17355759494` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#50598084799` | `17354457252` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.6.3 → 0.6.4` 侧边栏升级） | `#50598089269` | `17353989199` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.6.3 → 0.6.4` 设置页升级） | `#50598089269` | `17354173644` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#50598093748` | `17354119146` | 通过 |
| `win32-x64` | `pause-restart-recovery`（开放问题暂停、重启恢复、原对话续接与单次审批） | `#50598097048` | `17354687393` | 通过 |
| `win32-x64` | `browserskill-fallback`（BrowserSkill `0.7.1` 受管回退与多实例连接校验） | `#50598101570` | `17354567886` | 通过 |

## 4. 变更与兼容性说明

- **Windows & macOS CUA 桌面操控全链路重构（PR `#178`）**：
  - Windows 端全面重写前台桌面操控与 Win32 `SendInput` 指针/多笔作画引擎（`cua_draw_path`），修复黑框死锁、顶部 HUD 控制胶囊按钮不可点击、微动鼠标误停任务、任务结束后浮窗残留以及免审批/授权场景下误报“会话只读”等问题；全局急停快捷键统一为 `Ctrl+Shift+Backspace`。
  - macOS 端修复 Retina 2× 逻辑坐标换算，升级顶部状态胶囊与光标跟随徽章；凡涉及桌面操控或作画的旧会话自动升级至带原生视觉的 `DeepSeek V4.1 Flash`，避免“自动”模式退回纯文本盲画；重构 `cua_draw_path` 截图差分引擎，屏蔽菜单栏/HUD/Dock 与光标徽章，仅核验笔画外接框内真实墨迹像素变化；修复窗口级 `cua_run_steps` 冲突。
- **BrowserSkill 0.7.1 与模型异常提示体验升级（PR `#178`）**：
  - 受管 BrowserSkill 升级至 `0.7.1` 并展示浏览器实例 ID；保留全链路 DeepSeek/上游 HTTP 状态码（`402`/`401`/`403`/`429`/`5xx`），余额不足或密钥失效时直接展示明确中文提示与「打开设置」直达按钮，并自动隐藏已过期的历史任务完成卡片。
- 本轮前置回归、macOS 实机验证与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
