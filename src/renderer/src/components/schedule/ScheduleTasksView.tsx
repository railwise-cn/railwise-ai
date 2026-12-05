import type { ReactElement, ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Brain,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock3,
  Folder,
  FolderOpen,
  MessageSquare,
  MoreHorizontal,
  PencilLine,
  Play,
  Plus,
  Power,
  Timer,
  Trash2,
  Workflow,
  X
} from 'lucide-react'
import {
  DEFAULT_SCHEDULE_MODEL,
  DEFAULT_SCHEDULE_REASONING_EFFORT,
  getManagedRuntimeSettings,
  normalizeScheduleModelForProvider,
  normalizeScheduleSettings,
  scheduleModelOptionsForProvider,
  type ScheduleKind,
  type ScheduleReasoningEffort,
  type ScheduleRuntimeStatus,
  type ScheduleSettingsPatchV1,
  type ScheduleSettingsV1,
  type ScheduledTaskV1,
  type WorkWiseSettingsV2
} from '@shared/app-settings'
import {
  RUNTIME_FLOWS_TEMPLATE,
  RUNTIME_TASK_SCHEDULES_TEMPLATE,
  runtimeTaskSchedulePath,
  runtimeTaskScheduleRunPath
} from '@shared/runtime-endpoints'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { confirmDialog } from '../../lib/confirm-dialog'
import { formatWorkspacePickerError } from '../../lib/format-workspace-picker-error'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { ScheduleDefaultsDialog } from './ScheduleDefaultsDialog'

type Props = {
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  onOpenThread?: (threadId: string) => void
  onOpenFlow?: () => void
}

type TaskFilter = 'all' | 'enabled' | 'running' | 'done'
type TaskDialogState =
  | { mode: 'create'; draft: ScheduledTaskV1 }
  | { mode: 'edit'; original: ScheduledTaskV1; draft: ScheduledTaskV1 }

type TaskEdits = Partial<Pick<ScheduledTaskV1,
  'title' | 'prompt' | 'workspaceRoot' | 'model' | 'reasoningEffort' | 'enabled' | 'schedule'>>
type ConversationSchedule = {
  id: string
  revision: number
  title: string
  enabled: boolean
  originThreadId?: string
  times?: string[]
  timezone?: string
  nextRunAt?: string
  lastRunAt?: string
  lastStatus?: string
  needsReview?: boolean
}
type FlowScheduleSummary = {
  id: string
  name: string
  enabled: boolean
  published: boolean
  scheduleLabel: string
}
type PlanEditDialogState = {
  plan: ConversationSchedule
  title: string
  times: string[]
  timezone: string
}

const TIMEZONE_OPTIONS = [
  { value: '', labelZh: '跟随系统时区', labelEn: 'System local' },
  { value: 'Asia/Shanghai', labelZh: '北京时间 (Asia/Shanghai)', labelEn: 'Beijing (Asia/Shanghai)' },
  { value: 'UTC', labelZh: 'UTC', labelEn: 'UTC' },
  { value: 'Asia/Tokyo', labelZh: '东京 (Asia/Tokyo)', labelEn: 'Tokyo (Asia/Tokyo)' },
  { value: 'Europe/London', labelZh: '伦敦 (Europe/London)', labelEn: 'London (Europe/London)' },
  { value: 'America/New_York', labelZh: '纽约 (America/New_York)', labelEn: 'New York (America/New_York)' }
]

const SCHEDULE_FILTERS: TaskFilter[] = ['all', 'enabled', 'running', 'done']
const SCHEDULE_KIND_OPTIONS: ScheduleKind[] = ['daily', 'at', 'interval', 'manual']
const SCHEDULE_REASONING_OPTIONS: ScheduleReasoningEffort[] = ['off', 'low', 'medium', 'high', 'max']
const EMPTY_SCHEDULE_TASKS: ScheduledTaskV1[] = []
const TIME_HOURS = Array.from({ length: 24 }, (_item, index) => String(index).padStart(2, '0'))
const TIME_MINUTES = Array.from({ length: 60 }, (_item, index) => String(index).padStart(2, '0'))
const RESULT_PREVIEW_CHAR_THRESHOLD = 360
const RESULT_PREVIEW_LINE_THRESHOLD = 5

function nowIso(): string {
  return new Date().toISOString()
}

export function newScheduledTask(workspaceRoot: string, defaults?: Partial<ScheduledTaskV1>): ScheduledTaskV1 {
  const now = nowIso()
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `schedule-${Date.now()}`,
    title: '',
    enabled: true,
    prompt: '',
    workspaceRoot,
    model: DEFAULT_SCHEDULE_MODEL,
    reasoningEffort: DEFAULT_SCHEDULE_REASONING_EFFORT,
    schedule: {
      kind: 'daily',
      everyMinutes: 60,
      timeOfDay: '09:00',
      atTime: ''
    },
    createdAt: now,
    updatedAt: now,
    lastRunAt: '',
    nextRunAt: '',
    lastStatus: 'idle',
    lastMessage: '',
    lastThreadId: '',
    ...defaults,
    mode: 'agent'
  }
}

export function dateTimeLocalValueFromIso(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (part: number): string => String(part).padStart(2, '0')
  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    'T',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes())
  ].join('')
}

export function isoFromDateTimeLocalValue(value: string): string {
  if (!value.trim()) return ''
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

export function scheduleTaskSummary(
  task: ScheduledTaskV1,
  t: (key: string, values?: Record<string, unknown>) => string
): string {
  if (task.schedule.kind === 'at') {
    return t('scheduleAt', {
      datetime: task.schedule.atTime ? new Date(task.schedule.atTime).toLocaleString() : '-'
    })
  }
  if (task.schedule.kind === 'interval') {
    return t('scheduleEvery', { minutes: task.schedule.everyMinutes })
  }
  if (task.schedule.kind === 'daily') {
    return t('scheduleDailyAt', { time: (task.schedule.times ?? [task.schedule.timeOfDay]).join(', ') }) + (task.schedule.timezone ? ` · ${task.schedule.timezone}` : '')
  }
  return t('scheduleManual')
}

function scheduleReasoningLabel(
  value: ScheduleReasoningEffort,
  t: (key: string, values?: Record<string, unknown>) => string
): string {
  return t(`scheduleReasoning_${value}`)
}

export function validateScheduledTaskDraft(
  task: ScheduledTaskV1,
  t: (key: string, values?: Record<string, unknown>) => string,
  now = new Date()
): string | null {
  if (!task.title.trim()) return t('scheduleTaskNameRequired')
  if (task.title.trim().length > 50) return t('scheduleTaskNameTooLong')
  if (!task.prompt.trim()) return t('scheduleTaskPromptRequired')
  if (task.prompt.length > 8_000) return t('scheduleTaskPromptTooLong')
  if (task.schedule.kind === 'interval' && (!Number.isFinite(task.schedule.everyMinutes) || task.schedule.everyMinutes < 1)) {
    return t('scheduleIntervalInvalid')
  }
  if (task.schedule.kind === 'daily' && !(task.schedule.times ?? [task.schedule.timeOfDay]).every(time => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    return t('scheduleDailyTimeInvalid')
  }
  if (task.schedule.kind === 'at') {
    const runAt = Date.parse(task.schedule.atTime)
    if (!Number.isFinite(runAt)) return t('scheduleAtTimeInvalid')
    if (task.enabled && runAt <= now.getTime()) return t('scheduleAtTimePast')
  }
  return null
}

export function filterScheduledTasks(tasks: ScheduledTaskV1[], filter: TaskFilter): ScheduledTaskV1[] {
  const filtered = tasks.filter((task) => {
    if (filter === 'enabled') return task.enabled
    if (filter === 'running') return task.lastStatus === 'running'
    if (filter === 'done') return task.lastStatus === 'success' || task.lastStatus === 'error'
    return true
  })
  return [...filtered].sort((a, b) => {
    const aNext = Date.parse(a.nextRunAt)
    const bNext = Date.parse(b.nextRunAt)
    if (Number.isFinite(aNext) && Number.isFinite(bNext)) return aNext - bNext
    if (Number.isFinite(aNext)) return -1
    if (Number.isFinite(bNext)) return 1
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  })
}

export function scheduledTaskLastThreadId(task: Pick<ScheduledTaskV1, 'lastThreadId'>): string {
  return task.lastThreadId.trim()
}

export function scheduledTaskResultIsExpandable(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed) return false
  return trimmed.length > RESULT_PREVIEW_CHAR_THRESHOLD ||
    trimmed.split(/\r?\n/u).length > RESULT_PREVIEW_LINE_THRESHOLD
}

function scheduledTaskEdits(original: ScheduledTaskV1, draft: ScheduledTaskV1): TaskEdits {
  return {
    ...(draft.title !== original.title ? { title: draft.title } : {}),
    ...(draft.prompt !== original.prompt ? { prompt: draft.prompt } : {}),
    ...(draft.workspaceRoot !== original.workspaceRoot ? { workspaceRoot: draft.workspaceRoot } : {}),
    ...(draft.model !== original.model ? { model: draft.model } : {}),
    ...(draft.reasoningEffort !== original.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
    ...(draft.enabled !== original.enabled ? { enabled: draft.enabled } : {}),
    ...(JSON.stringify(draft.schedule) !== JSON.stringify(original.schedule) ? { schedule: draft.schedule } : {})
  }
}

function updateScheduledTask(current: ScheduledTaskV1, edits: TaskEdits): ScheduledTaskV1 {
  const changedTime = edits.schedule && JSON.stringify(edits.schedule) !== JSON.stringify(current.schedule)
  const changedEnabled = edits.enabled !== undefined && edits.enabled !== current.enabled
  return {
    ...current,
    ...edits,
    ...(changedTime || changedEnabled ? { nextRunAt: '' } : {}),
    updatedAt: nowIso()
  }
}

function formatDateTime(value: string | undefined, fallback: string, timeZone?: string, locale?: string): string {
  if (!value?.trim()) return fallback
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return fallback
  return date.toLocaleString(locale, timeZone ? { timeZone, dateStyle: 'medium', timeStyle: 'short' } : undefined)
}

function conversationScheduleZone(timeZone: string | undefined, locale: string, beijingTime: string): string {
  if (!timeZone) return ''
  if (timeZone === 'Asia/Shanghai') return beijingTime
  return Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' }).formatToParts()
    .find(part => part.type === 'timeZoneName')?.value ?? timeZone
}

async function readConversationSchedules(): Promise<ConversationSchedule[]> {
  if (typeof window.workwise?.runtimeRequest !== 'function') return []
  const response = await rendererRuntimeClient.runtimeRequest(RUNTIME_TASK_SCHEDULES_TEMPLATE, 'GET')
  if (!response.ok) throw new Error('Could not read conversation schedules')
  const result = JSON.parse(response.body) as { schedules: ConversationSchedule[] }
  if (!Array.isArray(result.schedules)) throw new Error('Invalid conversation schedules response')
  return result.schedules
}

async function readFlowSchedules(): Promise<FlowScheduleSummary[]> {
  if (typeof window.workwise?.runtimeRequest !== 'function') return []
  try {
    const response = await rendererRuntimeClient.runtimeRequest(RUNTIME_FLOWS_TEMPLATE, 'GET')
    if (!response.ok) return []
    const parsed = JSON.parse(response.body) as {
      flows?: Array<{
        id: string
        name: string
        publishedVersionId?: string
        variables?: Record<string, unknown>
        nodes?: Array<{ type?: string; disabled?: boolean; config?: Record<string, unknown> }>
      }>
    }
    if (!Array.isArray(parsed.flows)) return []
    return parsed.flows
      .filter((flow) => flow.variables?.archived !== true && !flow.variables?.taskSchedule)
      .flatMap((flow) => {
        const trigger = flow.nodes?.find((node) => node.type === 'schedule_trigger')
        if (!trigger) return []
        const cfg = trigger.config ?? {}
        const kind = typeof cfg.kind === 'string' ? cfg.kind : 'daily'
        const times = Array.isArray(cfg.times) ? cfg.times.filter((v): v is string => typeof v === 'string') : []
        const timeOfDay = typeof cfg.timeOfDay === 'string' ? cfg.timeOfDay : '09:00'
        const everyMinutes = typeof cfg.everyMinutes === 'number' ? cfg.everyMinutes : 60
        const scheduleLabel = kind === 'interval'
          ? `every ${everyMinutes}m`
          : kind === 'at'
            ? String(cfg.atTime ?? '')
            : kind === 'manual'
              ? 'manual'
              : (times.length ? times.join(', ') : timeOfDay)
        return [{
          id: flow.id,
          name: flow.name || flow.id,
          enabled: !trigger.disabled && flow.variables?.enabled !== false && Boolean(flow.publishedVersionId),
          published: Boolean(flow.publishedVersionId),
          scheduleLabel
        }]
      })
  } catch {
    return []
  }
}

function conversationScheduleFilter(task: ConversationSchedule, filter: TaskFilter): boolean {
  if (filter === 'enabled') return task.enabled
  if (filter === 'running') return task.lastStatus === 'running'
  if (filter === 'done') return task.lastStatus === 'completed' || task.lastStatus === 'failed'
  return true
}

function conversationScheduleStatus(task: ConversationSchedule): string {
  if (task.needsReview || ['stalled', 'waiting_user', 'waiting_approval', 'waiting_required_info'].includes(task.lastStatus ?? '')) {
    return 'scheduleManagedReview'
  }
  if (['queued', 'running', 'retrying'].includes(task.lastStatus ?? '')) return 'scheduleStatus_running'
  if (task.lastStatus === 'completed') return 'scheduleStatus_success'
  if (task.lastStatus === 'failed') return 'scheduleStatus_error'
  return 'scheduleManagedOrigin'
}

function statusTone(status: ScheduledTaskV1['lastStatus']): string {
  if (status === 'running' || status === 'waiting_user') return 'bg-amber-500/15 text-amber-900 dark:text-amber-100'
  if (status === 'success') return 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-100'
  if (status === 'error') return 'bg-red-500/15 text-red-700 dark:text-red-100'
  return 'bg-ds-subtle text-ds-muted'
}

export function ScheduleTasksView({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onOpenThread,
  onOpenFlow
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.resolvedLanguage ?? i18n.language
  const zh = /^zh/i.test(locale)
  const [settings, setSettings] = useState<WorkWiseSettingsV2 | null>(null)
  const [status, setStatus] = useState<ScheduleRuntimeStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [conversationPlans, setConversationPlans] = useState<ConversationSchedule[]>([])
  const [flowSchedules, setFlowSchedules] = useState<FlowScheduleSummary[]>([])
  const [conversationPlansUnavailable, setConversationPlansUnavailable] = useState(false)
  const [savingPlanIds, setSavingPlanIds] = useState<string[]>([])
  const [startingTaskIds, setStartingTaskIds] = useState<Set<string>>(() => new Set())
  const pendingPlanActions = useRef(new Set<string>()).current
  const [planEditDialog, setPlanEditDialog] = useState<PlanEditDialogState | null>(null)
  const [planEditError, setPlanEditError] = useState<string | null>(null)
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [dialog, setDialog] = useState<TaskDialogState | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false)
  const [expandedResultTaskIds, setExpandedResultTaskIds] = useState<Set<string>>(() => new Set())
  const reads = useRef({ generation: 0, pendingWrites: 0 }).current

  const load = useCallback(async (): Promise<void> => {
    if (reads.pendingWrites) return
    const generation = ++reads.generation
    try {
      const [nextSettings, nextStatus, nextPlans, nextFlowSchedules] = await Promise.all([
        window.workwise.getSettings(),
        typeof window.workwise?.getScheduleStatus === 'function'
          ? window.workwise.getScheduleStatus()
          : Promise.resolve(null),
        readConversationSchedules().catch(() => null),
        readFlowSchedules()
      ])
      if (generation !== reads.generation) return
      setSettings((current) => !current || current.revision <= nextSettings.revision ? nextSettings : current)
      setStatus(nextStatus)
      if (nextPlans) setConversationPlans(nextPlans)
      setFlowSchedules(nextFlowSchedules)
      setConversationPlansUnavailable(nextPlans === null)
      setError(null)
    } catch (loadError) {
      if (generation === reads.generation) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      }
    } finally {
      if (generation === reads.generation) setLoading(false)
    }
  }, [reads])

  useEffect(() => {
    void load()
    const id = window.setInterval(() => void load(), 5_000)
    return () => {
      reads.generation++
      window.clearInterval(id)
    }
  }, [load, reads])

  const providerId = settings ? getManagedRuntimeSettings(settings).providerId || undefined : undefined
  const schedule = settings ? normalizeScheduleSettings(settings.schedule, providerId) : null
  const tasks = schedule?.tasks ?? EMPTY_SCHEDULE_TASKS
  const runningTaskIds = useMemo(() => new Set(status?.runningTaskIds ?? []), [status])
  const visibleTasks = useMemo(() => filterScheduledTasks(tasks, filter), [filter, tasks])
  const visibleConversationPlans = conversationPlans.filter(plan => conversationScheduleFilter(plan, filter))
  const visibleFlowSchedules = useMemo(
    () => flowSchedules.filter((flow) => (filter === 'enabled' ? flow.enabled : filter === 'all')),
    [filter, flowSchedules]
  )

  const persistSchedule = async (patch: (current: ScheduleSettingsV1) => ScheduleSettingsPatchV1): Promise<void> => {
    reads.pendingWrites++
    reads.generation++
    try {
      const saved = await rendererRuntimeClient.updateSettings((current) => ({ schedule: patch(current.schedule) }))
      setSettings((current) => !current || current.revision <= saved.revision ? saved : current)
      setStatus(null)
      setLoading(false)
      setError(null)
    } finally {
      reads.pendingWrites--
    }
  }

  const resolveDialogWorkspaceRoot = useCallback((workspaceRoot?: string): string => {
    const explicit = workspaceRoot?.trim() || ''
    if (explicit) return explicit
    return schedule?.defaultWorkspaceRoot.trim() || settings?.workspaceRoot.trim() || ''
  }, [schedule?.defaultWorkspaceRoot, settings?.workspaceRoot])

  const openCreateDialog = (): void => {
    const workspaceRoot = resolveDialogWorkspaceRoot()
    setDialog({ mode: 'create', draft: newScheduledTask(workspaceRoot, {
      model: schedule?.model || DEFAULT_SCHEDULE_MODEL
    }) })
    setDialogError(null)
  }

  const openEditDialog = (task: ScheduledTaskV1): void => {
    const original = { ...task, workspaceRoot: resolveDialogWorkspaceRoot(task.workspaceRoot) }
    setDialog({
      mode: 'edit',
      original,
      draft: {
        ...original,
        schedule: { ...task.schedule }
      }
    })
    setDialogError(null)
  }

  const pickDialogWorkspace = async (): Promise<void> => {
    if (!dialog) return
    try {
      if (typeof window.workwise?.pickWorkspaceDirectory !== 'function') {
        throw new Error(t('workspacePickerUnavailable'))
      }
      const picked = await window.workwise.pickWorkspaceDirectory(resolveDialogWorkspaceRoot(dialog.draft.workspaceRoot) || undefined)
      if (picked.canceled || !picked.path) return
      onDraftChangeInDialog({ workspaceRoot: picked.path })
      setDialogError(null)
    } catch (error) {
      setDialogError(formatWorkspacePickerError(error))
    }
  }

  const onDraftChangeInDialog = (patch: Partial<ScheduledTaskV1>): void => {
    setDialog((current) => current ? { ...current, draft: { ...current.draft, ...patch } } : current)
  }

  const saveDialog = async (): Promise<void> => {
    if (!dialog || !schedule || !settings) return
    const validation = dialog.mode === 'create' ? validateScheduledTaskDraft(dialog.draft, t) : null
    if (validation) {
      setDialogError(validation)
      return
    }
    const now = nowIso()
    const workspaceRoot = resolveDialogWorkspaceRoot(dialog.draft.workspaceRoot)
    const task = {
      ...dialog.draft,
      title: dialog.draft.title.trim(),
      prompt: dialog.draft.prompt,
      workspaceRoot,
      mode: 'agent' as const,
      updatedAt: now,
      nextRunAt: ''
    }
    try {
      if (dialog.mode === 'create') {
        await persistSchedule((current) => ({
          enabled: true,
          tasks: current.tasks.some((item) => item.id === task.id)
            ? current.tasks : [...current.tasks, { ...task, createdAt: now }]
        }))
      } else {
        await persistSchedule((current) => patchTask(current, dialog.original.id, scheduledTaskEdits(dialog.original, task)))
      }
      setDialog(null)
      setDialogError(null)
    } catch (saveError) {
      setDialogError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  const patchTask = (current: ScheduleSettingsV1, taskId: string, edits: TaskEdits): ScheduleSettingsPatchV1 => {
    const task = current.tasks.find((item) => item.id === taskId)
    if (!task) throw new Error(t('scheduleTaskMissing'))
    const updated = updateScheduledTask(task, edits)
    const disabling = edits.enabled === false && Object.keys(edits).length === 1
    const validation = disabling ? null : validateScheduledTaskDraft(updated, t)
    if (validation) throw new Error(validation)
    return { tasks: current.tasks.map((item) => item.id === taskId ? updated : item) }
  }

  const saveListChange = async (patch: (current: ScheduleSettingsV1) => ScheduleSettingsPatchV1): Promise<boolean> => {
    try {
      await persistSchedule(patch)
      return true
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
      return false
    }
  }

  const updateTask = (taskId: string, enabled: boolean): Promise<boolean> =>
    saveListChange((current) => patchTask(current, taskId, { enabled }))

  const toggleConversationPlan = async (plan: ConversationSchedule): Promise<void> => {
    if (pendingPlanActions.has(plan.id)) return
    pendingPlanActions.add(plan.id)
    reads.pendingWrites++
    reads.generation++
    setSavingPlanIds([...pendingPlanActions])
    let failure: string | null = null
    try {
      const response = await rendererRuntimeClient.runtimeRequest(runtimeTaskSchedulePath(plan.id), 'PATCH',
        JSON.stringify({ enabled: !plan.enabled, expectedRevision: plan.revision }))
      if (!response.ok) {
        failure = t(response.status === 409 ? 'scheduleManagedChanged' : 'scheduleManagedActionFailed')
      } else {
        const { schedule: saved } = JSON.parse(response.body) as { schedule: ConversationSchedule }
        if (saved?.id !== plan.id) throw new Error('Invalid saved schedule response')
        setConversationPlans(current => current.map(item => item.id === saved.id ? saved : item))
      }
    } catch {
      failure = t('scheduleManagedActionFailed')
    } finally {
      reads.pendingWrites--
      pendingPlanActions.delete(plan.id)
      setSavingPlanIds([...pendingPlanActions])
    }
    if (failure) {
      await load()
      setError(failure)
    } else {
      setError(null)
    }
  }

  const deleteConversationPlan = async (plan: ConversationSchedule): Promise<void> => {
    if (pendingPlanActions.has(plan.id)) return
    if (!(await confirmDialog(t('scheduleDeleteConfirm')))) return
    pendingPlanActions.add(plan.id)
    setSavingPlanIds([...pendingPlanActions])
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        `${runtimeTaskSchedulePath(plan.id)}?expectedRevision=${plan.revision}`,
        'DELETE'
      )
      if (!response.ok) {
        setError(t(response.status === 409 ? 'scheduleManagedChanged' : 'scheduleManagedActionFailed'))
      } else {
        setConversationPlans((current) => current.filter((item) => item.id !== plan.id))
        setError(null)
      }
    } catch {
      setError(t('scheduleManagedActionFailed'))
    } finally {
      pendingPlanActions.delete(plan.id)
      setSavingPlanIds([...pendingPlanActions])
    }
  }

  const runConversationPlanNow = async (plan: ConversationSchedule): Promise<void> => {
    if (pendingPlanActions.has(plan.id)) return
    pendingPlanActions.add(plan.id)
    setSavingPlanIds([...pendingPlanActions])
    try {
      const response = await rendererRuntimeClient.runtimeRequest(runtimeTaskScheduleRunPath(plan.id), 'POST', '{}')
      if (!response.ok) {
        setError(t('scheduleManagedActionFailed'))
      } else {
        setError(null)
        await load()
      }
    } catch {
      setError(t('scheduleManagedActionFailed'))
    } finally {
      pendingPlanActions.delete(plan.id)
      setSavingPlanIds([...pendingPlanActions])
    }
  }

  const savePlanEdit = async (): Promise<void> => {
    if (!planEditDialog) return
    const { plan, title, times, timezone } = planEditDialog
    if (pendingPlanActions.has(plan.id)) return
    pendingPlanActions.add(plan.id)
    setSavingPlanIds([...pendingPlanActions])
    setPlanEditError(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        runtimeTaskSchedulePath(plan.id),
        'PATCH',
        JSON.stringify({
          title: title.trim() || plan.title,
          times: times.length ? times : ['09:00'],
          ...(timezone.trim() ? { timezone: timezone.trim() } : {}),
          expectedRevision: plan.revision
        })
      )
      if (!response.ok) {
        const message = t(response.status === 409 ? 'scheduleManagedChanged' : 'scheduleManagedActionFailed')
        setPlanEditError(message)
        setError(message)
      } else {
        const { schedule: saved } = JSON.parse(response.body) as { schedule: ConversationSchedule }
        if (saved?.id === plan.id) {
          setConversationPlans((current) => current.map((item) => (item.id === saved.id ? saved : item)))
        }
        setPlanEditError(null)
        setPlanEditDialog(null)
        setError(null)
      }
    } catch {
      const message = t('scheduleManagedActionFailed')
      setPlanEditError(message)
      setError(message)
    } finally {
      pendingPlanActions.delete(plan.id)
      setSavingPlanIds([...pendingPlanActions])
    }
  }

  const deleteTask = async (taskId: string): Promise<void> => {
    if (!schedule) return
    if (!(await confirmDialog(t('scheduleDeleteConfirm')))) return
    await saveListChange((current) => ({ tasks: current.tasks.filter((task) => task.id !== taskId) }))
  }

  const runTask = async (taskId: string): Promise<void> => {
    if (typeof window.workwise?.runScheduleTask !== 'function') return
    if (startingTaskIds.has(taskId)) return
    setStartingTaskIds((current) => new Set(current).add(taskId))
    try {
      const result = await window.workwise.runScheduleTask(taskId)
      if (!result.ok && result.status !== 'waiting_user') {
        setError(result.message)
        return
      }
      await load()
    } finally {
      setStartingTaskIds((current) => {
        const next = new Set(current)
        next.delete(taskId)
        return next
      })
    }
  }

  const toggleKeepAwake = async (value: boolean): Promise<void> => {
    await saveListChange(() => ({ keepAwake: value }))
  }

  const toggleResultPreview = (taskId: string): void => {
    setExpandedResultTaskIds((current) => {
      const next = new Set(current)
      if (next.has(taskId)) {
        next.delete(taskId)
      } else {
        next.add(taskId)
      }
      return next
    })
  }

  return (
    <div className="schedule-tasks-shell ds-opaque-work-surface flex h-full min-h-0 flex-col bg-ds-main">
      <header className="ds-drag flex h-12 shrink-0 items-center gap-2 border-b border-ds-border-muted bg-ds-card px-3.5">
        <div
          className={`flex min-w-0 flex-1 items-center gap-2 ${
            leftSidebarCollapsed ? 'ds-window-controls-safe-inset' : ''
          }`}
        >
          {leftSidebarCollapsed ? (
            <SidebarTitlebarToggleButton
              onClick={onToggleLeftSidebar}
              title={t('sidebarExpand')}
              ariaLabel={t('sidebarExpand')}
            />
          ) : null}
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
            <Clock3 className="h-3.5 w-3.5" strokeWidth={1.85} />
          </span>
          <h1 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
            {t('schedule')}
          </h1>
        </div>

        <div className="ds-no-drag ml-auto flex shrink-0 items-center gap-1.5">
          {onOpenFlow ? (
            <button
              type="button"
              onClick={onOpenFlow}
              title={t('scheduleOpenFlow')}
              aria-label={t('scheduleOpenFlow')}
              className="schedule-flow-btn inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <Workflow className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              <span className="schedule-flow-btn-label">{t('scheduleOpenFlow')}</span>
            </button>
          ) : null}
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as TaskFilter)}
            className="h-8 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
          >
            {SCHEDULE_FILTERS.map((item) => (
              <option key={item} value={item}>{t(`scheduleFilter_${item}`)}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setSettingsDialogOpen(true)}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            title={t('scheduleDefaultsTitle')}
            aria-label={t('scheduleDefaultsTitle')}
          >
            <MoreHorizontal className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            onClick={openCreateDialog}
            title={t('scheduleNewTask')}
            aria-label={t('scheduleNewTask')}
            className="schedule-new-btn inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <span className="schedule-new-btn-label">{t('scheduleNewTask')}</span>
          </button>
        </div>
      </header>

      <main className="ds-no-drag min-h-0 flex-1 overflow-y-auto px-6 pb-8 pt-6">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6">
          <p className="text-[13px] leading-6 text-ds-faint">
            {t('scheduleSubtitle')}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-4 py-3">
            <div className="flex min-w-[200px] flex-1 items-center gap-3">
              <Clock3 className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} />
              <span className="min-w-0 text-[13.5px] text-ds-ink">
                {t('scheduleAwakeNotice')}
              </span>
            </div>
            <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[13px] font-medium text-ds-muted">
              {t('scheduleKeepAwake')}
              <input
                type="checkbox"
                checked={Boolean(schedule?.keepAwake)}
                onChange={(event) => void toggleKeepAwake(event.target.checked)}
                className="sr-only"
              />
              <span className={`relative h-5 w-9 rounded-full transition ${schedule?.keepAwake ? 'bg-accent' : 'bg-ds-border'}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${schedule?.keepAwake ? 'left-[18px]' : 'left-0.5'}`} />
              </span>
            </label>
          </div>

          {error ? (
            <div role="alert" className="rounded-xl border border-ds-border bg-ds-card px-4 py-3 text-[13px] text-ds-muted">
              {error}
            </div>
          ) : null}
          {conversationPlansUnavailable ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border bg-ds-card px-4 py-3 text-[13px] text-ds-muted">
              <span>{t('scheduleManagedUnavailable')}</span>
              <button type="button" onClick={() => void load()} className="shrink-0 whitespace-nowrap rounded-md px-2 py-1 font-medium hover:bg-ds-hover">
                {t('scheduleRefreshList')}
              </button>
            </div>
          ) : null}
          {loading ? (
            <div className="py-20 text-center text-[14px] text-ds-faint">{t('loading')}</div>
          ) : visibleTasks.length === 0 && visibleConversationPlans.length === 0 && visibleFlowSchedules.length === 0 && !conversationPlansUnavailable ? (
            <div className="flex min-h-[340px] flex-col items-center justify-center rounded-2xl border border-dashed border-ds-border bg-ds-card/60 px-6 py-12 text-center">
              <span className="mb-3.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/10 text-accent">
                <Clock3 className="h-5 w-5" />
              </span>
              <p className="text-[15px] font-semibold text-ds-ink">
                {tasks.length === 0 && conversationPlans.length === 0 && flowSchedules.length === 0 ? t('scheduleEmpty') : t('scheduleFilterEmpty')}
              </p>
              <p className="mt-1.5 max-w-sm text-[12.5px] leading-5 text-ds-muted">
                {t('scheduleSubtitle')}
              </p>
              {tasks.length === 0 && conversationPlans.length === 0 && flowSchedules.length === 0 ? (
                <button
                  type="button"
                  onClick={openCreateDialog}
                  className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:brightness-105"
                >
                  <Plus className="h-4 w-4" />
                  {t('scheduleNewTask')}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {visibleConversationPlans.map(plan => (
                <article key={plan.id} className="rounded-xl border border-ds-border bg-ds-card px-4 py-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="break-words text-[15px] font-semibold text-ds-ink">{plan.title || t('scheduleUntitled')}</h2>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-indigo-500/12 px-2 py-0.5 text-[11.5px] font-medium text-indigo-700 dark:text-indigo-200">
                          {zh ? '对话计划' : 'Conversation'}
                        </span>
                      </div>
                      {plan.times?.length ? (
                        <p className="mt-1 text-[12px] text-ds-muted">
                          {t('scheduleDailyAt', { time: plan.times.join(', ') })} · {conversationScheduleZone(plan.timezone, locale, t('scheduleBeijingTime'))}
                        </p>
                      ) : null}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ds-faint">
                        <span>{t(plan.enabled ? 'scheduleManagedEnabled' : 'scheduleManagedPaused')}</span>
                        <span>{t(conversationScheduleStatus(plan))}</span>
                        {plan.enabled ? (
                          <span>{t('scheduleNextRun')}: {formatDateTime(plan.nextRunAt, t('scheduleNotScheduled'), plan.timezone, locale)}</span>
                        ) : null}
                        {plan.lastRunAt ? (
                          <span>{t('scheduleLastRun')}: {formatDateTime(plan.lastRunAt, t('scheduleNeverRun'), plan.timezone, locale)}</span>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {plan.originThreadId && onOpenThread ? (
                        <button type="button" onClick={() => onOpenThread(plan.originThreadId!)}
                          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-[13px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink">
                          <MessageSquare className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                          {t('scheduleManagedOpenConversation')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void runConversationPlanNow(plan)}
                        disabled={savingPlanIds.includes(plan.id)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
                        title={t('scheduleRunNow')}
                        aria-label={t('scheduleRunNow')}
                      >
                        <Play className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlanEditDialog({
                          plan,
                          title: plan.title || '',
                          times: plan.times?.length ? [...plan.times] : ['09:00'],
                          timezone: plan.timezone || 'Asia/Shanghai'
                        })}
                        disabled={savingPlanIds.includes(plan.id)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
                        title={t('scheduleEditTask')}
                        aria-label={t('scheduleEditTask')}
                      >
                        <PencilLine className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteConversationPlan(plan)}
                        disabled={savingPlanIds.includes(plan.id)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-red-500/10 hover:text-red-600 disabled:opacity-45"
                        title={t('scheduleDeleteTask')}
                        aria-label={t('scheduleDeleteTask')}
                      >
                        <Trash2 className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                      </button>
                      <button type="button" onClick={() => void toggleConversationPlan(plan)}
                        disabled={savingPlanIds.includes(plan.id) || (!plan.enabled && !plan.times?.length)}
                        className="shrink-0 whitespace-nowrap rounded-lg border border-ds-border px-2 py-1.5 text-[13px] text-ds-muted hover:bg-ds-hover disabled:opacity-45">
                        {t(plan.enabled ? 'scheduleManagedPause' : 'scheduleManagedResume')}
                      </button>
                    </div>
                  </div>
                </article>
              ))}
              {visibleFlowSchedules.map((flow) => (
                <article key={`flow-${flow.id}`} className="rounded-xl border border-ds-border bg-ds-card px-4 py-3.5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-[15px] font-semibold text-ds-ink">{flow.name}</h2>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-teal-500/12 px-2 py-0.5 text-[11.5px] font-medium text-teal-700 dark:text-teal-200">
                          {zh ? '流程编排' : 'Flow'}
                        </span>
                        <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-medium ${flow.enabled ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-200' : 'bg-ds-subtle text-ds-muted'}`}>
                          {flow.enabled ? (zh ? '已启用' : 'Active') : (flow.published ? (zh ? '已暂停' : 'Paused') : (zh ? '未发布' : 'Draft'))}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] text-ds-faint">{flow.scheduleLabel}</p>
                    </div>
                    {onOpenFlow ? (
                      <button
                        type="button"
                        onClick={onOpenFlow}
                        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border px-2.5 py-1.5 text-[12.5px] text-ds-muted transition hover:border-accent/35 hover:text-accent"
                      >
                        <Workflow className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                        {zh ? '前往流程管理' : 'Manage in Flow'}
                      </button>
                    ) : null}
                  </div>
                </article>
              ))}
              {visibleTasks.map((task) => {
                const running = runningTaskIds.has(task.id) || startingTaskIds.has(task.id) || task.lastStatus === 'running'
                const lastThreadId = scheduledTaskLastThreadId(task)
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border border-ds-border bg-ds-card px-4 py-4 shadow-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <h2 className="min-w-0 truncate text-[15px] font-semibold text-ds-ink">
                            {task.title || t('scheduleUntitled')}
                          </h2>
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-ds-subtle px-2 py-0.5 text-[11.5px] font-medium text-ds-muted">
                            {zh ? '本地定时' : 'Local'}
                          </span>
                          <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-medium ${statusTone(task.lastStatus)}`}>
                            {running ? t('scheduleStatus_running') : t(`scheduleStatus_${task.lastStatus}`)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ds-faint">
                          <span>{scheduleTaskSummary(task, t)}</span>
                          <span>{t('scheduleNextRun')}: {formatDateTime(task.nextRunAt, t('scheduleNotScheduled'))}</span>
                          <span>{t('scheduleLastRun')}: {formatDateTime(task.lastRunAt, t('scheduleNeverRun'))}</span>
                          <span>{task.model} · {scheduleReasoningLabel(task.reasoningEffort, t)}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {lastThreadId ? (
                          <button
                            type="button"
                            onClick={() => onOpenThread?.(lastThreadId)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                            title={t('scheduleOpenLastThread')}
                            aria-label={t('scheduleOpenLastThread')}
                          >
                            <MessageSquare className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => task.lastStatus === 'waiting_user' && lastThreadId ? onOpenThread?.(lastThreadId) : void runTask(task.id)}
                          disabled={running}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45"
                          title={t(task.lastStatus === 'waiting_user' ? 'scheduleContinueInConversation' : 'scheduleRunNow')}
                          aria-label={t(task.lastStatus === 'waiting_user' ? 'scheduleContinueInConversation' : 'scheduleRunNow')}
                        >
                          <Play className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditDialog(task)}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                          title={t('scheduleEditTask')}
                          aria-label={t('scheduleEditTask')}
                        >
                          <PencilLine className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteTask(task.id)}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-red-500/10 hover:text-red-600"
                          title={t('scheduleDeleteTask')}
                          aria-label={t('scheduleDeleteTask')}
                        >
                          <Trash2 className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                        </button>
                        <label className="ml-1 inline-flex shrink-0 items-center">
                          <input
                            type="checkbox"
                            checked={task.enabled}
                            aria-label={t('scheduleToggleTask', { title: task.title })}
                            onChange={(event) => void updateTask(task.id, event.target.checked)}
                            className="sr-only"
                          />
                          <span className={`relative h-5 w-9 rounded-full transition ${task.enabled ? 'bg-accent' : 'bg-ds-border'}`}>
                            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${task.enabled ? 'left-[18px]' : 'left-0.5'}`} />
                          </span>
                        </label>
                      </div>
                    </div>
                    {task.lastMessage ? (
                      <div className="mt-3 rounded-lg border border-ds-border-muted bg-ds-main/45 px-3 py-2.5">
                        <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-[12px] font-semibold text-ds-faint">
                            {task.lastStatus === 'error'
                              ? t('scheduleLastError')
                              : task.lastStatus === 'running' || task.lastStatus === 'waiting_user'
                                ? t('scheduleCurrentStatus')
                                : t('scheduleLastResult')}
                          </span>
                          {scheduledTaskResultIsExpandable(task.lastMessage) ? (
                            <button
                              type="button"
                              onClick={() => toggleResultPreview(task.id)}
                              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                              aria-expanded={expandedResultTaskIds.has(task.id)}
                            >
                              {expandedResultTaskIds.has(task.id) ? (
                                <ChevronUp className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                              )}
                              {expandedResultTaskIds.has(task.id) ? t('scheduleCollapseResult') : t('scheduleExpandResult')}
                            </button>
                          ) : null}
                        </div>
                        <div
                          className={`whitespace-pre-wrap break-words font-mono text-[12px] leading-5 text-ds-muted ${
                            expandedResultTaskIds.has(task.id)
                              ? 'max-h-80 overflow-y-auto pr-1'
                              : 'line-clamp-5 overflow-hidden'
                          }`}
                        >
                          {task.lastMessage}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </main>

      {dialog ? (
        <ScheduleTaskDialog
          dialog={dialog}
          providerId={providerId}
          error={dialogError}
          onClose={() => setDialog(null)}
          onDraftChange={(draft) => setDialog((current) => current ? { ...current, draft } : current)}
          onPickWorkspace={() => void pickDialogWorkspace()}
          onSubmit={() => void saveDialog()}
          onOpenSettings={() => setSettingsDialogOpen(true)}
          t={t}
        />
      ) : null}

      {planEditDialog ? (
        <div
          className="ds-no-drag fixed inset-0 z-[92] flex items-center justify-center bg-black/40 px-4 backdrop-blur-sm"
          onMouseDown={() => { setPlanEditError(null); setPlanEditDialog(null) }}
        >
          <div
            role="dialog"
            aria-modal="true"
            onMouseDown={(event) => event.stopPropagation()}
            className="w-full max-w-[460px] rounded-2xl border border-ds-border bg-ds-card p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-ds-ink">{zh ? '编辑对话定时计划' : 'Edit Conversation Schedule'}</h3>
              <button type="button" onClick={() => { setPlanEditError(null); setPlanEditDialog(null) }} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <label className="block text-[12.5px] font-medium text-ds-ink">
                {t('scheduleTaskName')}
                <input
                  value={planEditDialog.title}
                  onChange={(e) => setPlanEditDialog((cur) => cur ? { ...cur, title: e.target.value } : cur)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-main px-3 text-[13px] text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <div>
                <div className="mb-1 text-[12.5px] font-medium text-ds-ink">{zh ? '每日执行时间（可添加多个）' : 'Daily times'}</div>
                <div className="flex flex-wrap gap-1.5">
                  {planEditDialog.times.map((tm) => (
                    <span key={tm} className="inline-flex items-center gap-1 rounded-lg bg-accent/12 px-2 py-1 text-[12px] font-medium text-accent">
                      {tm}
                      {planEditDialog.times.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => setPlanEditDialog((cur) => cur ? { ...cur, times: cur.times.filter((v) => v !== tm) } : cur)}
                          className="inline-flex items-center justify-center hover:opacity-70"
                          aria-label={`Remove ${tm}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="time"
                    defaultValue="18:00"
                    id="plan-add-time-input"
                    className="h-9 rounded-lg border border-ds-border bg-ds-main px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const input = document.getElementById('plan-add-time-input') as HTMLInputElement | null
                      const val = input?.value?.trim()
                      if (val && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(val)) {
                        setPlanEditDialog((cur) => cur ? { ...cur, times: [...new Set([...cur.times, val])].sort() } : cur)
                      }
                    }}
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-ds-border px-3 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {zh ? '添加时间点' : 'Add time'}
                  </button>
                </div>
              </div>
              <label className="block text-[12.5px] font-medium text-ds-ink">
                {zh ? '时区' : 'Timezone'}
                <select
                  value={planEditDialog.timezone}
                  onChange={(e) => setPlanEditDialog((cur) => cur ? { ...cur, timezone: e.target.value } : cur)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-main px-3 text-[13px] text-ds-ink outline-none focus:border-accent"
                >
                  {TIMEZONE_OPTIONS.filter((opt) => opt.value).map((opt) => (
                    <option key={opt.value} value={opt.value}>{zh ? opt.labelZh : opt.labelEn}</option>
                  ))}
                </select>
              </label>
            </div>
            {planEditError ? (
              <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                {planEditError}
              </p>
            ) : null}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => { setPlanEditError(null); setPlanEditDialog(null) }} className="h-9 rounded-lg border border-ds-border bg-ds-card px-4 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">{t('cancel')}</button>
              <button type="button" onClick={() => void savePlanEdit()} className="h-9 rounded-lg bg-accent px-4 text-[13px] font-semibold text-white transition hover:brightness-105">{t('confirm')}</button>
            </div>
          </div>
        </div>
      ) : null}

      {settingsDialogOpen && schedule ? (
        <ScheduleDefaultsDialog
          schedule={schedule}
          providerId={providerId}
          onClose={() => setSettingsDialogOpen(false)}
          onSave={async (patch) => {
            if (await saveListChange(() => patch ?? {})) setSettingsDialogOpen(false)
          }}
          t={t}
        />
      ) : null}
    </div>
  )
}

function ScheduleTaskDialog({
  dialog,
  providerId,
  error,
  onClose,
  onDraftChange,
  onPickWorkspace,
  onSubmit,
  onOpenSettings,
  t
}: {
  dialog: TaskDialogState
  providerId?: string
  error: string | null
  onClose: () => void
  onDraftChange: (draft: ScheduledTaskV1) => void
  onPickWorkspace: () => void
  onSubmit: () => void
  onOpenSettings: () => void
  t: (key: string, values?: Record<string, unknown>) => string
}): ReactElement {
  const draft = dialog.draft
  const updateDraft = (patch: Partial<ScheduledTaskV1>): void => {
    onDraftChange({ ...draft, ...patch })
  }
  const updateSchedule = (patch: Partial<ScheduledTaskV1['schedule']>): void => {
    onDraftChange({ ...draft, schedule: { ...draft.schedule, ...patch } })
  }
  const promptCount = draft.prompt.length
  const title = dialog.mode === 'create' ? t('scheduleCreateTask') : t('scheduleEditTask')
  const selectedModel = normalizeScheduleModelForProvider(draft.model, providerId)
  const modelOptions = scheduleModelOptionsForProvider(selectedModel, providerId)

  return (
    <div
      className="ds-no-drag fixed inset-0 z-[90] flex items-center justify-center bg-black/40 px-4 py-2 backdrop-blur-sm"
      onMouseDown={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-task-dialog-title"
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        className="flex max-h-[calc(100vh-1rem)] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_30px_90px_rgba(15,23,42,0.28)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-ds-border-muted px-6 py-3">
          <div className="min-w-0">
            <h2 id="schedule-task-dialog-title" className="truncate text-[15px] font-semibold text-ds-ink">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            aria-label={t('close')}
            title={t('close')}
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <div className="grid gap-4">
            <ScheduleDialogSection
              icon={<Timer className="h-4 w-4" strokeWidth={1.8} />}
              title={t('scheduleTaskSectionContent')}
            >
              <label className="grid gap-2">
                <FieldLabel required>{t('scheduleTaskName')}</FieldLabel>
                <div className="relative">
                  <input
                    value={draft.title}
                    maxLength={50}
                    onChange={(event) => updateDraft({ title: event.target.value })}
                    placeholder={t('scheduleTaskNamePlaceholder')}
                    className="h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 pr-14 text-[14px] text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-ds-faint">
                    {draft.title.length}/50
                  </span>
                </div>
              </label>

              <label className="grid gap-2">
                <FieldLabel required>{t('scheduleTaskPrompt')}</FieldLabel>
                <div className="relative">
                  <textarea
                    value={draft.prompt}
                    maxLength={8_000}
                    onChange={(event) => updateDraft({ prompt: event.target.value })}
                    placeholder={t('scheduleTaskPromptPlaceholder')}
                    className="min-h-[108px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/55 px-3 py-3 pb-8 text-[14px] leading-6 text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                  />
                  <span className="pointer-events-none absolute bottom-3 right-3 text-[12px] text-ds-faint">
                    {promptCount}/8000
                  </span>
                </div>
              </label>
            </ScheduleDialogSection>

            <ScheduleDialogSection
              icon={<Brain className="h-4 w-4" strokeWidth={1.8} />}
              title={t('scheduleTaskSectionModel')}
            >
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <label className="grid gap-2">
                  <FieldLabel required>{t('scheduleModel')}</FieldLabel>
                  <select
                    value={selectedModel}
                    onChange={(event) => updateDraft({ model: event.target.value })}
                    className="h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[14px] text-ds-ink outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                  >
                    {modelOptions.map((model) => (
                      <option key={model} value={model}>{model}</option>
                    ))}
                  </select>
                </label>

                <div className="grid gap-2">
                  <FieldLabel>{t('scheduleReasoning')}</FieldLabel>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {SCHEDULE_REASONING_OPTIONS.map((effort) => (
                      <SegmentButton
                        key={effort}
                        selected={draft.reasoningEffort === effort}
                        onClick={() => updateDraft({ reasoningEffort: effort })}
                      >
                        {scheduleReasoningLabel(effort, t)}
                      </SegmentButton>
                    ))}
                  </div>
                </div>
              </div>
            </ScheduleDialogSection>

            <ScheduleDialogSection
              icon={<CalendarClock className="h-4 w-4" strokeWidth={1.8} />}
              title={t('scheduleTaskSectionTiming')}
            >
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
                <div className="grid gap-2">
                  <FieldLabel required>{t('scheduleRunAt')}</FieldLabel>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {SCHEDULE_KIND_OPTIONS.map((kind) => (
                      <SegmentButton
                        key={kind}
                        selected={draft.schedule.kind === kind}
                        onClick={() => updateSchedule({ kind })}
                      >
                        {t(`scheduleKind_${kind}`)}
                      </SegmentButton>
                    ))}
                  </div>
                </div>

                {draft.schedule.kind === 'daily' ? (
                  <div className="grid gap-2">
                    <FieldLabel>{t('scheduleDailyTime')}</FieldLabel>
                    <ScheduleTimePicker
                      value={draft.schedule.timeOfDay}
                      onChange={(timeOfDay) => updateSchedule({
                        timeOfDay,
                        times: [...new Set([timeOfDay, ...(draft.schedule.times ?? []).filter(time => time !== draft.schedule.timeOfDay)])].sort()
                      })}
                      t={t}
                    />
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {(draft.schedule.times ?? [draft.schedule.timeOfDay]).map((tm) => (
                        <span key={tm} className="inline-flex items-center gap-1 rounded-lg bg-accent/12 px-2 py-0.5 text-[11.5px] font-medium text-accent">
                          {tm}
                          {(draft.schedule.times ?? [draft.schedule.timeOfDay]).length > 1 ? (
                            <button
                              type="button"
                              onClick={() => {
                                const remaining = (draft.schedule.times ?? [draft.schedule.timeOfDay]).filter((item) => item !== tm)
                                updateSchedule({ timeOfDay: remaining[0] ?? '09:00', times: remaining })
                              }}
                              className="inline-flex items-center justify-center hover:opacity-70"
                              aria-label={`Remove ${tm}`}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </span>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          const existing = draft.schedule.times ?? [draft.schedule.timeOfDay]
                          const candidates = ['09:00', '12:00', '18:00', '21:00', '08:00', '15:00']
                          const nextTime = candidates.find((c) => !existing.includes(c))
                          if (nextTime) updateSchedule({ times: [...existing, nextTime].sort() })
                        }}
                        aria-label="Add time"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-ds-border text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <select
                      value={draft.schedule.timezone ?? ''}
                      onChange={(event) => updateSchedule({ timezone: event.target.value || undefined })}
                      aria-label="Timezone"
                      className="h-9 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[12.5px] text-ds-ink outline-none focus:border-accent/45"
                    >
                      {TIMEZONE_OPTIONS.map((opt) => (
                        <option key={opt.value || 'local'} value={opt.value}>
                          {opt.labelZh} / {opt.labelEn}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : draft.schedule.kind === 'at' ? (
                  <label className="grid gap-2">
                    <FieldLabel>{t('scheduleAtTime')}</FieldLabel>
                    <input
                      type="datetime-local"
                      value={dateTimeLocalValueFromIso(draft.schedule.atTime)}
                      onChange={(event) => updateSchedule({ atTime: isoFromDateTimeLocalValue(event.target.value) })}
                      className="h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[14px] text-ds-ink outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                    />
                  </label>
                ) : draft.schedule.kind === 'interval' ? (
                  <label className="grid gap-2">
                    <FieldLabel>{t('scheduleEveryMinutes')}</FieldLabel>
                    <input
                      type="number"
                      min={1}
                      max={10080}
                      value={draft.schedule.everyMinutes}
                      onChange={(event) => updateSchedule({ everyMinutes: Number(event.target.value) })}
                      className="h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[14px] text-ds-ink outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                    />
                  </label>
                ) : (
                  <div className="flex min-h-10 items-center rounded-xl bg-ds-subtle px-3 text-[13px] text-ds-muted">
                    {t('scheduleManualHint')}
                  </div>
                )}
              </div>
            </ScheduleDialogSection>

            <ScheduleDialogSection
              icon={<Folder className="h-4 w-4" strokeWidth={1.8} />}
              title={t('scheduleTaskSectionEnvironment')}
            >
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_180px]">
                <label className="grid gap-2">
                  <FieldLabel>{t('scheduleWorkspace')}</FieldLabel>
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_138px]">
                    <input
                      value={draft.workspaceRoot}
                      onChange={(event) => updateDraft({ workspaceRoot: event.target.value })}
                      placeholder={t('scheduleWorkspacePlaceholder')}
                      className="h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[14px] text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent/45 focus:ring-2 focus:ring-accent/15"
                    />
                    <button
                      type="button"
                      onClick={onPickWorkspace}
                      className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                    >
                      <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
                      {draft.workspaceRoot.trim() ? t('changeWorkspace') : t('selectWorkspace')}
                    </button>
                  </div>
                </label>

                <div className="grid gap-2">
                  <FieldLabel>{t('scheduleTaskEnabled')}</FieldLabel>
                  <button
                    type="button"
                    onClick={() => updateDraft({ enabled: !draft.enabled })}
                    className="flex h-10 items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                    aria-pressed={draft.enabled}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <Power className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                      <span className="truncate">{t('scheduleTaskEnabled')}</span>
                    </span>
                    <span className={`relative h-5 w-9 shrink-0 rounded-full transition ${draft.enabled ? 'bg-accent' : 'bg-ds-border'}`}>
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${draft.enabled ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                  </button>
                </div>
              </div>
            </ScheduleDialogSection>
          </div>

          {error ? (
            <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
              {error}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-ds-border-muted bg-ds-card px-6 py-3">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.8} />
            {t('scheduleAdvancedSettings')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-ds-border bg-ds-card px-4 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              className="h-9 rounded-lg bg-accent px-5 text-[13px] font-semibold text-white transition hover:brightness-105"
            >
              {t('confirm')}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}

function ScheduleDialogSection({
  icon,
  title,
  children
}: {
  icon: ReactElement
  title: string
  children: ReactNode
}): ReactElement {
  return (
    <section className="grid gap-3 border-t border-ds-border-muted pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-ds-ink">
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-ds-subtle text-ds-muted">
          {icon}
        </span>
        <span>{title}</span>
      </div>
      {children}
    </section>
  )
}

function FieldLabel({
  children,
  required = false
}: {
  children: ReactNode
  required?: boolean
}): ReactElement {
  return (
    <span className="flex min-h-5 items-center gap-1 text-[13px] font-medium text-ds-ink">
      <span className="min-w-0 truncate">{children}</span>
      {required ? <span className="text-red-500">*</span> : null}
    </span>
  )
}

function SegmentButton({
  selected,
  onClick,
  children
}: {
  selected: boolean
  onClick: () => void
  children: ReactNode
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-9 min-w-0 rounded-xl border px-2.5 text-[12.5px] font-semibold transition ${
        selected
          ? 'border-accent/45 bg-accent/10 text-ds-ink shadow-sm'
          : 'border-ds-border bg-ds-main/55 text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
      }`}
    >
      <span className="block truncate">{children}</span>
    </button>
  )
}

function ScheduleTimePicker({
  value,
  onChange,
  t
}: {
  value: string
  onChange: (value: string) => void
  t: (key: string, values?: Record<string, unknown>) => string
}): ReactElement {
  const [hour, minute] = splitTimeOfDay(value)
  const selectClass = 'h-10 w-full rounded-xl border border-ds-border bg-ds-main/55 px-3 text-[14px] text-ds-ink outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/15'

  return (
    <div className="grid grid-cols-2 gap-2">
      <select
        value={hour}
        onChange={(event) => onChange(`${event.target.value}:${minute}`)}
        className={selectClass}
        aria-label={t('scheduleTimeHour')}
      >
        {TIME_HOURS.map((item) => (
          <option key={item} value={item}>{item}</option>
        ))}
      </select>
      <select
        value={minute}
        onChange={(event) => onChange(`${hour}:${event.target.value}`)}
        className={selectClass}
        aria-label={t('scheduleTimeMinute')}
      >
        {TIME_MINUTES.map((item) => (
          <option key={item} value={item}>{item}</option>
        ))}
      </select>
    </div>
  )
}

function splitTimeOfDay(value: string): [string, string] {
  const match = /^(?<hour>[01]\d|2[0-3]):(?<minute>[0-5]\d)$/u.exec(value)
  return [match?.groups?.hour ?? '09', match?.groups?.minute ?? '00']
}
