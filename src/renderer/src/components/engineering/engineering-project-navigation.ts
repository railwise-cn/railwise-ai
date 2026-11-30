import { browserStorage, type BrowserStorageLike } from '../../lib/browser-storage'
import {
  ENGINEERING_SCENARIOS,
  type EngineeringScenarioId,
  type EngineeringSurveyTierId
} from './engineering-scenario-catalog'

const PENDING_ENGINEERING_PROJECT_KEY = 'workwise.engineering.pendingProject.v1'
const ACTIVE_ENGINEERING_PROJECT_KEY = 'workwise.engineering.activeProject.v1'
const PREFERRED_ENGINEERING_THREAD_PREFIX = 'workwise.engineering.activeThreadByProject.v1:'

const LEGACY_PLACEHOLDER_PROJECT_NAMES = new Set(['新建内业任务', 'New Survey Job', '默认任务'])
const LEGACY_PLACEHOLDER_THREAD_TITLES = new Set([
  'Survey AI · 新建内业任务',
  'Survey AI · New Survey Job',
  'Survey AI 会话',
  'Survey AI'
])

export function getPreferredEngineeringThreadId(
  projectId: string,
  storage: BrowserStorageLike | null = browserStorage()
): string {
  const normalized = projectId.trim()
  if (!normalized || !storage) return ''
  try {
    return storage.getItem(`${PREFERRED_ENGINEERING_THREAD_PREFIX}${normalized}`)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function setPreferredEngineeringThreadId(
  projectId: string,
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  const normalizedProject = projectId.trim()
  const normalizedThread = threadId.trim()
  if (!normalizedProject || !storage) return
  try {
    if (normalizedThread) {
      storage.setItem(`${PREFERRED_ENGINEERING_THREAD_PREFIX}${normalizedProject}`, normalizedThread)
    } else {
      storage.removeItem?.(`${PREFERRED_ENGINEERING_THREAD_PREFIX}${normalizedProject}`)
    }
  } catch {
    /* Preferred thread selection remains active for the current session. */
  }
}

/**
 * Detects an old placeholder conversation (e.g. a monitoring template chat created under
 * "新建内业任务" BEFORE a control-network folder like "y7" was imported into the same project)
 * so we can automatically open a fresh clean thread for the imported project while preserving
 * the legacy conversation in the project's thread history dropdown.
 */
export function isLegacyMismatchedEngineeringThread(
  thread: { title?: string; updatedAt?: string; messageCount?: number },
  projectName?: string,
  freshAfterIso?: string
): boolean {
  if (!freshAfterIso || !projectName) return false
  const trimmedProject = projectName.trim()
  if (!trimmedProject || LEGACY_PLACEHOLDER_PROJECT_NAMES.has(trimmedProject)) return false
  const trimmedTitle = (thread.title ?? '').trim()
  if (!LEGACY_PLACEHOLDER_THREAD_TITLES.has(trimmedTitle)) return false
  if ((thread.messageCount ?? 0) <= 0) return false
  const threadMs = Date.parse(thread.updatedAt ?? '')
  const freshMs = Date.parse(freshAfterIso)
  if (!Number.isFinite(threadMs) || !Number.isFinite(freshMs)) return false
  return threadMs < freshMs
}

export function requestEngineeringProjectOpen(
  projectId: string,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  const normalized = projectId.trim()
  if (!normalized || !storage) return
  try {
    storage.setItem(PENDING_ENGINEERING_PROJECT_KEY, normalized)
  } catch {
    /* The active Engineering view can still receive the browser event. */
  }
}

export function consumeRequestedEngineeringProject(
  storage: BrowserStorageLike | null = browserStorage()
): string {
  if (!storage) return ''
  try {
    const projectId = storage.getItem(PENDING_ENGINEERING_PROJECT_KEY)?.trim() ?? ''
    if (projectId) {
      storage.removeItem?.(PENDING_ENGINEERING_PROJECT_KEY)
      setActiveEngineeringProject(projectId, storage)
    }
    return projectId
  } catch {
    return ''
  }
}

export function dispatchEngineeringProjectOpen(projectId: string): void {
  requestEngineeringProjectOpen(projectId)
  setActiveEngineeringProject(projectId)
  window.dispatchEvent(new CustomEvent('workwise:engineering-open-project'))
}

export function activeEngineeringProjectId(
  storage: BrowserStorageLike | null = browserStorage()
): string {
  if (!storage) return ''
  try {
    return storage.getItem(ACTIVE_ENGINEERING_PROJECT_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function setActiveEngineeringProject(
  projectId: string,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  const normalized = projectId.trim()
  if (!storage) return
  try {
    if (normalized) storage.setItem(ACTIVE_ENGINEERING_PROJECT_KEY, normalized)
    else storage.removeItem?.(ACTIVE_ENGINEERING_PROJECT_KEY)
  } catch {
    /* Project selection remains active for the current rendered view. */
  }
}

export function chooseEngineeringProjectId(
  currentProjectId: string,
  projects: ReadonlyArray<{ id: string }>,
  storedProjectId: string
): string {
  if (projects.some((project) => project.id === currentProjectId)) return currentProjectId
  if (projects.some((project) => project.id === storedProjectId)) return storedProjectId
  return projects[0]?.id ?? ''
}

export type EngineeringProjectTemplatePreset = {
  id:
    | EngineeringScenarioId
    | 'hsr-cpiii'
    | 'hsr-settlement-saa'
    | 'di-bao'
    | 'operational'
    | 'leveling'
    | 'plane-control'
  surveyTier?: EngineeringSurveyTierId
  scenarioId?: EngineeringScenarioId
  standardCode?: string
  name: string
  nameEn?: string
  badgeZh?: string
  badgeEn?: string
  subtitleZh?: string
  subtitleEn?: string
  taskType: 'deformation' | 'leveling-network' | 'control-network' | 'traverse-network' | 'gnss' | 'resection'
  monitoringType: string
  unit: string
  warningThreshold?: number
  alarmThreshold?: number
  defaultPlaneGrade?: string
  defaultHeightGrade?: string
}

export const ENGINEERING_PROJECT_TEMPLATES: ReadonlyArray<EngineeringProjectTemplatePreset> = ENGINEERING_SCENARIOS.map(
  (scenario) => ({
    id: scenario.id,
    surveyTier: scenario.tier,
    scenarioId: scenario.id,
    standardCode: scenario.standardCode,
    name: scenario.nameZh,
    nameEn: scenario.nameEn,
    badgeZh: scenario.shortBadgeZh,
    badgeEn: scenario.shortBadgeEn,
    subtitleZh: scenario.subtitleZh,
    subtitleEn: scenario.subtitleEn,
    taskType: scenario.taskType,
    monitoringType: scenario.monitoringType,
    unit: scenario.unit,
    ...(scenario.warningThreshold !== undefined ? { warningThreshold: scenario.warningThreshold } : {}),
    ...(scenario.alarmThreshold !== undefined ? { alarmThreshold: scenario.alarmThreshold } : {}),
    ...(scenario.defaultPlaneGrade ? { defaultPlaneGrade: scenario.defaultPlaneGrade } : {}),
    ...(scenario.defaultHeightGrade ? { defaultHeightGrade: scenario.defaultHeightGrade } : {})
  })
)

function isTemplatePreset(value: unknown): value is EngineeringProjectTemplatePreset {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'taskType' in value &&
    'unit' in value &&
    typeof (value as EngineeringProjectTemplatePreset).taskType === 'string'
  )
}

export function dispatchEngineeringProjectCreate(preset?: EngineeringProjectTemplatePreset | unknown): void {
  const detail = isTemplatePreset(preset) ? preset : null
  window.dispatchEvent(new CustomEvent('workwise:engineering-create-project', { detail }))
}

export function dispatchEngineeringAiOpen(): void {
  window.dispatchEvent(new CustomEvent('workwise:engineering-open-ai'))
}
