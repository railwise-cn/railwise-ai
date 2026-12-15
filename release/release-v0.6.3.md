# RailWise AI 0.6.3

## 电脑操控（CUA Driver）深度修复与零痛点引导体验升级

针对 `v0.6.2` 在 macOS 实机使用中反馈的「缺少权限引导、反复手工添加权限繁琐、模型退化到 `osascript (-25211)` / 临时 Swift 导致模拟点击失效」三大痛点，本版本进行系统性根因修复并借鉴业界新一代桌面操控交互体验：

- **首次启用四步向导与原生图标直接拖拽授权（macOS）**：
  - 对话输入框工具栏新增显性「电脑操控」状态入口；首次启用或模型触发 `cua_setup_status` 时自动弹出分步向导，不再隐藏在深层设置菜单中。
  - **支持直接按住向导内的 `RailWise AI.app` 图标卡片拖入 macOS 系统设置「辅助功能」与「屏幕录制」列表**（原生 `webContents.startDrag`），点击「打开系统设置」时自动同步调用系统原生权限注册并短暂置顶窗口防止系统设置盖住拖拽卡片，拖入拨动开关后 1.2 秒内自动变绿进入下一步。
  - 内置失效权限缓存自修复（一键重置陈旧 TCC 记录并重新注册）、Finder 定位兜底、屏幕录制授权后一键重启并自动续接向导，以及第 4 步**真实子进程自检**（核实子进程 TCC 责任链与桌面应用枚举），彻底避免“表面就绪实际点不动”。
- **全面对齐 `cua-driver v0.76.1` 严格协议契约并根除 `osascript (-25211)` 退化**：
  - 始终向模型暴露轻量诊断工具 `cua_setup_status`，引导用户通过界面向导完成配置，并禁止绕过 CUA Driver 在终端调用 `osascript System Events` 或手写临时 Swift 脚本模拟点击。
  - 修复 `cua-driver 0.76.1` 在严格 `additionalProperties: false` 校验下的全部 6 处参数映射问题（`click` 的 `count` 与 `element_token` 互斥 `window_id`、`launch_app` 的 `name`/`bundle_id`、`scroll` 的 `direction`/`amount`、`drag` 的 `from_x`/`from_y`/`to_x`/`to_y`、`get_desktop_state` 字段白名单、`cua-driver mcp --direct --embedded --host-bundle-id` 宿主责任链锚定），并补齐 `cua_double_click`、`cua_right_click`、`cua_set_value`、`cua_bring_to_front`、`cua_verify_state`、`cua_zoom` 六大高频原语。
- **智能后台优先 + 自动短暂前置与顺畅按应用授权**：
  - 新增默认「智能后台优先」投递策略：优先无打扰后台点击，遇到不响应后台输入的 Electron / 浏览器 / 微信 / 钉钉 / 专业工程软件时自动升级为短暂前置执行并在动作后还原原窗口焦点。
  - 修复已授权应用在默认权限策略下每次点击都重复弹出审批卡片的问题：勾选「始终允许此应用」后，常规点击、输入与滚动连续执行，仅未授权新应用与破坏性快捷键（如 `Cmd+Q` / `Cmd+W` / `Delete`）触发二次确认。
- **随时接管安全急停（全局快捷键 + 物理鼠标抢占）**：
  - 桌面操控进行中自动启用 `Cmd+Shift+Esc`（Windows `Ctrl+Shift+Esc`）全局急停与窗口内连按两下 `Esc` 急停；
  - 前台操控期间一旦检测到用户主动移动物理鼠标，立即暂停 AI 操控并将桌面控制权交还给用户。
