import { describe, expect, it } from 'vitest'
import {
  clawMirrorPayloadSchema,
  clawImInstallPollPayloadSchema,
  designDocumentSavePayloadSchema,
  designExportPayloadSchema,
  designPptxBytesExportPayloadSchema,
  designPptxRevisionReadPayloadSchema,
  designPptxRevisionSavePayloadSchema,
  isSafeOpenExternalUrl,
  notificationPayloadSchema,
  runtimeRequestPayloadSchema,
  scheduleTaskFromTextPayloadSchema,
  settingsPatchSchema,
  shellOpenExternalUrlSchema,
  skillListPayloadSchema,
  sseStartPayloadSchema,
  workspaceDirectoryCreatePayloadSchema,
  workspaceDirectoryTargetPayloadSchema,
  workspaceEntryDeletePayloadSchema,
  workspaceEntryRenamePayloadSchema,
  workspacePreviewPayloadSchema,
  workspaceMigrationImportPayloadSchema,
  writeExportPayloadSchema,
  writeRichClipboardPayloadSchema,
  writeInlineCompletionPayloadSchema
} from './app-ipc-schemas'
import {
  DESIGN_DOCUMENT_LIMITS,
  createDesignDocument
} from '../../shared/design-document'

describe('app-ipc-schemas', () => {
  it('keeps public-query preparation separate from read-only eligibility and ordinary retry', () => {
    const path='/v1/tasks/task-1/prepare-public-query-recovery'
    const body={expectedRevision:4,idempotencyKey:'prepare-once',confirmed:true}
    expect(runtimeRequestPayloadSchema.safeParse({path,method:'POST',body:JSON.stringify(body)}).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({path:'/v1/tasks/task-1/public-query-recovery'}).success).toBe(true)
    for(const request of [
      {path,method:'GET'}, {path,method:'POST'}, {path,method:'POST',body:'{'},
      ...[`${path}?force=1`,`${path}#force`,path.replace('task-1','task-1%2Fother')].map(path=>({path,method:'POST',body:JSON.stringify(body)})),
      ...[{confirmed:false},{expectedRevision:-1},{allowUnknown:true},{origins:['*']},{toolNames:['send_message']},{resume:true}].map(extra=>({path,method:'POST',body:JSON.stringify({...body,...extra})})),
      {path:'/v1/tasks/task-1/public-query-recovery',method:'POST',body:'{}'},
      {path:'/v1/tasks/task-1/public-query-recovery?taskId=another'},
      {path:'/v1/tasks/task-1/public-query-recovery',body:'{}'}
    ])expect(runtimeRequestPayloadSchema.safeParse(request).success,JSON.stringify(request)).toBe(false)
  })

  it('requires exact fresh scope confirmation and separates consent revocation from continuation',()=>{
    const scopeConfirmation={reviewHash:'a'.repeat(64),expectedBrowserRevision:3,browserInstanceId:'current-browser',origins:['https://public.test'],duration:'task',ttlSeconds:900,confirmed:true}
    const path='/v1/tasks/once/prepare-public-query-recovery',base={expectedRevision:4,idempotencyKey:'fresh-consent',confirmed:true}
    const parse=(path:string,body:unknown)=>runtimeRequestPayloadSchema.safeParse({path,method:'POST',body:JSON.stringify(body)}).success
    expect(parse(path,{...base,scopeConfirmation})).toBe(true)
    for(const changed of [{ttlSeconds:901},{duration:'schedule'},{confirmed:false},{reviewHash:'bad'},{expiresAt:'2099-01-01T00:00:00Z'},{taskId:'another'}])expect(parse(path,{...base,scopeConfirmation:{...scopeConfirmation,...changed}})).toBe(false)
    const revoke='/v1/tasks/once/revoke-public-query-recovery'
    expect(parse(revoke,{...base,consentReceiptId:'fresh-receipt'})).toBe(true)
    expect(parse(revoke,base)).toBe(false)
    expect(parse(revoke,{...base,consentReceiptId:'fresh-receipt',resume:true})).toBe(false)
    expect(parse(revoke+'?force=1',{...base,consentReceiptId:'fresh-receipt'})).toBe(false)
  })

  it('only permits explicitly confirmed, scoped artifact revalidation through the existing task bridge', () => {
    const path = '/v1/tasks/task-1/revalidate-artifacts'
    const body = { expectedRevision: 3, idempotencyKey: 'check-existing', confirmed: true }
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify(body) }).success).toBe(true)
    for (const request of [
      { path, method: 'GET' }, { path, method: 'POST' },
      ...[`${path}?force=1`, `${path}#force`, '/v1/tasks/task-1%2Fother/revalidate-artifacts'].map(path => ({ path, method: 'POST', body: JSON.stringify(body) })),
      ...[{ confirmed: false }, { expectedRevision: -1 }, { forceComplete: true }, { acceptance: { requiresWebEvidence: false } }].map(extra => ({ path, method: 'POST', body: JSON.stringify({ ...body, ...extra }) }))
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })
  it('allows only explicit bounded task budget additions without authority or model changes', () => {
    const path = '/v1/tasks/task-1/budget'
    const body = { expectedRevision: 4, idempotencyKey: 'add-time-once', additionalExecutionMs: 600_000 }
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify(body) }).success).toBe(true)
    for (const request of [
      { path, method: 'GET' }, { path, method: 'POST' },
      ...[`${path}?force=true`, `${path}#force`, '/v1/tasks/task-1%2Fother/budget', '/v1/tasks/%252F/budget'].map(path => ({ path, method: 'POST', body: JSON.stringify(body) })),
      ...[{ additionalExecutionMs: -1 }, { additionalExecutionMs: 3_600_001 }, { model: 'new' }, { allowedTools: ['bash'] }, { resetUsage: true }].map(extra => ({ path, method: 'POST', body: JSON.stringify({ ...body, ...extra }) }))
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })
  it('allows only a scoped explicit browser result confirmation and rejects replay or scope overrides', () => {
    const path = '/v1/tasks/task-1/receipts/receipt-1/browser-confirm'
    const body = { expectedRevision: 4, idempotencyKey: 'verify-once', reviewId: 'review-1', decision: 'confirmed_complete' }
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify(body) }).success).toBe(true)
    for (const decision of ['completed', 'not_completed']) expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify({ ...body, decision }) }).success).toBe(true)
    for (const request of [
      { path, method: 'GET' }, { path, method: 'POST' }, { path, method: 'POST', body: '{' },
      ...['GET', 'PUT', 'PATCH', 'DELETE'].map(method => ({ path, method, body: JSON.stringify(body) })),
      ...[`${path}?force=true`, `${path}#force`, path.replace('task-1', 'task-1%2Fother'), path.replace('receipt-1', '%252Fother'),
        path.replace('receipt-1', '..'), `//elsewhere${path}`].map(path => ({ path, method: 'POST', body: JSON.stringify(body) })),
      ...[{ expectedRevision: -1 }, { decision: 'retry' }, { reviewId: '' }, { force: true }, { taskId: 'other' }, { allowedTools: ['bash'] }]
        .map(extra => ({ path, method: 'POST', body: JSON.stringify({ ...body, ...extra }) }))
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
  })
  it('allows only exact task browser previews and strictly scoped confirmations', () => {
    const path = '/v1/tasks/task-1/browser-binding'
    const confirmation = { expectedTaskRevision: 2, expectedBrowserRevision: 4, browserInstanceId: 'chrome-test',
      origins: ['https://example.com'], interaction: 'interact', confirmed: true, idempotencyKey: 'binding-1' }
    expect(runtimeRequestPayloadSchema.safeParse({ path }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'GET' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify(confirmation) }).success).toBe(true)
    for (const duration of ['task', 'schedule']) expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: JSON.stringify({ ...confirmation, publicQueryAuthorization: duration }) }).success).toBe(true)
    for (const request of [
      { path, method: 'GET', body: '{}' },
      { path, method: 'POST' },
      { path, method: 'POST', body: '{' },
      ...['PUT', 'PATCH', 'DELETE'].map(method => ({ path, method, body: JSON.stringify(confirmation) })),
      ...[`${path}?taskId=task-2`, `${path}#force`, '/v1/tasks/task-1/../task-2/browser-binding',
        '/v1/tasks/task-1%2F..%2Ftask-2/browser-binding', '/v1/tasks/task-1%5Ctask-2/browser-binding',
        '/v1/tasks/task-1%252Ftask-2/browser-binding', '/v1/tasks/%ZZ/browser-binding',
        '//elsewhere/v1/tasks/task-1/browser-binding'].map(path => ({ path, method: 'GET' })),
      ...[{ taskId: 'task-2' }, { allowedTools: ['bash'] }, { force: true }, { confirmed: false },
        { expectedTaskRevision: -1 }, { publicQueryAuthorization: '*' }, { publicQueryAuthorization: { receiptId: 'forged', duration: 'schedule' } }, { origins: ['*'] }, { origins: ['https://example.com/private'] }]
        .map(extra => ({ path, method: 'POST', body: JSON.stringify({ ...confirmation, ...extra }) })),
      { path, taskId: 'task-2', method: 'POST', body: JSON.stringify(confirmation) }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
  })

  it('accepts only an exact bounded permission revocation over the existing task endpoint', () => {
    const payload={path:'/v1/tasks/task-1/permissions',method:'DELETE',body:JSON.stringify({expectedRevision:3,permissionId:'reviewed-permission',idempotencyKey:'revoke'})}
    expect(runtimeRequestPayloadSchema.safeParse(payload).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,body:JSON.stringify({expectedRevision:3,permissionId:'reviewed-permission',idempotencyKey:'restore',restoreBase:true})}).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,body:JSON.stringify({expectedRevision:3,permissionId:'reviewed-permission',idempotencyKey:'restore',restoreBase:'true'})}).success).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,body:JSON.stringify({expectedRevision:3,permissionId:'reviewed-permission',idempotencyKey:'revoke',allowedTools:['bash']})}).success).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,path:`${payload.path}?force=true`}).success).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,body:undefined}).success).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({...payload,path:'/v1/tasks/task-1'}).success).toBe(false)
  })
  it('validates explicit legacy workspace snapshot requests and SHA-256 baselines', () => {
    expect(workspaceMigrationImportPayloadSchema.safeParse({ sourceId: '.workgpt:default', expectedFingerprint: 'a'.repeat(64), confirmed: true, idempotencyKey: 'migration-1' }).success).toBe(true)
    expect(workspaceMigrationImportPayloadSchema.safeParse({ sourceId: '.workgpt:default', expectedFingerprint: 'not-a-hash', confirmed: true, idempotencyKey: 'migration-1' }).success).toBe(false)
    expect(workspaceMigrationImportPayloadSchema.safeParse({ sourceId: '.workgpt:default', expectedFingerprint: 'a'.repeat(64), confirmed: false, idempotencyKey: 'migration-1' }).success).toBe(true)
  })
  it('bounds native PPTX revision IPC payloads to typed bytes and fixed digests', () => {
    const base = {
      workspaceRoot: '/tmp/workspace',
      documentId: 'doc_test',
      expectedSha256: 'a'.repeat(64),
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    }
    expect(designPptxRevisionReadPayloadSchema.safeParse({
      workspaceRoot: base.workspaceRoot,
      documentId: base.documentId
    }).success).toBe(true)
    expect(designPptxRevisionReadPayloadSchema.safeParse({ workspaceRoot: base.workspaceRoot, documentId: base.documentId, kind: 'source' }).success).toBe(true)
    expect(designPptxRevisionReadPayloadSchema.safeParse({ workspaceRoot: base.workspaceRoot, documentId: base.documentId, kind: 'arbitrary' }).success).toBe(false)
    expect(designPptxBytesExportPayloadSchema.safeParse({ workspaceRoot: base.workspaceRoot, documentId: base.documentId, bytes: base.bytes, expectedSlideCount: 70 }).success).toBe(true)
    expect(designPptxBytesExportPayloadSchema.safeParse({ bytes: base.bytes, expectedSlideCount: 70 }).success).toBe(false)
    expect(designPptxRevisionSavePayloadSchema.safeParse(base).success).toBe(true)
    expect(designPptxRevisionSavePayloadSchema.safeParse({ ...base, bytes: [80, 75] }).success).toBe(false)
    expect(designPptxRevisionSavePayloadSchema.safeParse({ ...base, bytes: new Uint8Array() }).success).toBe(false)
    expect(designPptxRevisionSavePayloadSchema.safeParse({ ...base, expectedSha256: '../source.pptx' }).success).toBe(false)
    expect(designPptxRevisionReadPayloadSchema.safeParse({
      workspaceRoot: base.workspaceRoot,
      documentId: '../outside'
    }).success).toBe(false)
  })

  it('restricts sampling requests to frozen declarations, stage rules and bounded pages', () => {
    const base = '/v1/engineering/projects/project_1'
    const population = { idempotencyKey: 'population-create-1', expectedProjectRevision: 1,
      productType: 'leveling', unitProductType: 'route', definitionStatement: '每条完整水准路线为一个单位成果', orderedUnitProductIds: ['A', 'B'] }
    const run = { populationId: 'population_1', idempotencyKey: 'run-create-1', stage: 'acceptance', inspectionMode: 'table-1-simple-random' }
    const accepted = [
      { path: `${base}/sampling-populations`, method: 'POST', body: JSON.stringify(population) },
      { path: `${base}/sampling-populations?limit=100&offset=10000` },
      { path: `${base}/sampling-populations/population_1` },
      { path: `${base}/sampling-populations/population_1/units?limit=100&offset=0` },
      { path: `${base}/sampling-runs`, method: 'POST', body: JSON.stringify(run) },
      { path: `${base}/sampling-runs`, method: 'POST', body: JSON.stringify({ ...run, stage: 'process', inspectionMode: 'census' }) },
      { path: `${base}/sampling-runs?limit=1&offset=0` },
      { path: `${base}/sampling-runs/run_1` },
      { path: `${base}/sampling-runs/run_1/samples?limit=100` },
      { path: `${base}/sampling-runs/run_1/verify`, method: 'POST', body: '{}' }
    ]
    for (const request of accepted) expect(runtimeRequestPayloadSchema.safeParse(request).success, request.path).toBe(true)
    const rejected = [
      ...['seed', 'actor', 'planHash', 'decision'].map(field => ({ path: `${base}/sampling-runs`, method: 'POST', body: JSON.stringify({ ...run, [field]: 'caller-controlled' }) })),
      ...['process', 'final-office'].map(stage => ({ path: `${base}/sampling-runs`, method: 'POST', body: JSON.stringify({ ...run, stage }) })),
      { path: `${base}/sampling-runs`, method: 'POST', body: JSON.stringify({ ...run, round: 2 }) },
      { path: `${base}/sampling-populations`, method: 'POST', body: JSON.stringify({ ...population, orderedUnitProductIds: ['A', 'A'] }) },
      { path: `${base}/sampling-populations`, method: 'POST', body: JSON.stringify({ ...population, definitionStatement: '\ud800' }) },
      { path: `${base}/sampling-populations`, method: 'POST', body: ' '.repeat(1024 * 1024) + JSON.stringify(population) },
      { path: `${base}/sampling-runs/run_1`, body: '{}' },
      { path: `${base}/sampling-runs/run_1?limit=1` },
      { path: `${base}/sampling-runs/run_1/verify`, method: 'POST', body: '{"decision":"passed"}' },
      { path: `${base}/sampling-runs/run_1/verify?offset=0`, method: 'POST', body: '{}' },
      { path: `${base}/sampling-runs?offset=0`, method: 'POST', body: JSON.stringify(run) },
      { path: `${base}/sampling-runs`, method: 'DELETE' },
      { path: `${base}/sampling-runs/run_1/units` },
      ...['limit=0', 'limit=101', 'limit=01', 'offset=-1', 'offset=10001', 'limit=1&limit=2', 'seed=abc'].map(query => ({ path: `${base}/sampling-runs?${query}` }))
    ]
    for (const request of rejected) expect(runtimeRequestPayloadSchema.safeParse(request).success, request.path).toBe(false)
  })

  it('accepts only bounded known PDF retry reasons', () => {
    expect(workspacePreviewPayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      relativePath: 'scan.pdf',
      parsingMode: 'accurate',
      retryReasons: ['scanned_document', 'weak_text_layer'],
      idempotencyKey: 'preview-scan'
    }).retryReasons).toEqual(['scanned_document', 'weak_text_layer'])

    expect(() => workspacePreviewPayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      relativePath: 'scan.pdf',
      retryReasons: ['renderer_supplied_reason'],
      idempotencyKey: 'preview-unknown'
    })).toThrow()
    expect(() => workspacePreviewPayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      relativePath: 'scan.pdf',
      retryReasons: Array.from({ length: 33 }, () => 'scanned_document'),
      idempotencyKey: 'preview-too-many'
    })).toThrow()
  })

  it('accepts the renderer terminal notification active-thread flag', () => {
    expect(notificationPayloadSchema.parse({
      threadId: 'thread-1',
      reason: 'completed',
      activeThread: true,
      title: 'Done',
      body: 'The turn completed.'
    })).toEqual({
      threadId: 'thread-1',
      reason: 'completed',
      activeThread: true,
      title: 'Done',
      body: 'The turn completed.'
    })
  })

  it('accepts bounded local IM mirror turn metadata and rejects unknown fields', () => {
    expect(clawMirrorPayloadSchema.parse({
      threadId: ' thr_1 ',
      text: ' completed ',
      direction: 'assistant',
      turnId: ' turn_1 ',
      requestText: ' 请把 TXT 作为附件发给我 '
    })).toEqual({
      threadId: 'thr_1',
      text: 'completed',
      direction: 'assistant',
      turnId: 'turn_1',
      requestText: '请把 TXT 作为附件发给我'
    })
    expect(() => clawMirrorPayloadSchema.parse({
      threadId: 'thr_1',
      text: 'completed',
      direction: 'assistant',
      filePath: '/tmp/private.txt'
    })).toThrow()
  })

  it('rejects oversized Design documents at both save and export IPC boundaries', () => {
    const document = createDesignDocument()
    document.pages = Array.from(
      { length: DESIGN_DOCUMENT_LIMITS.pages + 1 },
      (_, index) => ({
        id: `page_${index}`,
        name: `Page ${index}`,
        width: 1280,
        height: 720,
        elements: []
      })
    )

    expect(() => designDocumentSavePayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      document,
      activePageId: document.pages[0].id,
      expectedRevision: null
    })).toThrow(/256 pages/)
    expect(() => designExportPayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      document
    })).toThrow(/256 pages/)
  })

  it('normalizes runtime request paths', () => {
    const payload = runtimeRequestPayloadSchema.parse({
      path: 'v1/threads?limit=1',
      method: 'GET'
    })

    expect(payload.path).toBe('/v1/threads?limit=1')
  })

  it('accepts the WorkWise Runtime runtime info endpoint', () => {
    const payload = runtimeRequestPayloadSchema.parse({
      path: '/v1/runtime/info',
      method: 'GET'
    })

    expect(payload.path).toBe('/v1/runtime/info')
  })

  it('accepts the WorkWise Runtime runtime tool diagnostics endpoint', () => {
    const payload = runtimeRequestPayloadSchema.parse({
      path: '/v1/runtime/tools',
      method: 'GET'
    })

    expect(payload.path).toBe('/v1/runtime/tools')
  })

  it('accepts the WorkWise Runtime skills endpoint', () => {
    const payload = runtimeRequestPayloadSchema.parse({
      path: '/v1/skills',
      method: 'GET'
    })

    expect(payload.path).toBe('/v1/skills')
  })

  it('admits only the canonical callable capability POST with a bounded scoped body', () => {
    const path = '/v1/capabilities/callable'
    const request = { path, method: 'POST', body: JSON.stringify({ threadId: 'thr_1', mode: 'agent' }) }
    expect(runtimeRequestPayloadSchema.parse(request)).toEqual(request)
    const draft = {
      ...request, body: JSON.stringify({ workspace: '/tmp/project', mode: 'plan',
        agentProfile: { trustLevel: 'read-only', toolAllowlist: ['read'], mcpAllowlist: [] } })
    }
    expect(runtimeRequestPayloadSchema.parse(draft)).toEqual(draft)
    for (const invalid of [
      { ...request, method: 'GET' },
      { ...request, method: 'PUT' },
      { ...request, path: `${path}?scope=global` },
      { ...request, path: `${path}?` },
      { ...request, path: `${path}#fragment` },
      { ...request, path: '/v1/other/../capabilities/callable' },
      { ...request, path: '//localhost/v1/capabilities/callable' },
      { ...request, body: undefined },
      { ...request, body: '{' },
      { ...request, body: '[{}]' },
      { ...request, body: '{"threadId":"thr_1","grantAccess":true}' },
      { ...request, body: '{"workspace":"/tmp/project","agentProfile":{"trustLevel":"read-only","toolAllowlist":[],"mcpAllowlist":[],"unknownScope":true}}' },
      { ...request, body: '{}'.padEnd(96 * 1024 + 1) }
    ]) expect(runtimeRequestPayloadSchema.safeParse(invalid).success).toBe(false)
  })

  it('allows Survey delivery decisions despite the overlapping flow-run detail path', () => {
    for (const decision of ['approve', 'reject']) {
      const payload = {
        path: '/v1/flow-runs/decision',
        method: 'POST',
        body: JSON.stringify({ runId: 'flowrun_survey_1', nodeId: 'approval', decision })
      }
      expect(runtimeRequestPayloadSchema.parse(payload)).toEqual(payload)
    }
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/flow-runs/flowrun_survey_1',
      method: 'GET'
    }).path).toBe('/v1/flow-runs/flowrun_survey_1')
  })

  it('allows registered Flow POST actions despite the overlapping flow detail path', () => {
    for (const action of ['validate', 'publish', 'run', 'test-node']) {
      const path = `/v1/flows/${action}`
      expect(runtimeRequestPayloadSchema.parse({ path, method: 'POST', body: '{}' }).path).toBe(path)
    }
  })

  it('keeps unregistered Flow methods and paths rejected when route paths overlap', () => {
    for (const payload of [
      ...['PUT', 'PATCH', 'DELETE', 'OPTIONS'].map(method => ({ path: '/v1/flow-runs/decision', method })),
      { path: '/v1/flow-runs/flowrun_survey_1', method: 'POST', body: '{}' },
      { path: '/v1/flow-runs/flowrun_survey_1/decision', method: 'POST', body: '{}' },
      { path: '/v1/flows/flow_survey_1', method: 'POST', body: '{}' },
      { path: '/v1/flows/unregistered-action', method: 'POST', body: '{}' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(payload).success, JSON.stringify(payload)).toBe(false)
  })

  it('limits conversation schedule access to listing, toggling, running, or deleting one plan', () => {
    const collection = '/v1/task-schedules'
    const entry = `${collection}/schedule_task_example`
    expect(runtimeRequestPayloadSchema.safeParse({ path: collection, method: 'GET' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: entry, method: 'PATCH',
      body: '{"enabled":false,"expectedRevision":1}' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: entry, method: 'DELETE' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: `${entry}/run`, method: 'POST' }).success).toBe(true)
    for (const request of [
      { path: collection, method: 'PATCH' },
      { path: entry, method: 'GET' },
      { path: entry, method: 'PUT' },
      { path: `${entry}/run`, method: 'GET' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
  })

  it('accepts WorkWise Runtime attachment and memory endpoints', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/attachments',
      method: 'POST',
      body: '{}'
    }).path).toBe('/v1/attachments')
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/attachments/att_1/content?thread_id=thr_1',
      method: 'GET'
    }).path).toBe('/v1/attachments/att_1/content?thread_id=thr_1')
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/memory',
      method: 'POST',
      body: '{}'
    }).path).toBe('/v1/memory')
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/memory/mem_1',
      method: 'PATCH',
      body: '{}'
    }).path).toBe('/v1/memory/mem_1')
  })

  it('accepts skill list payloads with an optional workspace root', () => {
    expect(skillListPayloadSchema.parse({
      workspaceRoot: ' /tmp/workspace '
    })).toEqual({ workspaceRoot: '/tmp/workspace' })
    expect(skillListPayloadSchema.parse({})).toEqual({})
  })

  it('accepts WorkWise Runtime thread goal endpoints', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/goal',
      method: 'GET'
    }).path).toBe('/v1/threads/thr_1/goal')
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/goal',
      method: 'POST',
      body: '{}'
    }).path).toBe('/v1/threads/thr_1/goal')
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/goal',
      method: 'DELETE'
    }).path).toBe('/v1/threads/thr_1/goal')
  })

  it('accepts the Engineering delivery and AI endpoints', () => {
    const accepted: Array<{ path: string; method: string }> = [
      { path: '/v1/engineering/projects', method: 'GET' },
      { path: '/v1/engineering/projects', method: 'POST' },
      { path: '/v1/engineering/projects/project_1', method: 'GET' },
      { path: '/v1/engineering/projects/project_1', method: 'PATCH' },
      { path: '/v1/engineering/projects/project_1', method: 'DELETE' },
      { path: '/v1/engineering/projects/project_1/overview', method: 'GET' },
      { path: '/v1/engineering/datasets/import', method: 'POST' },
      { path: '/v1/engineering/datasets/dataset_1/validate', method: 'POST' },
      { path: '/v1/engineering/datasets/dataset_1/findings/finding_1/accept', method: 'POST' },
      { path: '/v1/engineering/analyses', method: 'POST' },
      { path: '/v1/engineering/charts', method: 'POST' },
      { path: '/v1/engineering/reports/preview', method: 'POST' },
      { path: '/v1/engineering/deliverables/finalize', method: 'POST' },
      { path: '/v1/engineering/projects/project_1/manifests/manifest_1/verify', method: 'POST' },
      { path: '/v1/engineering/projects/project_1/manifests/manifest_1/monitoring-replay', method: 'POST' },
      { path: '/v1/engineering/runs/run_1', method: 'GET' },
      { path: '/v1/engineering/runs/run_1/cancel', method: 'POST' },
      { path: '/v1/engineering/runs/run_1/resume', method: 'POST' },
      { path: '/v1/engineering/ai/context/project_1', method: 'GET' },
      { path: '/v1/engineering/ai/evidence/project_1', method: 'GET' },
      { path: '/v1/engineering/ai/watch-drafts', method: 'POST' },
      { path: '/v1/engineering/ai/plans', method: 'POST' },
      { path: '/v1/engineering/ai/plans?threadId=thread_1&projectId=project_1', method: 'GET' },
      { path: '/v1/engineering/ai/project-suggestions?threadId=thread_1&projectId=project_1', method: 'GET' },
      { path: '/v1/engineering/ai/project-suggestions/suggestion_1/decision', method: 'POST' },
      { path: '/v1/engineering/ai/plans/plan_1', method: 'GET' },
      { path: '/v1/engineering/ai/plans/plan_1/validate', method: 'POST' },
      { path: '/v1/engineering/ai/plans/plan_1/approve', method: 'POST' },
      { path: '/v1/engineering/ai/plans/plan_1/start', method: 'POST' },
      { path: '/v1/engineering/ai/plans/plan_1/cancel', method: 'POST' },
      { path: '/v1/engineering/ai/plans/plan_1/resume', method: 'POST' }
      ,{ path: '/v1/engineering/capabilities', method: 'GET' }
      ,{ path: '/v1/engineering/skills/catalog', method: 'GET' }
      ,{ path: '/v1/engineering/survey/source-groups/cosa/inspect', method: 'POST' }
      ,{ path: '/v1/engineering/survey/networks/import', method: 'POST' }
      ,{ path: '/v1/engineering/survey/networks', method: 'GET' }
      ,{ path: '/v1/engineering/survey/networks?projectId=project_1', method: 'GET' }
      ,{ path: '/v1/engineering/survey/networks/network_1/validate', method: 'POST' }
      ,{ path: '/v1/engineering/survey/networks/network_1/corrections', method: 'GET' }
      ,{ path: '/v1/engineering/survey/networks/network_1/corrections/replay', method: 'GET' }
      ,{ path: '/v1/engineering/survey/networks/network_1/corrections/replay?head=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789', method: 'GET' }
      ,{ path: '/v1/engineering/adjustments', method: 'POST' }
      ,{ path: '/v1/engineering/adjustments?projectId=project_1', method: 'GET' }
      ,{ path: '/v1/engineering/adjustments/adjustment_1', method: 'GET' }
      ,{ path: '/v1/engineering/adjustments/adjustment_1/cancel', method: 'POST' }
      ,{ path: '/v1/engineering/adjustments/adjustment_1/resume', method: 'POST' }
      ,{ path: '/v1/engineering/adjustments/adjustment_1/preview', method: 'POST' }
      ,{ path: '/v1/engineering/deformations', method: 'POST' }
      ,{ path: '/v1/engineering/deformations?projectId=project_1', method: 'GET' }
      ,{ path: '/v1/engineering/deformations/deformation_1', method: 'GET' }
    ]
    for (const request of accepted) {
      expect(runtimeRequestPayloadSchema.parse(request).path).toBe(request.path)
    }
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/projects/project_1',
      method: 'PUT'
    })).toThrow(/runtime request path is not allowed/)
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/adjustments?workspace=%2Ftmp',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/adjustments?projectId=project_1&projectId=project_2',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/deformations?projectId=',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/ai/plans?threadId=thread_1&workspace=%2Ftmp',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/engineering/ai/plans?threadId=thread_1&projectId=project_1&projectId=project_2',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
  })

  it('restricts monitoring replay to the manifest-scoped POST without query overrides', () => {
    const path = '/v1/engineering/projects/project_1/manifests/manifest_1/monitoring-replay'
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST' }).success).toBe(true)
    for (const request of [
      { path, method: 'GET' }, { path, method: 'DELETE' },
      { path: `${path}?algorithmVersion=workwise-engineering-2`, method: 'POST' },
      { path: `${path}?projectId=other`, method: 'POST' },
      { path: '/v1/engineering/manifests/manifest_1/monitoring-replay', method: 'POST' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })

  it('allows only the exact read-only professional review path without overrides', () => {
    const path = '/v1/engineering/adjustments/adjustment_1/professional-review'
    expect(runtimeRequestPayloadSchema.parse({ path, method: 'GET' }).path).toBe(path)
    for (const request of [
      { path, method: 'POST' }, { path, method: 'DELETE' }, { path, method: 'GET', body: '{}' },
      { path: `${path}?projectId=other`, method: 'GET' }, { path: `${path}?download=1`, method: 'GET' },
      { path: `${path}#other`, method: 'GET' },
      { path: '/v1/engineering/professional-review/adjustment_1', method: 'GET' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })

  it('allows project-scoped initial-value history and confirmed survey period operations', () => {
    const base = '/v1/engineering/projects/project_20260930/survey'
    const initialPath = `${base}/initial-values`
    const comparisonPath = `${base}/segment-comparisons`
    const initialBody = JSON.stringify({ adjustmentId: 'adjustment_2', expectedPreviousEventId: null,
      reason: 'Confirmed baseline period', confirmed: true, idempotencyKey: 'initial-value-2' })
    const comparisonBody = JSON.stringify({ referenceAdjustmentId: 'adjustment_1', currentAdjustmentId: 'adjustment_2',
      segments: [{ id: 'BM-P', from: 'BM', to: 'P', referenceObservationIds: ['fwd_1'], currentObservationIds: ['fwd_2'] }],
      idempotencyKey: 'segment-comparison-2' })
    for (const request of [
      { path: initialPath, method: 'GET' },
      { path: initialPath, method: 'POST', body: initialBody },
      { path: comparisonPath, method: 'POST', body: comparisonBody }
    ]) expect(runtimeRequestPayloadSchema.parse(request).path).toBe(request.path)
    for (const request of [
      { path: initialPath, method: 'PATCH', body: initialBody },
      { path: initialPath, method: 'DELETE' },
      { path: comparisonPath, method: 'GET' },
      { path: comparisonPath, method: 'DELETE' },
      { path: `${initialPath}?projectId=other`, method: 'GET' },
      { path: `${initialPath}?limit=50`, method: 'GET' },
      { path: `${comparisonPath}?projectId=other`, method: 'POST', body: comparisonBody },
      { path: '/v1/engineering/survey/initial-values', method: 'GET' },
      { path: '/v1/engineering/projects/project_20260930/survey/initial-values/event_1', method: 'GET' },
      { path: '/v1/engineering/projects/project_20260930/survey/segment-comparison', method: 'POST', body: comparisonBody }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, request.path).toBe(false)
  })

  it('requires a strict explicit table inspection request without calculation overrides', () => {
    const path = '/v1/engineering/survey/tabular/probe'
    const body = JSON.stringify({ name: 'observations.csv', dataBase64: 'YSxiLGM=', delimiter: ',' })
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body }).success).toBe(true)
    for (const request of [
      { path, method: 'GET', body }, { path, method: 'DELETE' }, { path, method: 'POST' },
      { path, method: 'POST', body: '{' }, { path, method: 'POST', body: '{}' },
      { path: `${path}?projectId=other`, method: 'POST', body },
      { path, method: 'POST', body: JSON.stringify({ name: 'observations.csv', dataBase64: 'YSxiLGM=', confirmed: true }) }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })

  it('allows only project-scoped read-only statistical diagnostics and the explicit download flag', () => {
    const path = '/v1/engineering/projects/project_1/adjustments/adjustment_1/statistical-diagnostics'
    expect(runtimeRequestPayloadSchema.parse({ path, method: 'GET' }).path).toBe(path)
    expect(runtimeRequestPayloadSchema.parse({ path: `${path}?download=1`, method: 'GET' }).path).toBe(`${path}?download=1`)
    for (const request of [
      { path, method: 'POST' }, { path, method: 'DELETE' },
      { path: `${path}?download=2`, method: 'GET' },
      { path: `${path}?download=1&download=1`, method: 'GET' },
      { path: `${path}?projectId=other`, method: 'GET' },
      { path: '/v1/engineering/adjustments/adjustment_1/statistical-diagnostics', method: 'GET' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(false)
  })

  it('allows only scoped, explicit free leveling trial requests and bounded history reads', () => {
    const path = '/v1/engineering/projects/project_1/networks/network_1/free-leveling-trials'
    const body = { expectedRevision: 2, idempotencyKey: 'explicit-trial', constraint: 'sum-height-corrections-zero', acknowledgeDatumRelease: true, weightPolicy: 'source-or-unit-fallback' }
    for (const request of [
      { path, method: 'GET' }, { path: `${path}?limit=50&offset=20`, method: 'GET' },
      { path, method: 'POST', body: JSON.stringify(body) },
      { path: `${path}/trial_1`, method: 'GET' }, { path: `${path}/trial_1?download=1`, method: 'GET' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success).toBe(true)
    for (const request of [
      { path, method: 'DELETE' }, { path, method: 'POST' },
      { path, method: 'GET', body: '{}' }, { path: `${path}/trial_1`, method: 'GET', body: '{}' },
      { path: `${path}/trial_1`, method: 'POST', body: JSON.stringify(body) },
      { path: `${path}?offset=0`, method: 'POST', body: JSON.stringify(body) },
      ...['limit=0', 'limit=51', 'limit=1.5', 'offset=-1', 'offset=NaN', 'offset=100001', 'offset=9007199254740992', 'limit=1&limit=2', 'projectId=other', 'download=1'].map(query => ({ path: `${path}?${query}`, method: 'GET' })),
      { path: `${path}/trial_1?download=2`, method: 'GET' },
      { path: '/v1/engineering/survey/networks/network_1/free-leveling-trials', method: 'GET' },
      ...[{ acknowledgeDatumRelease: false }, { constraint: 'fixed' }, { weightPolicy: 'auto' }, { expectedRevision: 0 }, { projectId: 'other' }].map(change => ({ path, method: 'POST', body: JSON.stringify({ ...body, ...change }) }))
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({ path: `${path}?limit=50&offset=100000`, method: 'GET' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/threads?limit=100&offset=100001', method: 'GET' }).success).toBe(true)
  })

  it('accepts the revision-safe thread Agent selection endpoint', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/agent',
      method: 'POST',
      body: '{}'
    }).path).toBe('/v1/threads/thr_1/agent')
  })

  it('allows the durable task workspace endpoints with bounded query keys', () => {
    const task = '/v1/tasks/task_1'
    const template = '/v1/task-templates/research-document'
    for (const request of [
      { path: '/v1/tasks?workspaceRoot=%2Fworkspace&search=report&limit=100&offset=0', method: 'GET' },
      { path: `${task}/pause`, method: 'POST', body: '{}' },
      { path: `${task}/inputs`, method: 'GET' },
      { path: `${task}/inputs`, method: 'POST', body: '{}' },
      { path: `${task}/events?afterSequence=2`, method: 'GET' },
      { path: '/v1/inbox?workspaceRoot=%2Fworkspace', method: 'GET' },
      { path: '/v1/task-templates', method: 'GET' },
      { path: `${template}/start`, method: 'POST', body: '{}' },
      { path: `${template}/save`, method: 'POST', body: '{}' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(true)
    for (const request of [
      { path: `${task}/pause`, method: 'GET' },
      { path: `${task}/inputs?search=unexpected`, method: 'GET' },
      { path: `${task}/events?unexpected=1`, method: 'GET' },
      { path: '/v1/inbox?limit=1', method: 'GET' },
      { path: `${template}/start`, method: 'GET' },
      { path: '/v1/task-templates/../start', method: 'POST', body: '{}' }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
  })

  it('accepts the actual task workspace cursor queries while retaining legacy list requests', () => {
    const cursor = Buffer.from(JSON.stringify({ id: 'query_snapshot_1', offset: 200 })).toString('base64url')
    const requests = [
      '/v1/tasks?pagination=cursor&filter=all&limit=200',
      `/v1/tasks?pagination=cursor&filter=all&limit=200&cursor=${cursor}`,
      '/v1/tasks?pagination=cursor&filter=ongoing&workspaceRoot=%2Fworkspace&threadId=thread_1&search=%E6%8A%A5%E5%91%8A&limit=50',
      '/v1/tasks?pagination=cursor&filter=attention',
      '/v1/tasks?pagination=cursor&filter=completed',
      `/v1/tasks?threadId=thread_1&status=running&limit=100&cursor=${cursor}`,
      '/v1/tasks?workspaceRoot=%2Fworkspace&search=report&limit=100&offset=0'
    ]
    for (const path of requests) expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'GET' }).success, path).toBe(true)
    for (const query of [
      'pagination=offset', 'pagination=cursor&filter=unknown', 'filter=all',
      'pagination=cursor&limit=0', 'pagination=cursor&limit=201', 'pagination=cursor&limit=1.5',
      'pagination=cursor&limit=NaN', 'pagination=cursor&limit=01',
      'pagination=cursor&offset=0', 'pagination=cursor&status=running',
      'pagination=cursor&filter=all&filter=completed', 'pagination=cursor&unexpected=1', 'cursor=../other'
    ]) expect(runtimeRequestPayloadSchema.safeParse({ path: `/v1/tasks?${query}`, method: 'GET' }).success, query).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({ path: requests[0], method: 'POST', body: '{}' }).success).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({ path: requests[0], body: '{}' }).success).toBe(false)
  })

  it('accepts typed coordinator commands used by chat and candidate review without widening runtime IPC', () => {
    const command = { threadId: 'origin_1', taskId: 'task_1', intent: 'auto', idempotencyKey: 'command_1', expectedRevision: 2,
      request: { prompt: '根据合成资料形成报告', displayText: '形成报告', mode: 'agent', model: 'deepseek-flash', providerId: 'deepseek', reasoningEffort: 'high', attachmentIds: ['attachment_1'], workspaceReferences: [{ path: 'source.md', kind: 'file' }] } }
    for (const intent of ['auto', 'status', 'supplement', 'new', 'chat', 'pause', 'resume', 'cancel']) {
      const body = JSON.stringify({ ...command, intent })
      expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/task-commands', method: 'POST', body }).success, intent).toBe(true)
    }
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/task-commands', method: 'POST', body: JSON.stringify({ ...command, resolveAttentionId: 'attention_1' }) }).success).toBe(true)
    const resumeApproval = { ...command, intent: 'resume', resolveAttentionId: 'attention_1', expectedAttentionRevision: 3 }
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/task-commands', method: 'POST', body: JSON.stringify(resumeApproval) }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/task-commands', method: 'POST', body: JSON.stringify({ ...resumeApproval, expectedAttentionRevision: -1 }) }).success).toBe(false)
    for (const request of [
      { path: '/v1/task-commands', method: 'GET' },
      { path: '/v1/task-commands', method: 'POST' },
      { path: '/v1/task-commands?unexpected=1', method: 'POST', body: JSON.stringify(command) },
      { path: '/v1/task-commands/other', method: 'POST', body: JSON.stringify(command) },
      { path: '/v1/task-commands', method: 'POST', body: '{bad json' },
      ...[
        { idempotencyKey: '' }, { intent: 'shell' }, { expectedRevision: -1 }, { actor: 'trusted' },
        { request: { ...command.request, arbitraryTool: 'shell' } },
        { request: { ...command.request, prompt: '' } },
        { request: { ...command.request, reasoningEffort: 'unbounded' } },
        { request: { ...command.request, attachmentIds: new Array(9).fill('attachment_1') } },
        { request: { ...command.request, workspaceReferences: [{ path: '../secret', kind: 'file' }] } }
      ].map(change => ({ path: '/v1/task-commands', method: 'POST', body: JSON.stringify({ ...command, ...change }) }))
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, JSON.stringify(request)).toBe(false)
  })

  it('allows scoped quality evidence requests but rejects forged outcomes, mutable plans and unbounded reads', () => {
    const base = '/v1/engineering/projects/project_1'
    const plan = { manifestId: 'manifest_1', expectedProjectRevision: 2, idempotencyKey: 'freeze-plan-1', requiredEvidence: [{ id: 'report', title: 'Retain report bytes', memberId: 'output-1' }] }
    const requests = [
      { path: `${base}/quality-plans`, method: 'POST', body: JSON.stringify(plan) },
      { path: `${base}/quality-plans?limit=50&offset=10000`, method: 'GET' },
      { path: `${base}/quality-plans/plan_1`, method: 'GET' },
      { path: `${base}/quality-evidence`, method: 'POST', body: JSON.stringify({ artifactId: 'artifact_1', memberId: 'member_1', idempotencyKey: 'retain-evidence-1' }) },
      { path: `${base}/quality-records`, method: 'POST', body: JSON.stringify({ planId: 'plan_1', idempotencyKey: 'create-record-1' }) },
      { path: `${base}/quality-records?limit=1&offset=0`, method: 'GET' },
      { path: `${base}/quality-records/record_1`, method: 'GET' },
      { path: `${base}/quality-records/record_1/checks`, method: 'POST', body: JSON.stringify({ expectedHeadHash: '0'.repeat(64), idempotencyKey: 'check-record-1', checkId: 'artifact-bytes' }) },
      { path: `${base}/quality-records/record_1/verify`, method: 'POST', body: '{}' }
    ]
    for (const request of requests) expect(runtimeRequestPayloadSchema.safeParse(request).success, request.path).toBe(true)
    for (const request of [
      { path: `${base}/quality-plans`, method: 'PATCH', body: JSON.stringify(plan) },
      { path: `${base}/quality-plans`, method: 'POST', body: JSON.stringify({ ...plan, actor: { kind: 'human', id: 'signed' } }) },
      { path: `${base}/quality-records/record_1/verify`, method: 'POST', body: '{"requiredCheckIds":[]}' },
      { path: `${base}/quality-records/record_1/checks`, method: 'POST', body: JSON.stringify({ expectedHeadHash: '0'.repeat(64), idempotencyKey: 'check-record-1', checkId: 'artifact-bytes', outcome: 'passed' }) },
      { path: `${base}/quality-records/record_1`, method: 'GET', body: '{}' },
      { path: `${base}/quality-records/record_1?limit=1`, method: 'GET' },
      { path: `${base}/quality-plans?offset=0`, method: 'POST', body: JSON.stringify(plan) },
      ...['limit=0', 'limit=51', 'limit=1.5', 'offset=-1', 'offset=10001', 'offset=NaN', 'limit=1&limit=2', 'projectId=other'].map(query => ({ path: `${base}/quality-plans?${query}`, method: 'GET' })),
      { path: '/v1/engineering/quality-plans', method: 'POST', body: JSON.stringify(plan) }
    ]) expect(runtimeRequestPayloadSchema.safeParse(request).success, request.path).toBe(false)
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/threads?limit=100&offset=100001', method: 'GET' }).success).toBe(true)
  })

  it('accepts the WorkWise Runtime thread review endpoint', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/review',
      method: 'POST',
      body: '{"target":{"kind":"uncommittedChanges"}}'
    }).path).toBe('/v1/threads/thr_1/review')
  })

  it('allows only POST for the persisted UI action endpoint', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/ui-actions',
      method: 'POST',
      body: '{"messageId":"item_1","blockId":"card","actionId":"apply","specFingerprint":"0123456789abcdef","idempotencyKey":"ui_1"}'
    }).path).toBe('/v1/threads/thr_1/ui-actions')
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/ui-actions',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
  })

  it('allows only POST for workspace reference search endpoints', () => {
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/workspace/references/search',
      method: 'POST',
      body: '{"query":"src","limit":20}'
    }).path).toBe('/v1/threads/thr_1/workspace/references/search')
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/threads/thr_1/workspace/references/search',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
    expect(runtimeRequestPayloadSchema.parse({
      path: '/v1/workspace/references/search',
      method: 'POST',
      body: '{"workspaceRoot":"/tmp/workspace","query":"src","limit":20}'
    }).path).toBe('/v1/workspace/references/search')
    expect(() => runtimeRequestPayloadSchema.parse({
      path: '/v1/workspace/references/search',
      method: 'GET'
    })).toThrow(/runtime request path is not allowed/)
  })

  it('rejects runtime request paths outside the modeled WorkWise Runtime API surface', () => {
    expect(() =>
      runtimeRequestPayloadSchema.parse({
        path: '/v1/runtime/secrets',
        method: 'GET'
      })
    ).toThrow(/runtime request path is not allowed/)
  })

  it('rejects runtime request methods that do not match the modeled endpoint', () => {
    expect(() =>
      runtimeRequestPayloadSchema.parse({
        path: '/v1/usage',
        method: 'POST'
      })
    ).toThrow(/runtime request path is not allowed/)
  })

  it('accepts a valid settings patch for kun and write settings', () => {
    const payload = settingsPatchSchema.parse({
      theme: 'dark',
      agents: {
        kun: {
          port: 9000,
          model: 'deepseek-chat',
          tokenEconomy: {
            enabled: true,
            compressToolResults: false,
            historyHygiene: {
              maxToolResultTokens: 4000
            }
          }
        }
      },
      write: {
        inlineCompletion: {
          model: 'deepseek-v4-pro',
          maxTokens: 128
        }
      }
    })

    expect(payload.agents?.kun?.port).toBe(9000)
    expect(payload.agents?.kun?.tokenEconomy?.enabled).toBe(true)
    expect(payload.agents?.kun?.tokenEconomy?.historyHygiene?.maxToolResultTokens).toBe(4000)
    expect(payload.write?.inlineCompletion?.model).toBe('deepseek-v4-pro')
  })

  it('validates nested terminal notification patches', () => {
    expect(settingsPatchSchema.parse({
      notifications: {
        turnTerminal: {
          enabled: true,
          kinds: ['completed', 'error', 'waiting_approval'],
          suppressActiveThread: true,
          include: ['project-*'],
          exclude: ['*secret*']
        }
      }
    }).notifications?.turnTerminal).toEqual({
      enabled: true,
      kinds: ['completed', 'error', 'waiting_approval'],
      suppressActiveThread: true,
      include: ['project-*'],
      exclude: ['*secret*']
    })

    expect(() => settingsPatchSchema.parse({
      notifications: { turnTerminal: { kinds: ['unsupported'] } }
    })).toThrow()
    expect(() => settingsPatchSchema.parse({
      notifications: { turnTerminal: { include: Array.from({ length: 101 }, (_, index) => `thread-${index}`) } }
    })).toThrow()
    expect(() => settingsPatchSchema.parse({
      notifications: { turnTerminal: { enabled: true, legacyMode: true } }
    })).toThrow(/Unrecognized key/)
  })

  it('accepts schedule settings patches and task payloads', () => {
    const payload = settingsPatchSchema.parse({
      schedule: {
        enabled: true,
        keepAwake: true,
        defaultWorkspaceRoot: '/tmp/schedule',
        model: 'deepseek-v4-flash',
        mode: 'plan',
        promptPrefix: 'Use the project checklist.',
        skills: {
          defaultNames: ['review'],
          extraDirs: ['/tmp/skills']
        },
        internal: {
          port: 9788,
          secret: 'secret'
        },
        tasks: [{
          id: 'task-1',
          title: 'Daily review',
          enabled: true,
          prompt: 'Review the repo',
          workspaceRoot: '/tmp/schedule',
          model: 'auto',
          reasoningEffort: 'high',
          mode: 'agent',
          schedule: {
            kind: 'daily',
            everyMinutes: 60,
            timeOfDay: '09:30',
            atTime: '',
            times: ['09:30', '16:30'],
            timezone: 'Asia/Shanghai'
          },
          lastStatus: 'waiting_user',
          runtimeTaskId: 'runtime_task'
        }]
      }
    })

    expect(payload.schedule?.internal?.port).toBe(9788)
    expect(payload.schedule?.tasks?.[0]?.schedule?.kind).toBe('daily')
    expect(payload.schedule?.tasks?.[0]?.reasoningEffort).toBe('high')
    expect(payload.schedule?.tasks?.[0]?.lastStatus).toBe('waiting_user')
    expect(payload.schedule?.tasks?.[0]?.runtimeTaskId).toBe('runtime_task')

    const fromText = scheduleTaskFromTextPayloadSchema.parse({
      text: 'Remind me tomorrow morning to ship the review',
      workspaceRoot: '/tmp/schedule',
      modelHint: 'deepseek-v4-pro',
      mode: 'agent'
    })

    expect(fromText.workspaceRoot).toBe('/tmp/schedule')
    expect(fromText.modelHint).toBe('deepseek-v4-pro')
  })

  it('strips legacy settings keys before validating settings patches', () => {
    const payload = settingsPatchSchema.parse({
      locale: 'zh',
      reasonix: { model: 'legacy-reasoner' },
      quickChat: { enabled: true },
      agents: {
        kun: {
          port: 9001
        },
        reasonix: {
          model: 'legacy-reasoner'
        },
        quickChat: {
          enabled: true
        }
      }
    })

    expect(payload.locale).toBe('zh')
    expect(payload.agents?.kun?.port).toBe(9001)
    expect('reasonix' in payload).toBe(false)
    expect('quickChat' in payload).toBe(false)
    expect('reasonix' in (payload.agents ?? {})).toBe(false)
    expect('quickChat' in (payload.agents ?? {})).toBe(false)
  })

  it('accepts persisted secure IM credential references in full settings snapshots', () => {
    const payload = settingsPatchSchema.parse({
      claw: {
        channels: [{
          id: 'channel-1',
          provider: 'weixin',
          label: 'weixin agent',
          enabled: true,
          model: 'auto',
          threadId: '',
          workspaceRoot: '',
          agentProfile: {
            name: 'weixin agent',
            description: '',
            identity: '',
            personality: '',
            userContext: '',
            replyRules: ''
          },
          platformCredential: {
            kind: 'weixin',
            accountId: 'wx-account',
            createdAt: '2026-06-10T00:00:00.000Z'
          },
          credentialRef: {
            id: 'credential-ref-1',
            storage: 'keychain',
            createdAt: '2026-06-10T00:00:00.000Z'
          },
          conversations: [],
          welcomeSentAt: '2026-06-10T00:00:00.000Z',
          createdAt: '2026-06-10T00:00:00.000Z',
          updatedAt: '2026-06-10T00:00:00.000Z'
        }]
      }
    })

    expect(payload.claw?.channels?.[0]?.welcomeSentAt).toBe('2026-06-10T00:00:00.000Z')
    expect(payload.claw?.channels?.[0]?.credentialRef).toEqual({
      id: 'credential-ref-1',
      storage: 'keychain',
      createdAt: '2026-06-10T00:00:00.000Z'
    })
  })

  it('rejects unsupported IM credential reference storage', () => {
    expect(() => settingsPatchSchema.parse({
      claw: {
        channels: [{
          id: 'channel-1',
          provider: 'weixin',
          credentialRef: {
            id: 'credential-ref-1',
            storage: 'plaintext',
            createdAt: '2026-06-10T00:00:00.000Z'
          }
        }]
      }
    })).toThrow()
  })

  it('accepts partial provider profiles in settings patches', () => {
    const payload = settingsPatchSchema.parse({
      provider: {
        apiKey: 'sk-updated',
        providers: [{
          id: 'deepseek',
          apiKey: 'sk-updated',
          endpointFormat: 'responses'
        }]
      }
    })

    expect(payload.provider?.apiKey).toBe('sk-updated')
    expect(payload.provider?.providers?.[0]).toEqual({
      id: 'deepseek',
      apiKey: 'sk-updated',
      endpointFormat: 'responses'
    })
  })

  it('accepts partial keyboard shortcut binding maps in settings patches', () => {
    const payload = settingsPatchSchema.parse({
      keyboardShortcuts: {
        bindings: {
          settings: ['Ctrl+,']
        }
      }
    })

    expect(payload.keyboardShortcuts?.bindings?.settings).toEqual(['Ctrl+,'])
  })

  it('rejects unknown settings patch fields', () => {
    expect(() =>
      settingsPatchSchema.parse({
        agents: {
          kun: {
            mysteryFlag: true
          }
        }
      })
    ).toThrow(/Unrecognized key/)
  })

  it('rejects unknown schedule patch fields', () => {
    expect(() =>
      settingsPatchSchema.parse({
        schedule: {
          tasks: [{
            id: 'task-1',
            prompt: 'Run',
            schedule: { kind: 'manual' },
            legacyClawOnlyField: true
          }]
        }
      })
    ).toThrow(/Unrecognized key/)
  })

  it('allows only safe external URL protocols', () => {
    expect(isSafeOpenExternalUrl('https://deepseek.com')).toBe(true)
    expect(isSafeOpenExternalUrl('http://127.0.0.1:5173')).toBe(true)
    expect(isSafeOpenExternalUrl('mailto:zhongxingyuemail@gmail.com')).toBe(true)
    expect(isSafeOpenExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeOpenExternalUrl('file:///tmp/test')).toBe(false)
    expect(() => shellOpenExternalUrlSchema.parse('javascript:alert(1)')).toThrow(
      /Only http, https, and mailto URLs are allowed/
    )
  })

  it('rejects invalid SSE payloads', () => {
    expect(() =>
      sseStartPayloadSchema.parse({
        threadId: 'thread-1',
        sinceSeq: -1
      })
    ).toThrow()
  })

  it('accepts long Feishu install device codes', () => {
    const deviceCode = 'x'.repeat(2_048)
    const payload = clawImInstallPollPayloadSchema.parse({
      provider: 'feishu',
      deviceCode
    })

    expect(payload.deviceCode).toBe(deviceCode)
  })

  it('accepts workspace directory payloads without a child path', () => {
    const payload = workspaceDirectoryTargetPayloadSchema.parse({
      workspaceRoot: '/tmp/workspace'
    })

    expect(payload.workspaceRoot).toBe('/tmp/workspace')
    expect(payload.path).toBeUndefined()
  })

  it('accepts workspace directory create payloads', () => {
    const payload = workspaceDirectoryCreatePayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      path: 'notes'
    })

    expect(payload.path).toBe('notes')
  })

  it('accepts workspace rename payloads', () => {
    const payload = workspaceEntryRenamePayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      path: '/tmp/workspace/draft.md',
      newName: 'final.md'
    })

    expect(payload.newName).toBe('final.md')
  })

  it('accepts an optional destination directory for workspace moves', () => {
    const payload = workspaceEntryRenamePayloadSchema.parse({ workspaceRoot: '/tmp/workspace', path: '/tmp/workspace/draft.md', newName: 'draft.md', targetDirectory: 'archive' })
    expect(payload.targetDirectory).toBe('archive')
  })

  it('accepts workspace delete payloads', () => {
    const payload = workspaceEntryDeletePayloadSchema.parse({
      workspaceRoot: '/tmp/workspace',
      path: '/tmp/workspace/draft.md'
    })

    expect(payload.path).toBe('/tmp/workspace/draft.md')
  })

  it('accepts structured inline completion payloads', () => {
    const payload = writeInlineCompletionPayloadSchema.parse({
      prefix: '## Heading\n\nSome intro',
      suffix: '',
      mode: 'edit',
      workspaceRoot: '/tmp/workspace',
      currentFilePath: '/tmp/workspace/notes.md',
      cursor: {
        line: 3,
        column: 10
      },
      context: {
        language: 'markdown',
        currentLinePrefix: 'Some intro',
        currentLineSuffix: '',
        previousLine: '',
        previousNonEmptyLine: '## Heading',
        nextLine: '',
        indentation: '',
        signals: {
          list: false,
          quote: false,
          heading: false,
          table: false,
          atLineEnd: true,
          endsWithSentencePunctuation: false,
          previousLineEndsWithSentencePunctuation: false,
          prefersNewLineCompletion: false,
          paragraphBreakOpportunity: false
        }
      },
      policy: {
        name: 'precision-inline-v2',
        instruction: 'Return only the inserted text.',
        acceptanceCriteria: ['Keep it short.'],
        rejectionCriteria: ['Do not ramble.']
      },
      preview: {
        local: 'Some intro',
        documentTail: '## Heading Some intro'
      },
      editCandidate: {
        kind: 'paragraph',
        from: 12,
        to: 22,
        startLine: 3,
        startColumn: 1,
        endLine: 3,
        endColumn: 10,
        original: 'Some intro',
        selectedText: 'Some'
      },
      recentEdits: [{
        source: 'user',
        ageMs: 1_200,
        filePath: '/tmp/workspace/notes.md',
        from: 12,
        to: 16,
        deletedText: 'Old',
        insertedText: 'Some',
        beforeContext: '',
        afterContext: ' intro'
      }],
      model: 'deepseek-v4-pro'
    })

    expect(payload.model).toBe('deepseek-v4-pro')
    expect(payload.mode).toBe('edit')
    expect(payload.workspaceRoot).toBe('/tmp/workspace')
    expect(payload.cursor.line).toBe(3)
    expect(payload.editCandidate?.kind).toBe('paragraph')
    expect(payload.recentEdits?.[0].insertedText).toBe('Some')
  })

  it('accepts write export payloads', () => {
    const payload = writeExportPayloadSchema.parse({
      path: '/tmp/workspace/draft.md',
      workspaceRoot: '/tmp/workspace',
      format: 'docx',
      content: '# Draft'
    })

    expect(payload.path).toBe('/tmp/workspace/draft.md')
    expect(payload.format).toBe('docx')
    expect(payload.content).toBe('# Draft')
  })

  it('accepts write rich clipboard payloads', () => {
    const payload = writeRichClipboardPayloadSchema.parse({
      path: '/tmp/workspace/draft.md',
      workspaceRoot: '/tmp/workspace',
      content: '# Draft'
    })

    expect(payload.path).toBe('/tmp/workspace/draft.md')
    expect(payload.content).toBe('# Draft')
  })
})
