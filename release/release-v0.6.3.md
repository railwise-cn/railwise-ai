# RailWise AI 0.6.3

## 电脑操控（CUA Driver）开箱即用、可视化虚拟鼠标与全链路稳定性升级

本版本针对 `v0.6.2` 实机反馈对 macOS / Windows 电脑操控（CUA Driver）进行了架构级重构与全链路增强：

- **开箱即用零下载 + 输入框一键控制面板**：
  - 安装包直接内置 Apple Developer ID 签名后的 MIT 开源 `cua-driver v0.76.1`（arm64 / x64 / win-x64 按架构打包），彻底告别首次手动下载安装驱动。
  - 权限就绪后自动启用，无需反复弹出多步向导；对话输入框上方新增紧凑型「电脑操控」弹出面板，支持一键开关、「后台静默 / 前台虚拟鼠标」模式切换、双权限实时状态与连通性检测。
  - 首次缺少 macOS「辅助功能 / 屏幕录制」权限时，支持直接将 `RailWise AI.app` 图标拖入系统设置列表，悬浮拖拽助手采用 macOS `panel` + `skipTransformProcessType` 机制，绝不遮挡设置窗口、绝不丢失 Dock 图标或主窗口焦点。
- **Codex 级桌面虚拟光标与实时镜像体验**：
  - 桌面透明点击穿透叠层升级至 `pop-up-menu` 层级并精准判断前景遮挡，在操作 Chrome、计算器、工程软件时蓝色目标窗框与虚拟光标全程清晰可见。
  - 支持跨步记忆上次光标位置（观察画面/按键不再跳回窗口中心或闪烁消失）、实时动作标签（如 `点击`、`拖拽`、`按 ↓`、`观察画面`）与蓝色虚线拖拽轨迹；对话区 Live 镜像小窗同步展示虚拟光标、步骤轨迹、「切到窗口」与可折叠完成卡片。
  - 物理鼠标抢占急停升级为**轨迹感知**（`distanceToPolyline`）：AI 前台拖拽沿路径移动不误停，用户一旦拉偏物理鼠标或按下 `Cmd+Shift+Esc` / 连按两下 `Esc` 立即暂停交还控制权。
- **更强大的桌面原语与浏览器/游戏交互引擎**：
  - 新增 `cua_move_cursor`、`cua_get_screen_size`、`cua_set_window_frame`（支持分屏排版与窗口定位）、`cua_clipboard_read` / `cua_clipboard_write`（授权后支持中文/公式精准粘贴）及 `cua_double_click`、`cua_right_click`、`cua_set_value`、`cua_bring_to_front`、`cua_verify_state`、`cua_zoom` 全套原语。
  - 修复浏览器/网页游戏场景下的四大底层体验问题：
    1. **硬护栏封禁浏览器脚本注入**：在 `cua_type_text` / `cua_set_value` / `cua_clipboard_write` / `cua_run_steps` / `cua_run_code` 中硬拦截 `javascript:` / `vbscript:` / `data:text/html` 注入载荷，确保 AI 始终像真人一样通过真实鼠标点击、拖拽、按键与轻量截屏操作界面。
    2. **智能前台路由与裸令牌补全**：Chromium / Electron 交互输入在智能后台模式下自动直走前台投递，自动补全裸数字 `element_token`，彻底消除 `stale_element_token` 与按键丢事件。
    3. **交互循环防误拦截 + 验收防误报**：`ToolStormBreaker` 将 CUA 动作纳入变更集并区分连续死循环与正常「看—操作—看」循环；`TaskController` 识别已核验的 CUA 浏览器桌面交互证据，不再误报“网页采集尚缺正文来源”。
    4. **缓存友好型截图精简**：默认截图长边收敛至 `1280px`，历史轮次仅保留最新 1 张截图、当前轮次按 4 帧分桶裁剪（上限 8 张），在保持 DeepSeek KV 缓存高命中的同时显著降低长步桌面操控的 Token 消耗。
- **Windows 侧边栏文件预览与多标签关闭稳定性修复**：
  - 修复 Windows 下因盘符大小写（`C:\` 与 `c:\`）、绝对/相对路径混用及工作区路径不一致导致的右侧文件栏标签点击关闭无效、角标数字残留以及折叠重开后已关闭文件反复弹出的问题；新增单产物关闭与「全部关闭」按钮，关闭状态按会话持久化并同步清零角标，同时统一修复写作工作区标签关闭、目录高亮与会话恢复中的 Windows 路径大小写匹配问题。
