---
name: cua-desktop-operator
description: 通过 RailWise 内置 CUA Driver（自主操控电脑）观察并安全操作本机桌面应用程序（Excel、CAD、测绘平差与手簿软件、系统工具及第三方桌面客户端）。当用户要求跨桌面软件读取界面、填表、点击按钮、批处理操作或验证桌面状态时调用。
---

# CUA Driver 桌面自主操控作业规范

本技能用于指导 DeepSeek-V4.1-Flash-1214 与其他视觉模型通过 RailWise AI 一方 `cua_*` 工具集高效、省 Token 且安全地操作本机桌面软件。

## 0. 启动前必查与严禁替代规则

- **先检查就绪状态，未就绪立刻暂停**：当用户要求操作本机桌面软件、点击按钮、读写窗口或截屏，但当前工具列表中尚未出现 `cua_list_apps` / `cua_click` 等工具时，**必须立即调用 `cua_setup_status`**，让界面显示「立即开启 / 去授权」快捷卡片；若返回 `ready: false`，**立刻简洁告知用户点击卡片完成开启并暂停本轮**，切勿转去修改或整理其他无关的工作区文件。
- **严禁绕过 CUA Driver 退化到终端模拟点击**：严禁在 `bash` / 终端中调用 `osascript`（`System Events` 会触发 macOS `-25211` 权限拒绝）或临时编译 Swift / Python `CGEvent` 脚本来模拟鼠标键盘点击。所有桌面观察与键鼠交互一律走一方 `cua_*` 原生工具链。

## 1. 高效省 Token 循环（默认优先策略）

1. **先发现，再窄读取**：
   - 使用 `cua_list_apps` 和 `cua_list_windows` 锁定精确的整数 `pid` 与 `window_id`，严禁盲猜窗口。
   - 首次读取大窗口使用 `cua_get_window_state({ pid, window_id, query: "...", max_elements: 120 })` 缩小树体积；后续重读同一窗口**务必传 `since: "latest"` 或 `show_diff: true`**，只获取变化行，极大节省上下文与 KV 缓存。
   - 遇到密集表格或小图标时，用 `cua_zoom({ pid, window_id, x1, y1, x2, y2 })` 放大局部核对后再点击。
2. **多步逻辑优先用 `cua_run_code` / `cua_run_steps`**：
   - 当任务包含循环、分支判断、跨窗口拷贝或需要连续操作 3 步以上时，优先使用 **`cua_run_code`** 在持久隔离沙箱中一次性编写脚本执行。
   - 在脚本中把高频句柄存入 `state`（如 `state.win = await (await cua.getApp('Excel')).window()`），仅通过 `inspect(...)` 返回关键文字和核验截图。
   - 对于已确定顺序的固定多步操作（如填 3 个框 + 点提交），可使用 `cua_run_steps({ pid, window_id, steps: [...], observe: {} })` 单次完成并获取变化摘要；等待界面状态变化时优先使用 `cua_verify_state` 而非盲等 `sleep`。
3. **元素令牌与原生设值优先，像素坐标兜底**：
   - 优先使用最新快照中的 `element_token`（如 `s0000002a:11`）执行 `cua_click` / `cua_double_click` / `cua_right_click` / `cua_set_value`（传 `element_token` 时无需传 `window_id`）；仅在画布/自绘控件缺少辅助功能节点时，基于同一快照的窗口截图使用局部像素坐标 `(x, y)`。
4. **关键检查点核验**：
   - 在每个关键状态切换（提交、导出、切换标签页、保存前）做一次增量读树或截屏核验；已送达的点击本身不等于业务生效，需以新状态为准。

## 2. 智能后台优先与自动短暂前置原则

- 默认采用智能后台优先策略：优先无打扰后台投递；当目标软件（如 Electron、Chrome、微信、钉钉、Qt/CAD）不响应后台输入时，RailWise 会自动升级为短暂前置执行并在动作后还原原窗口焦点，无需手动切前台。
- **严禁**通过终端 `open -a`、`osascript activate` 等命令强行把应用拉到前台；需要启动应用时统一使用 `cua_launch_app({ name | bundle_id })`，确需激活窗口时使用 `cua_bring_to_front`。

## 3. 安全红线（不可绕过）

- **禁止触碰自身与凭据窗口**：严禁尝试观察或操控 RailWise AI 自身窗口（含审批弹窗）、系统钥匙串、密码管理器或系统安全认证弹窗。
- **测绘与工程软件保护红线**：
  - 在操作 AutoCAD / 徕卡 / 天宝 / 科傻平差（COSA） / 监测 Excel 原始观测台账等专业软件时，**严禁未经用户明确确认直接覆盖原始观测文件、执行批量删除、清空数据或点击正式签发/提交按钮**。
  - 需要修改工程成果文件时，优先引导「另存为」带日期/版本后缀的新副本并向用户汇报路径。
- 遇到用户紧急停止或脚本中断后，重新执行前必须先只读观察当前窗口实际状态，切勿盲目重放已完成输入。
