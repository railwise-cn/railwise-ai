# RailWise AI 0.7.0 验收台账

本台账记录 `v0.7.0` 精确包（源码提交 `934c47adeaf0aab20be85d9ad94037f2a2d7e11a`，树摘要 `96eab572b1d7e1f0db8da46b6eafcfad85a21e84`）的构建、签名公证、更新器实装冒烟、三端 12 项必跑核心旅程、本地打包应用 13 项 CUA Driver 端到端实测以及视觉交互验收结果。本台账仅记录客观证据，正式发布需显式 `PUBLISH-STABLE-v0.7.0` 确认。

## 1. 精确构建与必跑 CI

| 项目 | 运行号 / 制品 ID | 结果与摘要 |
| --- | --- | --- |
| Quality CI (`.github/workflows/quality.yml`) | `#50973522341` (attempt 1) | 3/3 通过：`OpenSpec, brand, lint, type, test, build`、`Windows path, spawn, persistence`、`Electron production smoke` |
| 官方签名/公证精确构建 (`.github/workflows/release.yml`) | `#50973949199` (attempt 1) | 全部通过（`candidate_only=true`、`prepare_public_artifacts=true`、`publish_release=false`）：三端 `MarkItDown` Sidecar（含 PPT Master v8.0.0 导进导出回环）、`Build macOS`、`Build Windows`、`Private exact-package Windows install smoke`、`Verify three-client candidate`、`Private exact-package updater smoke`、`Verify final candidate on macOS` |
| `release-mac` 制品 | ID `17514294464` | `sha256:2c4eaa0c3e830e6c6a63af6f4f7c0e535d9ff0ccd7743b641187de9d2592ba70`（含 `arm64`/`x64` 签名公证 `.dmg`/`.zip` 与 `latest-mac.yml`） |
| `release-win` 制品 | ID `17513316093` | `sha256:48bf885ba83511769f8591f84679ce327e14da347fcf98f6c8791584520916f6`（含 `RailWise-AI-0.7.0-win-x64.exe`、`.blockmap` 与 `latest.yml`） |

## 2. 精确包身份与签名公证

- **Apple Silicon (`darwin-arm64`)**：
  - 安装包：`RailWise-AI-0.7.0-mac-arm64.dmg`（436,768,853 bytes，SHA-256 `7cfe336f4a81140d6a449eedf67a2348f1174e31398e5d194571829c6a350fe4`）
  - 实装 `app.asar` SHA-256：`38ba0b663b5a6dff85adf79905b1b6c5e2d19fbc2b12b6f54a2489f7a47d13f1`
  - 签名与公证：Developer ID、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess` (`Notarized Developer ID`) 均通过。
- **Intel (`darwin-x64`)**：
  - 安装包：`RailWise-AI-0.7.0-mac-x64.dmg`（444,969,708 bytes，SHA-256 `fbf2f2641cb2d083a23ebb37551c54b8b53d9ca376610b1262c1739c8fc42ccb`）
  - 实装 `app.asar` SHA-256：`23ca32ce61fa56d7b292480e5d4556876d089f0692be05c5acabdfd939361b96`
  - 签名与公证：Developer ID、stapler、Gatekeeper 均通过。
- **Windows (`win32-x64`)**：
  - 安装包：`RailWise-AI-0.7.0-win-x64.exe`（348,052,557 bytes，SHA-256 `f27c7345833c489d7430fd600cb56406b2a8ed7511c466ceb20f64f5602e78a7`）
  - 实装 `app.asar` SHA-256：`51be51f6e3fee5e39265a5e5812f45e09014110e9091d11e2b4115dc2a91e0a2`
  - Authenticode 实测状态：`NotSigned`（已如实记录于 `installed-package.json`）。

## 3. 精确包更新器与三端必跑核心旅程（12/12 通过）

所有回执均绑定同一冻结包 `#50973949199`（`sourceHead=934c47adeaf0aab20be85d9ad94037f2a2d7e11a`）。后续仅在 PR `#181`（`6313a758128f9f9c9d132563a152304ef8736b4a`）中更新了 `PACKAGE_EXTERNAL_EVIDENCE_FILES` 内的纯外部测试脚本（补齐 `0.6.4 → 0.7.0` 基准白名单与新版审批按钮文案），未改动任何应用或打包字节。

| 平台 | 核心旅程 / 冒烟项 | 运行号 | 制品 ID | 结果 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `0.6.4 → 0.7.0` 精确包更新器闭环（含工程/任务数据与配置引用读回） | `#50973949199` | `17516101401` | 通过 |
| `darwin-arm64` | `startup-branding`、`offline-spreadsheet`、`website-pptx`（真实模型 `live-model-ui` + LibreOffice 系统移交） | `#51049508530` | `17542703128` | 通过 |
| `darwin-x64` | `startup-branding`、`offline-spreadsheet` | `#51049508530` | `17544280473` | 通过 |
| `win32-x64` | `startup-branding`（100%/125%/150% DPI 与 960×640 最小工作台校验） | `#50984597018` | `17516291574` | 通过 |
| `win32-x64` | `windows-updater-sidebar`（官方 `0.6.4 → 0.7.0` 侧边栏升级） | `#51049461505` | `17542707764` | 通过 |
| `win32-x64` | `windows-updater-settings`（官方 `0.6.4 → 0.7.0` 设置页升级） | `#51049461505` | `17543786005` | 通过 |
| `win32-x64` | `website-pptx`（真实模型 `live-model-ui`） | `#51049477312` | `17544006408` | 通过 |
| `win32-x64` | `marketplace-mirror`（离线插件市场冷安装、Playwright 导航与 Docling 启动） | `#50984637457` | `17516489805` | 通过 |
| `win32-x64` | `approval-resume`、`video-shotcraft`（审批恢复、受管视频技能渲染与解码） | `#51049492163` | `17542329116` | 通过 |

## 4. 本地打包应用 CUA Driver 实测（E01–E13 13/13 通过）

在正式构建前已对本地打包 `RailWise AI 0.7.0.app` 运行 13 项真实 CUA Driver 端到端实测（覆盖冷启动与 0.7.0 更新横幅、PPT Master v8.0.0 Sidecar 全链路、写作工作台 Paged.js 与导出对话框、设计画布 DXF 底图与对齐分发、原生 PPTX v4、测绘坐标转换与外业计算、稀疏 CPIII 平差/3D GNSS/Baarda DIA、监测信号分析/预测/TQI/报警闭环与穿越快报、960×640 窄屏及深浅主题截图人工/视觉核查），期间定位并修复了 IPC 路由白名单缺失 30 个工程新接口、`DesignCanvas` 条件 Hook 顺序、弹窗 `role="dialog"` 无障碍属性以及响应式 SVG/下拉框溢出缺陷，重打验证后 `13/13` 全部通过。

## 5. 变更与兼容性说明

- **全栈上游同步与离线镜像锁定（PR `#180`）**：内置 `PPT Master` 升级至 `v8.0.0`（含 PyInstaller 冻结 Sidecar 全量隐式依赖修复），全部内置技能、插件市场 21 个三端离线镜像包（63/63 锁验通过并完成 R2/官网分发）、受管工具链（`MarkItDown v0.1.10`、`cua-driver 0.83.0`、`uv 0.14.0`、`dws 1.0.73`、`lark-cli 1.0.101`、`officecli 1.0.165`、`mineru 4.4.6`）与核心前端依赖同步升级至最新稳定版。
- **写作、设计与原生 PPTX 下一代工作台（PR `#180`）**：写作支持行内 Diff、评论高亮、引文胶囊、表格编辑网格、大纲导览与 Paged.js 印刷排版导出；设计画布升级空间索引、V2 连接线与 22 项轨道交通测绘符号、DXF 底图叠加及视觉审查；原生 PPTX v4 升级并新增 `SurveyPointManifest` 跨工作区联动。
- **工程测量与工程监测旗舰级算法与工作台（PR `#180`）**：新增稀疏矩阵 CPIII/控制网平差（千未知数百毫秒级求解）、Baarda DIA 粗差探测与方差分量估计、3D GNSS 基线网平差、高斯/UTM/七参数/高程拟合坐标工作台、三维线元/放样/万能导入/DXF&COSA 导出、监测信号滤波/预测/基准网稳定性/纵断面 TQI/报警全生命周期/高铁沉降与隧道 SAA/三维激光扫描收敛/穿越快报五大新内业工作台。
- **官网自动发布链路修复（PR `#180`）**：修复产品页 Nginx 配置中含 `#` 片段分词问题与正式版横幅展示。
- 本轮前置回归、CUA Driver 实测与跨平台门禁核验属 AI 辅助工程评审，不代表持证工程师、监管机构、第三方厂商或人工专业签字。
