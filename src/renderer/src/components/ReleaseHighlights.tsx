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
    zh: '全面修复并升级 macOS/Windows 电脑操控（CUA Driver）体验：新增输入框一键入口与首次启用四步拖拽权限向导（支持直接按住应用图标拖入系统设置、自动置顶防遮挡、失效权限一键重置与实机子进程自检），全面对齐 cua-driver 0.76.1 全套协议参数，支持智能后台→短暂前置自动升级、已授权应用免重复弹窗，以及 Cmd+Shift+Esc / 双按 Esc / 动鼠标随时接管急停。',
    en: 'Major Computer Use (CUA Driver) reliability & onboarding overhaul: one-click composer button and 4-step drag-to-System-Settings macOS permission wizard with auto-pinning, stale TCC reset, and live subprocess self-test; full cua-driver 0.76.1 strict schema alignment, smart background-to-foreground fallback, smoother per-app authorization, and Cmd+Shift+Esc / double-Esc / physical mouse takeover emergency stop.'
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
