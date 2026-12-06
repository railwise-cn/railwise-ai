# RailWise AI 0.6.0 验收台账

本台账记录 `v0.6.0` 精确包（源码提交 `20135f4e2d04ad33db24d382fc650d56257dbc94`，树摘要 `a2ae535bcc0968814ba29963af13f64fc5b73e8d`）的构建、签名公证、更新器实装冒烟、三端 17 项必跑核心旅程以及视觉与产品交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.6.0` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#47600425931` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#47600446359` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `15968434785` | `sha256:813915c5c65b38d17285f2721a4dd34578fcc3aebeeed05a5ab4d0f5769166c8`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `15967496828` | `sha256:2754e616fb42639e4250068f3ef0980196b0fefda1775640a9ffb9160a479c02`（含 `RailWise-AI-0.6.0-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.6.0-mac-arm64.dmg`（404,025,589 bytes，SHA-256 `8ceb0ff766553d51548433e3ee867de55741424154203e2c8af97bb53dc69457`）
  - 实装 `app.asar` SHA-256：`73cd1860b93c5f336fbd64166d5997d6208133989777ed2ae3b63a4012d061c3`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.6.0-mac-x64.dmg`（410,890,971 bytes，SHA-256 `22b093f3a474d61db6a2f1e7564b1ecbbf824162c2fccc66a6a198d38046adce`）
  - 实装 `app.asar` SHA-256：`5aee7aff0bb69f559d23a1e3e5f8c576bc59da5cf2aa09abe9f79402679831a2`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.6.0-win-x64.exe`（328,036,344 bytes，SHA-256 `a4e5cfba338b25c2920e2337aa56797764ba4abd7d2450cc8733300340ba6cb5`）
  - 实装 `app.asar` SHA-256：`3a288e8fc564c9f47b2dc989c3727475c816f2cad970293b4b149031d384f3c3`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（17/17 通过）

所有回执均绑定同一冻结包 `#47600446359`（`sourceHead=20135f4e2d04ad33db24d382fc650d56257dbc94`）。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.5.12 → 0.6.0` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#47600446359` | `15969391453` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 + LibreOffice 系统移交） | `#47608965351` | `15970398555` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#47608965351` | `15970935647` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#47605987859` | `15968753260` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.5.12 → 0.6.0` 侧边栏升级） | `#47605994386` | `15968942465` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.5.12 → 0.6.0` 设置页升级） | `#47605994386` | `15968708557` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#47608138312` | `15969862698` | 通过 |
| `win32-x64` | `pause-restart-recovery`（开放问题暂停、重启恢复、原对话续接与单次审批） | `#47606011685` | `15969422640` | 通过 |
| `win32-x64` | `offline-spreadsheet`（离线公式、撤销、冲突另存、中文 CSV 与只读 XLSX） | `#47606020181` | `15969067992` | 通过 |
| `win32-x64` | `marketplace-mirror`（冷缓存镜像安装、工作区/个人双范围、Docling 与 Playwright MCP） | `#47606028166` | `15970071311` | 通过 |
| `win32-x64` | `conversation-task`、`daily-schedule`（对话任务与定时任务闭环） | `#47606034556` | `15968659186` | 通过 |
| `win32-x64` | `composer-capabilities`、`pdf-attachments`、`responsive-layout`（附件、PDF、技能插件与响应式布局） | `#47606041602` | `15969167889` | 通过 |

## 4. 变更与兼容性说明

- 写作与设计/PPTX 工作区重设计并加固持久化、全局设计系统精修与响应式收敛、默认 DeepSeek + 智能上下文节流（Token 节省与缓存命中统计）、默认供应商目录移除未配置的 Agnes AI（保留已有配置用户迁移兼容）、安全基线与启动密钥初始化不破坏首次启动 `revision=0` 检测。
- 本轮前置回归与门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
