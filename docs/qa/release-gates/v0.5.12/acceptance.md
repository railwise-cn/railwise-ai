# RailWise AI 0.5.12 验收台账

本台账记录 `v0.5.12` 精确包（源码提交 `209d56dad1abacce23e1f3fa98faa5916504281f`，树摘要 `2c396fb3a4ef4a3ac5e05ce53fd400db877fdf75`）的构建、签名公证、更新器实装冒烟、三端核心旅程以及本机精确包安装与视觉抽检结果。本台账仅记录客观证据，不代替正式发布确认（公开推广需显式 `PUBLISH-STABLE-v0.5.12` 确认）。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#46501920389` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#46501942441` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `15422842490` | `sha256:ba2a58a98ea0817ca9bc945cc000341957d3978a06d24a280a52f2b533cd217a`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `15420785697` | `sha256:7a21b3ab2816cb626440708267dbd2ae47ccfa549f0905aa4f55150dccd77bcf`（含 `RailWise-AI-0.5.12-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.5.12-mac-arm64.dmg`（403,657,052 bytes，SHA-256 `139454f3629865902d5b709449aeb08e2dcd91ba43137bf176c208aa200dfc98`）
  - 实装 `app.asar` SHA-256：`85a72a82aa79b6eeec296210f7a7f6b6f49865b7f2ac385e93a7e27a511855c2`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 在托管与本机实装均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.5.12-mac-x64.dmg`（410,644,426 bytes，SHA-256 `21b700bc30e4f5c988c92df5ae7cfca682e91897c28fbab0153aaa50cb0c9b89`）
  - 实装 `app.asar` SHA-256：`69fc1424cb74bfc59d52f16e92bec0fe14b837919c18c2f7ab7900ec6b30e306`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.5.12-win-x64.exe`（327,665,850 bytes，SHA-256 `ee1889a6836cbf6c6c98fd09599089b6b7c3d8f19e0d7d47a5c6fa6b6bbc9d7e`）
  - 实装 `app.asar` SHA-256：`7e8986bb1a1ad263591c8be5595f2319e1ea7d961d0ff02e328f2116e51c8f95`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（12/12 通过）

所有以下回执均绑定同一冻结包 `#46501942441`（`sourceHead=209d56dad1abacce23e1f3fa98faa5916504281f`），包外验收驱动补丁（PR #155–#159）均位于白名单文件内，未改动任何应用或构建源码。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.5.11 → 0.5.12` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#46501942441` | `15423379146` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 + 内置 PPTX 预览「系统打开」移交 LibreOffice） | `#46525116287` | `15430561742` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#46525116287` | `15430376118` | 通过 |
| `win32-x64` | `startup-branding` | `#46512523979` | `15423433571` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.5.11 → 0.5.12` 左下角升级） | `#46515668623` | `15426006674` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.5.11 → 0.5.12` 设置页升级） | `#46515668623` | `15424941682` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#46520296149` | `15427876647` | 通过 |
| `win32-x64` | `pause-restart-recovery`（开放问题暂停、重启恢复、原对话续接与单次审批） | `#46518319568` | `15426980474` | 通过 |
| `win32-x64` | `offline-spreadsheet`（离线公式、撤销、冲突另存、中文 CSV 与只读 XLSX） | `#46512545592` | `15422964056` | 通过 |
| `win32-x64` | `marketplace-mirror`（冷缓存镜像安装、工作区/个人双范围、Docling 与 Playwright MCP） | `#46520827727` | `15428988536` | 通过 |

## 4. 本机实装与视觉复核（macOS arm64）

- 将 `#46501942441` 产出的 `RailWise-AI-0.5.12-mac-arm64.dmg` 实装至 `/Applications/RailWise AI.app`，核对 `CFBundleShortVersionString = 0.5.12`、`CFBundleIdentifier = com.wangjiawei508.workgpt`、`app-update.yml` 稳定通道配置与实装 `app.asar` SHA-256（与托管回执一致）。
- 以隔离用户配置启动实装应用，确认首页 `0.5.12` 更新亮点可见、内业工作台三层级 12 类场景完整清晰、聚焦输入框无默认蓝色外框。
- 本轮前置审计修复（PR #153）及门禁核验属 AI 辅助工程评审，不代表持证注册测绘师、监管机构、第三方厂商或人工专业签字。
