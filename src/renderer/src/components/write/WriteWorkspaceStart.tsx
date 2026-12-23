import { useState, type ReactElement } from 'react'
import { Clock, Compass, FileInput, FilePenLine, FilePlus2, FileText, FolderOpen, ListTodo, PackageOpen, Presentation, RefreshCw, ShieldCheck, Sparkles, Target, TrainTrack } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import type { EngineeringSchemeTemplateKind } from '@shared/engineering-project-profile'

export const ENGINEERING_SCHEME_STARTER_PREFIX = '__RAILWISE_SCHEME__:'

export const RAILWISE_SCHEME_STARTERS: ReadonlyArray<{
  kind: EngineeringSchemeTemplateKind
  titleZh: string
  titleEn: string
  descZh: string
  descEn: string
  badgeZh: string
  badgeEn: string
}> = [
  {
    kind: 'di-bao-scheme',
    titleZh: '地铁保护区监测实施方案',
    titleEn: 'Metro Protection Zone Monitoring Scheme',
    descZh: '含保护等级、现行规范、测点统计、三级预警限值、公式与流程图',
    descEn: 'Protection grade, current standards, point tables, thresholds, formulas & workflow',
    badgeZh: '地保专项',
    badgeEn: 'Protection'
  },
  {
    kind: 'operational-scheme',
    titleZh: '运营期长期监测实施方案',
    titleEn: 'Operational Long-Term Monitoring Scheme',
    descZh: '含基准网联测、监测Ⅱ级水准 aBFFB、净空收敛及工后限值表',
    descEn: 'Datum check, Class II leveling aBFFB, convergence & operational limits',
    badgeZh: '运营期',
    badgeEn: 'Operational'
  },
  {
    kind: 'control-design-book',
    titleZh: '控制测量技术设计书',
    titleEn: 'Control Survey Technical Design Book',
    descZh: '含 CPI/CPII/精密水准布网、精度估算公式与外业平差流程',
    descEn: 'CPI/CPII/precision leveling design, accuracy formulas & adjustment workflow',
    badgeZh: '控制网',
    badgeEn: 'Control Net'
  }
]

const QUICK_TEMPLATES = [
  {
    id: 'blank',
    titleZh: '空白文档',
    titleEn: 'Blank document',
    descZh: '直接创建干净 Markdown 草稿',
    descEn: 'Start writing in a clean Markdown canvas',
    briefZh: '',
    briefEn: ''
  },
  {
    id: 'tech-spec',
    titleZh: '技术方案 / 实施报告',
    titleEn: 'Technical plan / report',
    descZh: '包含背景、目标、方案设计与验收标准',
    descEn: 'Background, goals, technical design, acceptance',
    briefZh: '工程技术方案与实施报告（含背景、方案架构、实施步骤与风险控制）',
    briefEn: 'Technical implementation plan covering context, architecture, rollout, and risks'
  },
  {
    id: 'weekly',
    titleZh: '工作周报 / 进度汇报',
    titleEn: 'Weekly progress report',
    descZh: '本周进展、关键指标、风险项与下周计划',
    descEn: 'Highlights, metrics, blockers, and next week plan',
    briefZh: '本周工作总结与下周工作计划（突出关键成果与待决问题）',
    briefEn: 'Weekly progress summary with key outcomes, risks, and next-week plan'
  },
  {
    id: 'meeting',
    titleZh: '会议纪要与行动项',
    titleEn: 'Meeting notes & actions',
    descZh: '议题结论、责任人与截止日期清单',
    descEn: 'Decisions, owners, and due-date checklist',
    briefZh: '项目评审会议纪要（含核心决议、风险跟踪与行动项清单）',
    briefEn: 'Structured meeting minutes with decisions and owner action items'
  }
] as const

export function WriteWorkspaceStart({
  busy = false,
  recentDocuments = [],
  onOpenRecent,
  onAskAssistant,
  onCreateDraft,
  onCreatePresentation,
  onImportDocument,
  onPickWorkspace,
  onRefreshWorkspace,
  workspaceName,
  workspacePathLabel
}: {
  busy?: boolean
  recentDocuments?: Array<{ path: string; label: string }>
  onOpenRecent?: (path: string) => void
  onAskAssistant: (prompt: string) => void
  onCreateDraft: (brief?: string) => void
  onCreatePresentation: (brief?: string) => void
  onImportDocument?: () => void
  onPickWorkspace: () => void
  onRefreshWorkspace: () => void
  workspaceName: string
  workspacePathLabel: string
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [goal, setGoal] = useState('')
  const [materials, setMaterials] = useState('')
  const [materialFiles, setMaterialFiles] = useState<WorkspaceEntry[]>([])
  const [materialPickerOpen, setMaterialPickerOpen] = useState(false)
  const [materialPickerBusy, setMaterialPickerBusy] = useState(false)
  const [materialPickerError, setMaterialPickerError] = useState('')
  const brief = [
    goal.trim() ? `${t('writeStartGoalLabel')}: ${goal.trim()}` : '',
    materials.trim() ? `${t('writeStartMaterialsLabel')}: ${materials.trim()}` : ''
  ].filter(Boolean).join('\n')
  const outlinePrompt = `${t('writeStartOutlinePrompt')}\n\n${brief || t('writeStartClarifyPrompt')}`
  const openMaterialPicker = async (): Promise<void> => {
    if (materialPickerBusy) return
    setMaterialPickerOpen(true)
    setMaterialPickerBusy(true)
    setMaterialPickerError('')
    try {
      const rootPath = workspacePathLabel
      const queue: Array<{ path?: string; depth: number }> = [{ depth: 0 }]
      const files: WorkspaceEntry[] = []
      const visited = new Set<string>()
      while (queue.length && visited.size < 120) {
        const current = queue.shift()!
        const result = await window.workwise.listWorkspaceDirectory({ workspaceRoot: rootPath, path: current.path })
        if (!result.ok) throw new Error(result.message)
        if (visited.has(result.root)) continue
        visited.add(result.root)
        for (const entry of result.entries) {
          if (entry.type === 'directory' && current.depth < 3) queue.push({ path: entry.path, depth: current.depth + 1 })
          else if (entry.type === 'file' && /\.(md|markdown|txt|docx|pdf|csv|xlsx|pptx)$/i.test(entry.name)) files.push(entry)
        }
      }
      setMaterialFiles(files.sort((left, right) => left.path.localeCompare(right.path)))
    } catch (error) {
      setMaterialPickerError(error instanceof Error ? error.message : String(error))
    } finally {
      setMaterialPickerBusy(false)
    }
  }
  const selectMaterial = (path: string): void => {
    if (!path) return
    const reference = `@${path}`
    setMaterials((current) => current.split('\n').some((line) => line.trim() === reference)
      ? current
      : [current.trim(), reference].filter(Boolean).join('\n'))
    setMaterialPickerOpen(false)
  }
  return (
    <div className="write-start-shell relative h-full min-h-[420px] overflow-auto rounded-[20px] bg-[linear-gradient(180deg,rgba(255,255,255,0.88),rgba(248,250,252,0.72))] px-5 py-6 dark:bg-[linear-gradient(180deg,rgba(255,255,255,0.05),rgba(255,255,255,0.02))] sm:px-8">
      <div className="write-start-grid mx-auto grid w-full max-w-5xl gap-6">
        <section className="min-w-0 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-accent/15 bg-accent/10 px-3 py-1 text-[12px] font-semibold text-accent">
              <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
              <span>{t('writeStudio')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={onRefreshWorkspace} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink">
                <RefreshCw className="h-3.5 w-3.5 shrink-0" />{t('writeStartRefresh')}
              </button>
              <button type="button" onClick={onPickWorkspace} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink" title={workspacePathLabel}>
                <FolderOpen className="h-3.5 w-3.5 shrink-0" /><span className="max-w-[140px] truncate">{workspaceName}</span>
              </button>
            </div>
          </div>

          <div>
            <h2 className="text-[clamp(1.55rem,2.6vw,2.1rem)] font-semibold leading-tight text-ds-ink">
              {t('writeStartTitle')}
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-6 text-ds-muted">
              {t('writeStartSub')}
            </p>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-ds-muted">
                {zh ? 'RailWise 工程方案模板（含规范校验与空白签署栏）' : 'RailWise Engineering Scheme Starters'}
              </span>
            </div>
            <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(195px,1fr))]">
              {RAILWISE_SCHEME_STARTERS.map((scheme) => {
                const SchemeIcon = scheme.kind === 'di-bao-scheme'
                  ? ShieldCheck
                  : scheme.kind === 'operational-scheme'
                    ? TrainTrack
                    : Compass
                return (
                  <button
                    key={scheme.kind}
                    type="button"
                    disabled={busy}
                    data-testid={`write-scheme-starter-${scheme.kind}`}
                    onClick={() => onCreateDraft(`${ENGINEERING_SCHEME_STARTER_PREFIX}${scheme.kind}`)}
                    className="group flex flex-col items-start rounded-xl border border-accent/25 bg-accent/[0.04] px-3.5 py-3 text-left transition hover:border-accent/60 hover:bg-accent/[0.08] disabled:opacity-50"
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <SchemeIcon className="h-4 w-4 shrink-0 text-accent" />
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/12 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                        {zh ? scheme.badgeZh : scheme.badgeEn}
                      </span>
                    </span>
                    <span className="mt-2 block text-[13px] font-semibold leading-5 text-ds-ink group-hover:text-accent">
                      {zh ? scheme.titleZh : scheme.titleEn}
                    </span>
                    <span className="mt-1 text-[11.5px] leading-4 text-ds-muted">
                      {zh ? scheme.descZh : scheme.descEn}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="write-start-templates-grid grid gap-2.5">
            {QUICK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={busy}
                onClick={() => onCreateDraft(zh ? tpl.briefZh : tpl.briefEn)}
                className="group flex flex-col items-start rounded-xl border border-ds-border-muted bg-ds-card/85 px-3.5 py-3 text-left transition hover:border-accent/40 hover:bg-ds-card disabled:opacity-50"
              >
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ds-ink group-hover:text-accent">
                  <FilePenLine className="h-3.5 w-3.5 text-accent" />
                  {zh ? tpl.titleZh : tpl.titleEn}
                </span>
                <span className="mt-1 text-[11.5px] leading-4 text-ds-faint">
                  {zh ? tpl.descZh : tpl.descEn}
                </span>
              </button>
            ))}
          </div>

          <div className="grid gap-3 rounded-2xl border border-ds-border-muted bg-ds-card/75 p-4">
            <label className="grid gap-1">
              <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ds-muted"><Target className="h-3.5 w-3.5 text-accent" />{t('writeStartGoalLabel')}</span>
              <input value={goal} onChange={(event) => setGoal(event.target.value)} placeholder={t('writeStartGoalPlaceholder')} className="h-9 rounded-xl border border-ds-border-muted bg-ds-main/70 px-3 text-[13px] text-ds-ink outline-none transition focus:border-accent/50" />
            </label>
            <label className="grid gap-1">
              <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ds-muted"><PackageOpen className="h-3.5 w-3.5 text-violet-500" />{t('writeStartMaterialsLabel')}</span>
              <textarea value={materials} onChange={(event) => setMaterials(event.target.value)} placeholder={t('writeStartMaterialsPlaceholder')} rows={2} className="resize-none rounded-xl border border-ds-border-muted bg-ds-main/70 px-3 py-2 text-[13px] leading-5 text-ds-ink outline-none transition focus:border-accent/50" />
              <button type="button" onClick={() => void openMaterialPicker()} disabled={materialPickerBusy || !workspacePathLabel} className="inline-flex h-7 w-fit shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-ds-border px-2.5 text-[11px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"><FileText className="h-3.5 w-3.5 shrink-0" />{t('writeStartChooseMaterials')}</button>
              {materialPickerOpen ? <div className="grid gap-2 border-t border-ds-border-muted pt-2">
                {materialPickerBusy ? <span className="text-[12px] text-ds-muted">{t('writeStartLoadingMaterials')}</span> : null}
                {materialPickerError ? <span role="alert" className="text-[12px] text-red-600">{materialPickerError}</span> : null}
                {!materialPickerBusy && !materialPickerError && materialFiles.length === 0 ? <span className="text-[12px] text-ds-muted">{t('writeStartNoMaterials')}</span> : null}
                {materialFiles.length > 0 ? <select aria-label={t('writeStartChooseMaterials')} defaultValue="" onChange={(event) => selectMaterial(event.target.value)} className="h-8 min-w-0 rounded-md border border-ds-border-muted bg-ds-card px-2 text-[12px] text-ds-ink">
                  <option value="" disabled>{t('writeStartSelectMaterial')}</option>
                  {materialFiles.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
                </select> : null}
              </div> : null}
            </label>
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" disabled={busy} onClick={() => onAskAssistant(outlinePrompt)} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-accent px-4 text-[13px] font-semibold text-white transition hover:brightness-110 disabled:opacity-50">
                <ListTodo className="h-4 w-4 shrink-0" strokeWidth={1.9} />{t('writeStartOutlineAction')}
              </button>
              <button type="button" disabled={busy || !materials.trim()} onClick={() => onAskAssistant(`${t('writeStartFromMaterialsPrompt')}\n\n${brief}`)} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-45">
                <PackageOpen className="h-3.5 w-3.5 shrink-0" />{t('writeStartFromMaterialsAction')}
              </button>
              <button type="button" disabled={busy} onClick={() => onCreateDraft(brief)} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50">
                <FilePlus2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-300" />{t('writeStartDraftAction')}
              </button>
              <button type="button" disabled={busy} onClick={() => onCreatePresentation(brief)} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50">
                <Presentation className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-300" />
                {t('writeGeneratePpt', { defaultValue: zh ? '生成 PPT' : 'Generate PPT' })}
              </button>
            </div>
          </div>
        </section>

        <aside className="min-w-0 space-y-4">
          <div className="rounded-2xl border border-ds-border-muted bg-ds-card/85 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[13px] font-semibold text-ds-ink">
                <Clock className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="truncate">{zh ? '最近文档' : 'Recent documents'}</span>
              </span>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                {t('writeStartReadyLabel')}
              </span>
            </div>
            <div className="mt-3 space-y-1">
              {recentDocuments.length > 0 && onOpenRecent ? (
                recentDocuments.slice(0, 8).map((doc) => (
                  <button
                    key={doc.path}
                    type="button"
                    data-testid="write-file-item"
                    onClick={() => onOpenRecent(doc.path)}
                    title={doc.path}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ds-ink transition hover:bg-ds-hover"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
                    <span className="min-w-0 flex-1 truncate">{doc.label}</span>
                  </button>
                ))
              ) : (
                <p className="py-4 text-center text-[12px] text-ds-faint">
                  {zh ? '从左侧目录打开文档，或点击左侧模板立即开始写作。' : 'Open a file from the sidebar or start from a template.'}
                </p>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-ds-border-muted bg-ds-card/85 p-4">
            <div className="text-[12.5px] font-semibold text-ds-ink">
              {zh ? '快捷起步' : 'Quick actions'}
            </div>
            <p className="mt-1 text-[11.5px] leading-5 text-ds-muted">
              {zh
                ? '直接导入已有 Word / PDF 文档进入排版精修，或新建空白草稿开始写作。'
                : 'Import an existing Word / PDF document for AI editing, or start from a blank page.'}
            </p>
            <div className="mt-3 flex flex-col gap-2">
              {onImportDocument ? (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="write-start-import-doc"
                  onClick={onImportDocument}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:border-accent/40 hover:bg-ds-hover disabled:opacity-50"
                >
                  <FileInput className="h-3.5 w-3.5 text-accent" />
                  <span>{zh ? '导入 Word / PDF 文档' : 'Import Word / PDF'}</span>
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy}
                onClick={() => onCreateDraft('')}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent/10 px-3 text-[12px] font-medium text-accent transition hover:bg-accent/15 disabled:opacity-50"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>{zh ? '新建空白文档' : 'New blank document'}</span>
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
