import { browserStorage, type BrowserStorageLike } from '../../lib/browser-storage'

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
  id: 'hsr-cpiii' | 'hsr-settlement-saa' | 'di-bao' | 'operational' | 'leveling' | 'plane-control'
  name: string
  taskType: 'deformation' | 'leveling-network' | 'control-network' | 'traverse-network' | 'gnss' | 'resection'
  monitoringType: string
  unit: string
  warningThreshold?: number
  alarmThreshold?: number
}

export const ENGINEERING_PROJECT_TEMPLATES: ReadonlyArray<EngineeringProjectTemplatePreset> = [
  {
    id: 'di-bao',
    name: '地铁保护区第三方监测',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 10,
    alarmThreshold: 20
  },
  {
    id: 'operational',
    name: '运营期结构长期变形监测',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 5,
    alarmThreshold: 10
  },
  {
    id: 'leveling',
    name: '水准高程控制网复测',
    taskType: 'leveling-network',
    monitoringType: 'settlement',
    unit: 'm'
  },
  {
    id: 'plane-control',
    name: '平面导线控制网测量',
    taskType: 'control-network',
    monitoringType: 'displacement',
    unit: 'm'
  },
  {
    id: 'hsr-cpiii',
    name: '高铁 CPI/CPII/CPIII 精测平差与评估',
    taskType: 'control-network',
    monitoringType: 'displacement',
    unit: 'm'
  },
  {
    id: 'hsr-settlement-saa',
    name: '高铁线下沉降铺轨评估与隧道 SAA 量测',
    taskType: 'deformation',
    monitoringType: 'settlement',
    unit: 'mm',
    warningThreshold: 10,
    alarmThreshold: 15
  }
]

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
