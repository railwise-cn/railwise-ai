# RailWise AI 0.6.0

## 省 Token 引擎深度优化与模型体验升级

- **KV 前缀缓存稳定性全面修复（DeepSeek 缓存命中费用低至未命中的 1/50–1/120）**：修复历史工具结果跨步变更 `bundle_id` 导致缓存全失的问题；将技能说明、`AGENTS.md`、静态工具指引拆分为前置 `stableContextInstructions` 纳入缓存区；在纯内存 LRU（20 分钟 TTL、绝不落盘）中保留跨轮工具参数，避免续聊击穿前缀缓存；为 Anthropic Messages 补齐 `cache_control: { type: 'ephemeral' }` 与准确用量统计。
- **显著降低冗余 Token 消耗**：去除向模型重复下发的 14 个 `railwise.*` 同义别名 Schema，按会话域与附件存在状态按需下发工具；默认开启 MCP 渐进式工具发现（阈值 12）；修复写作行内补全漏关 `deepseek-flash` 思考模式与前缀排序问题；清理已完成历史轮的 `reasoning_content`；关闭自动化流程 JSON 分类/提取节点思考消耗，并修复压缩上下文丢弃保留尾部消息的缺陷。
- **供应商与模型选择全面焕新**：安全移除默认预置中的 Agnes AI（零数据丢失迁移，已填写 API Key 或自定义配置的老用户完整保留为自定义供应商，详见 `docs/migrations/v0.6.0-agnes-ai-provider-removal.md`）；内置 10 套常用一键预设（OpenAI、Anthropic Claude、OpenRouter、Ollama、Moonshot/Kimi、智谱 GLM、通义千问 Qwen、硅基流动、小米 MiMo、MiniMax），新增主进程连接测试、模型拉取与明确中文报错（401 / 402 余额不足 / 404 / 429 / 上下文超限）；对话模型选择器单供应商直出、直显 DeepSeek 缓存已省费用与上下文占比，并支持一键「压缩上下文省 Token」。

## 写作工作区重设计与数据持久化加固

- 写作工作区全面精简为两层极简顶部栏（统一 48px 主工具栏 + 精简标签栏），右侧属性、链接、历史、批注与写作助手收敛为非阻塞可折叠滑入式 Inspector Drawer；「AI 生成配图」全面去品牌化并优先复用统一图片生成配置。
- 统一底层编辑体验至 CodeMirror 6 单引擎，支持实时预览（Live Preview）、分栏、源码与纯预览四种模式，修复 Mermaid 亮/暗主题渲染与 SVG 图像安全预览，并加固脏标签页关闭、外部改动冲突检测与自动保存恢复链路。

## 设计与 PPTX 引擎重构及结构化 AI 协同

- 抽离统一 `PptxDeckHost` 宿主，实现编辑视图与工作区预览共用单一生命周期、串行化保存队列、原生 PDF 桥接导出及受保护元素零拷贝校验；修复绑定工作区 `.pptx` 重开写回、无工作目录时离开自由画布卡死及滚动 10 份独立备份（`.workwise/design/backups/<docId>/`）。
- 升级 PPTX AI 协同为结构化工具协议（`pptx_propose_operations`、`pptx_insert_image`），彻底隔离设计助手与主对话会话状态，拆分模块化画布架构并新增画布文本自动换行与剪贴板快捷键。

## 工程监测闭环升级与内置技能治理

- 变形监测 DOCX / PDF 成果报告内置纯 TypeScript 渲染的监测变形时程趋势图 PNG；徕卡 `.gsi` 全站仪手簿接入严格词法器并自动计算盘左/盘右 2C、竖盘指标差与边长互差回填测站检核。
- 新增 `monitoring_remap_and_configure` 与 `engineering_finalize_deliverable` 工程闭环工具，监测列映射支持显式指定本次变化量（`periodDelta`）与初始值（`initialValue`）；专项核算工作台新增 SQLite 历史持久化、Excel/CSV 导入、Markdown 报告导出与顶部快捷入口。
- 完成全部 17 个内置 Skill 的 `skill.json` 与 `LICENSE` 合规补齐，并将超大 `SKILL.md` 拆分为 `<24 KB` 主入口与按需加载参考模块。

## 全站统一设计语言、权限交互与安全加固

- 全面统一全应用亮/暗色阶、图标线条、顶栏高度、空状态与多尺寸原生 `@container` 响应式布局，修复 Tailwind 透明度变量失效与深色分割线透底问题，确保 960px–1440px 窗口与双栏同开均无折行裁切。
- 重构权限与授权交互：提供「每次询问 / 自动批准安全操作 / 仅只读」清晰档位与中文化内置智能体名称，消除冗余告警表单；本地 `kun` 运行时默认自动生成随机鉴权 Token 并对子进程环境脱敏，生产环境未签名安装包强制拦截应用内自动更新。
