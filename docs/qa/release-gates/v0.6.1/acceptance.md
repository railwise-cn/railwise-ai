# RailWise AI 0.6.1 验收台账

本台账记录 `v0.6.1` 精确包（源码提交 `f5c5809cf269c4b4fecb5df9f1037826498c2556`，树摘要 `27815b9ba7e689424b5e0c085a65be722caefd91`）的构建、签名公证、更新器实装冒烟、三端 11 项必跑核心旅程以及视觉与产品交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.6.1` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#48470403138` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#48470414393` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `16368582251` | `sha256:61c80cf090e6f2cd6d1eceeec8328d817b741aa4bf5e428f3a601ef6bb40ef62`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `16366438418` | `sha256:de3f6d736a6b52963df24ba8d93e3b965a1a90153177a5f71e6d052f71cadc37`（含 `RailWise-AI-0.6.1-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.6.1-mac-arm64.dmg`（405,699,423 bytes，SHA-256 `03c311c048d28cf4732991a24ce8162422081ba9abce3b640e257e1f219a1270`）
  - 实装 `app.asar` SHA-256：`48a829bcf3cb9bb3f04d6267dc76b360d66cbbb75641f0c957959b90f4d36728`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.6.1-mac-x64.dmg`（412,547,380 bytes，SHA-256 `e457f59a1fbf6abe4bed675f69972b48d4f04171a398701153a2a3454d0b6587`）
  - 实装 `app.asar` SHA-256：`276afc1c141067c1d513b7701060800266e906da03f627a5e6cd1be4b9924cc6`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.6.1-win-x64.exe`（329,310,945 bytes，SHA-256 `e2f4d2f882da9912cddfaaa2d0cc4f17b6dd4217ad2c4678dce2c7c9a7c83b5a`）
  - 实装 `app.asar` SHA-256：`338d749e5b399a1f53f056d8f36c77cc0d37e8260b0688bae1d7b3ef89837b04`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（11/11 通过）

所有回执均绑定同一冻结包 `#48470414393`（`sourceHead=f5c5809cf269c4b4fecb5df9f1037826498c2556`）。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.6.0 → 0.6.1` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#48470414393` | `16368649118` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet` | `#48479321197` | `16370406068` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#48479321197` | `16370041405` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#48473097216` | `16366257658` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.6.0 → 0.6.1` 侧边栏升级） | `#48473101834` | `16368045071` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.6.0 → 0.6.1` 设置页升级） | `#48473101834` | `16367835438` | 通过 |
| `win32-x64` | `marketplace-mirror`（冷缓存镜像安装、工作区/个人双范围、Docling 与 Playwright MCP） | `#48473106740` | `16368920862` | 通过 |
| `win32-x64` | `conversation-task`、`daily-schedule`（对话任务与定时任务闭环） | `#48473111561` | `16367555197` | 通过 |
| `win32-x64` | `responsive-layout`（输入框能力、字体缩放与窄屏响应式抽屉） | `#48473117112` | `16365349956` | 通过 |

## 4. 变更与兼容性说明

- 新增外业前 `00 方案与设计` 工作台（参数化布点、无观测值控制网精度预演与贯通预计、NE 坐标系平竖曲线放样与手簿导出）、内置离线国标/行标目录与 10 项确定性现场测量计算工具、测绘手簿/红线质量修复与写作 PDF/DOCX RAG 检索。
- 统一出版级工程 DOCX/PDF 导出模板、批注指纹重定位与《专家评审意见回复表》闭环；设计台新增 22 个测绘矢量符号、比例尺网格与增强 DXF 互通。
- 新增 `00F 现场指导` 工作台、零 CDN 隧道离线 PWA 包（FIPS SHA-256 防篡改）、钉钉 Stream 双向流与飞书/微信现场多媒体闭环、穿越工况高频快报流水线、三维激光扫描收敛专项与 13 类运营期归档自检；全站以 `AccessibleSelect` 替代原生 `<select>` 并补齐 CUA 无障碍契约。
- 本轮前置回归、CUA 自动化仿真与门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
