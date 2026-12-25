# RailWise AI 0.7.2 验收台账

本台账记录 `v0.7.2` 精确包（源码提交 `6fcaba14e20d3f9f8e079b977ccbd5f42d4cdbe9`，树摘要 `b6c993bb63ed9a1f2fa6ef0e4f0afed5d04549a3`）的构建、签名公证、更新器实装冒烟、三端必跑核心旅程（9 份回执 / 14 项核心旅程一次全部通过）、本地打包应用三套件 185/185 项真硬件 `cua-driver 0.83.0` 与全量 CUA 实测以及视觉交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.7.2` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#51688671478` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Electron production smoke`、`Windows path, spawn, persistence` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#51688697204` (attempt 1) | 10/10 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：三端 `MarkItDown` Sidecar、`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `17813430513` | `sha256:9fa030966301707429b5f54e0de8705e64a3efd2586ca47e7ab3d018ca1ed5af`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `17810167986` | `sha256:9a46584e1b5c21dcf0562e2c6b8fa8d9760df3265872168a89ea3f66b193c51b`（含 `RailWise-AI-0.7.2-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.7.2-mac-arm64.dmg`（436,860,616 bytes，SHA-256 `63338c7ebfb2810555ad5eb24d1f5bac90fe69498cf9561df4948153f3602af3`）
  - 实装 `app.asar` SHA-256：`388a963199432fd464dc4027aba05718f5815ff66123b14d239889330459ed64`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.7.2-mac-x64.dmg`（445,076,293 bytes，SHA-256 `c8f49fd5ae6832b976a4fed3d29959c6838055e010a4025ef0a9c1f97b739b26`）
  - 实装 `app.asar` SHA-256：`594312f29903ca8f7d206b820bfdabf4f3eaf98fca9092432056d6601fc61a81`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.7.2-win-x64.exe`（348,094,598 bytes，SHA-256 `d68d35269d81740c53802e30566fb997b046290fe9c59804a65f3b3af5b93aa8`）
  - 实装 `app.asar` SHA-256：`972abd8ca5dcdb4dc89f7fffc0440a69db83dfa45740de33afb521e251848101`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端核心旅程（9 份回执 / 14 项旅程一次全部通过）

所有回执均严格绑定同一精确包 `#51688697204`（`sourceHead=6fcaba14e20d3f9f8e079b977ccbd5f42d4cdbe9`）：

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.7.1 → 0.7.2` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#51688697204` | `17812419859` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 移交） | `#51697325179` | `17814475012` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#51697325179` | `17813771098` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#51691674769` | `17811268650` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.7.1 → 0.7.2` 侧边栏升级） | `#51691684283` | `17812120262` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.7.1 → 0.7.2` 设置页升级） | `#51691684283` | `17812030907` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#51691693464` | `17811491498` | 通过 |
| `win32-x64` | `pause-restart-recovery`（任务暂停、重启与断点恢复） | `#51691702352` | `17811895178` | 通过 |
| `win32-x64` | `marketplace-mirror`（三端 21 包离线市场冷安装、Playwright 与 Docling 启动） | `#51691712437` | `17812886770` | 通过 |
| `win32-x64` | `composer-capabilities`、`pdf-attachments`、`responsive-layout` | `#51691722854` | `17811486199` | 通过 |

## 4. 本地打包应用真硬件 `cua-driver 0.83.0` 与 11 场景全量实测（185/185 全部通过）

在合并前已对本地打包 `RailWise AI 0.7.2.app` 执行连续多轮实机验证并完成高分辨率逐张审图（原生 `cua-driver 0.83.0` 7 大工作区真键鼠 26/26 + 深色/英文全模块深度巡检 12/12 + 11 场景全量 CUA 147/147，总计 185/185 全部通过，0 JS 异常、0 未命名 AX），完整覆盖：
- 「工程知识库 · 睿典」独立工作台（24 部离线权威规范 / 80 条定量限值 / 12 组废止对照 + 703+ 篇公开 Wiki 联邦检索、摘要 Markdown/Unicode 框线净化与关键词高亮、应用内 Markdown 原文阅读与返回栈、逐条文复制与插入）；
- 只读 `railwise-knowledge-mcp` 连接器全生命周期与 `kb_search`/`kb_read_public_doc`/`kb_verify_citations` 真工具调用；
- 写作全文规范体检（防哈希碰撞、中文工程量程 `~` 零误删线）、行内红波浪已废止规范胶囊与就地 Quick-Fix 气泡（原子替换成对书名与规范号）及对话一键修正；
- 内业「高级」紧凑四分组命令面板（`448px` 紧贴高度、无底部空白）、真专注模式隐藏顶部更新横幅、离线用户手册同步至 `v0.7.2`（`2026-12-25`）及双语/设计/流程老缺陷修复。

## 5. 变更与兼容性说明

- **核心新增与打磨（PR `#189`、`#190`）**：上线「工程知识库 · 睿典」、只读知识库 MCP、四态规范引用核验、写作行内红波浪 Quick-Fix 气泡与全文体检、内业紧凑四分组命令面板、真专注模式与新版离线手册。
- **兼容性**：严格保留全部既有用户插件、技能、MCP 配置、凭证引用与工程/会话数据；升级前无需手工迁移。
- 本轮前置回归、`cua-driver` 实测与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
