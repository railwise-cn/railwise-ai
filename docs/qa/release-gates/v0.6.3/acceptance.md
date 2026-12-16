# RailWise AI 0.6.3 验收台账

本台账记录 `v0.6.3` 精确包（源码提交 `95c6aac5c3d76b1f018f15bca16e95e0e061712d`，树摘要 `b74873984a22f99fb13967302ebd3fc14afa42b7`）的构建、签名公证、更新器实装冒烟、三端 10 项必跑核心旅程以及视觉与实机交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.6.3` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#49701441782` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#49701489083` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `16960832613` | `sha256:33834c7862050f7b6322be28a0f9ebd097537c725e094913f241923304984671`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `16957823007` | `sha256:f90853b321a3edd655897e531636ba1d3f3f87098553160e1e9b68d44e75efd9`（含 `RailWise-AI-0.6.3-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.6.3-mac-arm64.dmg`（417,801,948 bytes，SHA-256 `309f463697e03e1eb9ef6801eb92682b902f01b2becdd861cff018dd94c18194`）
  - 实装 `app.asar` SHA-256：`68e03d920b3e49d72bc0fde1dfe48c26c74178bda692a2220de354baf6397447`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.6.3-mac-x64.dmg`（425,991,661 bytes，SHA-256 `b9b838a14461ff3a71119559ae226b2631fe8c0ce38efd5a0767508a81196ae6`）
  - 实装 `app.asar` SHA-256：`66dd872410f83d9cacddf073051e7849295a93996a436d4f93046b78dc4cf7ed`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.6.3-win-x64.exe`（338,376,218 bytes，SHA-256 `fa10eeafa61515534caa5ec7abbbe855a2ce7e5f0f1d0a29d51bb889eb8c9742`）
  - 实装 `app.asar` SHA-256：`0c81b7ac84dd0e78dca1157ce39f39561e940a8dec45e43d4e3dc1ae0026cdf7`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（10/10 通过）

所有回执均绑定同一冻结包 `#49701489083`（`sourceHead=95c6aac5c3d76b1f018f15bca16e95e0e061712d`）。macOS 端旅程执行驱动在包外白名单提交 `2e404ee621a35b8e52432f1aad98d6c576a9bc1f`（PR `#176`，仅修改 `scripts/run-mac-ppt-journey.mjs` 及对应测试以等待 `WorkspacePptxViewer` 工具栏加载稳定）下运行，未修改任何应用或打包字节。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.6.2 → 0.6.3` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#49701489083` | `16960193882` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 系统移交） | `#49729721065` | `16967604177` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#49729721065` | `16967163610` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#49715215340` | `16961915646` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.6.2 → 0.6.3` 侧边栏升级） | `#49715220156` | `16962435361` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.6.2 → 0.6.3` 设置页升级） | `#49715220156` | `16962690026` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#49715224834` | `16962276222` | 通过 |
| `win32-x64` | `pause-restart-recovery`（开放问题暂停、重启恢复、原对话续接与单次审批） | `#49716791884` | `16962667921` | 通过 |

## 4. 变更与兼容性说明

- **CUA Driver 原生随包内置与零障碍 macOS 桌面操控体验（PR `#173`、`#174`）**：将 MIT 许可的 `trycua/cua-driver v0.76.1` 直接随应用打包签名公证，彻底消除首次手动下载安装步骤与子进程权限断层；新增悬浮窗拖拽授权助手、真实系统指针移动与拟人化平滑点击/拖拽反馈、跨桌面元素定位自检，以及智能后台优先/前景恢复调度策略。
- **Windows 侧边栏文件预览与路径规范化全面修复（PR `#175`）**：统一跨平台路径键与盘符大小写归一化（`workspace-file-key.ts`），修复 Windows 侧边栏已打开文件/成果关闭后复活、角标数字归零失败、点击关闭无响应等问题；补齐成果芯片独立关闭与“全部关闭”入口，并同步排查修复写作工作区标签页、文件树与最近编辑记录的同类 Windows 大小写/反斜杠路径比对缺陷；保留既有本地存储键向后兼容读取。
- 本轮前置回归、macOS 实机验证与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
