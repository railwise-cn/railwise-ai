# RailWise AI 0.6.2 验收台账

本台账记录 `v0.6.2` 精确包（源码提交 `91d121ed3b78915b591b819b1e5b1e44cef0489d`，树摘要 `de836eed9cf1a2828e4fa97db59d65d15194fdc1`）的构建、签名公证、更新器实装冒烟、托管依赖镜像同步、三端 15 项核心旅程以及视觉与实机交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.6.2` 确认。

## 1. 精确构建、托管依赖镜像与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#49465780182` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| `cua-driver v0.76.1` 托管依赖 R2 镜像同步 (`.github/workflows/release.yml`) | `#49455936314` (attempt 1) | 通过：`cua-driver-darwin-universal`、`cua-driver-win32-x64` 与 MIT `LICENSE.md` 已上传并完成公开直连 SHA-256 校验 |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#49466825929` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `16848081034` | `sha256:3b1f80d6824c8b91f3b0af2b8b03978f6123c8abf558e5c3ab14ede800151387`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `16845843470` | `sha256:35324de4d039ee74e8525573457926d85cbf1b110921caf5c50a2c528ba6f655`（含 `RailWise-AI-0.6.2-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.6.2-mac-arm64.dmg`（405,743,077 bytes，SHA-256 `e311bfce505872f2010246d8ab3070dde1156eb0d08170aef627b330a17645b0`）
  - 实装 `app.asar` SHA-256：`b5dbde7e68df947c7e9d1d604fee6e76871dfc88efa191736511a97150fe39d8`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.6.2-mac-x64.dmg`（412,647,663 bytes，SHA-256 `a4ee78cf634eed6a1c05ddebab0d7293306dd7fe3f13bb892a857146cd246abd`）
  - 实装 `app.asar` SHA-256：`3d8395a323c112d1f3416e9fc4f0eb456f7caa5b4d04aa459ff08e2c5388f527`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.6.2-win-x64.exe`（329,383,648 bytes，SHA-256 `9d833d2580adf7051f22d795a21c3026c45014fb2b2c006982b9bf54020815bb`）
  - 实装 `app.asar` SHA-256：`866c15b703ac7bec814d4a927d3915f929ceaedb1e9902daf9e294d02490eeb8`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（15/15 通过）

所有回执均绑定同一冻结包 `#49466825929`（`sourceHead=91d121ed3b78915b591b819b1e5b1e44cef0489d`）。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.6.1 → 0.6.2` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#49466825929` | `16849105390` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 系统移交） | `#49480730088` | `16850639070` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#49480730088` | `16851777285` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#49474440550` | `16848288969` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.6.1 → 0.6.2` 侧边栏升级） | `#49474450436` | `16849411063` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.6.1 → 0.6.2` 设置页升级） | `#49474450436` | `16848358967` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#49480739663` | `16851637644` | 通过 |
| `win32-x64` | `pause-restart-recovery`（开放问题暂停、重启恢复、原对话续接与单次审批） | `#49480756323` | `16851582369` | 通过 |
| `win32-x64` | `marketplace-mirror`（冷缓存镜像安装、工作区/个人双范围、Docling 与 Playwright MCP） | `#49474461532` | `16850750149` | 通过 |
| `win32-x64` | `conversation-task`、`daily-schedule`（对话任务与定时任务闭环） | `#49474471916` | `16848791503` | 通过 |
| `win32-x64` | `composer-capabilities`、`pdf-attachments`、`responsive-layout`（输入框附件/PDF、字体缩放与窄屏响应式抽屉） | `#49474483805` | `16847904942` | 通过 |

## 4. 变更与兼容性说明

- 全面适配 `DeepSeek-V4.1-Flash-1214`（`deepseek-flash-1214` 与 `deepseek-flash` 对齐 1M 上下文、推理思考态与前缀缓存省费核算），新增结构化多模态 `ToolResultImageStore` 与 Epochal KV-Cache 截图保留策略（上限 6 张、保留最近 2 张）。
- 集成对标 DeepSeek 官方方案的原生 CUA Driver 电脑自主操控能力：采用 MIT 许可的 `trycua/cua-driver v0.76.1` 按需托管下载（0 MB 主安装包增重、严格排除 AGPL `cua-perception`），内置持久脚本沙箱（`cua_run_code` / `cua_reset`）、增量无障碍树差分、带原生应用图标的按应用持久化授权、防自点与密码管理器硬安全护栏、纯 Electron 透明穿透高亮叠加层及对话框上方实时预览与急停条，并内置 `cua-desktop-operator` 专家 Skill。
- 本轮前置回归、实网镜像 CUA 驱动冒烟与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
