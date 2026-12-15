# RailWise AI 0.6.2

## 全面适配 DeepSeek-V4.1-Flash-1214 与多模态工具回传管线

- **模型支持与计费/上下文对齐**：完整接入 `DeepSeek-V4.1-Flash-1214`（`deepseek-flash-1214` 与 `deepseek-flash` 同等支持 1M 上下文窗口、推理思考态与前缀缓存省费核算），同步更新模型选择器、默认供应商配置与附件感知策略。
- **结构化多模态 Tool-Result 落盘管线**：为运行时工具回传新增独立 `ToolResultImageRef` 落盘存储（含 SHA-256 与字节上限保护），同时兼容 Chat Completions（自动检测 400/422 回退桥接用户消息）、Responses API 与 Anthropic Messages 多模态工具回传，并在纯文本模型下提供明确降级提示。
- **Epochal KV-Cache 截图保留策略**：在历史上下文整理中引入按批次裁剪机制（上限 6 张、裁剪后保留最近 2 张），在不牺牲视觉连续性的前提下保护 DeepSeek 前缀缓存命中率，显著降低长链路桌面操控 Token 成本。

## 原生 CUA Driver 电脑自主操控能力（对标 DeepSeek 官方方案）

- **零体积膨胀的 MIT 托管驱动**：采用 `trycua/cua-driver v0.76.1` 独立二进制（严格 MIT 许可，不含 AGPL `cua-perception`），通过 SHA-256 锁定清单按需从 RailWise R2 镜像/GitHub 回退下载校验，主安装包零增重；支持自动发现本机 `CuaDriver.app` 与系统 PATH。
- **持久脚本模式（`cua_run_code` / `cua_reset`）与多步批量执行**：内置独立 `ELECTRON_RUN_AS_NODE=1` 持久化 JS 沙箱 Worker，跨轮次保留 `state` 状态并提供 `inspect()` 调试能力，结合 `cua_run_steps` 显著压缩模型往返轮次；所有桌面动作经由宿主 RPC 与权限门禁严格校验。
- **增量无障碍树差分省 Token**：优先启用 `cua-driver v0.76.1` 原生 `since: "latest"` 差分快照，并在缺失时自动回退至内置增量差分引擎，大幅削减 UI 树上下文开销。
- **按应用持久化授权与多层硬安全护栏**：
  - 内置不可绕过的**防自点护栏**（永久屏蔽 RailWise AI 自身应用及宿主进程）与**密码管理器/系统钥匙串黑名单**；
  - 首次访问目标桌面软件时弹出带**原生操作系统应用图标**的审批卡片，支持勾选「始终允许此应用」按应用维度记住「仅观察 / 允许操控 / 禁止访问」；
  - macOS 下通过 `CUA_DRIVER_EMBEDDED=1` 继承已签名 RailWise AI 的辅助功能与屏幕录制权限链，避免反复弹窗授权；支持后台静默优先投递策略。
- **可视化桌面高亮叠加层与实时操控急停条**：操控目标桌面窗口时提供纯 Electron 透明鼠标穿透钴蓝高亮框与点击波纹；对话输入框上方新增实时画面缩略图与一键「紧急停止」接管条；同步内置 `cua-desktop-operator` 专家 Skill。
