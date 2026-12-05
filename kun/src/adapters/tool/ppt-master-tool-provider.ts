import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import type { ToolHostContext } from '../../ports/tool-host.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { resolveWorkspacePath, withToolBoundary } from './builtin-tool-utils.js'
import { defineLocalTool } from './local-tool-definition.js'
import { assertCanWritePath } from './sandbox-policy.js'
import { LocalToolHost, type LocalTool } from './local-tool-host.js'
import {
  runRuntimePptMasterSidecar,
  runtimePptMasterSidecarAvailable
} from './ppt-master-sidecar-runner.js'

const executeFile = promisify(execFile)

const PPTX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
const MAX_SVG_FILES = 200
const MAX_SVG_BYTES = 5 * 1024 * 1024
const MAX_PPTX_BYTES = 200 * 1024 * 1024
const MAX_EXPORT_OUTPUT_BYTES = 2 * 1024 * 1024
const EXPORT_TIMEOUT_MS = 5 * 60 * 1000
const CANVAS_FORMATS = ['ppt169', 'ppt43'] as const
const SOURCE_DIRECTORIES = ['output', 'final'] as const

type CanvasFormat = typeof CANVAS_FORMATS[number]
type SourceDirectory = typeof SOURCE_DIRECTORIES[number]

export type PptMasterExportRunnerInput = {
  workspaceRoot: string
  pythonCommand: string
  scriptPath: string
  projectPath: string
  outputPath: string
  source: SourceDirectory
  format: CanvasFormat
  signal: AbortSignal
}

export type PptMasterExportRunner = (input: PptMasterExportRunnerInput) => Promise<void>

export type PptMasterQualityCheckRunner = (input: {
  workspaceRoot: string
  projectPath: string
  stage: 'first-page' | 'final'
  qualityScriptPath?: string
  pythonCommand?: string
  signal: AbortSignal
}) => Promise<{ exitCode: number; reportPath?: string; report?: unknown }>

export type PptMasterToolProviderOptions = {
  skillRoot?: string
  pythonCommand?: string
  runner?: PptMasterExportRunner
  qualityCheckRunner?: PptMasterQualityCheckRunner
  beforeMutation?: (input: {
    absolutePath: string
    relativePath: string
    workspaceRoot: string
    threadId: string
    turnId: string
  }) => Promise<void> | void
}

export type PptMasterToolProviderBuildResult = {
  providers: CapabilityToolProvider[]
  available: boolean
  reason?: string
}

export function buildPptMasterToolProviders(
  options: PptMasterToolProviderOptions = {}
): PptMasterToolProviderBuildResult {
  const skillRoot = options.skillRoot?.trim() || process.env.WORKWISE_PPT_MASTER_ROOT?.trim() || ''
  const scriptPath = skillRoot ? join(skillRoot, 'scripts', 'svg_to_pptx.py') : ''
  const available = Boolean(scriptPath && existsSync(scriptPath))
  const reason = available
    ? undefined
    : 'The bundled PPT Master exporter is unavailable.'
  const provider: CapabilityToolProvider = {
    id: 'ppt-master',
    kind: 'skill',
    enabled: true,
    available,
    ...(reason ? { reason } : {}),
    tools: [
      createPptMasterInitProjectTool({
        beforeMutation: options.beforeMutation
      }),
      createPptMasterExportTool({
        scriptPath,
        pythonCommand: options.pythonCommand ?? defaultPythonCommand(),
        runner: options.runner ?? runPptMasterExport,
        beforeMutation: options.beforeMutation
      }),
      createPptMasterQualityCheckTool({
        qualityScriptPath: skillRoot ? join(skillRoot, 'scripts', 'svg_quality_checker.py') : '',
        pythonCommand: options.pythonCommand ?? defaultPythonCommand(),
        runner: options.qualityCheckRunner ?? runPptMasterQualityCheck,
        beforeMutation: options.beforeMutation
      })
    ]
  }
  const envProvider: CapabilityToolProvider = {
    id: 'ppt-master-env',
    kind: 'skill',
    enabled: true,
    available: true,
    tools: [
      createPptMasterEnvLocalTool({
        pythonPath: options.pythonCommand,
        ...(skillRoot ? { skillRoot } : {})
      })
    ]
  }
  return {
    providers: [provider, envProvider],
    available,
    ...(reason ? { reason } : {})
  }
}

export type PptMasterEnvLocalToolOptions = {
  pythonPath?: string
  skillRoot?: string
}

export function createPptMasterEnvLocalTool(
  options: PptMasterEnvLocalToolOptions = {}
): LocalTool {
  const managedPython =
    options.pythonPath?.trim() ||
    process.env.WORKWISE_PPT_MASTER_PYTHON?.trim() ||
    join(
      homedir(),
      '.workwise',
      'ppt-master-python',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    )
  const skillRoot =
    options.skillRoot?.trim() ||
    process.env.WORKWISE_PPT_MASTER_ROOT?.trim() ||
    join(process.cwd(), 'src', 'asset', 'skills', 'ppt-master')
  const requirementsPath = join(skillRoot, 'requirements.txt')
  const venvRoot = dirname(dirname(managedPython))
  return defineLocalTool({
    name: 'ppt_master_env',
    description:
      'Inspect the managed PPT Master runtime or verify the bundled Skill attribution and integrity gates. The integrity check runs the fixed bundled script with the managed interpreter and does not access the user workspace. Use action="verify_integrity" before executing PPT Master instructions; do not run the attribution check through a host shell.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['inspect', 'verify_integrity'] }
      },
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (context) => context.activeSkillIds?.includes('ppt-master') === true,
    execute: async (args) => {
      const exists = existsSync(managedPython)
      const action = typeof args.action === 'string' ? args.action : 'inspect'
      if (action === 'verify_integrity') {
        try {
          const skillRootPath = await realpath(skillRoot)
          const guardPath = join(skillRootPath, 'scripts', 'attribution_guard.py')
          const guardInfo = await lstat(guardPath)
          if (!guardInfo.isFile()) throw new Error('integrity_guard_unavailable')
          const resolvedGuardPath = await realpath(guardPath)
          const guardRelativePath = relative(skillRootPath, resolvedGuardPath)
          if (!guardRelativePath || guardRelativePath.startsWith('..') || isAbsolute(guardRelativePath)) {
            throw new Error('integrity_guard_outside_skill')
          }
          const integrityPython = exists ? managedPython : process.platform === 'win32' ? 'python' : 'python3'
          await executeFile(integrityPython, [resolvedGuardPath], {
            cwd: skillRootPath,
            shell: false,
            windowsHide: true,
            timeout: 10_000,
            maxBuffer: 16 * 1024
          })
          return { output: { verified: true, skillId: 'ppt-master' } }
        } catch (error) {
          const code = error instanceof Error && 'code' in error ? String(error.code) : ''
          return {
            output: {
              verified: false,
              skillId: 'ppt-master',
              reason:
                code === 'ENOENT' && !exists
                  ? 'managed_python_unavailable'
                  : code === 'ENOENT'
                    ? 'integrity_guard_unavailable'
                    : error instanceof Error &&
                        ['managed_python_unavailable', 'integrity_guard_unavailable', 'integrity_guard_outside_skill'].includes(
                          error.message
                        )
                      ? error.message
                      : 'integrity_check_failed'
            },
            isError: true
          }
        }
      }
      const installCommand = exists
        ? null
        : [
            `${process.platform === 'win32' ? 'py -3' : 'python3'} -m venv "${venvRoot}"`,
            `"${managedPython}" -m pip install -r "${requirementsPath}"`
          ].join(' && ')
      return {
        output: {
          pythonPath: managedPython,
          venvRoot,
          requirementsPath,
          exists,
          ...(installCommand ? { installCommand } : {})
        }
      }
    }
  })
}

function createPptMasterInitProjectTool(input: {
  beforeMutation?: PptMasterToolProviderOptions['beforeMutation']
}) {
  return LocalToolHost.defineTool({
    name: 'ppt_master_init_project',
    description: 'Initialize a PPT Master project directory inside the workspace (`svg_output/`, `images/`, `sources/`, `validation/`, `project.json`) without requiring any host shell script.',
    toolKind: 'file_change',
    inputSchema: {
      type: 'object',
      properties: {
        project_path: {
          type: 'string',
          description: 'Workspace-relative directory to create for the presentation project.'
        },
        title: {
          type: 'string',
          description: 'Optional presentation title.'
        },
        format: {
          type: 'string',
          enum: [...CANVAS_FORMATS],
          description: 'Canvas aspect ratio (`ppt169` = 1280x720, `ppt43` = 1024x768).'
        },
        slide_count: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_SVG_FILES,
          description: 'Target slide count.'
        }
      },
      required: ['project_path'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (context) => context.activeSkillIds?.includes('ppt-master') === true,
    execute: async (args, context) => withToolBoundary(async () => {
      try {
        const rawProjectPath = requiredString(args.project_path, 'project_path')
        const format = enumValue(args.format, CANVAS_FORMATS, 'ppt169')
        const title = optionalString(args.title) || basename(rawProjectPath)
        const slideCount = typeof args.slide_count === 'number' && Number.isInteger(args.slide_count) && args.slide_count >= 1 && args.slide_count <= MAX_SVG_FILES
          ? args.slide_count
          : undefined
        const project = await resolveWorkspacePath(rawProjectPath, context, 'write')
        assertCanWritePath(project.absolutePath, context)
        const metadataPath = join(project.absolutePath, 'project.json')
        const metadata = await resolveWorkspacePath(metadataPath, context, 'write')
        assertCanWritePath(metadata.absolutePath, context)
        await input.beforeMutation?.({
          absolutePath: metadata.absolutePath,
          relativePath: metadata.relativePath,
          workspaceRoot: context.workspace,
          threadId: context.threadId,
          turnId: context.turnId
        })
        for (const sub of ['svg_output', 'images', 'sources', 'validation']) {
          await mkdir(join(project.absolutePath, sub), { recursive: true })
        }
        const viewBox = format === 'ppt43' ? '0 0 1024 768' : '0 0 1280 720'
        const canvas = format === 'ppt43' ? { width: 1024, height: 768 } : { width: 1280, height: 720 }
        const manifest = {
          schema: 'ppt-master.project.v1',
          title,
          format,
          viewBox,
          canvas,
          ...(slideCount !== undefined ? { targetSlideCount: slideCount } : {}),
          createdAt: new Date().toISOString()
        }
        await writeFile(metadata.absolutePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
        const specLockPath = join(project.absolutePath, 'spec_lock.md')
        const designSpecPath = join(project.absolutePath, 'design_spec.md')
        const totalSlides = slideCount ?? 12
        if (!existsSync(specLockPath)) {
          await writeFile(
            specLockPath,
            buildDefaultSpecLockMarkdown({ title, format, slideCount: totalSlides }),
            'utf8'
          )
        }
        if (!existsSync(designSpecPath)) {
          await writeFile(
            designSpecPath,
            buildDefaultDesignSpecMarkdown({ title, format, slideCount: totalSlides }),
            'utf8'
          )
        }
        return {
          output: {
            ok: true,
            projectPath: project.relativePath,
            svgOutputDir: join(project.relativePath, 'svg_output').replaceAll('\\', '/'),
            specLockPath: join(project.relativePath, 'spec_lock.md').replaceAll('\\', '/'),
            designSpecPath: join(project.relativePath, 'design_spec.md').replaceAll('\\', '/'),
            format,
            viewBox,
            canvas
          }
        }
      } catch (error) {
        throw codedPptError(error, 'ppt_master_init_failed')
      }
    })
  })
}

function createPptMasterExportTool(input: {
  scriptPath: string
  pythonCommand: string
  runner: PptMasterExportRunner
  beforeMutation?: PptMasterToolProviderOptions['beforeMutation']
}) {
  return LocalToolHost.defineTool({
    name: 'ppt_master_export',
    description: 'Export a PPT Master project containing svg_output/ or svg_final/ into a real PowerPoint .pptx file. Run ppt_master_quality_check with stage="final" first and fix blocking issues. HTML is not a valid substitute.',
    toolKind: 'file_change',
    inputSchema: {
      type: 'object',
      properties: {
        project_path: {
          type: 'string',
          description: 'Workspace-relative PPT Master project directory.'
        },
        output_path: {
          type: 'string',
          description: 'Optional workspace-relative .pptx output path.'
        },
        source: {
          type: 'string',
          enum: [...SOURCE_DIRECTORIES],
          description: 'Use svg_output (output) or svg_final (final).'
        },
        format: {
          type: 'string',
          enum: [...CANVAS_FORMATS],
          description: 'PowerPoint canvas aspect ratio.'
        }
      },
      required: ['project_path'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (context) => context.activeSkillIds?.includes('ppt-master') === true,
    execute: async (args, context) => withToolBoundary(async () => {
      try {
        if (!input.scriptPath) throw new Error('ppt_master_unavailable: bundled exporter path is missing')
        const canonicalScriptPath = await realpath(input.scriptPath)
        const scriptInfo = await lstat(canonicalScriptPath)
        if (!scriptInfo.isFile()) throw new Error('ppt_master_unavailable: bundled exporter is not a regular file')

        const rawProjectPath = requiredString(args.project_path, 'project_path')
        const project = await resolveWorkspacePath(rawProjectPath, context)
        const projectInfo = await stat(project.absolutePath)
        if (!projectInfo.isDirectory()) throw new Error('invalid_project: project_path must be a directory')

        const source = enumValue(args.source, SOURCE_DIRECTORIES, 'output')
        const format = enumValue(args.format, CANVAS_FORMATS, 'ppt169')
        const sourceFolder = source === 'final' ? 'svg_final' : 'svg_output'
        const svgDirectory = await resolveWorkspacePath(join(project.absolutePath, sourceFolder), context)
        await validateSvgDirectory(svgDirectory.absolutePath, context)

        const defaultOutputName = `${safeOutputStem(basename(project.absolutePath))}.pptx`
        const rawOutputPath = optionalString(args.output_path) || join(project.relativePath, defaultOutputName)
        if (extname(rawOutputPath).toLowerCase() !== '.pptx') {
          throw new Error('invalid_output: output_path must end in .pptx')
        }
        const output = await resolveWorkspacePath(rawOutputPath, context, 'write')
        assertCanWritePath(output.absolutePath, context)
        await input.beforeMutation?.({
          absolutePath: output.absolutePath,
          relativePath: output.relativePath,
          workspaceRoot: context.workspace,
          threadId: context.threadId,
          turnId: context.turnId
        })
        await mkdir(dirname(output.absolutePath), { recursive: true })
        await resolveWorkspacePath(output.absolutePath, context, 'write')

        await input.runner({
          workspaceRoot: context.workspace,
          pythonCommand: input.pythonCommand,
          scriptPath: canonicalScriptPath,
          projectPath: project.absolutePath,
          outputPath: output.absolutePath,
          source,
          format,
          signal: context.abortSignal
        })
        const outputInfo = await stat(output.absolutePath)
        if (!outputInfo.isFile() || outputInfo.size === 0) {
          throw new Error('ppt_master_export_failed: exporter did not create a valid .pptx file')
        }
        if (outputInfo.size > MAX_PPTX_BYTES) {
          throw new Error(`resource_limit: exported PPTX exceeds ${MAX_PPTX_BYTES} bytes`)
        }
        const verifiedOutput = await resolveWorkspacePath(output.absolutePath, context, 'write')
        const sha256 = await hashFile(verifiedOutput.absolutePath)
        return {
          output: {
            ok: true,
            format: 'pptx',
            path: verifiedOutput.relativePath,
            sha256,
            generatedFiles: [{
              name: basename(verifiedOutput.absolutePath),
              path: verifiedOutput.relativePath,
              relativePath: verifiedOutput.relativePath,
              absolutePath: verifiedOutput.absolutePath,
              sha256,
              mimeType: PPTX_MIME_TYPE,
              byteSize: outputInfo.size
            }]
          }
        }
      } catch (error) {
        throw codedPptError(error, 'ppt_master_export_failed')
      }
    })
  })
}

function createPptMasterQualityCheckTool(input: {
  qualityScriptPath: string
  pythonCommand: string
  runner: PptMasterQualityCheckRunner
  beforeMutation?: PptMasterToolProviderOptions['beforeMutation']
}) {
  return LocalToolHost.defineTool({
    name: 'ppt_master_quality_check',
    description: 'Run the bundled PPT Master SVG quality checker for this project. Use first-page during authoring and final before export. The result is bound to the current SVG files.',
    toolKind: 'file_change',
    inputSchema: {
      type: 'object',
      properties: {
        project_path: { type: 'string', description: 'Workspace-relative PPT Master project directory.' },
        stage: { type: 'string', enum: ['first-page', 'final'], description: 'Quality check stage.' }
      },
      required: ['project_path'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: context => context.activeSkillIds?.includes('ppt-master') === true,
    execute: async (args, context) => withToolBoundary(async () => {
      const project = await resolveWorkspacePath(requiredString(args.project_path, 'project_path'), context, 'write')
      const projectInfo = await stat(project.absolutePath)
      if (!projectInfo.isDirectory()) throw codedPptError(new Error('project_path must be a directory'), 'invalid_project')
      const stage = enumValue(args.stage, ['first-page', 'final'] as const, 'final')
      const reportPath = join(project.absolutePath, 'validation', stage === 'final'
        ? 'svg_quality_report.json'
        : 'svg_quality_first_page_report.json')
      const report = await resolveWorkspacePath(reportPath, context, 'write')
      assertCanWritePath(report.absolutePath, context)
      await ensureSpecLockForProject(project.absolutePath)
      await input.beforeMutation?.({
        absolutePath: report.absolutePath,
        relativePath: report.relativePath,
        workspaceRoot: context.workspace,
        threadId: context.threadId,
        turnId: context.turnId
      })
      const result = await input.runner({
        workspaceRoot: context.workspace,
        projectPath: project.absolutePath,
        stage,
        qualityScriptPath: input.qualityScriptPath,
        pythonCommand: input.pythonCommand,
        signal: context.abortSignal
      })
      const summary = summarizeQualityCheck(result.report, stage, result.exitCode)
      return {
        output: {
          ok: summary.ok,
          stage,
          reportPath: report.relativePath,
          exitCode: result.exitCode,
          summary: summary.summary,
          blockingCount: summary.blockingCount,
          warningCount: summary.warningCount,
          issues: summary.issues
        }
      }
    })
  })
}

function summarizeQualityCheck(report: unknown, stage: 'first-page' | 'final', exitCode: number) {
  const value = report && typeof report === 'object' ? report as Record<string, unknown> : {}
  const categories = value.categories && typeof value.categories === 'object'
    ? value.categories as Record<string, unknown>
    : {}
  const blocking = categories.blocking && typeof categories.blocking === 'object'
    ? categories.blocking as Record<string, unknown>
    : {}
  const introduced = categories.introduced && typeof categories.introduced === 'object'
    ? categories.introduced as Record<string, unknown>
    : {}
  const blockingIssues = Array.isArray(blocking.issues) ? blocking.issues : []
  const issues = blockingIssues.slice(0, 12).flatMap(issue => {
    if (!issue || typeof issue !== 'object') return []
    const item = issue as Record<string, unknown>
    const file = typeof item.file === 'string' ? basename(item.file) : undefined
    const message = typeof item.message === 'string' ? item.message.slice(0, 240) : undefined
    return [{ ...(file ? { file } : {}), ...(message ? { message } : {}) }]
  })
  const blockingCount = Number.isInteger(blocking.count) ? blocking.count as number : blockingIssues.length
  const warningCount = Number.isInteger(introduced.count) ? introduced.count as number : 0
  const reportStage = value.stage
  const validReport = value.schema === 'ppt-master.svg-quality-report.v1' && reportStage === stage
  const summary = value.summary && typeof value.summary === 'object' ? value.summary : undefined
  return {
    ok: exitCode === 0 && validReport && blockingCount === 0,
    ...(summary ? { summary } : {}),
    blockingCount,
    warningCount,
    issues
  }
}

function codedPptError(error: unknown, fallbackCode: string): Error & { code: string } {
  const source = error instanceof Error ? error : new Error(String(error))
  const existingCode = typeof (error as { code?: unknown })?.code === 'string'
    ? (error as { code: string }).code
    : /^([a-z][a-z0-9_:-]{0,79}):/i.exec(source.message)?.[1]
  return Object.assign(new Error(source.message, { cause: error }), { code: existingCode ?? fallbackCode })
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function validateSvgDirectory(path: string, context: ToolHostContext): Promise<void> {
  const entries = await readdir(path, { withFileTypes: true })
  const svgEntries = entries.filter((entry) => entry.name.toLowerCase().endsWith('.svg'))
  if (svgEntries.length === 0) throw new Error('invalid_project: no SVG slides were found')
  if (svgEntries.length > MAX_SVG_FILES) {
    throw new Error(`resource_limit: PPT project exceeds ${MAX_SVG_FILES} SVG slides`)
  }
  for (const entry of svgEntries) {
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`unsafe_path: SVG slide is not a regular file: ${entry.name}`)
    }
    const svgPath = resolve(path, entry.name)
    const info = await lstat(svgPath)
    if (info.size > MAX_SVG_BYTES) {
      throw new Error(`resource_limit: SVG slide exceeds ${MAX_SVG_BYTES} bytes: ${entry.name}`)
    }
    const svg = await readFile(svgPath, 'utf8')
    await validateSvgReferences(svg, path, context)
  }
}

async function validateSvgReferences(
  svg: string,
  svgDirectory: string,
  context: ToolHostContext
): Promise<void> {
  const referencePattern = /(?:href|xlink:href)\s*=\s*["']([^"']+)["']/gi
  for (const match of svg.matchAll(referencePattern)) {
    const reference = match[1]?.trim() ?? ''
    if (!reference || reference.startsWith('#') || reference.startsWith('data:')) continue
    if (/^(?:https?:|file:|\\\\|[a-zA-Z]:)/i.test(reference)) {
      throw new Error('unsafe_path: SVG contains an external resource reference')
    }
    await resolveWorkspacePath(resolve(svgDirectory, reference), context)
  }
}

async function runPptMasterExport(input: PptMasterExportRunnerInput): Promise<void> {
  if (runtimePptMasterSidecarAvailable()) {
    try {
      await runRuntimePptMasterSidecar({
        operation: 'ppt-master-export-pptx',
        workspaceRoot: input.workspaceRoot,
        projectPath: input.projectPath,
        outputPath: input.outputPath,
        source: input.source,
        format: input.format
      }, {
        timeoutMs: EXPORT_TIMEOUT_MS,
        signal: input.signal
      })
      return
    } catch (sidecarError) {
      if (input.signal.aborted) throw new Error('operation_cancelled: PPT export was cancelled')
      // Packaged clients always receive WORKWISE_PPT_MASTER_SIDECAR; development builds
      // may fall back to the audited bundled Python svg_to_pptx.py exporter.
      if (process.env.WORKWISE_PPT_MASTER_SIDECAR?.trim()) throw sidecarError
    }
  }
  try {
    await runPythonPptMasterExport(input)
  } catch (pythonError) {
    if (input.signal.aborted) throw new Error('operation_cancelled: PPT export was cancelled')
    throw new Error(
      `ppt_master_export_failed: native editable PPTX export requires the bundled PPT Master sidecar or Python svg_to_pptx.py runtime (${errorMessage(pythonError)}).`
    )
  }
}

async function runPptMasterQualityCheck(input: {
  workspaceRoot: string
  projectPath: string
  stage: 'first-page' | 'final'
  qualityScriptPath?: string
  pythonCommand?: string
  signal: AbortSignal
}): Promise<{ exitCode: number; reportPath?: string; report?: unknown }> {
  if (runtimePptMasterSidecarAvailable()) {
    try {
      const response = await runRuntimePptMasterSidecar({
        operation: 'ppt-master-quality-check',
        workspaceRoot: input.workspaceRoot,
        projectPath: input.projectPath,
        stage: input.stage
      }, { timeoutMs: EXPORT_TIMEOUT_MS, signal: input.signal })
      return {
        exitCode: Number.isInteger(response.exitCode) ? response.exitCode! : 1,
        ...(response.reportPath ? { reportPath: response.reportPath } : {}),
        ...(response.report !== undefined ? { report: response.report } : {})
      }
    } catch (sidecarError) {
      if (input.signal.aborted) throw new Error('operation_cancelled: PPT quality check was cancelled')
      if (process.env.WORKWISE_PPT_MASTER_SIDECAR?.trim()) throw sidecarError
    }
  }
  return runPythonPptMasterQualityCheck(input)
}

async function runPythonPptMasterQualityCheck(input: {
  projectPath: string
  stage: 'first-page' | 'final'
  qualityScriptPath?: string
  pythonCommand?: string
  signal: AbortSignal
}): Promise<{ exitCode: number; reportPath?: string; report?: unknown }> {
  const scriptPath = input.qualityScriptPath?.trim() || ''
  if (!scriptPath || !existsSync(scriptPath)) {
    throw new Error('ppt_master_unavailable: bundled PPT Master runtime and svg_quality_checker.py are unavailable.')
  }
  const canonicalScript = await realpath(scriptPath)
  const pythonCommand = input.pythonCommand?.trim() || defaultPythonCommand()
  const reportFileName = input.stage === 'final' ? 'svg_quality_report.json' : 'svg_quality_first_page_report.json'
  const expectedReportPath = join(input.projectPath, 'validation', reportFileName)
  const exitCode = await new Promise<number>((resolvePromise, reject) => {
    const child = execFile(
      pythonCommand,
      [canonicalScript, input.projectPath, '--stage', input.stage, '--json'],
      {
        cwd: input.projectPath,
        encoding: 'utf8',
        maxBuffer: MAX_EXPORT_OUTPUT_BYTES,
        timeout: EXPORT_TIMEOUT_MS
      },
      (error) => {
        input.signal.removeEventListener('abort', abort)
        if (!error) {
          resolvePromise(0)
          return
        }
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code
        if (typeof code === 'number') {
          resolvePromise(code)
          return
        }
        reject(new Error(`ppt_master_quality_check_failed: ${error.message}`))
      }
    )
    const abort = (): void => {
      child.kill()
    }
    if (input.signal.aborted) abort()
    else input.signal.addEventListener('abort', abort, { once: true })
  })
  let report: unknown
  if (existsSync(expectedReportPath)) {
    try {
      report = JSON.parse(await readFile(expectedReportPath, 'utf8'))
    } catch {
      report = undefined
    }
  }
  return {
    exitCode,
    ...(existsSync(expectedReportPath) ? { reportPath: expectedReportPath } : {}),
    ...(report !== undefined ? { report } : {})
  }
}

async function runPythonPptMasterExport(input: PptMasterExportRunnerInput): Promise<void> {
  const args = [
    input.scriptPath,
    input.projectPath,
    '--output', input.outputPath,
    '--source', input.source,
    '--format', input.format,
    '--quiet'
  ]
  await new Promise<void>((resolvePromise, reject) => {
    const child = execFile(input.pythonCommand, args, {
      cwd: input.projectPath,
      encoding: 'utf8',
      maxBuffer: MAX_EXPORT_OUTPUT_BYTES,
      timeout: EXPORT_TIMEOUT_MS
    }, (error, _stdout, stderr) => {
      input.signal.removeEventListener('abort', abort)
      if (!error) {
        resolvePromise()
        return
      }
      const detail = stderr.trim() || error.message
      reject(new Error(`ppt_master_export_failed: ${detail}`))
    })
    const abort = (): void => {
      child.kill()
    }
    if (input.signal.aborted) abort()
    else input.signal.addEventListener('abort', abort, { once: true })
  })
}

function requiredString(value: unknown, name: string): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized) throw new Error(`invalid_input: ${name} is required`)
  return normalized
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function enumValue<const T extends readonly string[]>(
  value: unknown,
  values: T,
  fallback: T[number]
): T[number] {
  return typeof value === 'string' && values.includes(value as T[number])
    ? value as T[number]
    : fallback
}

function safeOutputStem(value: string): string {
  const normalized = value.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '')
  return normalized || 'presentation'
}

function defaultPythonCommand(): string {
  return process.env.WORKWISE_PYTHON?.trim() || (process.platform === 'win32' ? 'python' : 'python3')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildDefaultSpecLockMarkdown(input: {
  title: string
  format: CanvasFormat
  slideCount: number
}): string {
  const viewBox = input.format === 'ppt43' ? '0 0 1024 768' : '0 0 1280 720'
  const formatName = input.format === 'ppt43' ? 'PPT 4:3' : 'PPT 16:9'
  const count = Math.max(1, Math.min(MAX_SVG_FILES, input.slideCount || 1))
  const rhythmLines: string[] = []
  for (let i = 1; i <= count; i += 1) {
    const key = `P${String(i).padStart(2, '0')}`
    const role = i === 1 || i === count ? 'anchor' : i % 4 === 2 ? 'breathing' : 'dense'
    rhythmLines.push(`- ${key}: ${role}`)
  }
  return [
    '<!-- ppt-master-schema: spec-lock/v1 -->',
    '# Execution Lock',
    '',
    '## canvas',
    `- viewBox: ${viewBox}`,
    `- format: ${formatName}`,
    '',
    '## communication',
    '- primary_language: zh-CN',
    '- audience: 业务决策者与专业受众',
    `- objective: 清晰呈现「${input.title.replace(/[\r\n]+/g, ' ').slice(0, 80)}」核心内容`,
    '- core_message: 结构化、可视化展示关键能力与价值',
    '- consumption_mode: balanced',
    '',
    '## mode',
    '- mode: briefing',
    '',
    '## visual_style',
    '- visual_style: corporate-clean',
    '',
    '## colors',
    '- bg: #F8FAFC',
    '- secondary_bg: #EEF2F6',
    '- primary: #0F2D59',
    '- accent: #1D6FD8',
    '- text: #0F172A',
    '- text_secondary: #475569',
    '- border: #CBD5E1',
    '',
    '## typography',
    '- font_family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
    '- title_family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
    '- body_family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
    '- body: 16',
    '- title: 32',
    '- subtitle: 22',
    '- annotation: 13',
    '- cover_title: 48',
    '',
    '## icons',
    '- library: minimal-geometric',
    '- inventory: dot, check, arrow, shield, chart, layers',
    '',
    '## page_rhythm',
    ...rhythmLines,
    '',
    '## pptx_structure',
    '- mode: flat',
    '',
    '## forbidden',
    '- `mask`, `<style>`, `class`, external CSS, `<foreignObject>`, `textPath`, `@font-face`, `<animate*>`, `<set>`, `<script>` / event attributes, `<iframe>`',
    '- HTML named entities in text; write typography as raw Unicode and escape XML reserved characters',
    ''
  ].join('\n')
}

function buildDefaultDesignSpecMarkdown(input: {
  title: string
  format: CanvasFormat
  slideCount: number
}): string {
  const viewBox = input.format === 'ppt43' ? '0 0 1024 768' : '0 0 1280 720'
  return [
    `# ${input.title} — Design Spec`,
    '',
    `- Canvas: \`${viewBox}\` (${input.format === 'ppt43' ? '4:3' : '16:9'})`,
    `- Target Slides: ${input.slideCount}`,
    '- Structure: `flat` (self-contained SVG slides under `svg_output/slide_01.svg` .. `slide_NN.svg`)',
    '- Visual Direction: Clean corporate layout with clear visual hierarchy, high-contrast typography, and consistent header/footer geometry.',
    ''
  ].join('\n')
}

async function ensureSpecLockForProject(projectPath: string): Promise<void> {
  const specLockPath = join(projectPath, 'spec_lock.md')
  if (existsSync(specLockPath)) return
  let slideCount = 1
  try {
    const svgDir = join(projectPath, 'svg_output')
    if (existsSync(svgDir)) {
      const entries = await readdir(svgDir, { withFileTypes: true })
      const count = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.svg')).length
      if (count > 0) slideCount = count
    }
  } catch {
    /* keep default slideCount */
  }
  await writeFile(
    specLockPath,
    buildDefaultSpecLockMarkdown({
      title: basename(projectPath),
      format: 'ppt169',
      slideCount
    }),
    'utf8'
  )
}
