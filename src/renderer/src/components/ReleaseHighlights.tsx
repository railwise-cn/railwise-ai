import { useEffect, useState, type ReactElement } from 'react'
import { ArrowUpCircle, ExternalLink, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

type ReleaseHighlightSection = {
  title: string
  items: string[]
}

type ReleaseHighlightEntry = {
  zh: string
  en: string
  sections?: {
    zh: ReleaseHighlightSection[]
    en: ReleaseHighlightSection[]
  }
}

const releaseHighlights: Record<string, ReleaseHighlightEntry> = {
  '0.5.9': {
    zh: '聊天附件支持粘贴和 PDF 读取。「＋」菜单可选技能、目标、计划和插件。执行记录更简洁，Windows 更新提示更清楚。',
    en: 'Paste files and read PDFs in chat. Use the add menu for skills, goals, plans and plugins. Tool details stay collapsed, and Windows updates show clearer status.'
  },
  '0.5.10': {
    zh: '附件以紧凑卡片呈现，所选技能显示真实名称。任务可在原对话审批、继续并查看成果。Windows 与 Mac 采用统一的界面字体。',
    en: 'Attachments use compact cards and selected skills show their names. Approve tasks, resume work, and open results in the original conversation. Windows and Mac share the same interface font.'
  },
  '0.5.11': {
    zh: '补交官网地址后可在原对话继续制作演示文稿。技能名称统一为 PPT Master，执行遇到问题时可在对话里查看原因。',
    en: 'Continue a presentation in the original conversation after sharing a website. The skill appears as PPT Master, and conversation notices show execution problems.'
  },
  '0.5.12': {
    zh: '工程测量内业新增三大层级 12 类通用场景、双网严密平差与五级成果归档；Survey AI 全面绑定项目上下文并接入统一智能体引擎。',
    en: 'Survey workbench adds 3-tier universal engineering scenarios, dual plane/leveling adjustment, 5-folder archive, and unified project-bound Survey AI.'
  },
  '0.6.0': {
    zh: '写作与设计/PPTX 工作区全面重设计并加固持久化，监测报告内置时程趋势图，专项核算支持历史存档，安全与多模型上下文体验全面升级。',
    en: 'Redesigned Writing and Design/PPTX studios with hardened persistence, embedded monitoring trend charts in reports, saved special-analysis runs, and upgraded security & multi-model context.'
  },
  '0.6.1': {
    zh: '新增测绘方案预设计与精度预估、内置国标行标库与确定性现场工具、出版级工程 DOCX/PDF 与评审意见闭环、测绘矢量符号与 DXF 互通、现场指导/隧道离线包/钉钉双向流与三维扫描收敛专项。',
    en: 'Adds pre-field survey scheme & precision design, offline standards catalog & deterministic NE field tools, publication-grade engineering DOCX/PDF & review loop, survey symbols/DXF interop, field guidance, offline tunnel PWA packet, DingTalk bidirectional stream, and 3D laser scan convergence.'
  },
  '0.6.2': {
    zh: '全面适配 DeepSeek-V4.1-Flash-1214，新增 CUA Driver 自主操控电脑能力，支持增量辅助功能树、按应用授权与实时小窗急停接管。',
    en: 'Full DeepSeek-V4.1-Flash-1214 support plus native CUA Driver computer use with incremental AX diffs, per-app authorization, and live emergency stop.'
  },
  '0.6.3': {
    zh: '电脑操控（CUA Driver）内置零下载签名驱动，支持前后台模式切换、虚拟光标轨迹、窗口分屏与剪贴板协同。',
    en: 'Major Computer Use (CUA Driver) upgrade with bundled signed driver, background/foreground cursor modes, drag trajectories, window tiling, and clipboard tools.'
  },
  '0.6.4': {
    zh: '电脑操控跨平台实机可用性跃升，原生视觉模型自动切换，BrowserSkill 0.7.1 升级，新增 401/402/429 中文直达提示。',
    en: 'Cross-platform CUA reliability overhaul, automatic vision model upgrade, BrowserSkill 0.7.1, and actionable localized 401/402/429 error banners.'
  },
  '0.7.0': {
    zh: '全栈大版本升级：PPT Master 8.0、出版级写作排版、CAD 级设计画布与稀疏 CPIII / 监测预警内业重构。',
    en: 'Major v0.7.0 release: PPT Master 8.0, publication-grade Writing studio, CAD-grade Design canvas, and Survey & Monitoring overhaul.',
    sections: {
      zh: [
        {
          title: '写作与演示（PPT Master 8.0）',
          items: [
            '写作工作台升级 Paged.js 出版级导出、词级修订追踪、大纲拖拽与可视化表格编辑。',
            'PPT Master 8.0 及全部内置技能/插件同步至上游稳定版，支持一键确认大纲后直接成稿。'
          ]
        },
        {
          title: '设计画布与 CAD 互通',
          items: [
            '支持多选对齐、CAD 高清矢量底图与 OSNAP 捕捉、AI 视觉自检及跨工作区测点联动。',
            '空画布新增地铁测点布设、监测工艺流程与 16:9 技术汇报封面模板，一键开始编辑。'
          ]
        },
        {
          title: '测量与监测内业全面重构',
          items: [
            '升级稀疏 CPIII 严密平差、Baarda DIA/IGG-III/HVCE、3D GNSS 联合平差与非线性七参/高斯改化。',
            '内置 7 模型双向预测、Peck 沉降槽/地铁限界/TQI、穿越快报、9 类专报排版预览与三色消警闭环。'
          ]
        }
      ],
      en: [
        {
          title: 'Writing & Presentations (PPT Master 8.0)',
          items: [
            'Next-gen Writing studio with Paged.js print export, word-level track changes, outline drag, and visual table editor.',
            'PPT Master 8.0 and all bundled skills/plugins synced to latest upstream releases.'
          ]
        },
        {
          title: 'Design Canvas & CAD Interop',
          items: [
            'Multi-select/align, high-DPI DXF underlay with OSNAP, VLM visual critic, and cross-workspace survey point linking.',
            'Empty canvas quick-start templates for Metro Monitoring Layout, Monitoring Workflow, and 16:9 Briefing Cover.'
          ]
        },
        {
          title: 'Survey & Monitoring Overhaul',
          items: [
            'Sparse CPIII adjustment, Baarda DIA/IGG-III/HVCE, 3D GNSS combined adjustment, and nonlinear 7-param/Gauss reduction.',
            '7-model bidirectional forecast, Peck trough/clearance/TQI, crossing express, formatted 9-type reports, and 3-color alarm closure.'
          ]
        }
      ]
    }
  },
  '0.7.1': {
    zh: '全面稳定性修复与交互升级：根除流式重叠与重复推理、精简写作视图、技能中心两段式重构、对话|内业导航与工程专报排版预览。',
    en: 'Stability & UX upgrade: zero streaming overlap or repeat reasoning, streamlined Writing studio, unified Skills Hub, Chat | Survey nav, and formatted Monitoring reports.',
    sections: {
      zh: [
        {
          title: '核心稳定性修复',
          items: [
            '彻底修复 Windows/macOS 写作助手流式文字重叠与重复多轮“正在推理”的问题。',
            '修复技能/插件/连接器三栏重复归类、对勾与安装按钮冲突及冗余安装范围选项。'
          ]
        },
        {
          title: '写作与对话体验升级',
          items: [
            '写作顶部精简为专注文档视图，新增关闭文档按钮与按需切换「查看 Markdown 源码」。',
            '顶部主模式切换更名为「对话 | 内业」，任务等待确认卡片新增「确认并继续生成」一键主按钮。',
            '表格工具栏与图表标签改为悬停显隐，写作侧边栏多按钮折叠为「…」菜单。'
          ]
        },
        {
          title: '技能、工程内业与设计画布',
          items: [
            '技能中心统一为「发现技能 / 已安装」两段式视图，补全全部技能与插件中文介绍。',
            '监测 9 类专报默认按排版 Markdown 渲染，设计空画布新增 3 张工程与汇报模板卡片。',
            '版本更新说明升级为应用内结构化弹窗，设置中 AI 助手高阶参数默认折叠收纳。'
          ]
        }
      ],
      en: [
        {
          title: 'Core Reliability Fixes',
          items: [
            'Eliminated streaming text overlap and multi-turn repeated reasoning loops in Writing and PPT workflows.',
            'Enforced zero-overlap routing across Skills, Plugins, and Connectors with accurate installed states.'
          ]
        },
        {
          title: 'Writing & Chat Polish',
          items: [
            'Streamlined Writing toolbar to a clean document view with a Close Document button and optional Markdown source toggle.',
            'Renamed primary tabs to Chat | Survey and added one-click "Confirm & continue" on waiting task cards.',
            'Table and Mermaid controls now reveal smoothly on hover/focus; file tree actions consolidate into a single overflow menu.'
          ]
        },
        {
          title: 'Skills, Survey & Design Upgrades',
          items: [
            'Unified Skills Hub into Discover / Installed views with complete localized catalog summaries.',
            'Monitoring 9-type reports render formatted Markdown by default; Design empty canvas offers 3 one-click vector starter templates.',
            'In-app Release Notes dialog and collapsible Advanced settings in Settings → AI Assistant.'
          ]
        }
      ]
    }
  },
  '0.7.2': {
    zh: '「工程知识库 · 睿典」独立工作台首秀、应用内 Markdown 原文阅读、写作全文规范体检与行内一键替换、对话一键按现行规范修正。',
    en: 'Introducing the Engineering Knowledge Base workbench, in-app Markdown reader, Write full-document citation audit & in-place replace, 1-click Chat citation fix, and full-workbench KB tools.',
    sections: {
      zh: [
        {
          title: '工程知识库 · 睿典工作台与应用内阅读器',
          items: [
            '左侧导航新增独立「知识库」入口，一站式检索 24 部离线核心规范（80+ 量化条款与限值标签）、703+ 篇 kb.railwise.cn 官方百科与 12 项废止替代对照。',
            '点击官方知识库条目或引用胶囊直接在应用内打开洁净 Markdown 原文阅读器，支持一键提问与插入当前写作文档。',
            '在「连接器」核心区上线 RailWise 知识库官方匿名只读 MCP（https://kb.railwise.cn/api/mcp），无需 Key 一键检查并实时同步启用状态。'
          ]
        },
        {
          title: '写作全文规范体检与对话一键修正闭环',
          items: [
            '写作工具栏新增「全文规范体检」面板：自动扫描整篇方案/报告，精准定位废止与未核验规范所在行号，支持行号跳转与单条/一键全部替换为现行标准。',
            '对话与写作助手的规范引用核验警示条新增「一键按现行规范修正」主按钮，直接下发修订指令重生成合规正文。',
            '自动区分「现行有效」「标准有效·条款待核对」「公开库匹配」「已废止/未核验」四态，避免现行标准未收录条款误报。'
          ]
        },
        {
          title: '全工作台智能体工具开放与岩土规范量化扩库',
          items: [
            '向对话、Plan 规划、写作助手与测量内业（Survey AI）全工作台开放 kb_search / kb_read_public_doc / kb_verify_citations 并行只读工具链。',
            '离线岩土与地方规范扩至 24 部，补齐 GB 50021、GB 55003、JGJ 120、GB 50330、JGJ 94、JGJ 311 及浙/沪/京地方规程 3–5 条量化控制限值。'
          ]
        }
      ],
      en: [
        {
          title: 'Engineering Knowledge Base & In-App Reader',
          items: [
            'New top-level Knowledge Base workbench unifying 24 offline standards (80+ quantitative clauses with tolerance chips), 703+ live kb.railwise.cn docs, and 12 superseded replacements.',
            'Built-in clean Markdown reader drawer with one-click Q&A and Insert into active Write document.',
            'Anonymous read-only RailWise KB MCP connector (https://kb.railwise.cn/api/mcp, 6 verified tools) in Core Connectors with live status sync.'
          ]
        },
        {
          title: 'Write Full-Document Citation Audit & 1-Click Fix',
          items: [
            'New Write Studio Citation Audit tool scans the full document, pinpoints exact 1-based line numbers, and offers one-click single or bulk replacement of superseded codes.',
            'Chat & Write Assistant citation warning banners include a one-click "Fix citations" action plus four-state verification with zero false red alarms.'
          ]
        },
        {
          title: 'Full-Workbench Agent Tools & Quantitative Geotech Clauses',
          items: [
            'Enabled parallel read-only kb_search, kb_read_public_doc, and kb_verify_citations across Chat, Plan mode, Writing, and Survey AI.',
            'Expanded all 10 newly added geotechnical and regional standards (Zhejiang/Shanghai/Beijing) with 3–5 quantitative tolerance clauses each.'
          ]
        }
      ]
    }
  },
  '0.7.3': {
    zh: '知识库全新「实体书架 + 精装书本封面」视觉重构、官方百科分页加载与返回、知识问答侧栏自由拖拽改宽、写作自动建稿插入，并全面移除每条消息下的冗余规范核验警示。',
    en: 'Redesigned Knowledge Base into an Editorial Bookshelf Library with hardcover book cards, paginated Official Wiki with Back navigation, resizable Knowledge Q&A sidebar, auto-draft Write insertion, and direct latest-standard AI generation without per-message warning nags.',
    sections: {
      zh: [
        {
          title: '知识库「书架 + 精装封面」重构与官方百科完整浏览',
          items: [
            '全新推出精选工程百科书架、离线权威规范书架与工程专题书架；点开精装书本封面即进入洁净正文/规范条文阅读器，并移除了主界面冗余的「已废止标准对照表」。',
            '官方百科页新增「返回书架」、专题分类筛选与「显示更多」分页加载（直连 493 篇工程资料），并彻底修复 macOS / Windows 鼠标滚轮无法滚动问题。'
          ]
        },
        {
          title: '直接按现行规范生成、自动建稿插入与自由拖拽问答侧栏',
          items: [
            '移除了对话与写作回复下方每条必弹的「规范引用核验警示 / 一键修正」干扰框，由底层系统指令直接按现行最新规范一步到位输出。',
            '知识库任意规范或百科点击「插入写作文档」时，若当前未打开写作文档会自动新建并打开草稿文档直接呈现插入内容；右侧「知识问答」侧栏支持左缘拖拽自由拉宽与一键加宽阅读。'
          ]
        }
      ],
      en: [
        {
          title: 'Editorial Bookshelf Library & Paginated Official Wiki',
          items: [
            'Reimagined Knowledge Base as curated hardcover bookshelves (Featured Wiki, 24 Offline Standards, and Practice Shelves) with dedicated slide-over readers and zero obsolete-table clutter.',
            'Added Back-to-Shelves navigation, category filters, and Load More pagination across 493 engineering Wiki docs, with smooth mouse-wheel scrolling on macOS and Windows.'
          ]
        },
        {
          title: 'Direct Latest-Standard Generation, Auto-Draft Write Insert & Resizable Q&A',
          items: [
            'Removed automatic per-message citation warning banners and repeated fix prompts; AI now cites current active standards directly on the first pass.',
            'Inserting from Knowledge Base into Write automatically creates and opens a new Markdown draft when no document is open, and the docked Knowledge Q&A sidebar now supports smooth horizontal drag resizing and 1-click widening.'
          ]
        }
      ]
    }
  },
  '0.7.4': {
    zh: 'Wave A（1.0-alpha）内业防幻觉与岩土内核全量就绪：本地 SQLite 知识库与 PDF 原页抽屉、混合语义 RRF 与 .rwkb 组织包、报告 4 层硬护栏与编审分离独立复核、确定性岩土力学反演工作台与 84 探针 AI 评测门禁。',
    en: 'Wave A (1.0-alpha) complete: local SQLite KB & PDF page drawer, offline Hybrid RRF & .rwkb org packs, 4-layer report guardrails & isolated independent review, deterministic geotech mechanics workbench, and 84-probe AI Eval Gate.',
    sections: {
      zh: [
        {
          title: '本地私有工程知识库、混合语义 RRF 与 .rwkb 组织规范包',
          items: [
            '「工程知识库 · 睿典」上线「本地资料书架」，支持 PDF/MD/TXT/DOCX 导入、SHA-256 去重、个人/项目库隔离，以及 PDF 原页高清 PNG 与文本切片双视图抽屉。',
            '内置 256 维零膨胀离线语义索引与 Hybrid RRF（k=60）融合检索，支持按「区县 > 市级 > 省级 > 国标 > 内部」五级属地效力裁决，并支持 .rwkb 组织规范包一键导入、启停与同名热替换。'
          ]
        },
        {
          title: '工程报告确定性宿主、4 层硬护栏与编审分离独立复核',
          items: [
            '「04 报告与交付」内置确定性报告宿主与 4 层代码级硬护栏（未溯源/冲突数值、违规合规承诺、敷衍占位符、废止规范），支持计算值与草稿值二选一留痕裁决。',
            '支持物理隔离上下文的独立 AI 复核（编审分离，带 SHA-256 隔离摘要核验与强制 AI 辅助免责标注）以及批量计划原生 <dialog> 执行前确认闸门。'
          ]
        },
        {
          title: '确定性岩土力学反演工作台与 Skill V2 岩土机理诊断',
          items: [
            '「03 结果与曲线 → 岩土力学反演」覆盖盾构 Loganathan-Poulos/Peck 沉降槽、基坑 m 法弹性地基梁测斜反演、JGJ 120 抗隆起/抗突涌/抗管涌及 GB 50330 简化 Bishop/瑞典条分边坡验算，支持一键同步溯源计算值至报告宿主。',
            '升级 Skill V2 声明式预算运行时并新增「岩土变形机理诊断」技能，同时将 6 维度 84 探针 AI 评测套件接入 CI 阻断门禁。'
          ]
        }
      ],
      en: [
        {
          title: 'Local SQLite KB, Offline Hybrid RRF & .rwkb Org Packs',
          items: [
            'Added the Local Documents bookshelf with PDF/MD/TXT/DOCX import, Personal/Project isolation, and dual PNG/Text Citation Page Drawer with native fullscreen lightbox.',
            'Built zero-bloat offline Hybrid RRF semantic recall, 5-tier standard authority conflict resolution, and .rwkb organization standard packs with toggle and version hot-swap.'
          ]
        },
        {
          title: 'Deterministic Report Host, 4-Layer Guardrails & Isolated Review',
          items: [
            'Promoted the deterministic report host and 4-layer hard guardrails directly into Stage 04 with 2-way conflict resolution and inline narrative verification.',
            'Added physically isolated independent AI review (SHA-256 isolation verification + mandatory AI disclaimer) and native <dialog> batch confirmation gate.'
          ]
        },
        {
          title: 'Deterministic Geotech Mechanics Workbench & Skill V2',
          items: [
            'Added deterministic Loganathan-Poulos/Peck shield settlement, foundation pit m-method FEM servo back-analysis, JGJ 120 base stability, and GB 50330 Bishop/Swedish slope stability with 1-click sync to Report Host.',
            'Upgraded Skill V2 declarative runtime, added the Geotechnical Deformation Diagnosis skill, and enforced the 84-probe AI Eval Gate in CI.'
          ]
        }
      ]
    }
  }
}

type ReleaseVersion = keyof typeof releaseHighlights

function hasHighlights(version: string): version is ReleaseVersion {
  return Object.hasOwn(releaseHighlights, version)
}

const detailsUrl = 'https://www.railwise.cn/products/railwise-ai/#download'

export function ReleaseHighlights({ focusModeEnabled = false }: { focusModeEnabled?: boolean }): ReactElement | null {
  const { i18n } = useTranslation()
  const [releaseVersion, setReleaseVersion] = useState<ReleaseVersion>()
  const [modalOpen, setModalOpen] = useState(false)

  useEffect(() => {
    let active = true
    void window.workwise?.getAppVersion?.().then(version => {
      if (!active || !hasHighlights(version)) return
      const seenKey = `railwise.release-highlights.${version}`
      try {
        if (localStorage.getItem(seenKey)) return
      } catch {
        // Some isolated desktop sessions cannot persist storage.
      }
      setReleaseVersion(version)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!modalOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modalOpen])

  if (!releaseVersion || focusModeEnabled) return null
  const chinese = (i18n.resolvedLanguage ?? i18n.language ?? '').startsWith('zh')
  const entry = releaseHighlights[releaseVersion]
  const title = chinese ? '本版更新' : "What's new"
  const description = entry[chinese ? 'zh' : 'en']
  const sections = entry.sections?.[chinese ? 'zh' : 'en']
  const details = chinese ? '查看更新说明' : 'Release notes'
  const dismiss = chinese ? '关闭本版更新' : 'Dismiss release highlights'

  const dismissHighlights = (): void => {
    try {
      localStorage.setItem(`railwise.release-highlights.${releaseVersion}`, '1')
    } catch {
      // The current session can still dismiss the announcement.
    }
    setModalOpen(false)
    setReleaseVersion(undefined)
  }

  return (
    <>
      <section data-testid="release-highlights-banner" aria-label={title} className="ds-no-drag flex min-h-[40px] shrink-0 items-center gap-2.5 border-b border-ds-border-muted bg-accent/5 px-3.5 py-1.5 text-[12px] text-ds-ink">
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent/12 px-2 py-0.5 text-[11px] font-semibold text-accent">
          <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{title} · {releaseVersion}</span>
        </span>
        <p className="min-w-0 flex-1 truncate text-ds-muted" title={description}>{description}</p>
        <button
          type="button"
          data-testid="release-highlights-open-modal"
          className="shrink-0 whitespace-nowrap rounded font-medium text-accent transition hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          onClick={() => setModalOpen(true)}
        >
          {details}
        </button>
        <button
          type="button"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label={dismiss}
          onClick={dismissHighlights}
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </section>

      {modalOpen ? (
        <div
          className="ds-no-drag fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(event) => {
            if (event.target === event.currentTarget) setModalOpen(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="release-highlights-modal-title"
            data-testid="release-highlights-modal"
            className="flex max-h-[82vh] w-full max-w-[580px] flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-elevated shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-ds-border-muted px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/12 text-accent">
                  <Sparkles className="h-4 w-4" />
                </span>
                <div>
                  <h2 id="release-highlights-modal-title" className="text-[15px] font-semibold text-ds-ink">
                    {chinese ? `RailWise AI v${releaseVersion} 更新说明` : `RailWise AI v${releaseVersion} Release Notes`}
                  </h2>
                  <p className="text-[11.5px] text-ds-muted">
                    {chinese ? '本版核心功能与体验改进一览' : 'Key improvements and highlights in this release'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={chinese ? '关闭弹窗' : 'Close dialog'}
                onClick={() => setModalOpen(false)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <p className="rounded-xl border border-ds-border-muted bg-ds-subtle/70 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ds-ink">
                {description}
              </p>

              {sections?.length ? (
                <div className="space-y-3">
                  {sections.map((section) => (
                    <div
                      key={section.title}
                      className="rounded-xl border border-ds-border-muted bg-ds-card px-4 py-3"
                    >
                      <h3 className="text-[13px] font-semibold text-ds-ink">{section.title}</h3>
                      <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-ds-muted">
                        {section.items.map((item) => (
                          <li key={item} className="flex items-start gap-2">
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ds-border-muted bg-ds-subtle/40 px-5 py-3">
              <button
                type="button"
                data-testid="release-highlights-external-link"
                onClick={() => void window.workwise?.openExternal?.(detailsUrl)}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent transition hover:underline underline-offset-2"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{chinese ? '前往官网查看完整日志' : 'View full changelog online'}</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="inline-flex h-8 items-center rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                >
                  {chinese ? '稍后再看' : 'Close'}
                </button>
                <button
                  type="button"
                  data-testid="release-highlights-modal-dismiss"
                  onClick={dismissHighlights}
                  className="inline-flex h-8 items-center rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105"
                >
                  {chinese ? '知道了，不再提示' : 'Got it'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
