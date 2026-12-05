import type { AppSettingsV1, ScheduledTaskV1 } from '../shared/app-settings'

export type ScheduleFlowMigrationRequest = (settings: AppSettingsV1, path: string, init: { method: string; body: string; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; body: string }>

export async function migrateSchedulesToFlows<T extends AppSettingsV1>(options: {
  settings: T
  request: ScheduleFlowMigrationRequest
  patchSettings: (patch: { schedule: { enabled: boolean } }) => Promise<T>
  logError: (scope: string, message: string, details?: Record<string, unknown>) => void
}): Promise<T> {
  if (!options.settings.schedule.tasks.length) return options.settings
  const response = await options.request(options.settings, '/v1/flows/migrations/schedules', {
    method: 'POST', body: JSON.stringify({ tasks: options.settings.schedule.tasks }), headers: { 'content-type': 'application/json' }
  })
  if (!response.ok) {
    options.logError('schedule-flow-migration', 'Failed to migrate scheduled tasks to Flow; legacy scheduling remains enabled', { status: response.status, body: response.body.slice(0, 1000) })
    return options.settings
  }
  try {
    const parsed = JSON.parse(response.body) as { migrated?: boolean; idempotent?: boolean }
    if (parsed.migrated !== true && parsed.idempotent !== true) throw new Error('Runtime did not confirm schedule migration')
    return await options.patchSettings({ schedule: { enabled: false } })
  } catch (error) {
    options.logError('schedule-flow-migration', 'Runtime returned an invalid schedule migration response; legacy scheduling remains enabled', { message: error instanceof Error ? error.message : String(error) })
    return options.settings
  }
}

/**
 * v0.6.0 safe restoration: stops migrating tool-using scheduled tasks into
 * tool-stripped Flow agent nodes (`tools: []`). When a workspace was previously
 * switched to legacy Flow compatibility (`schedule.enabled === false` with
 * existing tasks), pauses the auto-generated `flow_schedule_*` triggers while
 * preserving Flow run history, restores any MCP-only tasks created during the
 * split-brain period, and re-enables native `ScheduleRuntime`.
 */
export async function restoreScheduleRuntimeFromLegacyFlows<T extends AppSettingsV1>(options: {
  settings: T
  request: ScheduleFlowMigrationRequest
  patchSettings: (patch: { schedule: { enabled: boolean; tasks?: ScheduledTaskV1[] } }) => Promise<T>
  logError: (scope: string, message: string, details?: Record<string, unknown>) => void
}): Promise<T> {
  if (options.settings.schedule.enabled !== false || !options.settings.schedule.tasks.length) {
    return options.settings
  }
  try {
    const response = await options.request(options.settings, '/v1/flows/migrations/schedules/rollback', {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' }
    })
    if (!response.ok) {
      // Runtime may still be booting or offline; do not double-trigger until rollback succeeds
      options.logError('schedule-flow-rollback', 'Deferred schedule restoration because Runtime rollback endpoint was unavailable', {
        status: response.status,
        body: response.body.slice(0, 500)
      })
      return options.settings
    }
    const parsed = JSON.parse(response.body) as {
      rolledBack?: boolean
      restoredTasks?: ScheduledTaskV1[]
    }
    const existingById = new Map(options.settings.schedule.tasks.map((task) => [task.id, task]))
    const mergedTasks = [...options.settings.schedule.tasks]
    if (Array.isArray(parsed.restoredTasks)) {
      for (const task of parsed.restoredTasks) {
        if (task && typeof task.id === 'string' && !existingById.has(task.id)) {
          existingById.set(task.id, task)
          mergedTasks.push(task)
        }
      }
    }
    return await options.patchSettings({
      schedule: {
        enabled: true,
        ...(mergedTasks.length !== options.settings.schedule.tasks.length ? { tasks: mergedTasks } : {})
      }
    })
  } catch (error) {
    options.logError('schedule-flow-rollback', 'Failed to restore ScheduleRuntime from legacy Flow migration', {
      message: error instanceof Error ? error.message : String(error)
    })
    return options.settings
  }
}
