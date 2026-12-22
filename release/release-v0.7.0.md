# RailWise AI 0.7.0

## 全量生态上游同步 · 写作/设计/PPTX 下一代工作台 · 测绘与监测内业旗舰引擎重构

RailWise AI 0.7.0 围绕「全链路插件与工具链上游刷新」「写作/设计/原生 PPTX 下一代工作台体验」以及「对标行业旗舰的工程测量与监测内业算法体系」三大主线，完成全面升级与实机验证：

### 1. 内置技能、插件市场与受管工具链全量上游同步
- **PPT Master v8.0.0 全量升级**：同步至上游 `v8.0.0`，集成 `pptx_to_svg` 逆向分析、参考样稿检查、`ppt-master-quick-verify` 视觉质检与草稿一键发布全链路；同步升级 `MarkItDown v0.1.10`。
- **全套内置写作与设计技能同步**：`writing-agent 0.11.0`、`shuorenhua 3.0.0`、`humanizer 5.0.2`、`nuwa-skill 2.0.2`、`taste-skill 2.6.0`、`de-ai-prompt-enhancer 2.2` 等全部对齐最新上游提交。
- **市场插件与受管运行时同步**：三平台离线镜像锁全部重建并校验通过，同步更新 `video-shotcraft`、`browser-skill 0.7.1`、`superpowers v7.1.0`、`arch-diagram-skill v1.3.0`、`diagram-design`、`blender-skills`、`antv-chart-skill` 与全部受管 CLI（`cua-driver 0.83.0`、`uv 0.14.0`、`dws 1.0.73`、`lark-cli 1.0.101`、`officecli 1.0.165`、`mineru 4.4.6`），核心渲染库升级至 `pptx-vanilla-viewer 4.18.2`、`docx 9.19.0`、`mermaid 13.0.0`、`@xyflow/react 13.1.0`、`@univerjs/presets 1.6.3`、`pagedjs 0.4.3`、`pdf-lib 1.17.1`。

### 2. 写作、设计与原生 PPTX 工作台全面跃升
- **出版级写作工作台（Writing Next-Gen）**：
  - 支持 Paged.js 页眉/页脚/页码/目录预览与 `pdf-lib` 书签大纲注入，修复自定义 `.docx` 模板与特性开关。
  - 新增 CodeMirror 6 词级修订追踪（Track Changes）、评审意见统一 IPC 闭环与 Word 批注双向导入导出（自动生成《评审意见逐条回复表》）。
  - 新增左侧大纲导航栏与拖拽调序、Markdown 表格可视化编辑（支持 Excel/TSV 粘贴）、引用溯源浮窗（含 SHA-256 过期校验与 PDF 页码直跳）、Word/PDF 一键转 Markdown 导入以及实时补全真取消（`AbortController`）。
- **专业矢量与 CAD 联动设计画布（Design & CAD）**：
  - 升级 `DesignDocumentV2`（100% 兼容 V1），新增框选多选、拖拽成图、多对象对齐/分布工具条、图层拖拽排序、真正嵌套 `<g>` 编组与多页实时缩略图/PDF 批量导出。
  - 全新共用 DXF 解析与 `AC1027` 导出内核（精确 `BULGE` 圆弧、256 ACI 与 `BYLAYER`、递归 `INSERT` 块展开），支持 Canvas2D 高清 CAD 矢量底图、Quadtree 空间索引 + OSNAP 工程捕捉与坐标量测条。
  - 升级 AI 设计助手：自动附带高分 PNG 画面供 VLM 视觉自检（1-pass Critic）并支持差异卡片一键应用或撤销。
- **原生 PPTX v4 与跨工作区测点联动闭环**：
  - 清理浏览器全局对象 monkey-patch，预览与编辑切换零闪烁、保留多文档独立助手历史，新增整套幻灯片一致性审计与风格统一工具。
  - 新增 `SurveyPointManifest` 跨工作区联动协议：设计台导出平面图自动落盘 `.points.json` 伴随清单，写作台自动校验图-文测点一致性并支持一键派生监测初始台账。

### 3. 工程测量与监测内业旗舰级重构
- **严密控制网稀疏求解与 3D GNSS 联合平差**：
  - 全新纯 TypeScript 稀疏求解内核（解析 Schur 消去定向角 + RCM 降带宽 + Skyline $LDL^T$ + Takahashi 稀疏逆矩阵），1,000+ 未知数 CPIII 带状网百毫秒级完成严密平差与精确点位精度评定。
  - 完整统计学检定引擎：Baarda B-method 迭代 DIA 粗差探测（精确 $Q_{vv}$、冗余分量 $r_i$、MDB/BNR）、全局 $\chi^2$ 检验、Pope $\tau$ 检验、MAD-Huber-IGG-III 抗差估计与多组 Helmert 方差分量估计（HVCE）；修复自由网零空间与 KKT 精确边界方程。
  - 新增 3D GNSS + 地面观测联合平差（CGCS2000/WGS84/西安80/北京54、GF(2) 同步/异步环闭合差与重复基线自动检核、3D Jacobi 误差椭球）。
- **大地测量、三维线元与多厂商格式互通**：
  - 新增高斯方向改化 $(t-T)$、距离投影变形、任意中央子午线与抵偿高程面工程坐标系设计；升级精确非线性 Bursa-Wolf / Molodensky-Badekas 七参变换、IGG-III 抗差剔除与多模型 LOOCV 高程拟合。
  - 新增三维线元引擎（多交点平曲线 + 多变坡点竖曲线 + 超高加宽 + 曲线反算 + LandXML 1.2 双向读写），新增南方 CASS `.dat`、科傻 `.in3` 导出及徕卡 HeXML/DBX、天宝 JXL、数字水准仪解析；配套上线「外业计算与三维放样」和「坐标与高程转换」工作台。
- **工程监测信号、预测、净空、快报与消警闭环**：
  - 新增 Hampel 滤波、换站接续、非均匀 Kalman+RTS 平滑、Savitzky-Golay 与温度/季节/水位岭回归剥离；7 模型双向（沉降/隆起）自动择优预测（GM(1,1)、Verhulst、Asaoka、双曲线、指数、Logistic/Gompertz、阻尼 Holt-Winters）与 95% 置信区间/超限倒计时。
  - 新增基准网稳定性分析（GB 50911、Pelzer F 检验、鲁棒 S 变换）、纵断面/Peck 沉降槽拟合、地铁 A/B/C 限界包络与 200 m 七项 TQI 评估、测斜仪/SAA 闭合平差与 `.las`/`.xyz`/`.pts` 三维点云切片。
  - 上线「高级时序、预测与净空」「穿越工况快报（全站仪 + 上海华桓静力水准 A3 快报与钉钉/飞书卡片）」「三色预警与消警闭环（双控 + 连续 3 期判定 + 复合报警 + 自动生成消警确认书）」三大工作台，9 类监测专报一键直发写作台。
