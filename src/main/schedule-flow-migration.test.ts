import { describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1, ScheduledTaskV1 } from '../shared/app-settings'
import { migrateSchedulesToFlows, restoreScheduleRuntimeFromLegacyFlows } from './schedule-flow-migration'

const sampleTask = (id = 'task-1'): ScheduledTaskV1 => ({
  id,
  title: 'Task',
  enabled: true,
  prompt: 'Run',
  workspaceRoot: '/tmp',
  model: 'model',
  reasoningEffort: 'medium',
  mode: 'agent',
  schedule: { kind: 'daily', everyMinutes: 60, timeOfDay: '09:00', atTime: '' },
  createdAt: '',
  updatedAt: '',
  lastRunAt: '',
  nextRunAt: '',
  lastStatus: 'idle',
  lastMessage: '',
  lastThreadId: ''
})

const settingsWithTask = (enabled = true): AppSettingsV1 => ({
  schedule: { enabled, tasks: [sampleTask('task-1')] }
}) as unknown as AppSettingsV1

describe('schedule to Flow startup migration & v0.6.0 safe restoration', () => {
  it('disables legacy execution only after Runtime confirms the idempotent migration', async () => {
    const settings = settingsWithTask(true)
    const patchSettings = vi.fn(async () => ({ ...settings, schedule: { ...settings.schedule, enabled: false } }))
    const request = vi.fn(async () => ({ ok: true, status: 200, body: JSON.stringify({ migrated: true }) }))
    const result = await migrateSchedulesToFlows({ settings, request, patchSettings, logError: vi.fn() })
    expect(request).toHaveBeenCalledWith(settings, '/v1/flows/migrations/schedules', expect.objectContaining({ method: 'POST' }))
    expect(patchSettings).toHaveBeenCalledWith({ schedule: { enabled: false } })
    expect(result.schedule.enabled).toBe(false)
  })
  it('keeps legacy execution enabled when migration fails', async () => {
    const settings = settingsWithTask(true)
    const patchSettings = vi.fn()
    const logError = vi.fn()
    const result = await migrateSchedulesToFlows({ settings, request: vi.fn(async () => ({ ok: false, status: 503, body: 'offline' })), patchSettings, logError })
    expect(result).toBe(settings)
    expect(patchSettings).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalled()
  })
  it('restoreScheduleRuntimeFromLegacyFlows leaves normal enabled schedules untouched and never strips tools', async () => {
    const settings = settingsWithTask(true)
    const request = vi.fn()
    const patchSettings = vi.fn()
    const result = await restoreScheduleRuntimeFromLegacyFlows({ settings, request, patchSettings, logError: vi.fn() })
    expect(result).toBe(settings)
    expect(request).not.toHaveBeenCalled()
    expect(patchSettings).not.toHaveBeenCalled()
  })
  it('restoreScheduleRuntimeFromLegacyFlows rolls back disabled legacy schedules, merges MCP-created tasks, and re-enables ScheduleRuntime', async () => {
    const settings = settingsWithTask(false)
    const mcpTask = sampleTask('mcp-task-2')
    const request = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({ rolledBack: true, restoredTasks: [sampleTask('task-1'), mcpTask], pausedFlowIds: ['flow_schedule_task-1'] })
    }))
    const patchSettings = vi.fn(async (patch: { schedule: { enabled: boolean; tasks?: ScheduledTaskV1[] } }) => ({
      ...settings,
      schedule: { ...settings.schedule, ...patch.schedule }
    }))
    const result = await restoreScheduleRuntimeFromLegacyFlows({ settings, request, patchSettings, logError: vi.fn() })
    expect(request).toHaveBeenCalledWith(settings, '/v1/flows/migrations/schedules/rollback', expect.objectContaining({ method: 'POST' }))
    expect(result.schedule.enabled).toBe(true)
    expect(result.schedule.tasks.map((t) => t.id)).toEqual(['task-1', 'mcp-task-2'])
  })
})
