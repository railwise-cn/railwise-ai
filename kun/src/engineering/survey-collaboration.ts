import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import Database from 'better-sqlite3'
import { z } from 'zod'
import type { EngineeringService } from './engineering-service.js'
import type { EngineeringContextService } from './engineering-context-service.js'
import type { FlowRuntimeService } from '../flow/service.js'
import type { FlowRepository } from '../flow/repository.js'
import type { FlowNodeAdapter } from '../flow/executor.js'
import type { FlowDefinitionV1 } from '../contracts/flow.js'
import { SurveyCollaborationDraftV1, SurveyDraftCreateV1, SurveyDraftReferenceV1, SurveyDraftExportV1 } from '../contracts/survey-collaboration.js'
import { makeProfessionalDocx, makeProfessionalXlsx, professionalReportCellText, professionalReportPresentation, type ProfessionalReportModel } from './survey-professional-report.js'
import { makeProfessionalReportPdf } from './engineering-report-pdf.js'
import { surveyDesignSvg } from './survey-design-export.js'
import type { DeliverableManifestV1, RailwiseProjectV1 } from '../contracts/engineering.js'

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const modelSchema = z.object({ title: z.string(), projectName: z.string(), taskType: z.string(), generatedAt: z.string(), reviewStatus: z.literal('unsigned'), reportStatus: z.literal('draft'), sourceBinding: z.array(z.unknown()), tables: z.array(z.object({id:z.string(),title:z.string(),columns:z.array(z.object({key:z.string(),label:z.string(),unit:z.string().optional()}).passthrough()),rows:z.array(z.record(z.string(),z.union([z.string(),z.number().finite(),z.boolean(),z.null()]))),note:z.string().optional()}).passthrough()), notes: z.array(z.string()), signoff: z.array(z.unknown()) }).passthrough()
export const SurveySchemeDraftCreateV1 = z.object({
  expectedProjectRevision: z.number().int().positive(),
  idempotencyKey: z.string().min(8).max(120),
  templateKind: z.enum(['di-bao-scheme', 'operational-scheme', 'control-design-book']).optional(),
  protectionGrade: z.enum(['special', 'grade-1', 'grade-2', 'grade-3']).optional(),
  standards: z.array(z.string().min(1).max(200)).max(20).optional(),
  organization: z.string().max(200).optional()
}).strict()
export const SurveySchemeDraftV1 = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1).max(180),
  projectId: z.string().min(1).max(180),
  projectRevision: z.number().int().positive(),
  projectName: z.string().min(1).max(200),
  workspace: z.string().min(1),
  templateKind: z.enum(['di-bao-scheme', 'operational-scheme', 'control-design-book']),
  schemePath: z.string().min(1),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string(),
  updatedAt: z.string(),
  status: z.literal('draft'),
  professionalSignature: z.literal('unsigned')
}).strict()
export type SurveySchemeDraftV1 = z.infer<typeof SurveySchemeDraftV1>
type StoredDraft = { draft: SurveyCollaborationDraftV1; model: ProfessionalReportModel; requestKey: string }
export class SurveyCollaborationError extends Error {
  constructor(readonly reason: 'stale' | 'not-found' | 'validation' | 'approval' | 'unavailable' | 'integrity') { super(reason) }
}

/** The editor files are new drafts. No edit ever mutates the verified source package. */
export class SurveyCollaborationService {
  private readonly db: Database.Database
  private readonly pending = new Map<string, Promise<unknown>>()
  constructor(path: string, private readonly engineering: Pick<EngineeringService,'getProject'|'getManifestForProject'|'verifyDeliverable'>,
    private readonly context: Pick<EngineeringContextService,'snapshot'>, private readonly now = () => new Date().toISOString()) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.exec('CREATE TABLE IF NOT EXISTS survey_collaboration_drafts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_key TEXT NOT NULL, record_hash TEXT NOT NULL, record_json TEXT NOT NULL, UNIQUE(project_id, request_key)); CREATE TABLE IF NOT EXISTS survey_collaboration_exports (operation_key TEXT PRIMARY KEY, record_hash TEXT NOT NULL, record_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS survey_scheme_drafts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_key TEXT NOT NULL, record_hash TEXT NOT NULL, record_json TEXT NOT NULL, UNIQUE(project_id, request_key));')
  }
  close(): void { this.db.close() }
  private serial<T>(key:string, action:()=>Promise<T>):Promise<T> {
    const previous=this.pending.get(key) ?? Promise.resolve()
    const next=previous.catch(()=>undefined).then(action)
    this.pending.set(key,next)
    void next.finally(()=>{if(this.pending.get(key)===next)this.pending.delete(key)}).catch(()=>undefined)
    return next
  }
  private read(projectId:string,id:string):StoredDraft {
    const row=this.db.prepare('SELECT record_hash, record_json FROM survey_collaboration_drafts WHERE id=? AND project_id=?').get(id,projectId) as {record_hash:string;record_json:string}|undefined
    if(!row)throw new SurveyCollaborationError('not-found')
    if(sha(row.record_json)!==row.record_hash)throw new SurveyCollaborationError('integrity')
    const value=JSON.parse(row.record_json) as StoredDraft
    value.draft=SurveyCollaborationDraftV1.parse(value.draft)
    if(value.draft.id!==id||value.draft.projectId!==projectId)throw new SurveyCollaborationError('integrity')
    return value
  }
  private save(value:StoredDraft):void {
    const data=JSON.stringify(value)
    this.db.prepare('INSERT INTO survey_collaboration_drafts(id,project_id,request_key,record_hash,record_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET record_hash=excluded.record_hash,record_json=excluded.record_json').run(value.draft.id,value.draft.projectId,value.requestKey,sha(data),data)
  }
  private async directory(workspace:string,target:string):Promise<string> {
    const root=await realpath(workspace), rel=relative(resolve(workspace),resolve(workspace,target)),candidate=resolve(root,rel)
    if(!rel||rel==='..'||rel.startsWith(`..${sep}`))throw new SurveyCollaborationError('integrity')
    let current=root
    for(const part of rel.split(sep).filter(Boolean)){
      current=join(current,part)
      try {
        const stat=await lstat(current)
        if(stat.isSymbolicLink()||!stat.isDirectory())throw new SurveyCollaborationError('integrity')
      } catch(error) {
        if(error instanceof SurveyCollaborationError)throw error
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error
        await mkdir(current)
        const stat=await lstat(current)
        if(stat.isSymbolicLink()||!stat.isDirectory())throw new SurveyCollaborationError('integrity')
      }
    }
    const verified=await realpath(candidate)
    if(verified!==candidate)throw new SurveyCollaborationError('integrity')
    return candidate
  }
  private async removeDirectory(workspace:string,target:string):Promise<void> {
    try {
      const root=await realpath(workspace), rel=relative(resolve(workspace),resolve(workspace,target)),candidate=resolve(root,rel)
      if(!rel||rel==='..'||rel.startsWith(`..${sep}`))return
      const verified=await realpath(candidate)
      if(verified!==candidate)return
      await rm(candidate,{recursive:true,force:true})
    } catch { /* cleanup must never follow or remove an external path */ }
  }
  list(projectId:string):SurveyCollaborationDraftV1[] {
    return (this.db.prepare('SELECT id FROM survey_collaboration_drafts WHERE project_id=? ORDER BY rowid DESC LIMIT 30').all(projectId) as Array<{id:string}>).map(item=>this.read(projectId,item.id).draft)
  }
  get(projectId:string,id:string):SurveyCollaborationDraftV1 { return this.read(projectId,id).draft }
  resolveEditor(workspace:string,path?:string,documentId?:string):SurveyCollaborationDraftV1|null {
    if(workspace.length>4096||(!path&&!documentId)||path&&path.length>4096||documentId&&documentId.length>180)throw new SurveyCollaborationError('validation')
    const rows=this.db.prepare('SELECT id,project_id FROM survey_collaboration_drafts WHERE json_extract(record_json,\'$.draft.workspace\')=? ORDER BY rowid DESC LIMIT 1000').all(workspace) as Array<{id:string;project_id:string}>
    const matches=rows.map(row=>this.get(row.project_id,row.id)).filter(draft=>path?resolve(workspace,path)===resolve(workspace,draft.notesPath):draft.designDocumentId===documentId)
    if(matches.length>1)throw new SurveyCollaborationError('integrity')
    return matches[0]??null
  }
  private source(draft:Pick<SurveyCollaborationDraftV1,'projectId'|'projectRevision'|'workspace'|'manifestId'|'manifestHash'|'contextHash'>):void {
    const project=this.engineering.getProject(draft.projectId),manifest=this.engineering.getManifestForProject(draft.projectId,draft.manifestId)
    if(!project||project.revision!==draft.projectRevision||project.workspace!==draft.workspace||!manifest||sha(JSON.stringify(manifest))!==draft.manifestHash||this.context.snapshot(draft.projectId).contextHash!==draft.contextHash)throw new SurveyCollaborationError('stale')
    if(!this.engineering.verifyDeliverable(draft.projectId,draft.manifestId).valid)throw new SurveyCollaborationError('stale')
  }
  private async path(workspace:string,target:string,exists=true):Promise<string> {
    const root=await realpath(workspace), candidate=resolve(workspace,target),rel=relative(resolve(workspace),candidate)
    if(!rel||rel==='..'||rel.startsWith(`..${sep}`))throw new SurveyCollaborationError('integrity')
    const parent=await realpath(dirname(candidate)),parentRel=relative(root,parent)
    if(parentRel==='..'||parentRel.startsWith(`..${sep}`))throw new SurveyCollaborationError('integrity')
    if(exists){const stat=await lstat(candidate);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024)throw new SurveyCollaborationError('integrity')}
    else {try{await lstat(candidate);throw new SurveyCollaborationError('integrity')}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
    return candidate
  }
  private async file(workspace:string,target:string):Promise<Buffer> { return readFile(await this.path(workspace,target)) }
  async create(projectId:string,raw:unknown):Promise<SurveyCollaborationDraftV1> {
    const input=SurveyDraftCreateV1.parse(raw)
    return this.serial(projectId,async()=>{
      const duplicate=this.db.prepare('SELECT id FROM survey_collaboration_drafts WHERE project_id=? AND request_key=?').get(projectId,input.idempotencyKey) as {id:string}|undefined
      if(duplicate){const existing=this.get(projectId,duplicate.id);if(existing.manifestId!==input.manifestId||existing.projectRevision!==input.expectedProjectRevision)throw new SurveyCollaborationError('validation');return existing}
      if(this.list(projectId).length>=30)throw new SurveyCollaborationError('validation')
      const project=this.engineering.getProject(projectId),manifest=this.engineering.getManifestForProject(projectId,input.manifestId)
      if(!project||!manifest)throw new SurveyCollaborationError('not-found')
      if(project.revision!==input.expectedProjectRevision)throw new SurveyCollaborationError('stale')
      const source={projectId,projectRevision:project.revision,workspace:project.workspace,manifestId:manifest.id,manifestHash:sha(JSON.stringify(manifest)),contextHash:this.context.snapshot(projectId).contextHash}
      this.source(source)
      const projection=manifest.outputs.filter(item=>item.path.endsWith('/professional-review.json')||item.path==='professional-review.json')
      if(projection.length!==1)throw new SurveyCollaborationError('unavailable')
      const bytes=await this.file(project.workspace,projection[0]!.path)
      if(sha(bytes)!==projection[0]!.sha256)throw new SurveyCollaborationError('integrity')
      const rawModel=(JSON.parse(bytes.toString('utf8')) as {model:unknown}).model
      modelSchema.parse(rawModel)
      const model=rawModel as ProfessionalReportModel
      const id=`survey_draft_${randomUUID()}`,docId=`doc_survey_${randomUUID().replaceAll('-','')}`,createdAt=this.now()
      const notesPath=join('.workwise','survey-drafts',id,'review-notes.md'),designPath=join('.workwise','design',`${docId}.workwise-design.json`)
      await this.directory(project.workspace,dirname(notesPath));await this.directory(project.workspace,dirname(designPath))
      const notes = buildPostSurveyReviewMarkdown({
        project: project as unknown as Partial<RailwiseProjectV1> & { id: string; name: string },
        manifest: manifest as unknown as Partial<DeliverableManifestV1> & { id: string; outputs: Array<{ path: string; mediaType?: string }> },
        model,
        notesPath
      })
      const design=JSON.stringify(designDraft(docId,model),null,2)+'\n'
      await writeFile(await this.path(project.workspace,notesPath,false),notes,{flag:'wx'});await writeFile(await this.path(project.workspace,designPath,false),design,{flag:'wx'})
      this.source(source)
      const draft=SurveyCollaborationDraftV1.parse({...source,schemaVersion:1,id,projectName:project.name,revision:1,notesPath,designPath,designDocumentId:docId,notesHash:sha(notes),designHash:sha(design),contentHash:sha(JSON.stringify([source,sha(notes),sha(design)])),createdAt,updatedAt:createdAt,status:'draft',professionalSignature:'unsigned'})
      this.save({draft,model,requestKey:input.idempotencyKey});return draft
    })
  }

  /**
   * 作业前实施方案/技术设计书交接：无需等待最终测量交付包，即可直接基于工程项目轮廓
   * 在工作区生成结构化 Write 方案草稿（含 YAML 属性、规范、阈值、流程图及空白签署栏）。
   */
  async createSchemeDraft(projectId: string, raw: unknown): Promise<SurveySchemeDraftV1> {
    const input = SurveySchemeDraftCreateV1.parse(raw)
    return this.serial(`scheme:${projectId}`, async () => {
      const existingRow = this.db
        .prepare('SELECT record_hash, record_json FROM survey_scheme_drafts WHERE project_id=? AND request_key=?')
        .get(projectId, input.idempotencyKey) as { record_hash: string; record_json: string } | undefined
      if (existingRow) {
        if (sha(existingRow.record_json) !== existingRow.record_hash) throw new SurveyCollaborationError('integrity')
        const existing = SurveySchemeDraftV1.parse(JSON.parse(existingRow.record_json))
        if (existing.projectRevision !== input.expectedProjectRevision) throw new SurveyCollaborationError('validation')
        return existing
      }
      const project = this.engineering.getProject(projectId) as (Partial<RailwiseProjectV1> & { id: string; name: string; workspace: string; revision: number }) | undefined
      if (!project) throw new SurveyCollaborationError('not-found')
      if (project.revision !== input.expectedProjectRevision) throw new SurveyCollaborationError('stale')

      const inferredKind = input.templateKind ?? (
        project.taskType === 'deformation'
          ? 'di-bao-scheme'
          : project.taskType && ['control-network', 'leveling-network', 'traverse-network', 'gnss'].includes(project.taskType)
            ? 'control-design-book'
            : 'operational-scheme'
      )
      const id = `survey_scheme_${randomUUID()}`
      const createdAt = this.now()
      const schemePath = join('.workwise', 'survey-schemes', id, 'scheme-draft.md')
      await this.directory(project.workspace, dirname(schemePath))
      const markdown = buildPreFieldSchemeMarkdown({
        project,
        templateKind: inferredKind,
        protectionGrade: input.protectionGrade ?? 'grade-1',
        standards: input.standards,
        organization: input.organization,
        createdAt
      })
      await writeFile(await this.path(project.workspace, schemePath, false), markdown, { flag: 'wx' })
      const draft = SurveySchemeDraftV1.parse({
        schemaVersion: 1,
        id,
        projectId,
        projectRevision: project.revision,
        projectName: project.name,
        workspace: project.workspace,
        templateKind: inferredKind,
        schemePath,
        contentHash: sha(markdown),
        createdAt,
        updatedAt: createdAt,
        status: 'draft',
        professionalSignature: 'unsigned'
      })
      const serialized = JSON.stringify(draft)
      this.db
        .prepare('INSERT INTO survey_scheme_drafts(id,project_id,request_key,record_hash,record_json) VALUES(?,?,?,?,?)')
        .run(draft.id, draft.projectId, input.idempotencyKey, sha(serialized), serialized)
      return draft
    })
  }

  listSchemeDrafts(projectId: string): SurveySchemeDraftV1[] {
    const rows = this.db
      .prepare('SELECT record_hash, record_json FROM survey_scheme_drafts WHERE project_id=? ORDER BY rowid DESC LIMIT 30')
      .all(projectId) as Array<{ record_hash: string; record_json: string }>
    return rows.map((row) => {
      if (sha(row.record_json) !== row.record_hash) throw new SurveyCollaborationError('integrity')
      return SurveySchemeDraftV1.parse(JSON.parse(row.record_json))
    })
  }
  async seal(projectId:string,id:string,expectedRevision:number):Promise<SurveyCollaborationDraftV1> {
    return this.serial(projectId,async()=>{
      const value=this.read(projectId,id),draft=value.draft
      if(draft.revision!==expectedRevision)throw new SurveyCollaborationError('stale')
      this.source(draft)
      const notesHash=sha(await this.file(draft.workspace,draft.notesPath)),designHash=sha(await this.file(draft.workspace,draft.designPath))
      if(notesHash!==draft.notesHash||designHash!==draft.designHash){
        const {flowId:_flow,runId:_run,...current}=draft
        value.draft={...current,notesHash,designHash,revision:draft.revision+1,contentHash:sha(JSON.stringify([draft.manifestHash,draft.contextHash,notesHash,designHash])),updatedAt:this.now()}
        this.save(value)
      }
      this.source(value.draft);return value.draft
    })
  }
  async check(reference:unknown):Promise<SurveyCollaborationDraftV1> {
    const ref=SurveyDraftReferenceV1.parse(reference),draft=this.get(ref.projectId,ref.draftId)
    if(draft.revision!==ref.revision||draft.contentHash!==ref.contentHash)throw new SurveyCollaborationError('stale')
    this.source(draft)
    if(sha(await this.file(draft.workspace,draft.notesPath))!==draft.notesHash||sha(await this.file(draft.workspace,draft.designPath))!==draft.designHash)throw new SurveyCollaborationError('stale')
    return draft
  }
  async startReview(projectId:string,id:string,expectedRevision:number,flow:FlowRuntimeService):Promise<SurveyCollaborationDraftV1> {
    const draft=await this.seal(projectId,id,expectedRevision)
    return this.serial(projectId,async()=>{
      const value=this.read(projectId,id)
      if(value.draft.contentHash!==draft.contentHash)throw new SurveyCollaborationError('stale')
      if(draft.flowId&&draft.runId){const previous=flow.runDetails(draft.runId);if(previous&&['queued','running','waiting_approval','paused','interrupted','succeeded'].includes(previous.run.status))return draft}
      const flowId=`flow_survey_${randomUUID().replaceAll('-','')}`
      const definition=reviewFlow(flowId,draft)
      flow.create(definition)
      if(!flow.publish(flowId).published)throw new SurveyCollaborationError('unavailable')
      const run=await flow.run(flowId,{projectId,draftId:id,revision:draft.revision,contentHash:draft.contentHash})
      value.draft={...draft,flowId,runId:run.id};this.save(value);return value.draft
    })
  }
  adapters(repository:FlowRepository):Map<string,FlowNodeAdapter> {
    return new Map<string,FlowNodeAdapter>([
      ['railwise.survey_draft_check',async({run})=>{const draft=await this.check(run.input);return{kind:'output',output:{draftId:draft.id,revision:draft.revision,summary:'来源与草稿已检查，等待本次交付确认。'}}}],
      ['railwise.survey_draft_export',async({run,definition,signal})=>{
        const draft=await this.check(run.input)
        if(draft.runId!==run.id||draft.flowId!==run.flowId)throw new SurveyCollaborationError('approval')
        const approval=definition.nodes.find(node=>node.id==='approval'&&node.type==='human_approval')
        const decided=repository.listNodeRuns(run.id).filter(node=>node.nodeId==='approval').at(-1)
        if(!approval||decided?.status!=='succeeded'||(decided.output as {decision?:unknown})?.decision!=='approve')throw new SurveyCollaborationError('approval')
        return {kind:'output',output:await this.exportDraft(run.input,run.id,signal)}
      }]
    ])
  }
  private async exportDraft(reference:unknown,operation:string,signal:AbortSignal):Promise<SurveyDraftExportV1> {
    const ref=SurveyDraftReferenceV1.parse(reference)
    return this.serial(ref.projectId,async()=>{
      const draft=await this.check(ref),value=this.read(ref.projectId,ref.draftId),key=sha(JSON.stringify([ref.projectId,ref.draftId,operation,ref.contentHash]))
      const dir=join('.workwise','survey-drafts',draft.id,`exports-${sha(operation).slice(0,20)}`)
      const names=['review-draft.docx','review-draft.pdf','review-draft.xlsx','figure-draft.svg'],types=['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','image/svg+xml']
      if(signal.aborted)throw new SurveyCollaborationError('stale')
      const old=this.db.prepare('SELECT record_hash,record_json FROM survey_collaboration_exports WHERE operation_key=?').get(key) as {record_hash:string;record_json:string}|undefined
      if(old){
        if(sha(old.record_json)!==old.record_hash)throw new SurveyCollaborationError('integrity')
        const receipt=SurveyDraftExportV1.parse(JSON.parse(old.record_json))
        if(receipt.draftId!==draft.id||receipt.revision!==draft.revision||receipt.contentHash!==draft.contentHash)throw new SurveyCollaborationError('integrity')
        if(receipt.files.length!==names.length)throw new SurveyCollaborationError('integrity')
        for(const [index,f] of receipt.files.entries()){
          if(f.path!==join(dir,names[index]!)||f.mediaType!==types[index])throw new SurveyCollaborationError('integrity')
          const bytes=await this.file(draft.workspace,f.path)
          if(bytes.length!==f.sizeBytes||sha(bytes)!==f.sha256)throw new SurveyCollaborationError('integrity')
        }
        return receipt
      }
      const notesBytes=await this.file(draft.workspace,draft.notesPath),designBytes=await this.file(draft.workspace,draft.designPath)
      if(sha(notesBytes)!==draft.notesHash||sha(designBytes)!==draft.designHash)throw new SurveyCollaborationError('stale')
      const notes=notesBytes.toString('utf8')
      const model:ProfessionalReportModel={...value.model,generatedAt:this.now(),reviewStatus:'unsigned',reportStatus:'draft',notes:[...value.model.notes,'以下补充说明由编辑草稿提供，需专业复核：',notes],signoff:value.model.signoff.map(item=>({...item,name:'',date:'',signature:''}))}
      const design=JSON.parse(designBytes.toString('utf8'))
      const buffers=[await makeProfessionalDocx(model),await makeProfessionalReportPdf(model),await makeProfessionalXlsx(model),Buffer.from(surveyDesignSvg(design))]
      await this.check(ref)
      const finalNotes=await this.file(draft.workspace,draft.notesPath),finalDesign=await this.file(draft.workspace,draft.designPath)
      if(sha(finalNotes)!==sha(notesBytes)||sha(finalDesign)!==sha(designBytes))throw new SurveyCollaborationError('stale')
      if(signal.aborted)throw new SurveyCollaborationError('stale')
      await this.directory(draft.workspace,dir)
      const files:SurveyDraftExportV1['files']=[]
      try {
        for(let index=0;index<buffers.length;index++){const path=join(dir,names[index]!),bytes=buffers[index]!;await writeFile(await this.path(draft.workspace,path,false),bytes,{flag:'wx'});files.push({path,mediaType:types[index]!,sha256:sha(bytes),sizeBytes:bytes.length})}
        await this.check(ref)
        if(signal.aborted)throw new SurveyCollaborationError('stale')
        const receipt=SurveyDraftExportV1.parse({schemaVersion:1,draftId:draft.id,revision:draft.revision,contentHash:draft.contentHash,reviewStatus:'draft',professionalSignature:'unsigned',files})
        const serialized=JSON.stringify(receipt)
        this.db.prepare('INSERT INTO survey_collaboration_exports(operation_key,record_hash,record_json) VALUES(?,?,?)').run(key,sha(serialized),serialized)
        return receipt
      } catch(e) {await this.removeDirectory(draft.workspace,dir);throw e}
    })
  }
}

function reviewFlow(id:string,draft:SurveyCollaborationDraftV1):Omit<FlowDefinitionV1,'revision'|'createdAt'|'updatedAt'> {
  const types=['manual_trigger','railwise.survey_draft_check','human_approval','railwise.survey_draft_export'],ids=['trigger','check','approval','export'],labels=['接收待审草稿','检查来源与草稿','确认本次交付','导出审查稿']
  return {schemaVersion:1,id,name:`${draft.projectName} — 草稿复核与导出`,description:'检查所选成果和编辑草稿，确认后导出。此确认不替代专业签认。',workspace:draft.workspace,variables:{surveyDraftId:draft.id,engineering:true},nodes:ids.map((nid,index)=>({id:nid,type:types[index]!,label:labels[index]!,position:{x:index*230,y:120},bindings:{},config:index===2?{summary:'确认当前报告补充说明与图件草稿用于本次导出；不代表专业签认。'}:{},policy:{timeoutMs:120000,retryAttempts:0,retryBackoffMs:1000,errorBehavior:'fail',concurrencyLimit:1,resumable:true,breakpoint:false},disabled:false})),edges:ids.slice(1).map((nid,index)=>({id:`e${index}`,sourceNodeId:ids[index]!,sourcePortId:index===2?'approved':'output',targetNodeId:nid,targetPortId:'input',branch:'normal'}))}
}
function designDraft(id:string,model:ProfessionalReportModel):unknown {
  const display=professionalReportPresentation(model),table=display.tables.find(t=>t.rows.length)??display.tables[0],lines=[display.title,...(table?[table.title,...table.rows.slice(0,12).map(row=>table.columns.map(c=>`${c.label}${c.unit?` (${c.unit})`:''}: ${row[c.key]??'—'}`).join('   '))]:[]),'待审图件 · 成果摘要示意（非比例图）','基准与单位以所选原成果声明为准；请在交付前复核。']
  const now=Date.now()
  return {schemaVersion:'v1',id,revision:0,name:`${model.projectName} — 待审成果图`,format:'ppt169',pages:[{id:`page_${id}`,name:'成果摘要',width:1280,height:720,background:'FFFFFF',displayMode:'editable',elements:lines.map((text,index)=>({id:`text_${index}`,type:'text',x:48,y:36+index*40,w:1184,h:36,rotation:0,zIndex:index,text,fontSize:index===0?24:14,fontFamily:'Arial',fill:'1E293B',name:index===0?'成果标题':'专业摘要'}))}],assets:[],appliedCommands:[],createdAt:now,updatedAt:now}
}

function escapeMdCell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\r?\n+/g, ' ').trim() || '—'
}

function formatModelTableAsMarkdown(
  table: ProfessionalReportModel['tables'][number],
  maxRows = 12
): string {
  const cols = table.columns.slice(0, 8)
  const header = `| ${cols.map(c => escapeMdCell(c.unit ? `${c.label} (${c.unit})` : c.label)).join(' | ')} |`
  const divider = `| ${cols.map(() => '---').join(' | ')} |`
  const bodyRows = table.rows.slice(0, maxRows).map(row =>
    `| ${cols.map(c => escapeMdCell(professionalReportCellText(row[c.key], c.decimals))).join(' | ')} |`
  )
  const overflow = table.rows.length > maxRows
    ? `\n\n> 注：本表节选前 ${maxRows} 行（共 ${table.rows.length} 行），完整数据见原成果表。`
    : ''
  return [`### ${table.title}`, '', header, divider, ...bodyRows].join('\n') + overflow
}

function buildPostSurveyReviewMarkdown(input: {
  project: Partial<RailwiseProjectV1> & { id: string; name: string }
  manifest: Partial<DeliverableManifestV1> & { id: string; outputs: Array<{ path: string; mediaType?: string }> }
  model: ProfessionalReportModel
  notesPath: string
}): string {
  const display = professionalReportPresentation(input.model)
  const dateStr = display.generatedAt.slice(0, 10)
  const notesDir = dirname(input.notesPath)
  const imageOutputs = [
    ...input.manifest.outputs.filter(item =>
      /\.(?:svg|png|jpe?g)$/i.test(item.path) || (item.mediaType ?? '').startsWith('image/')
    ).map(item => ({ path: item.path, label: item.path.split('/').at(-1) ?? '成果图件' })),
    ...(input.manifest.charts ?? []).map(chart => ({
      path: chart.relativePath,
      label: `${chart.chartType} 图件`
    }))
  ]
  const seenImages = new Set<string>()
  const uniqueImages = imageOutputs.filter(img => {
    if (seenImages.has(img.path)) return false
    seenImages.add(img.path)
    return true
  })

  const metricTables = display.tables
    .filter(table => table.rows.length > 0 && (
      table.id.endsWith('-summary') ||
      table.id === 'summary' ||
      table.id === 'monitoring-daily' ||
      table.id.endsWith('-checks') ||
      table.id.endsWith('-points')
    ))
    .slice(0, 3)

  const fallbackTables = metricTables.length > 0
    ? metricTables
    : display.tables.filter(t => t.rows.length > 0).slice(0, 2)

  const lines: string[] = [
    '---',
    `title: "${input.project.name} — 专业复核补充说明"`,
    `projectId: "${input.project.id}"`,
    `projectName: "${input.project.name}"`,
    `manifestId: "${input.manifest.id}"`,
    `taskType: "${display.taskType}"`,
    `standard: "${input.project.taskContext?.standard ?? 'GB 50026-2020'}"`,
    `date: "${dateStr}"`,
    'signoffRoles:',
    '  preparedBy: ""',
    '  checkedBy: ""',
    '  reviewedBy: ""',
    '  approvedBy: ""',
    '---',
    '',
    `# ${input.project.name} — 专业复核补充说明`,
    '',
    '本页为独立待审草稿。原成果数值表与原始记录保持在所选冻结成果包中，以下自动汇编核心指标、图件引用与复核框架，供专业工程师审定补充。',
    '',
    '## 1 项目与成果绑定概况',
    '',
    '| 项目要素 | 内容 |',
    '| --- | --- |',
    `| 项目名称 | ${escapeMdCell(input.project.name)} |`,
    `| 作业类型 | ${escapeMdCell(display.taskType)} |`,
    `| 绑定成果包 | ${escapeMdCell(input.manifest.id)} |`,
    `| 成果生成时间 | ${escapeMdCell(display.generatedAt)} |`,
    `| 签认状态 | 未签认（待审查草稿） |`,
    ''
  ]

  if (fallbackTables.length > 0) {
    lines.push('## 2 核心成果统计摘要', '')
    for (const table of fallbackTables) {
      lines.push(formatModelTableAsMarkdown(table), '')
    }
  }

  if (uniqueImages.length > 0) {
    lines.push('## 3 成果图表与网形图件', '')
    for (const img of uniqueImages) {
      const rel = relative(notesDir, img.path).split(sep).join('/')
      lines.push(`![${img.label}](${rel})`, '')
    }
  }

  lines.push(
    '## 4 复核说明与处置记录',
    '',
    ...(display.notes.length
      ? display.notes.slice(0, 4).map(note => `- ${note}`)
      : ['- 请填写本次平差/监测复核的重点结论与异常点核查说明。']),
    '- **复核结论补充**：（待专业复核工程师填写）',
    '',
    '## 5 专业复核签认栏（保留空白）',
    '',
    '| 签署角色 | 姓名 | 日期 | 签字 |',
    '| --- | --- | --- | --- |',
    '| 编制 |  |  |  |',
    '| 复核 |  |  |  |',
    '| 审核 |  |  |  |',
    '| 批准 |  |  |  |',
    ''
  )

  return lines.join('\n')
}

function buildPreFieldSchemeMarkdown(input: {
  project: Partial<RailwiseProjectV1> & { id: string; name: string }
  templateKind: 'di-bao-scheme' | 'operational-scheme' | 'control-design-book'
  protectionGrade: 'special' | 'grade-1' | 'grade-2' | 'grade-3'
  standards?: string[]
  organization?: string
  createdAt: string
}): string {
  const kindTitle = input.templateKind === 'control-design-book'
    ? '控制测量技术设计书'
    : input.templateKind === 'operational-scheme'
      ? '运营期结构长期变形监测实施方案'
      : '轨道交通控制保护区监测实施方案'
  const gradeLabel = input.protectionGrade === 'special'
    ? '特级保护'
    : input.protectionGrade === 'grade-1'
      ? '一级保护'
      : input.protectionGrade === 'grade-2'
        ? '二级保护'
        : '三级保护'
  const standards = input.standards?.length
    ? input.standards
    : [
        ...(input.project.taskContext?.standard ? [input.project.taskContext.standard] : []),
        'GB 50911-2013《城市轨道交通工程监测技术规范》',
        'GB 50026-2020《工程测量标准》',
        'JGJ 8-2016《建筑变形测量规范》'
      ].filter((v, idx, arr) => arr.indexOf(v) === idx)
  const coordinateSystem = input.project.taskContext?.coordinateSystem ?? 'CGCS2000 / 城市独立坐标系（待核对）'
  const elevationDatum = input.project.taskContext?.verticalDatum ?? '1985国家高程基准（联测既有稳定水准点）'
  const unit = input.project.unit ?? 'mm'
  const thresholdEntries = Object.entries(input.project.thresholds ?? {})
  const thresholdRows = thresholdEntries.length > 0
    ? thresholdEntries.map(([key, control]) => `| ${escapeMdCell(key)} | ${escapeMdCell(unit)} | ${(control * 0.6).toFixed(1)} | ${(control * 0.8).toFixed(1)} | ${control} |`)
    : [`| 竖向位移（沉降） | ${escapeMdCell(unit)} | 6.0 | 8.0 | 10.0 |`, `| 净空收敛 | ${escapeMdCell(unit)} | 6.0 | 8.0 | 10.0 |`]
  const dateStr = input.createdAt.slice(0, 10)

  return [
    '---',
    `title: "${input.project.name} — ${kindTitle}"`,
    `projectId: "${input.project.id}"`,
    `projectName: "${input.project.name}"`,
    `templateKind: "${input.templateKind}"`,
    `protectionGrade: "${input.protectionGrade}"`,
    `grade: "${gradeLabel}"`,
    `standard: "${standards[0] ?? 'GB 50026-2020'}"`,
    'standards:',
    ...standards.map(s => `  - "${s}"`),
    `coordinateSystem: "${coordinateSystem}"`,
    `elevationDatum: "${elevationDatum}"`,
    `organization: "${input.organization ?? '（待填写实施单位）'}"`,
    `date: "${dateStr}"`,
    'version: "V1.0（作业前送审草稿）"',
    'signoffRoles:',
    '  preparedBy: ""',
    '  checkedBy: ""',
    '  reviewedBy: ""',
    '  approvedBy: ""',
    '---',
    '',
    `# ${input.project.name} — ${kindTitle}`,
    '',
    '## 1 工程概况与任务来源',
    '',
    `- **项目名称**：${input.project.name}`,
    `- **作业类型**：${input.project.taskType ?? input.project.monitoringType ?? '工程测量与监测'}`,
    `- **保护等级**：${gradeLabel}`,
    `- **计量单位**：${unit}`,
    '',
    '## 2 编制依据与现行规范',
    '',
    ...standards.map((s, idx) => `${idx + 1}. ${s}`),
    '',
    '## 3 基准系统与布设要求',
    '',
    '| 基准项 | 约定基准 | 检核说明 |',
    '| --- | --- | --- |',
    `| 平面坐标系 | ${escapeMdCell(coordinateSystem)} | 联测不少于 3 个既有高等级控制点 |`,
    `| 高程基准 | ${escapeMdCell(elevationDatum)} | 往返闭合差满足规范限差要求 |`,
    '',
    '## 4 变形控制指标与分级预警表',
    '',
    '| 监测项 / 指标 | 单位 | 预警值（黄色） | 报警值（橙色） | 控制值（红色） |',
    '| --- | --- | --- | --- | --- |',
    ...thresholdRows,
    '',
    '## 5 作业流程',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[方案评审与进场踏勘] --> B[控制网联测与测点埋设]',
    '  B --> C[三期初始值采集锁定]',
    '  C --> D[周期观测与限差检核]',
    '  D --> E[成果平差与分级预警报告]',
    '```',
    '',
    '## 6 专业签署栏（保留空白）',
    '',
    '| 签署角色 | 姓名 | 执业资格/职称 | 日期 | 签字 |',
    '| --- | --- | --- | --- | --- |',
    '| 编制 |  |  |  |  |',
    '| 校核 |  |  |  |  |',
    '| 审核 |  |  |  |  |',
    '| 批准 |  |  |  |  |',
    ''
  ].join('\n')
}
