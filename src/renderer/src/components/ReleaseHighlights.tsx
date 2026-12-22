import { useEffect, useState } from 'react'
import { ArrowUpCircle, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const releaseHighlights = {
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
    zh: '全面适配 DeepSeek-V4.1-Flash-1214，新增 CUA Driver 自主操控电脑能力：支持按需托管安装、持久脚本模式（cua_run_code）、辅助功能树增量差分省 Token、按应用粒度图标授权、桌面目标窗口高亮边框与对话区实时小窗急停接管。',
    en: 'Full DeepSeek-V4.1-Flash-1214 support plus native CUA Driver computer use: on-demand verified driver install, persistent cua_run_code sandbox, incremental accessibility-tree diffs, per-app icon authorization, target window highlight overlay, and live preview with one-click emergency stop.'
  },
  '0.6.3': {
    zh: '电脑操控（CUA Driver）全面升级：内置零下载 MIT 签名驱动（cua-driver 0.76.1），输入框新增一键状态开关与「后台静默 / 前台虚拟鼠标」切换，支持直接拖入应用图标完成 macOS 系统权限授权；桌面虚拟光标升级为跨步记忆 + 虚线拖拽轨迹 + 实时动作标签，并新增窗口分屏排版、剪贴板协同、浏览器脚本注入硬护栏、交互循环防误拦截与缓存友好型截图精简。',
    en: 'Major Computer Use (CUA Driver) upgrade: zero-download bundled signed driver (cua-driver 0.76.1), one-click composer toggle with Background vs. Foreground Virtual Cursor modes, drag-to-System-Settings macOS permission onboarding, persistent virtual cursor with drag trajectory & live mirror, window tiling & clipboard tools, browser script-injection guardrails, storm-free observe-act loops, and cache-aware screenshot pruning.'
  },
  '0.6.4': {
    zh: '电脑操控（CUA）跨平台实机可用性全面跃升：Windows 原生桌面驱动与多笔连续作画、macOS Retina 2× 坐标对齐与远程桌面可见 HUD、CUA 轮次强制切换原生视觉模型并剔除浮窗干扰按笔画区校验、BrowserSkill 0.7.1 升级，以及 402 余额不足/401 密钥无效等中文错误直达提示。',
    en: 'Cross-platform Computer Use (CUA) reliability overhaul: native Windows desktop pointer & multi-stroke drawing, macOS Retina 2x coordinate parity & remote-desktop-visible HUD, automatic DeepSeek vision upgrade on CUA turns with HUD-masked stroke ROI verification, BrowserSkill 0.7.1, and actionable localized 402/401/429 error banners.'
  },
  '0.7.0': {
    zh: '全栈大版本升级：PPT Master 8.0 与全部内置技能/插件/受管工具同步至上游最新稳定版；写作工作台升级 Paged.js 出版级排版、词级修订追踪、大纲拖拽、可视化表格与引用溯源；设计画布升级多选对齐、CAD 高清矢量底图与 OSNAP 捕捉、AI 视觉自检及跨工作区测点联动；测量与监测内业全面重构稀疏 CPIII 严密平差、Baarda DIA/IGG-III/HVCE、3D GNSS 联合平差、非线性七参/高斯改化/三维线元 LandXML 1.2、多模型双向预测、Peck 沉降槽/地铁限界/TQI、穿越快报与三色消警闭环。',
    en: 'Major v0.7.0 release: PPT Master 8.0 and full upstream sync across bundled skills, marketplace plugins, and managed runtimes; next-gen Writing studio (Paged.js print export, word-level track changes, outline drag, visual table editor, citation popover); CAD-grade Design canvas (multi-select/align, high-DPI DXF underlay + OSNAP, VLM visual critic, SurveyPointManifest cross-workspace bridge); and flagship Survey & Monitoring overhaul (sparse Schur/RCM/Skyline CPIII adjustment, Baarda DIA/IGG-III/HVCE, 3D GNSS combined adjustment, nonlinear 7-param/Gauss reduction/3D alignment LandXML 1.2, 7-model bidirectional forecast, Peck trough/clearance/TQI, crossing express, and 3-color alarm/clearance ledger).'
  }
} satisfies Record<string, { zh: string; en: string }>

type ReleaseVersion = keyof typeof releaseHighlights

function hasHighlights(version: string): version is ReleaseVersion {
  return Object.hasOwn(releaseHighlights, version)
}
const detailsUrl = 'https://www.railwise.cn/products/railwise-ai/#download'

export function ReleaseHighlights() {
  const { i18n } = useTranslation()
  const [releaseVersion, setReleaseVersion] = useState<ReleaseVersion>()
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

  if (!releaseVersion) return null
  const chinese = (i18n.resolvedLanguage ?? i18n.language ?? '').startsWith('zh')
  const title = chinese ? '本版更新' : 'What’s new'
  const description = releaseHighlights[releaseVersion][chinese ? 'zh' : 'en']
  const details = chinese ? '查看更新说明' : 'Release notes'
  const dismiss = chinese ? '关闭本版更新' : 'Dismiss release highlights'
  const dismissHighlights = (): void => {
    try {
      localStorage.setItem(`railwise.release-highlights.${releaseVersion}`, '1')
    } catch {
      // The current session can still dismiss the announcement.
    }
    setReleaseVersion(undefined)
  }
  return (
    <section aria-label={title} className="ds-no-drag flex min-h-[40px] shrink-0 items-center gap-2.5 border-b border-ds-border-muted bg-accent/5 px-3.5 py-1.5 text-[12px] text-ds-ink">
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent/12 px-2 py-0.5 text-[11px] font-semibold text-accent">
        <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>{title} · {releaseVersion}</span>
      </span>
      <p className="min-w-0 flex-1 truncate text-ds-muted" title={description}>{description}</p>
      <button type="button" className="shrink-0 whitespace-nowrap font-medium text-accent transition hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded" onClick={() => void window.workwise.openExternal(detailsUrl)}>{details}</button>
      <button type="button" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40" aria-label={dismiss} onClick={dismissHighlights}>
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </section>
  )
}
