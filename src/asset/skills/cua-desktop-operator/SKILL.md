---
name: cua-desktop-operator
description: 通过 RailWise 内置 CUA Driver（自主操控电脑）像真人一样通过可见的鼠标点击、拖拽、滚动与键盘操作安全操控本机桌面应用程序与浏览器页面（Excel、CAD、测绘平差与手簿软件、浏览器、计算器及第三方桌面客户端）。当用户要求观察窗口、演示鼠标键盘操作、玩/指导交互式网页游戏、跨桌面软件填表或验证桌面状态时调用。
---

# CUA Driver 桌面自主操控作业规范

本技能用于指导视觉模型通过 RailWise AI 一方 `cua_*` 工具集，像真人一样自然、可见、可靠且安全地操作本机桌面软件与浏览器。

## 0. 启动前必查与严禁替代规则

- **先检查就绪状态，未就绪立刻暂停**：当用户要求操作本机桌面软件、点击按钮、读写窗口或截屏，但当前工具列表中尚未出现 `cua_list_apps` / `cua_click` 等工具时，**必须立即调用 `cua_setup_status`**，让界面显示「立即开启 / 去授权」快捷卡片；若返回 `ready: false`，**立刻简洁告知用户点击卡片完成开启并暂停本轮**，切勿转去修改或整理其他无关的工作区文件。
- **严禁绕过 CUA Driver 退化到终端模拟点击**：严禁在 `bash` / 终端中调用 `osascript`（`System Events` 会触发 macOS `-25211` 权限拒绝）或临时编译 Swift / Python `CGEvent` 脚本来模拟鼠标键盘点击。所有桌面观察与键鼠交互一律走一方 `cua_*` 原生工具链。
- **严禁向浏览器注入脚本或黑客式读取状态（硬性红线）**：
  - **绝对禁止**按 `Cmd+L` 在浏览器地址栏输入 `javascript:`、`data:text/html` 等脚本片段，也**禁止**为了省截图而打开 DevTools 控制台去篡改 `document.title`、`localStorage` 或 `window.*` 内部对象！
  - 用户要求操作网页或测试鼠标键盘操控时，必须**老老实实像真人一样看图 + 动鼠标/按键**，通过真实的界面点击、拖拽、滚动和键盘输入完成任务。

## 1. 网页游戏、画布与可视化演示操作规范（浏览器 / HTML5 / Canvas / CAD 视口）

当目标窗口是浏览器网页游戏（如 2048）、HTML5 画布、图表、CAD 绘图区或用户明确要求**演示鼠标操控 / 陪玩指导**时：

1. **先置前，让用户实时看到每一步**：
   - 先调用 `cua_bring_to_front({ pid, window_id })` 把目标窗口切到前台，确保用户能直观看到光标移动、点击和画面变化。
2. **用轻量截图“看—做—看”，切勿因怕费 Token 而绕弯路**：
   - 控件树（AX tree）读不到棋盘/画布/自绘图形时，直接调用 `cua_get_window_state({ pid, window_id, include_accessibility_tree: false, include_screenshot: true, max_image_dimension: 800 })`，响应极快且 Token 开销很小。
   - 需要看清密集区域时，用 `cua_zoom({ pid, window_id, x1, y1, x2, y2 })` 局部放大。
3. **优先执行清晰可见的真实鼠标与键盘动作**：
   - 用户要求看鼠标操作或点击网页区域时，直接基于最新截图的局部像素坐标调用 **`cua_click({ pid, window_id, x, y, delivery_mode: 'foreground' })`**、**`cua_drag({ pid, window_id, from_x, from_y, to_x, to_y, duration_ms: 350, delivery_mode: 'foreground' })`** 或 **`cua_move_cursor`**，让真实鼠标与虚拟光标清晰可见地移动并点击/拖拽。
   - 操作网页游戏键盘（如 2048 方向键）前，先用 `cua_click` 点一下棋盘区域确保焦点，再逐步发送 `cua_press_key({ pid, window_id, key: 'down' | 'left' | 'right' | 'up' })`，每次操作 1–2 步后轻量截屏确认真实盘面变化。
4. **严格遵守“玩几把 / 演示指导”边界**：
   - 当用户说“动手玩几把，指导我怎么玩”或“演示一下鼠标操作”时，清晰、稳健地完成 **4–8 步用户肉眼可见的有效操作**（每步确认画面确实变化），随后结合实际盘面/界面截图用通俗中文讲解技巧与下一步思路——**绝不要试图一次性自动打完几百步通关**。

## 2. 原生桌面软件高效操作规范（Excel / 表格 / 系统工具 / 工程软件）

1. **先发现，再窄读取**：
   - 使用 `cua_list_apps` 和 `cua_list_windows` 锁定精确的整数 `pid` 与 `window_id`，严禁盲猜窗口。
   - 首次读取大窗口使用 `cua_get_window_state({ pid, window_id, query: "...", max_elements: 120 })` 缩小树体积；常规原生控件二次重读同一窗口传 `since: "latest"` 或 `show_diff: true` 只获取变化行。
2. **元素令牌与批量步骤的适用边界**：
   - 常规原生按钮与输入框优先使用最新快照中的 `element_token`（如 `s0000002a:11`）执行 `cua_click` / `cua_set_value`（传 `element_token` 时无需传 `window_id`）。
   - 需要左右分屏对比或放大窗口以便观察时，先用 `cua_get_screen_size` 获取主屏尺寸，再用 `cua_set_window_frame` 精准排版窗口。
   - 需要向不支持直接合成中文按键的应用输入大段中文或复杂公式时，可优先用 `cua_set_value`，或在用户授权后配合 `cua_clipboard_write` + `Cmd+V` 精准粘贴。
   - 对于已确定顺序的固定多步原生表单操作（如填 3 个框 + 点提交）或“动作 + 立即截屏观察”闭环，可用 `cua_run_steps({ pid, window_id, steps: [...], observe: { include_accessibility_tree: false, include_screenshot: true, max_image_dimension: 800 } })` 单次完成并直接拿回最新画面；仅在确定的原生桌面软件循环/批量填表场景下使用 `cua_run_code`，切勿用 `cua_run_code` 替代需要逐步看图决策的可视化交互。
3. **关键检查点核验**：
   - 在每个关键状态切换（提交、导出、切换标签页、保存前）做一次读树或截屏核验；已送达的点击本身不等于业务生效，需以新状态为准。

## 3. 智能后台优先与前台可视化切换

- 默认采用智能后台优先策略：后台静默投递原生控件操作；对浏览器、Electron、微信、钉钉、网页游戏等交互画面，RailWise 会自动采用前台投递确保键鼠真实送达。
- **严禁**通过终端 `open -a`、`osascript activate` 等命令强行把应用拉到前台；需要启动应用时统一使用 `cua_launch_app({ name | bundle_id })`，需要前台展示时使用 `cua_bring_to_front`。

## 4. 安全红线（不可绕过）

- **禁止触碰自身与凭据窗口**：严禁尝试观察或操控 RailWise AI 自身窗口（含审批弹窗）、系统钥匙串、密码管理器或系统安全认证弹窗。
- **测绘与工程软件保护红线**：
  - 在操作 AutoCAD / 徕卡 / 天宝 / 科傻平差（COSA） / 监测 Excel 原始观测台账等专业软件时，**严禁未经用户明确确认直接覆盖原始观测文件、执行批量删除、清空数据或点击正式签发/提交按钮**。
  - 需要修改工程成果文件时，优先引导「另存为」带日期/版本后缀的新副本并向用户汇报路径。
- 遇到用户紧急停止（`Cmd+Shift+Esc` / 连按两次 `Esc` / 移动物理鼠标接管）或中断后，重新执行前必须先只读观察当前窗口实际状态，切勿盲目重放已完成输入。
