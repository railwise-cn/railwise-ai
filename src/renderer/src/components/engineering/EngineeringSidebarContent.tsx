import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  Activity,
  Archive,
  ArchiveRestore,
  Bot,
  Check,
  Compass,
  Database,
  FolderKanban,
  FolderOpen,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { engineeringTaskLabel } from './engineering-task-types'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import type { NormalizedThread } from '../../agent/types'
import { workspaceLabelFromPath } from '../../lib/workspace-label'
import { useChatStore } from '../../store/chat-store'
import { SidebarIconButton } from '../sidebar/SidebarPrimitives'
import { AccessibleSelect } from '../ui/AccessibleSelect'
import { surveyRuntimeErrorText } from './survey-diagnostic-text'
import {
  ENGINEERING_SURVEY_TIERS,
  type EngineeringSurveyTierId
} from './engineering-scenario-catalog'
import {
  activeEngineeringProjectId,
  dispatchEngineeringAiOpen,
  dispatchEngineeringProjectCreate,
  dispatchEngineeringProjectOpen,
  ENGINEERING_PROJECT_TEMPLATES,
  getPreferredEngineeringThreadId,
  setActiveEngineeringProject,
  setPreferredEngineeringThreadId,
  type EngineeringProjectTemplatePreset
} from './engineering-project-navigation'

type EngineeringProject = {
  id: string
  name: string
  taskType?: string
  monitoringType: string
  unit: string
  workspace: string
  archived?: boolean
  revision: number
  updatedAt: string
}

type Props = {
  workspaceRoot: string
  runtimeReady: boolean
}

function workspaceFolderLabel(path: string, isZh = true): string {
  const normalized = path.replace(/[\\/]+$/, '')
  if (!normalized) return '—'
  const resolved = workspaceLabelFromPath(normalized)
  if (resolved === 'default') return isZh ? '默认工作区' : 'Default workspace'
  return resolved
}

async function loadEngineeringProjects(translate: (key: string, options?: Record<string, unknown>) => string): Promise<EngineeringProject[]> {
  const response = await rendererRuntimeClient.runtimeRequest('/v1/engineering/projects')
  if (!response.ok) {
    throw new Error(translate('engineeringProjectsReadError', { status: response.status }))
  }
  return (JSON.parse(response.body) as { projects?: EngineeringProject[] }).projects ?? []
}

function formatUpdatedAt(value: string, locale: string, fallback: string): string {
  const time = Date.parse(value)
  if (Number.isNaN(time)) return fallback
  return new Date(time).toLocaleDateString(locale.startsWith('zh') ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric' })
}

function formatProjectSubThreadDisplay(
  thread: NormalizedThread,
  index: number,
  projectName: string,
  locale: string,
  isZh: boolean
): { label: string; meta: string; fullTitle: string } {
  const rawTitle = (thread.title ?? '').trim()
  const escapedProject = projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const strippedTitle = rawTitle
    .replace(new RegExp(`^Survey\\s+AI\\s*·\\s*${escapedProject}\\s*(?:[·—–-]\\s*)?`, 'i'), '')
    .replace(/^Survey\s+AI\s*·\s*/i, '')
    .trim()
  const isGenericTitle = !strippedTitle || strippedTitle === projectName
  const count = typeof thread.messageCount === 'number' ? thread.messageCount : null
  const dateTag = formatUpdatedAt(thread.updatedAt, locale, '')
  const label = !isGenericTitle
    ? strippedTitle
    : count === 0
      ? (isZh ? `新对话 #${index + 1}` : `New chat #${index + 1}`)
      : (isZh ? `会话 #${index + 1}` : `Chat #${index + 1}`)
  const metaParts: string[] = []
  if (count !== null && count > 0) metaParts.push(isZh ? `${count}条` : `${count}`)
  if (dateTag) metaParts.push(dateTag)
  const meta = metaParts.join(' · ')
  const fullTitle = meta ? `${label} (${meta})` : label
  return { label, meta, fullTitle }
}

function collapseRedundantEmptyEngineeringThreads(
  threads: NormalizedThread[],
  activeThreadId: string | null
): NormalizedThread[] {
  const byProject = new Map<string, NormalizedThread[]>()
  for (const thread of threads) {
    if (!thread.projectId) continue
    byProject.set(thread.projectId, [...(byProject.get(thread.projectId) ?? []), thread])
  }
  const hidden = new Set<string>()
  for (const group of byProject.values()) {
    const empty = group.filter((thread) => thread.messageCount === 0)
    const activeEmpty = empty.find((thread) => thread.id === activeThreadId)
    const hasRealOrUncertainHistory = group.some((thread) => thread.messageCount !== 0)
    const keep = activeEmpty ?? (hasRealOrUncertainHistory ? undefined : empty[0])
    for (const thread of empty) {
      if (thread.id !== keep?.id) hidden.add(thread.id)
    }
  }
  return hidden.size === 0 ? threads : threads.filter((thread) => !hidden.has(thread.id))
}

function templateDisplayName(template: EngineeringProjectTemplatePreset, isZh: boolean): { title: string; badge: string } {
  if (!isZh) {
    return {
      title: template.nameEn ?? template.name,
      badge: template.badgeEn ?? template.standardCode ?? template.unit
    }
  }
  return {
    title: template.name,
    badge: template.badgeZh ?? template.standardCode ?? template.unit
  }
}

export function EngineeringSidebarContent({ workspaceRoot, runtimeReady }: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const threads = useChatStore((state) => state.threads)
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const setRoute = useChatStore((state) => state.setRoute)
  const selectThread = useChatStore((state) => state.selectThread)
  const chooseWorkspace = useChatStore((state) => state.chooseWorkspace)
  const codeWorkspaceRoots = useChatStore((state) => state.codeWorkspaceRoots)
  const [projects, setProjects] = useState<EngineeringProject[]>([])
  const [activeProjectId, setActiveProjectId] = useState(() => activeEngineeringProjectId())
  const [loading, setLoading] = useState(false)
  const [mutatingProjectId, setMutatingProjectId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [templateTierFilter, setTemplateTierFilter] = useState<'all' | EngineeringSurveyTierId>('all')
  const [showArchived, setShowArchived] = useState(false)
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null)
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!runtimeReady) {
      setProjects([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const next = await loadEngineeringProjects(t)
      setProjects(next)
      setActiveProjectId(activeEngineeringProjectId())
    } catch {
      setError(t('engineeringProjectsReadError', { status: 'unknown' }))
    } finally {
      setLoading(false)
    }
  }, [runtimeReady, t])

  useEffect(() => {
    void refresh()
  }, [refresh, workspaceRoot])

  useEffect(() => {
    const syncProjects = (): void => { void refresh() }
    const syncSelection = (): void => setActiveProjectId(activeEngineeringProjectId())
    window.addEventListener('workwise:engineering-projects-changed', syncProjects)
    window.addEventListener('workwise:engineering-open-project', syncSelection)
    window.addEventListener('workwise:engineering-active-project-changed', syncSelection)
    return () => {
      window.removeEventListener('workwise:engineering-projects-changed', syncProjects)
      window.removeEventListener('workwise:engineering-open-project', syncSelection)
      window.removeEventListener('workwise:engineering-active-project-changed', syncSelection)
    }
  }, [refresh])

  const allWorkspaceProjects = useMemo(
    () => projects
      .filter((project) => project.workspace === workspaceRoot)
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
    [projects, workspaceRoot]
  )

  const archivedCount = useMemo(
    () => allWorkspaceProjects.filter((project) => project.archived === true).length,
    [allWorkspaceProjects]
  )

  const workspaceProjects = useMemo(
    () => allWorkspaceProjects.filter((project) => (showArchived ? true : project.archived !== true)),
    [allWorkspaceProjects, showArchived]
  )

  const knownWorkspaces = useMemo(() => {
    const roots = new Set<string>()
    if (workspaceRoot) roots.add(workspaceRoot)
    for (const root of codeWorkspaceRoots) {
      if (root) roots.add(root)
    }
    for (const project of projects) {
      if (project.workspace) roots.add(project.workspace)
    }
    return [...roots]
  }, [codeWorkspaceRoots, projects, workspaceRoot])

  const engineeringThreads = useMemo(
    () => collapseRedundantEmptyEngineeringThreads(
      threads
        .filter((thread) => thread.domain === 'engineering' && thread.workspace === workspaceRoot && thread.archived !== true)
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
      activeThreadId
    ),
    [activeThreadId, threads, workspaceRoot]
  )

  const switchToKnownWorkspace = async (nextWorkspace: string): Promise<void> => {
    if (!nextWorkspace || nextWorkspace === workspaceRoot) return
    try {
      const saved = await rendererRuntimeClient.setSettings({ workspaceRoot: nextWorkspace })
      useChatStore.setState({
        workspaceRoot: saved.workspaceRoot,
        workspaceLabel: workspaceFolderLabel(saved.workspaceRoot)
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRenameSubmit = async (project: EngineeringProject): Promise<void> => {
    const trimmed = renameDraft.trim()
    if (!trimmed || trimmed === project.name) {
      setRenamingProjectId(null)
      return
    }
    setMutatingProjectId(project.id)
    setError(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        `/v1/engineering/projects/${encodeURIComponent(project.id)}`,
        'PATCH',
        JSON.stringify({
          expectedRevision: project.revision,
          name: trimmed
        })
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      setRenamingProjectId(null)
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setMutatingProjectId(null)
    }
  }

  const handleToggleArchive = async (project: EngineeringProject): Promise<void> => {
    setMutatingProjectId(project.id)
    setMenuProjectId(null)
    setError(null)
    try {
      const nextArchived = project.archived !== true
      const response = await rendererRuntimeClient.runtimeRequest(
        `/v1/engineering/projects/${encodeURIComponent(project.id)}`,
        'PATCH',
        JSON.stringify({
          expectedRevision: project.revision,
          archived: nextArchived
        })
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (nextArchived && activeProjectId === project.id) {
        const remaining = allWorkspaceProjects.find((item) => item.id !== project.id && item.archived !== true)
        if (remaining) dispatchEngineeringProjectOpen(remaining.id)
        else setActiveEngineeringProject('')
      }
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setMutatingProjectId(null)
    }
  }

  const handleDeleteProject = async (project: EngineeringProject): Promise<void> => {
    setMutatingProjectId(project.id)
    setConfirmDeleteProjectId(null)
    setMenuProjectId(null)
    setError(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        `/v1/engineering/projects/${encodeURIComponent(project.id)}`,
        'DELETE',
        JSON.stringify({
          expectedRevision: project.revision
        })
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (activeProjectId === project.id) {
        const remaining = allWorkspaceProjects.find((item) => item.id !== project.id && item.archived !== true)
        if (remaining) dispatchEngineeringProjectOpen(remaining.id)
        else {
          setActiveEngineeringProject('')
          window.dispatchEvent(new CustomEvent('workwise:engineering-open-project'))
        }
      }
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setMutatingProjectId(null)
    }
  }

  return (
    <div className="ds-no-drag flex min-h-0 flex-1 flex-col px-1" data-testid="engineering-sidebar-content">
      {/* Workspace Directory Switcher */}
      <div className="mx-1.5 mb-1.5 flex items-center gap-1 rounded-lg border border-ds-border-muted bg-ds-main/60 px-2 py-1.5">
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.75} />
        {knownWorkspaces.length > 1 ? (
          <div className="min-w-0 flex-1">
            <AccessibleSelect
              ariaLabel={isZh ? '切换工程工作区目录' : 'Switch engineering workspace'}
              testId="engineering-sidebar-workspace-select"
              value={workspaceRoot}
              onChange={(nextRoot) => void switchToKnownWorkspace(nextRoot)}
              options={knownWorkspaces.map((root) => {
                const count = projects.filter((item) => item.workspace === root && item.archived !== true).length
                return {
                  value: root,
                  label: `${workspaceFolderLabel(root, isZh)} (${count})`
                }
              })}
              className="h-7 border-0 bg-transparent px-1 text-[11.5px] font-medium shadow-none"
            />
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ds-ink" title={workspaceRoot}>
            {workspaceFolderLabel(workspaceRoot, isZh)}
          </span>
        )}
        <button
          type="button"
          onClick={() => void chooseWorkspace({ createThreadAfter: false, selectThreadAfter: false })}
          title={workspaceRoot ? t('changeWorkspace') : t('selectWorkspace')}
          className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        >
          {isZh ? '换目录' : 'Browse'}
        </button>
      </div>

      {/* Header & Actions */}
      <div className="flex min-h-[36px] flex-wrap items-center justify-between gap-y-1 px-2 pb-1 pt-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-ds-faint">
          <FolderKanban className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.8} />
          <span className="truncate font-medium text-ds-muted">{t('engineeringProjects')}</span>
          <span className="tabular-nums text-[11px] text-ds-faint">{workspaceProjects.length}</span>
          {archivedCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowArchived((value) => !value)}
              className={`shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] transition ${
                showArchived ? 'bg-accent/15 text-accent' : 'bg-ds-main text-ds-faint hover:text-ds-ink'
              }`}
            >
              {isZh ? `归档 ${archivedCount}` : `Archived ${archivedCount}`}
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={!runtimeReady}
            onClick={() => setTemplatesOpen((value) => !value)}
            title={isZh ? '按专业场景模板新建工程' : 'Create from scenario template'}
            className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition disabled:opacity-45 ${
              templatesOpen
                ? 'bg-accent/15 text-accent'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
          >
            <Plus className="h-3 w-3" strokeWidth={2} />
            <span>{isZh ? '模板' : 'Templates'}</span>
          </button>
          <SidebarIconButton
            onClick={() => void refresh()}
            disabled={!runtimeReady}
            active={loading}
            className="h-7 w-7"
            title={t('engineeringRefreshProjects')}
            ariaLabel={t('engineeringRefreshProjects')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.8} />
          </SidebarIconButton>
        </div>
      </div>

      {/* Scenario Quick-Create Templates (3 Tiers x 12 Engineering Scenarios) */}
      {runtimeReady && templatesOpen ? (
        <div className="mx-1.5 mb-2 rounded-lg border border-ds-border-muted bg-ds-main/50 p-2" data-testid="engineering-project-templates">
          <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium text-ds-faint">
            <span>{isZh ? '按层级与工程场景新建（全行业通用）' : 'New project by survey tier & scenario'}</span>
            <button
              type="button"
              onClick={() => setTemplatesOpen(false)}
              className="rounded p-0.5 text-ds-faint hover:text-ds-ink"
              aria-label={t('close')}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="mb-1.5 flex flex-wrap gap-1" data-testid="engineering-sidebar-tier-tabs">
            {(
              [
                ['all', isZh ? '全部' : 'All'],
                ...ENGINEERING_SURVEY_TIERS.map((tier) => [tier.id, isZh ? tier.shortZh : tier.shortEn] as const)
              ] as const
            ).map(([tierId, tierLabel]) => (
              <button
                key={tierId}
                type="button"
                onClick={() => setTemplateTierFilter(tierId)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                  templateTierFilter === tierId
                    ? 'bg-accent text-white'
                    : 'bg-ds-card text-ds-muted hover:text-ds-ink'
                }`}
              >
                {tierLabel}
              </button>
            ))}
          </div>
          <div className="grid max-h-64 grid-cols-1 gap-1 overflow-y-auto pr-0.5">
            {ENGINEERING_PROJECT_TEMPLATES.filter(
              (template) => templateTierFilter === 'all' || template.surveyTier === templateTierFilter
            ).map((template) => {
              const label = templateDisplayName(template, isZh)
              return (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => {
                    setTemplatesOpen(false)
                    dispatchEngineeringProjectCreate(template)
                  }}
                  className="flex flex-col items-start gap-1 rounded-md border border-transparent bg-ds-card px-2.5 py-1.5 text-left transition hover:border-accent/40 hover:bg-ds-hover"
                >
                  <span className="w-full text-[12px] font-medium leading-snug text-ds-ink">{label.title}</span>
                  <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                    {label.badge}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {error ? (
          <div role="alert" className="mx-1 my-2 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-2 text-[11px] leading-4 text-red-700 dark:text-red-200">
            {surveyRuntimeErrorText(error, i18n.language)}
          </div>
        ) : null}
        {!runtimeReady ? (
          <div className="mx-1 mt-1 flex items-center gap-2 rounded-lg border border-dashed border-ds-border-muted px-2.5 py-3 text-[11.5px] leading-5 text-ds-faint">
            <Database className="h-4 w-4 shrink-0" strokeWidth={1.7} />
            <span>{t('engineeringRuntimeHint')}</span>
          </div>
        ) : workspaceProjects.length === 0 && !loading && !error ? (
          <div className="mx-1 mt-1 rounded-lg border border-dashed border-ds-border-muted px-2.5 py-3 text-[11.5px] leading-5 text-ds-faint">
            {isZh ? '当前工作区尚无内业任务，可在右侧主画布按专业场景一键启动。' : 'No survey tasks yet. Start from a scenario card in the main workspace.'}
          </div>
        ) : null}
        <div className="space-y-0.5">
          {workspaceProjects.map((project) => {
            const active = project.id === activeProjectId
            const isRenaming = renamingProjectId === project.id
            const isMenuOpen = menuProjectId === project.id
            const isConfirmingDelete = confirmDeleteProjectId === project.id
            const isMutating = mutatingProjectId === project.id
            return (
              <div key={project.id} className="relative">
                {isRenaming ? (
                  <div className="flex items-center gap-1 rounded-lg border border-accent/50 bg-ds-card px-2 py-1.5">
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void handleRenameSubmit(project)
                        if (event.key === 'Escape') setRenamingProjectId(null)
                      }}
                      className="ds-inline-field min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-[12px] font-medium text-ds-ink outline-none"
                    />
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => void handleRenameSubmit(project)}
                      className="rounded p-1 text-accent hover:bg-accent/10"
                      aria-label={isZh ? '保存名称' : 'Save name'}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingProjectId(null)}
                      className="rounded p-1 text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
                      aria-label={t('cancel')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : isConfirmingDelete ? (
                  <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-2.5 py-2 text-[11px]">
                    <div className="font-medium text-red-700 dark:text-red-200">
                      {isZh ? `确认移除项目「${project.name}」？` : `Remove project "${project.name}"?`}
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-ds-muted">
                      {isZh ? '磁盘原始数据与历史成果文件将安全保留。' : 'Raw source files and exported deliverables on disk are preserved.'}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteProjectId(null)}
                        className="shrink-0 whitespace-nowrap rounded border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted hover:text-ds-ink"
                      >
                        {t('cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={isMutating}
                        onClick={() => void handleDeleteProject(project)}
                        className="shrink-0 whitespace-nowrap rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {isZh ? '确认移除' : 'Remove'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`group flex min-h-[42px] w-full min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 transition ${
                      active
                        ? 'bg-[var(--ds-sidebar-row-active)] text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
                        : 'text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        const projectThreads = engineeringThreads.filter((thread) => thread.projectId === project.id)
                        const preferredId = getPreferredEngineeringThreadId(project.id)
                        const preferredThread = preferredId
                          ? projectThreads.find((thread) => thread.id === preferredId)
                          : undefined
                        const targetThread = preferredThread ?? projectThreads[0]
                        if (targetThread) void selectThread(targetThread.id)
                        dispatchEngineeringProjectOpen(project.id)
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      aria-current={active ? 'page' : undefined}
                    >
                      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${active ? 'bg-accent/14 text-accent' : 'bg-ds-main/80 text-ds-faint group-hover:text-accent'}`}>
                        {(project.taskType ?? project.monitoringType) === 'deformation' || (project.taskType ?? project.monitoringType) === 'settlement' ? (
                          <Activity className="h-3.5 w-3.5" strokeWidth={1.8} />
                        ) : (
                          <Compass className="h-3.5 w-3.5" strokeWidth={1.8} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium tracking-[-0.01em]">{project.name}</span>
                          {project.archived ? (
                            <span className="shrink-0 rounded bg-ds-main px-1.5 py-0.5 text-[10.5px] text-ds-faint">
                              {isZh ? '已归档' : 'Archived'}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-ds-faint">
                          {engineeringTaskLabel(project.taskType ?? project.monitoringType, t)} · {project.unit} · {formatUpdatedAt(project.updatedAt, i18n.language, t('engineeringNotSynced'))}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        setMenuProjectId((current) => (current === project.id ? null : project.id))
                      }}
                      aria-label={isZh ? '项目操作菜单' : 'Project actions'}
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink ${
                        isMenuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                      }`}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {isMenuOpen && !isRenaming && !isConfirmingDelete ? (
                  <div className="mt-1 rounded-xl border border-ds-border-muted bg-ds-card p-1 shadow-md">
                    <button
                      type="button"
                      onClick={() => {
                        setMenuProjectId(null)
                        setRenameDraft(project.name)
                        setRenamingProjectId(project.id)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-ds-ink hover:bg-ds-hover"
                    >
                      <Pencil className="h-3.5 w-3.5 text-ds-muted" />
                      <span>{isZh ? '重命名项目' : 'Rename project'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => void handleToggleArchive(project)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-ds-ink hover:bg-ds-hover"
                    >
                      {project.archived ? (
                        <>
                          <ArchiveRestore className="h-3.5 w-3.5 text-ds-muted" />
                          <span>{isZh ? '取消归档' : 'Unarchive project'}</span>
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5 text-ds-muted" />
                          <span>{isZh ? '归档项目' : 'Archive project'}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuProjectId(null)
                        setConfirmDeleteProjectId(project.id)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{isZh ? '移除项目' : 'Remove project'}</span>
                    </button>
                  </div>
                ) : null}

                {active && engineeringThreads.filter((thread) => thread.projectId === project.id).length > 1 ? (
                  <div className="ml-5 mt-1 space-y-0.5 border-l border-ds-border-muted pl-2" data-testid="engineering-sidebar-project-threads">
                    {engineeringThreads
                      .filter((thread) => thread.projectId === project.id)
                      .map((thread, idx) => {
                        const threadActive = thread.id === activeThreadId
                        const display = formatProjectSubThreadDisplay(thread, idx, project.name, i18n.language, isZh)
                        return (
                          <button
                            key={thread.id}
                            type="button"
                            title={display.fullTitle}
                            onClick={() => {
                              setRoute('engineering')
                              setPreferredEngineeringThreadId(project.id, thread.id)
                              void selectThread(thread.id)
                              dispatchEngineeringProjectOpen(project.id)
                              dispatchEngineeringAiOpen()
                            }}
                            className={`flex min-h-7 w-full min-w-0 items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left text-[11px] transition ${
                              threadActive
                                ? 'bg-accent/10 font-medium text-accent'
                                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                            }`}
                            aria-current={threadActive ? 'page' : undefined}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {threadActive ? (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                              ) : (
                                <MessageSquareText className="h-3 w-3 shrink-0 opacity-75" />
                              )}
                              <span className="min-w-0 truncate">{display.label}</span>
                            </span>
                            {display.meta ? (
                              <span className={`shrink-0 tabular-nums text-[10px] ${threadActive ? 'text-accent/80' : 'text-ds-faint'}`}>
                                {display.meta}
                              </span>
                            ) : null}
                          </button>
                        )
                      })}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {engineeringThreads.some((thread) => !workspaceProjects.some((project) => project.id === thread.projectId)) ? (
          <details className="mt-4 border-t border-ds-border-muted pt-3">
            <summary className="min-h-9 cursor-pointer px-2 text-[12px] text-ds-muted">{t('engineeringHistoricalConversations')}</summary>
            <div className="flex items-center gap-1.5 px-2 text-[11px] font-medium text-ds-faint">
              <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span>{t('engineeringAiSessions')}</span>
              <span className="tabular-nums">{engineeringThreads.length}</span>
            </div>
            <div className="mt-1 space-y-0.5">
              {engineeringThreads
                .filter((thread) => !workspaceProjects.some((project) => project.id === thread.projectId))
                .map((thread) => {
                  const active = thread.id === activeThreadId
                  const projectName = workspaceProjects.find((project) => project.id === thread.projectId)?.name
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => {
                        setRoute('engineering')
                        void selectThread(thread.id)
                        if (thread.projectId) dispatchEngineeringProjectOpen(thread.projectId)
                      }}
                      className={`group flex min-h-[42px] w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                        active
                          ? 'bg-[var(--ds-sidebar-row-active)] text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
                          : 'text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
                      }`}
                      aria-current={active ? 'page' : undefined}
                    >
                      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${active ? 'bg-accent/15 text-accent' : 'bg-ds-main text-ds-faint group-hover:text-accent'}`}>
                        <Bot className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium">{thread.title || t('engineeringAiSessions')}</span>
                        <span className="mt-0.5 block truncate text-[11px] text-ds-faint">
                          {projectName ?? t('engineeringProjects')} · {thread.messageCount ?? 0} {t('engineeringMessages')}
                        </span>
                      </span>
                    </button>
                  )
                })}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  )
}
