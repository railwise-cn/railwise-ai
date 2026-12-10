import {
  DEFAULT_SCHEDULE_INTERNAL_PORT,
  DEFAULT_SCHEDULE_MODEL,
  SCHEDULE_MODEL_IDS,
  type ScheduleSettingsPatchV1,
  type ScheduleSettingsV1,
  type ScheduledTaskV1
} from './app-settings-types'
import { isVisibleComposerModelIdForProvider } from './default-composer-models'
import {
  compactStrings,
  normalizeAtTime,
  normalizeBoolean,
  normalizePositiveInteger,
  normalizeRunMode,
  normalizeScheduleKind,
  normalizeScheduleReasoningEffort,
  normalizeStatus,
  normalizeTimeOfDay
} from './app-settings-normalizers'
import { normalizeComposerModelForProvider } from './default-composer-models'

export function normalizeScheduleModelForProvider(value: unknown, providerId?: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw ? normalizeComposerModelForProvider(raw, providerId) : DEFAULT_SCHEDULE_MODEL
}

export function scheduleModelOptionsForProvider(value: unknown, providerId?: string): string[] {
  const selected = normalizeScheduleModelForProvider(value, providerId)
  const options = SCHEDULE_MODEL_IDS.filter((model) => isVisibleComposerModelIdForProvider(model, providerId))
  return options.includes(selected as (typeof options)[number]) ? options : [selected, ...options]
}

export function normalizeScheduledTask(
  task: Partial<ScheduledTaskV1>,
  index: number,
  now: string,
  providerId?: string
): ScheduledTaskV1 {
  const schedule = task.schedule
  return {
    id: typeof task.id === 'string' && task.id.trim() ? task.id.trim() : `task-${index + 1}`,
    title: typeof task.title === 'string' && task.title.trim() ? task.title.trim() : `Task ${index + 1}`,
    enabled: normalizeBoolean(task.enabled, true),
    prompt: typeof task.prompt === 'string' ? task.prompt : '',
    workspaceRoot: typeof task.workspaceRoot === 'string' ? task.workspaceRoot.trim() : '',
    model: normalizeScheduleModelForProvider(task.model, providerId),
    reasoningEffort: normalizeScheduleReasoningEffort(task.reasoningEffort),
    mode: normalizeRunMode(task.mode),
    schedule: {
      kind: normalizeScheduleKind(schedule?.kind),
      everyMinutes: normalizePositiveInteger(schedule?.everyMinutes, 60, 1, 10_080),
      timeOfDay: normalizeTimeOfDay(schedule?.timeOfDay),
      atTime: normalizeAtTime(schedule?.atTime),
      ...(Array.isArray(schedule?.times) ? { times: [...new Set(schedule.times.map(value => normalizeTimeOfDay(value)))].sort() } : {}),
      ...(typeof schedule?.timezone === 'string' && schedule.timezone ? { timezone: schedule.timezone } : {})
    },
    createdAt: typeof task.createdAt === 'string' && task.createdAt ? task.createdAt : now,
    updatedAt: typeof task.updatedAt === 'string' && task.updatedAt ? task.updatedAt : now,
    lastRunAt: typeof task.lastRunAt === 'string' ? task.lastRunAt : '',
    nextRunAt: typeof task.nextRunAt === 'string' ? task.nextRunAt : '',
    lastStatus: normalizeStatus(task.lastStatus),
    lastMessage: typeof task.lastMessage === 'string' ? task.lastMessage : '',
    lastThreadId: typeof task.lastThreadId === 'string' ? task.lastThreadId : '',
    ...(typeof task.runtimeTaskId === 'string' && task.runtimeTaskId.trim() ? { runtimeTaskId: task.runtimeTaskId.trim() } : {}),
    ...(task.deliveryTarget &&
    typeof task.deliveryTarget === 'object' &&
    (task.deliveryTarget.provider === 'feishu' ||
      task.deliveryTarget.provider === 'weixin' ||
      task.deliveryTarget.provider === 'dingtalk') &&
    typeof task.deliveryTarget.chatId === 'string' &&
    task.deliveryTarget.chatId.trim()
      ? {
          deliveryTarget: {
            provider: task.deliveryTarget.provider,
            chatId: task.deliveryTarget.chatId.trim(),
            ...(typeof task.deliveryTarget.label === 'string' && task.deliveryTarget.label.trim()
              ? { label: task.deliveryTarget.label.trim() }
              : {})
          }
        }
      : {})
  }
}

export function defaultScheduleSettings(): ScheduleSettingsV1 {
  return {
    enabled: false,
    defaultWorkspaceRoot: '',
    model: DEFAULT_SCHEDULE_MODEL,
    mode: 'agent',
    promptPrefix: '',
    skills: {
      defaultNames: [],
      extraDirs: []
    },
    keepAwake: false,
    internal: {
      port: DEFAULT_SCHEDULE_INTERNAL_PORT,
      secret: ''
    },
    tasks: []
  }
}

export function normalizeScheduleSettings(
  input: ScheduleSettingsPatchV1 | undefined,
  providerId?: string
): ScheduleSettingsV1 {
  const defaults = defaultScheduleSettings()
  const source = input ?? {}
  const skills = source.skills ?? defaults.skills
  const internal = source.internal ?? defaults.internal
  const now = new Date().toISOString()
  return {
    enabled: normalizeBoolean(source.enabled, defaults.enabled),
    defaultWorkspaceRoot:
      typeof source.defaultWorkspaceRoot === 'string' ? source.defaultWorkspaceRoot.trim() : '',
    model: normalizeScheduleModelForProvider(source.model, providerId),
    mode: normalizeRunMode(source.mode),
    promptPrefix: typeof source.promptPrefix === 'string' ? source.promptPrefix : '',
    skills: {
      defaultNames: compactStrings(skills.defaultNames),
      extraDirs: compactStrings(skills.extraDirs)
    },
    keepAwake: normalizeBoolean(source.keepAwake, defaults.keepAwake),
    internal: {
      port: normalizePositiveInteger(internal.port, defaults.internal.port, 1024, 65_535),
      secret: typeof internal.secret === 'string' ? internal.secret.trim() : ''
    },
    tasks: Array.isArray(source.tasks)
      ? source.tasks.map((task, index) => normalizeScheduledTask(task as Partial<ScheduledTaskV1>, index, now, providerId))
      : []
  }
}

export function mergeScheduleSettings(
  current: ScheduleSettingsV1,
  patch: ScheduleSettingsPatchV1 | undefined,
  providerId?: string
): ScheduleSettingsV1 {
  if (!patch) return normalizeScheduleSettings(current, providerId)
  return normalizeScheduleSettings({
    ...current,
    ...patch,
    skills: {
      ...current.skills,
      ...(patch.skills ?? {})
    },
    internal: {
      ...current.internal,
      ...(patch.internal ?? {})
    },
    tasks: patch.tasks ?? current.tasks
  }, providerId)
}

export { normalizeScheduleSpec } from '../../kun/src/contracts/schedule'
