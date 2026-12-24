# RailWise AI 0.7.1 验收台账

本台账记录 `v0.7.1` 精确包（源码提交 `f103ea3f85c1fb54110520b8eb0dd7885bedf673`，树摘要 `417bbd3c72b760c953c2a7e39b039b8a4de2c366`）的构建、签名公证、更新器实装冒烟、三端必跑核心旅程（覆盖 12 项必跑 + 2 项扩展，共 14/14 通过）、本地打包应用 4 大场景 60/60 项 CUA Driver 实测以及视觉交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.7.1` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#51458374156` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Electron production smoke`、`Windows path, spawn, persistence` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#51458384896` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：三端 `MarkItDown` Sidecar、`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `17719561853` | `sha256:85ec53ec94775c9d78dd258a114a7c9e789c7e6f10a4a13d00bbaf70d56d572c`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `17716926659` | `sha256:fcce213dee7b7d468b5a549c5d2532ff3876aeb3cea1b52e7c2060750a7340ce`（含 `RailWise-AI-0.7.1-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.7.1-mac-arm64.dmg`（436,866,717 bytes，SHA-256 `547b0e2ef3d190b0ea016a2d2e714acb381627b8b525fd4f2d7ed9e271e25bae`）
  - 实装 `app.asar` SHA-256：`43955e280e72f213d47eddb010fdc7bc7b49a3db2a2fc28d60716e562e31495f`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.7.1-mac-x64.dmg`（445,023,642 bytes，SHA-256 `484fc9338524d0433ad76c9b2319ab53fd9ec9ef41c3465a268e861583f7faaa`）
  - 实装 `app.asar` SHA-256：`00ff141fed21459e1daf43c1cf741f59340b4778d923a1a2042ce4321fa22da1`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.7.1-win-x64.exe`（348,044,973 bytes，SHA-256 `d4464ef81e1cd998047d97ec7a96f93fbe4ae47cdf934b1a981880f414df22fc`）
  - 实装 `app.asar` SHA-256：`19865ef5e0bacf9c768bcda888201403d7afeb6aa58e83d73dd6f9325c49e51c`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端核心旅程（9 份回执 / 14 项旅程全部通过）

所有回执均绑定同一冻结精确包 `#51458384896`（`sourceHead=f103ea3f85c1fb54110520b8eb0dd7885bedf673`）。后续仅在 PR `#186`（`80dc7e1cda77de7bd5204e258b0a2d294071ff24`）与 PR `#187`（`53e97cc5bcc2e34357036846738b902588efc02b`）中更新了 `PACKAGE_EXTERNAL_EVIDENCE_FILES` 允许列表内的纯外部验证脚本（适配插件/技能新版折叠高级选项与 macOS 实时 PPT 产物检查器打开重试），未改动任何应用或打包字节。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.7.0 → 0.7.1` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#51458384896` | `17720595171` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 系统移交） | `#51488998503` | `17728228032` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#51488998503` | `17729082166` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#51468491351` | `17720590491` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.7.0 → 0.7.1` 侧边栏升级） | `#51468497108` | `17720322174` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.7.0 → 0.7.1` 设置页升级） | `#51468497108` | `17719467787` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#51468504369` | `17719968469` | 通过 |
| `win32-x64` | `pause-restart-recovery`（任务暂停、重启与断点恢复） | `#51468510597` | `17720606295` | 通过 |
| `win32-x64` | `marketplace-mirror`（三端 21 包离线市场冷安装、Playwright 与 Docling 启动） | `#51473150857` | `17724525527` | 通过 |
| `win32-x64` | `composer-capabilities`、`pdf-attachments`、`responsive-layout` | `#51468522933` | `17719587296` | 通过 |

## 4. 本地打包应用 CUA Driver 实测（4 大场景 / 60 项检查全部通过）

在冻结发布前已对本地打包 `RailWise AI 0.7.1.app` 执行完整 CUA Driver 自动化模拟人工点击验收（`01-scheme-design` 8/8、`02-scheme-drafting` 7/7、`03-field-guidance` 21/21、`04-v071-regression-qa` 24/24，总计 60/60 通过，全部交互视图未命名 AX 为 0），覆盖：
- 写作助手单轮流式输出无重叠/无逐字抖动、多轮追问不重复推理、关闭文档跨路由持久保持、默认纯净预览与「查看源码」按需切换；
- PPT 确认工作流单轮执行不重复输出；
- 顶部导航模式切换为「对话 | 内业」、非 Git 目录自动隐藏杂项徽标、对话零状态冷启动引导与折叠用量统计；
- 技能 / 插件 / 连接器严格三栏去重（`Browser Skill` 归属连接器、技能行无已装打勾与安装按钮矛盾、移除「团队」范围改由高级选项按需展开、极简几何能力图标、精选推荐货架与独立「社区与上游能力」分区）；
- 工程监测 5 大高级内业工作台、穿越快报 SVG 与报警全生命周期清空闭环、设计工作台起手模板与深浅双主题校验。

## 5. 变更与兼容性说明

- **核心稳定性修复（PR `#184`）**：修复 Windows/macOS 写作助手流式输出字符重叠与动画重绘、修复写作助手与 PPT 任务连续多次重复推理及结果重复输出、解决技能/插件/连接器跨栏重复条目与状态徽章矛盾、移除令人困惑的「团队」安装范围并加固 Windows 离线安装重试链路。
- **用户体验全面升级（PR `#184`）**：顶部入口重构为「对话 | 内业」、写作工具栏精简并补齐文档关闭按钮、应用内版本亮点弹窗、能力市场极简几何图标系统与精选/上游分层导览、工程监测演示状态清晰提示及报警台清空与格式化报告预览、设计起手模板与设置页高级项折叠。
- **发布流水线维护（PR `#185`、`#186`、`#187`）**：清理已淘汰的 `0.6.1/0.6.2/0.6.3` Windows 升级工作流输入以满足 GitHub 25 输入上限，并同步优化纯外部 QA 验证脚本的稳健性。
- **兼容性**：保留全部已有用户插件、技能、MCP 配置、凭证引用与工程/会话数据；升级前无需手工迁移。
- 本轮前置回归、CUA Driver 实测与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
