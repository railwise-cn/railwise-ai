# RailWise AI 0.7.3 验收台账

本台账记录 `v0.7.3` 精确包（源码提交 `ef713b033258e3c33468bfb94e7cc0d72f89644a`，树摘要 `20bb17f91b4e919e667bb6bae5a1ec20dd6b4ec1`）的构建、签名公证、`0.7.2 → 0.7.3` 更新器实装冒烟、三端必跑核心旅程（8 份回执 / 11 项核心旅程全部通过）以及 Mac + Windows 11 双端实机复验结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.7.3` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#52055598799` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Electron production smoke`、`Windows path, spawn, persistence` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#52055612343` (attempt 1) | 10/10 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：三端 `MarkItDown` Sidecar、`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Private exact-package updater smoke`（`0.7.2 → 0.7.3`）、`Verify three-client candidate`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `17955739863` | `sha256:0c8abd93b4877b6cd63dae972c061a98141b9ced80a9ed9f33f8b01e6c4ddb6d`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `17955066441` | `sha256:29bec783af3021d68fca909b6df9cae503c6038505573cb51aae560aaab709d4`（含 `RailWise-AI-0.7.3-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.7.3-mac-arm64.dmg`（436,958,409 bytes，SHA-256 `af06c45754559a23b3b757f19a02751c2eacdbd27e6b1016149a6d0c89082cd3`）
  - 实装 `app.asar` SHA-256：`c0c36fcd65c8796b515b3181bf6281d25f3984f100f61f7a8a7313e67c2956cf`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.7.3-mac-x64.dmg`（445,194,036 bytes，SHA-256 `05be0d94dea10065b48c9e2f3fb052babf932f0f41a8f52320dbf6e062cd3561`）
  - 实装 `app.asar` SHA-256：`4ff6ca466433467d84e07069c134dcefcd8d8af08fab7a03487d53b5ca11decd`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.7.3-win-x64.exe`（348,148,821 bytes，SHA-256 `45b55434fb1f37dd21d94c8a90b411a15b9dcfc31ae7f720589c0226b01b1545`）
  - 实装 `app.asar` SHA-256：`7ab6b0ee0585668ea9b10d3b41ca1709a0822c4c5c0967a55e9817d866a4aeb2`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端核心旅程（8 份回执 / 11 项旅程全部通过）

所有回执均严格绑定同一精确包 `#52055612343`（`sourceHead=ef713b033258e3c33468bfb94e7cc0d72f89644a`）：

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.7.2 → 0.7.3` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#52055612343` | `17956278432` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 移交） | `#52062520435` | `17956902958` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#52062520435` | `17956638191` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#52057659425` | `17955097731` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.7.2 → 0.7.3` 侧边栏升级） | `#52057666445` | `17955257888` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.7.2 → 0.7.3` 设置页升级） | `#52057666445` | `17954523840` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#52057673417` | `17955705382` | 通过 |
| `win32-x64` | `pause-restart-recovery`（任务暂停、重启、断点恢复与审批门禁校验） | `#52057679853` | `17955655833` | 通过 |
| `win32-x64` | `marketplace-mirror`（离线市场冷安装、Playwright 与 Docling 启动） | `#52057687638` | `17955613613` | 通过 |

## 4. 本版本核心变更与兼容性说明（PR `#192`–`#201`）

- **工程知识库 · 睿典 书架式重构与阅读排版升级**（`#192`、`#193`、`#194`、`#195`、`#196`）：修复双端滚轮卡死与零跳动重构，上线书本卡片书架、官方百科分页滚动、右侧可拖拽独立问答侧栏、KaTeX 数学公式与横向滚动表格渲染、全部 171 条规范限值中文化及写作一键摘录自动建稿。
- **写作与输入框高频打字性能根治**（`#197`）：消除每次击键的全树重渲染/重排，并在 Windows 虚拟机/高频率键入场景下阻断失控重复输入。
- **多厂商配图能力升级与交付体验修复**（`#198`、`#199`、`#200`）：新增 MiniMax 一键免配置预设、豆包 Seedream / 阿里云百炼 Qwen-Image / Gemini Nano Banana 生图预设与视觉自检、图生图自动透传上传参考图 `reference_attachment_ids`、全屏 `<dialog>` 大图灯箱与内嵌数据兜底另存为。
- **电脑操控（CUA）稳定化与免审批持久化**（`#200`、`#201`）：修复 CUA 状态闪烁与无关话题误触发，SQLite 持久化会话免审批规则并在侧栏线程与子智能体间一致继承，同时严格限定仅在显式开启「免审批」或选择「完全自动」预设时自动放行，保持默认工作区模式下敏感操作的审批门禁。
- **兼容性**：严格保留既有插件、技能、MCP 配置、凭证引用与工程/会话数据；升级无需手工迁移。
- 本轮前置回归、托管核心旅程及跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
