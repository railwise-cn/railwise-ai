// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { WORKSPACE_FILE_PREVIEW_EVENT, type WorkspaceFilePreviewDetail } from '../../lib/workspace-file-preview'
import { EngineeringWorkspaceView } from './EngineeringWorkspaceView'
import { dispatchEngineeringProjectCreate, ENGINEERING_PROJECT_TEMPLATES } from './engineering-project-navigation'
import { SurveyAdjustmentPanel } from './SurveyAdjustmentPanel'

const { request, ensureThread } = vi.hoisted(() => ({
  request: vi.fn(),
  ensureThread: vi.fn()
}))

vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: { runtimeRequest: request } }))
vi.mock('../../store/chat-store', () => ({
  useChatStore: (select: (state: unknown) => unknown) =>
    select({
      ensureEngineeringThread: ensureThread,
      threads: [],
      activeThreadId: null,
      blocks: [],
      liveAssistant: '',
      busy: false,
      runtimeConnection: 'ready',
      error: null,
      lastSeq: 0,
      refreshThreads: vi.fn(),
      selectThread: vi.fn(),
      probeRuntime: vi.fn(),
      openSettings: vi.fn(),
      composerModel: 'test-model'
    })
}))
vi.mock('./EngineeringAiCommandCenter', () => ({
  EngineeringAiCommandCenter: ({ onCollapse }: { onCollapse?: () => void }) =>
    createElement(
      'div',
      { 'data-testid': 'mock-ai-command-center' },
      createElement('textarea', { 'aria-label': 'AI input' }),
      onCollapse ? createElement('button', { 'data-testid': 'collapse-ai', onClick: onCollapse }, 'Collapse') : null
    )
}))

describe('Neiye side-by-side studio, template creation, native preview, and server redeclare', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const storage = new Map<string, string>()
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key)
      }
    })
    await i18n.changeLanguage('zh')
    request.mockReset()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('renders side-by-side AI pane without modal dialog, creates mm monitoring project from template, and opens deliverables in right preview', async () => {
    const baseProject = {
      id: 'proj-1',
      name: '地铁保护区第三方监测',
      taskType: 'deformation',
      monitoringType: 'settlement',
      unit: 'mm',
      signConvention: 'positive',
      thresholds: { warning: 10, alarm: 20 },
      reportPeriod: {},
      workspace: '/workspace',
      revision: 1,
      updatedAt: '2026-11-08T00:00:00Z'
    }
    const dataset = {
      id: 'ds-1',
      sourceFileName: '日报表.xlsx',
      sourceFileHash: 'a'.repeat(64),
      fieldMapping: { point: '测点编号', value: '本次变化量(mm)', timestamp: '观测时间' },
      unknownColumns: ['累计变化量(mm)', '备注'],
      rowCount: 12,
      columnCount: 5,
      observationCount: 12,
      timeRange: { start: '2026-11-08T08:00:00Z', end: '2026-11-08T08:00:00Z' },
      status: 'validated',
      revision: 1,
      findings: [{ id: 'f-1', code: 'unit_conflict', severity: 'warning', message: '单位提示', suggestion: '对齐单位', status: 'open' }],
      updatedAt: '2026-11-08T00:00:00Z'
    }
    const network = {
      id: 'net-1',
      revision: 1,
      networkType: 'leveling',
      verticalDatum: '1985国家高程基准',
      qualityStatus: 'validated',
      sourceFile: { name: '二等水准.in2', disposition: 'adjustment-ready' }
    }
    const manifest = {
      id: 'man-1',
      runId: 'run-1',
      reviewStatus: 'draft',
      outputs: [{ path: '.workwise/deliverables/run-1/report.docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sha256: 'b'.repeat(64), sizeBytes: 4096 }],
      citations: [],
      validation: { valid: true, errors: [], warnings: [] }
    }

    const createdPayloads: Array<Record<string, unknown>> = []
    request.mockImplementation(async (path: string, method = 'GET', body?: string) => {
      if (path === '/v1/engineering/projects' && method === 'POST') {
        const parsed = JSON.parse(body!) as Record<string, unknown>
        createdPayloads.push(parsed)
        return { ok: true, status: 201, body: JSON.stringify({ project: { ...baseProject, ...parsed, id: 'proj-dibao' } }) }
      }
      if (path === '/v1/engineering/projects') {
        return { ok: true, status: 200, body: JSON.stringify({ projects: [baseProject] }) }
      }
      if (path.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ project: baseProject, datasets: [dataset], analyses: [], runs: [], manifests: [manifest] })
        }
      }
      if (path.includes('/survey/networks?')) {
        return { ok: true, status: 200, body: JSON.stringify({ networks: [network] }) }
      }
      if (path.includes('/adjustments?')) {
        return { ok: true, status: 200, body: JSON.stringify({ adjustments: [] }) }
      }
      if (path.includes('/remap') && method === 'POST') {
        return { ok: true, status: 200, body: JSON.stringify({ dataset, project: baseProject }) }
      }
      return { ok: true, status: 200, body: JSON.stringify({}) }
    })

    await act(async () => {
      root.render(createElement(EngineeringWorkspaceView, { workspaceRoot: '/workspace', runtimeReady: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    // Side-by-side persistent AI pane is rendered as an <aside>, NOT trapped inside a modal <dialog>
    const aiPane = container.querySelector('[data-testid="engineering-persistent-chat"]')!
    expect(aiPane).not.toBeNull()
    expect(aiPane.tagName).toBe('ASIDE')
    expect(aiPane.closest('dialog')).toBeNull()
    expect(aiPane.hasAttribute('hidden')).toBe(false)

    // Collapsing keeps the exact same DOM node mounted
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="collapse-ai"]')!.click()
    })
    expect(container.querySelector('[data-testid="engineering-persistent-chat"]')).toBe(aiPane)
    expect(aiPane.hasAttribute('hidden')).toBe(true)

    // Dual-source switcher is shown when project has both monitoring datasets and survey networks
    expect(container.querySelector('[data-testid="engineering-dual-source-switcher"]')).not.toBeNull()

    // Delivery preview button dispatches native right-sidebar file preview event
    const previewEvents: WorkspaceFilePreviewDetail[] = []
    const onPreview = (event: Event): void => {
      previewEvents.push((event as CustomEvent<WorkspaceFilePreviewDetail>).detail)
    }
    window.addEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
    try {
      const select = container.querySelector<HTMLSelectElement>('#engineering-view-select')!
      await act(async () => {
        select.value = 'delivery'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      const previewBtn = [...container.querySelectorAll('button')].find((btn) =>
        btn.textContent?.includes(i18n.t('engineeringPreviewFile'))
      )!
      await act(async () => previewBtn.click())
      expect(previewEvents).toEqual([{ workspaceRoot: '/workspace', path: '.workwise/deliverables/run-1/report.docx' }])
    } finally {
      window.removeEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
    }

    // Template project creation sets mm unit and warning/alarm thresholds automatically
    const metroMonTpl = ENGINEERING_PROJECT_TEMPLATES.find((tpl) => tpl.id === 'metro-protection-operational')!
    await act(async () => {
      dispatchEngineeringProjectCreate(metroMonTpl)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(createdPayloads).toHaveLength(1)
    expect(createdPayloads[0]).toMatchObject({
      name: '轨道交通保护区（地保）与运营期监测',
      taskType: 'deformation',
      unit: 'mm',
      thresholds: { warning: 10, alarm: 20 }
    })
  })

  it('supports file-free datum & known-point redeclare from retained survey source', async () => {
    const redeclarePayloads: Array<Record<string, unknown>> = []
    const surveyNet = {
      id: 'net-leveling-1',
      revision: 1,
      networkType: 'leveling',
      coordinateSystem: '待确认',
      verticalDatum: '待确认',
      unit: 'm',
      knownPoints: [],
      unknownPoints: [{ id: 'BM01', height: 12.5 }, { id: 'JC01', height: 12.8 }],
      observations: [{ id: 'o1', type: 'height-difference', from: 'BM01', to: 'JC01', value: 0.3, unit: 'm' }],
      qualityStatus: 'blocked',
      findings: [{ code: 'missing_datum', severity: 'blocking', message: '缺少已知高程基准点。' }],
      sourceEligibility: { eligible: true, findings: [] },
      rawSourceIntegrity: { status: 'verified', ledgerEntryCount: 2, errors: [] },
      sourceFile: {
        name: 'level.gsi',
        size: 64,
        sha256: 'c'.repeat(64),
        originalPreserved: true,
        detection: { format: 'leica-gsi8', vendor: 'Leica', confidence: 1, extensionConflict: false, matchedSignatures: [] },
        disposition: 'adjustment-ready',
        parserId: 'survey-parser',
        parserVersion: '1',
        recordCount: 1,
        diagnostics: [],
        rawRecordAnchors: []
      }
    }

    request.mockImplementation(async (path: string, method = 'GET', body?: string) => {
      if (path.includes('/survey/networks?')) return { ok: true, status: 200, body: JSON.stringify({ networks: [surveyNet] }) }
      if (path.includes('/adjustments?')) return { ok: true, status: 200, body: JSON.stringify({ adjustments: [] }) }
      if (path.endsWith('/redeclare') && method === 'POST') {
        const parsed = JSON.parse(body!) as Record<string, unknown>
        redeclarePayloads.push(parsed)
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            network: {
              ...surveyNet,
              id: 'net-leveling-2',
              revision: 2,
              verticalDatum: '1985国家高程基准',
              knownPoints: [{ id: 'BM01', known: true, height: 12.5 }],
              qualityStatus: 'validated',
              findings: []
            }
          })
        }
      }
      throw new Error(`Unexpected ${method} ${path}`)
    })

    await act(async () => {
      root.render(
        createElement(SurveyAdjustmentPanel, {
          project: { id: 'proj-survey', revision: 1, workspace: '/workspace' },
          runtimeReady: true,
          compact: true,
          preferredSection: 'network'
        })
      )
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    // Click parsed known-point pill + BM01 and datum chip 1985国家高程基准
    const bmPill = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === '+ BM01')!
    expect(bmPill).toBeDefined()
    await act(async () => bmPill.click())

    const datumChip = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === '1985国家高程基准')!
    expect(datumChip).toBeDefined()
    await act(async () => datumChip.click())

    const redeclareBtn = container.querySelector<HTMLButtonElement>('[data-testid="survey-server-redeclare"]')!
    expect(redeclareBtn).not.toBeNull()
    await act(async () => redeclareBtn.click())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    expect(redeclarePayloads).toHaveLength(1)
    expect(redeclarePayloads[0]).toMatchObject({
      projectId: 'proj-survey',
      sourceSha256: 'c'.repeat(64),
      networkType: 'leveling',
      knownPoints: [{ id: 'BM01', height: 12.5 }],
      referenceDeclaration: { verticalDatum: '1985国家高程基准' }
    })
  })

  it('keeps .engineering-continuous-shell horizontal in CSS and hides duplicate AI empty box until a project exists', async () => {
    const nodeFs = 'node:fs/promises'
    const nodePath = 'node:path'
    const [{ readFile }, { join }] = await Promise.all([
      import(/* @vite-ignore */ nodeFs),
      import(/* @vite-ignore */ nodePath)
    ])
    const css = await readFile(join(process.cwd(), 'src/renderer/src/styles/surfaces-write.css'), 'utf8')
    expect(css).toMatch(/\.engineering-continuous-shell\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*row;/s)
    expect(css).not.toMatch(/\.engineering-continuous-shell\s*\{[^}]*display:\s*grid;/s)
    expect(css).toContain('.engineering-persistent-chat[hidden]')

    let projects: Array<Record<string, unknown>> = []
    request.mockImplementation(async (path: string, method = 'GET', body?: string) => {
      if (path === '/v1/engineering/projects' && method === 'POST') {
        const parsed = JSON.parse(body!) as Record<string, unknown>
        const created = {
          id: 'proj-new',
          name: parsed.name ?? '地铁保护区第三方监测',
          taskType: parsed.taskType ?? 'deformation',
          monitoringType: parsed.monitoringType ?? 'settlement',
          unit: parsed.unit ?? 'mm',
          signConvention: 'positive',
          thresholds: { warning: 10, alarm: 20 },
          reportPeriod: {},
          workspace: '/workspace',
          revision: 1,
          updatedAt: '2026-11-29T00:00:00Z'
        }
        projects = [created]
        return { ok: true, status: 201, body: JSON.stringify({ project: created }) }
      }
      if (path === '/v1/engineering/projects') {
        return { ok: true, status: 200, body: JSON.stringify({ projects }) }
      }
      if (path.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ project: projects[0], datasets: [], analyses: [], runs: [], manifests: [] })
        }
      }
      return { ok: true, status: 200, body: JSON.stringify({ networks: [], adjustments: [] }) }
    })

    await act(async () => {
      root.render(createElement(EngineeringWorkspaceView, { workspaceRoot: '/workspace', runtimeReady: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    const aiPane = container.querySelector('[data-testid="engineering-persistent-chat"]')!
    expect(aiPane.hasAttribute('hidden')).toBe(true)

    const dibaoCard = [...container.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes('轨道交通保护区（地保）与运营期监测')
    )!
    expect(dibaoCard).toBeDefined()
    await act(async () => dibaoCard.click())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    expect(aiPane.hasAttribute('hidden')).toBe(false)
  })
})
