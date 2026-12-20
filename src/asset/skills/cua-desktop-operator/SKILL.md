---
name: cua-desktop-operator
description: 通过 RailWise 内置 CUA Driver（自主操控电脑）像经验丰富的真人操作员一样操控本机 Windows / macOS 任意桌面软件（Office/Excel/Word/PPT、WPS、微信、钉钉、浏览器、CAD、测绘平差与手簿软件、画图、系统设置与文件管理等）。当用户要求操控本机桌面软件、跨软件协作、填表、操作复杂界面、画图或验证桌面状态时调用。
---

# CUA Driver 通用桌面自主操控与遇阻破局作业规范（Windows / macOS）

本技能指导视觉模型通过 RailWise AI 一方 `cua_*` 工具集，在**任意 Windows / macOS 桌面场景**下稳定、高效、有韧性地完成用户的真实目标。核心原则：**不仅要会执行理想路径，更要在单条路径受阻时主动诊断并切换备选通道，直到真正满足用户指令。**

## 0. 启动前必查与意图忠实红线

- **先查就绪状态**：若工具列表中未出现 `cua_get_desktop_state` / `cua_click` 等工具，立即调用 `cua_setup_status` 弹出引导卡片；若 `ready: false` 或会话处于 `仅只读`，用一句人话告知用户如何一键开启并暂停本轮，切勿转去改无关文件。
- **忠实履行用户真实意图**：用户要求在桌面软件中完成操作（填表、操作 Excel/CAD/微信/画图/系统工具等）时，必须在真实目标软件中操作并核验画面结果；严禁在具备操作权限时偷换为离线假结果、搜索现成图片，或通过 `osascript` / PowerShell / 浏览器 `javascript:` 注入绕过驱动。

## 1. 通用 5 步闭环：观察 → 行动 → 核验变化 → 遇阻换路 → 交付

前台所见即所得模式下，RailWise 主窗口会自动避让，深度思考期间也不会弹回遮挡目标软件（顶部悬浮胶囊截屏隐身且支持随时急停）。

1. **全屏看图（`cua_get_desktop_state`）**：先看清当前桌面真实状态、前台窗口、弹窗/输入法遮挡情况。
2. **拉起或激活目标软件**：优先用 `cua_launch_app`（支持中英文别名、Windows AUMID / 完整路径 / `launch_path`，以及自动复用已开窗口）；若窗口已被裁切或偏小，可用 `cua_set_window_frame` 或 `Win+Up` 调整。
3. **精准交互**：优先使用 `relative: true` 与 `0..999` 全屏千分比坐标（自动免疫 Windows 100%–200% DPI 与 macOS Retina 缩放，无需 `pid`/`window_id`）。快捷键严格区分平台：**Windows 用 `ctrl`/`win`/`alt`，macOS 用 `cmd`/`option`**。
4. **核验真实视觉变化与诚实验收（严禁脑补交付）**：工具返回 `ok: true` 只表示输入事件已派发，**不代表画面真的达标**。系统会自动做像素级前后帧比对，遇到零变化、仅落下几个孤点或疑似笔触断裂时会注入 `[CUA Visual Diff Alert]`。更重要的是，**交付前必须像陌生人一样客观审视最后一张真实截图**——只能陈述你在截图里亲眼看到的实际画面，**绝不允许把自己的“操作计划/绘图构想”编造成“已经画好/已完成”的结果**！若截图中图形残缺辨认不出、表单少字乱码或状态未变更，必须先修复重验，仍无法达标时如实汇报当前屏幕现状。
5. **简洁交付**：确认最后一张真实截图确实满足用户指令后，用清晰简明的中文汇报实际达成的成果。

## 2. 通用遇阻破局与多路径换路矩阵（全场景适用）

当某一步报错或连续 1～2 次操作后桌面画面无变化（`[CUA Visual Diff Alert]`）时，按对应场景立即切换通道：

| 受阻场景 | 优先通道（Path A） | 遇阻后主动换路（Path B → Path C） |
|---|---|---|
| **应用打不开 / 找不到窗口** | `cua_launch_app({ name })` | **Path B**：`cua_list_windows(on_screen_only: true)` + `cua_list_apps` 查找已打开窗口或真实 `launch_path`/`aumid`，用 `cua_bring_to_front` 置前。<br>**Path C**：像真人一样用系统启动器——Windows 按 `win` 键（或 `Win+R`）输入软件名回车；macOS 按 `Cmd+Space` 输入应用名回车。 |
| **点击按钮无反应 / 点偏** | `cua_click({ relative: true, x, y })` | **Path B**：检查是否被弹窗/菜单/输入法浮条遮挡（先按 `Escape` 关闭浮层，或 `cua_bring_to_front` 激活窗口）；密集小控件先用 `cua_zoom` 放大看清。<br>**Path C**：调用 `cua_get_window_state(pid, window_id)` 读取原生无障碍控件树（UIA/AX），直接用 `element_token` 触发；或改用键盘快捷键（`Tab`、`Enter`、`Space`、`Alt` 菜单热键）。 |
| **中文输入吞字 / 搜狗五笔拼音干扰 / 乱码** | 点击输入框后 `cua_type_text` | **Path B**：通过 `cua_get_window_state` 获取输入框 `element_token`，用 **`cua_set_value`** 直写控件值（100% 绕过中文输入法！）。<br>**Path C**：用 **`cua_clipboard_write({ text })`** 写入剪贴板，再用 `cua_hotkey({ keys: ["ctrl", "v"] })`（macOS 用 `["cmd", "v"]`）精准粘贴多行中文、路径或公式！ |
| **滚动不动 / 长列表找目标** | `cua_scroll({ direction, amount })` | **Path B**：先 `cua_click` 列表内容区建立焦点后再滚，或按 `pagedown` / `pageup` / `home` / `end`。<br>**Path C**：直接 `Ctrl+F` / `Cmd+F` 页内检索直达目标项。 |
| **拖拽 / 滑块 / 画布 / CAD 视图** | `cua_draw_path` / `cua_drag` | **Path B**：先 `cua_bring_to_front` 激活窗口并避开顶部工具栏/菜单栏；画图场景用 `cua_draw_path({ relative: true, strokes: [...] })` 一次性批量绘制并查看自动附带的核验截图。<br>**Path C**：若是滑块/窗口调整，改用 `cua_set_value`、`cua_set_window_frame` 或方向键。 |
| **系统权限拦截（Windows UIPI / macOS 权限）** | 查看工具返回的诊断码 | 若明确返回 Windows UIPI（目标软件为管理员权限而 RailWise AI 为普通权限），**不要盲目重试**，立即用一句话明确告知用户：“目标软件正以管理员权限运行，请以管理员身份启动 RailWise AI 或用普通权限重新打开该软件后继续。” |

## 3. 常见专项场景补充要点

- **画布 / 画图作画**：Windows 上固定使用原生「画图」（`cua_launch_app({ name: "画图" })`），严禁擅自漂移去打开 Chrome / `jspaint.app`（`jspaint.app` 仅限无原生画板的 macOS 兜底）。作画前**必须从最新截图中实测白色画布矩形的精确范围**（尤其 `jspaint.app` 默认仅左上角一小块白色画布，其余为蓝色背景，所有坐标必须严格落在白色画布内，必要时先拖大画布右下角句柄）；**每次按 `Cmd+A`/`Ctrl+A` + `Delete` 清空画布后，必须重新点击左侧工具栏的「画笔 / 铅笔」图标**（`jspaint` 全选会自动切到框选工具，不切回就画不出任何线条！）。确认选好粗细清晰的画笔后，用 1～3 次 `cua_draw_path({ relative: true, strokes: [...] })` 批量绘制**连贯、闭合、比例清晰的主体轮廓与关键特征**。画完必须盯着自动回传的核验截图客观判断“外人一眼能不能认出画的是什么”——如果未落笔、线条断裂或画偏，立即重画，绝不对着空白或残缺画面谎称“画好了”。
- **Office / 浏览器 / 企业软件**：表格与文档优先善用快捷键（`Ctrl+G` 定位单元格、`Ctrl+S` 保存、`F2` 编辑、`Tab`/`Enter` 移动）、无障碍树（`cua_get_window_state`）与剪贴板粘贴（`cua_clipboard_write` + `Ctrl+V`），稳定性和速度远高于盲目像素连点。
- **工程测绘与高敏安全红线**：严禁操作 RailWise AI 自身窗口、密码管理器/钥匙串/凭据管理器/UAC 弹窗；操作 AutoCAD / 徕卡 / 天宝 / 科傻平差（COSA） / 监测原始台账时，严禁未经确认覆盖原文件或正式签发提交（优先引导另存为副本）。
