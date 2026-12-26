import type { ApprovalPolicy, SandboxMode } from '../contracts/policy.js'
import type { ApprovalRequest } from '../domain/approval.js'
import type { TurnItem } from '../contracts/items.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { ExecutionGrant } from '../contracts/permissions.js'
import type { ToolEffectDefinition } from './tool-effect.js'
import type {
  UserInputRequest,
  UserInputResolution
} from './user-input-gate.js'

export type ToolProviderKind =
  | 'built-in'
  | 'mcp'
  | 'web'
  | 'skill'
  | 'memory'
  | 'attachment'
  | 'flow'
  | 'gui'
  | 'delegation'
  | 'image'

export type ToolProviderPolicy = {
  id: string
  kind: ToolProviderKind
  enabled: boolean
  available: boolean
  reason?: string
}

/**
 * Optional GUI plan context advertised by the renderer when starting
 * draft or refine plan turns. When present, Kun exposes the
 * `create_plan` tool to the model and gates the corresponding tool
 * adapter to this exact path/workspace. The struct is stable across
 * reconnects so replays reproduce the same gating.
 */
export type GuiPlanContext = {
  /** Operation that triggered the plan tool exposure. */
  operation: 'draft' | 'refine'
  /** Workspace root the plan must be written under. */
  workspaceRoot: string
  /** Reserved plan relative path the tool is allowed to write to. */
  relativePath: string
  /** Stable plan id; matches `GuiPlanArtifact.id` on the GUI side. */
  planId: string
  /** Original user request that originated the plan turn. */
  sourceRequest?: string
  /** Display title for the plan. */
  title?: string
  /** Optional turn id for debugging. */
  turnId?: string
}

export type GuiDesignContext = {
  workspaceRoot: string
  documentId: string
  pageId: string
  expectedRevision: number
  turnId?: string
}

export type GuiPptxContext = {
  workspaceRoot: string
  documentId: string
  slideId: string
  slideIndex: number
  revision: number
  turnId?: string
}

/** Minted from the current server-owned Host operation, never model arguments. */
export type CurrentToolOperation = {
  operationId: string
  idempotencyKey: string
  taskId: string
  turnId: string
  executionId: string
  callId: string
  toolName: string
  providerId?: string
  argumentsHash: string
  executionGrantFingerprint: string
}

/** Snapshot of an activated Skill's admitted directory, supplied by SkillRuntime. */
export type SkillResourceScope = Readonly<{
  skillId: string
  root: string
  canonicalRoot: string
  device: number
  inode: number
  birthtimeMs: number
}>

export type ToolHostContext = {
  threadId: string
  turnId: string
  workspace: string
  /**
   * Thread mode advertised by the GUI. Kun restricts plan tools
   * to `plan` threads plus `planDraft`/`planRefine` turn kinds. The
   * field is optional for backward compatibility with older call sites.
   */
  threadMode?: 'agent' | 'plan'
  /** Optional GUI plan context (see above). */
  guiPlan?: GuiPlanContext
  /** Exact active Design canvas that granted this turn canvas mutation access. */
  guiDesign?: GuiDesignContext
  /** Exact active native PPTX slide that granted this turn structured proposal tools. */
  guiPptx?: GuiPptxContext
  /** Active model capability metadata used by capability-aware providers. */
  model?: ModelCapabilityMetadata
  /** Runtime-owned stack for guarded Flow-to-Flow invocation. */
  flowInvocationStack?: string[]
  /** Skill ids activated for this turn, if the Skill runtime is enabled. */
  activeSkillIds?: readonly string[]
  /** Runtime-owned file scopes resolved with the same Skill instructions as this tool call. */
  activeSkillResources?: readonly SkillResourceScope[]
  /** Optional memory recall/mutation policy for this turn. */
  memoryPolicy?: {
    enabled: boolean
    scopes?: readonly string[]
  }
  /** Optional delegation policy for this turn. */
  delegationPolicy?: {
    enabled: boolean
    maxParallel?: number
    maxChildRuns?: number
    allowedModels?: readonly string[]
  }
  /** Optional provider allow-list. When set, other providers are not advertised or executed. */
  allowedProviderIds?: readonly string[]
  /** Optional MCP-only provider allow-list. Built-in providers remain governed by tool policy. */
  allowedMcpProviderIds?: readonly string[]
  /** Optional tool-name allow-list. When set, other tools are not advertised or executed. */
  allowedToolNames?: readonly string[]
  /** Optional tool-name deny-list. Tools listed here are neither advertised nor executable. */
  disallowedToolNames?: readonly string[]
  /** Enables engineering project conversation tools on unified-harness engineering threads. */
  engineeringConversationEnabled?: boolean
  /**
   * Controls whether engineering (`railwise`) tools are advertised in the model
   * tool catalog. When explicitly `false`, railwise tools are hidden from
   * catalog schemas to avoid token bloat on non-engineering turns while keeping
   * registered handlers executable if allowlisted.
   */
  engineeringToolsActive?: boolean
  /**
   * Indicates whether the current thread/turn has any attachments. When
   * explicitly `false`, attachment-retrieval tools are omitted from catalog
   * advertisement while remaining registered on the host.
   */
  hasAttachments?: boolean
  /**
   * Indicates whether the current turn is relevant to desktop GUI automation
   * (Computer Use). When explicitly `false`, `cua_*` tools (including
   * `cua_setup_status`) are omitted from catalog advertisement so unrelated
   * writing, coding, image-generation, or Q&A prompts never spontaneously
   * trigger desktop takeover or CUA banners.
   */
  cuaTurnActive?: boolean
  approvalPolicy: ApprovalPolicy
  /** Filesystem/command sandbox selected for this turn (includes workspaceTrust clamping). Defaults at execution time for old callers. */
  sandboxMode?: SandboxMode
  /**
   * User/thread + agent-trust sandbox mode prior to project-folder `workspaceTrust` clamping.
   * Non-filesystem OS capabilities (such as Computer Use) check this so they still honor
   * explicit read-only sessions and read-only agents without being falsely blocked by an
   * unregistered external project folder's default read-only filesystem trust.
   */
  threadSandboxMode?: SandboxMode
  /** Immutable effective workspace/agent grant for this execution attempt. */
  executionGrant?: ExecutionGrant
  /** Check whether this active task has a persisted read-only approval for an exact web origin. */
  isTaskWebReadOriginApproved?: (origin: string) => boolean | Promise<boolean>
  /** Server-reserved session identity for one explicitly authorized host command. */
  hostShellSessionId?: string
  /** Supplied by LocalToolHost only after this exact call received an allow decision. */
  explicitApproval?: { approvalId?: string; callId: string; toolName: string; requestHash: string }
  /** Claim an exact, durably approved operation that was proven undispatched before restart. */
  claimUndispatchedApproval?: (approval: ApprovalRequest) => boolean
  /** Persist proof of a real allow decision before dispatching the approved action. */
  recordExplicitApproval?: (approval: { toolName: string; requestHash: string }) => void
  /** Persist the dispatch boundary after approval and before invoking the tool. */
  recordToolDispatch?: () => void
  /** Reassert the original attempt and identify only this exact Host invocation. */
  currentToolOperation?: () => CurrentToolOperation
  abortSignal: AbortSignal
  /** Recheck the immutable task lease immediately before dispatch, after approvals. */
  assertExecution?: () => void
  /** Recheck the persisted, user-reviewed action scope for this exact task/attempt. */
  assertExternalTarget?: (provider: string, operation: string, target: string) => void
  /** Recheck persisted workspace trust/revocation immediately before dispatch, including after approval. */
  validateExecutionGrant?: () => Promise<void>
  /** Atomically reserve a one-operation permission after all approval checks. */
  claimTaskPermission?: () => Promise<void>
  /** Starts a fresh work segment; internal human waits finish it before a later restart. */
  beginExecutionWork?: () => (() => void) | undefined
  /** Resolves a pending approval with the user's decision. */
  awaitApproval: (approval: ApprovalRequest) => Promise<'allow' | 'deny'>
  /** Resolves structured GUI input requested by a tool call. */
  awaitUserInput?: (
    input: Omit<UserInputRequest, 'threadId' | 'turnId'>
  ) => Promise<UserInputResolution>
}

export type ToolCallLike = {
  callId: string
  toolName: string
  providerId?: string
  toolKind?: 'tool_call' | 'command_execution' | 'file_change'
  arguments: Record<string, unknown>
}

export type ToolExecutionUpdate = {
  output: unknown
  isError?: boolean
}

export type ToolHostResult = {
  item: TurnItem
  /** True if the call was decided by an approval. */
  approved: boolean
}

/**
 * Port for executing tool calls. The local tool host uses approval
 * boundaries and abort-signal cancellation; a remote host can fan out
 * to a sandboxed environment. The loop and tests only see the port.
 */
export interface ToolHost {
  readonly id: string
  describeEffect?(toolName: string): ToolEffectDefinition | undefined
  /**
   * List tools available for the current turn. Tool hosts MAY scope
   * the list by mode/GUI plan context (e.g. only expose `create_plan`
   * during plan turns) so the model is not tempted to call gated
   * tools in normal agent turns.
   */
  listTools(context?: ToolHostContext): Promise<{
    name: string
    description: string
    inputSchema: Record<string, unknown>
    toolKind?: 'tool_call' | 'command_execution' | 'file_change'
    providerId?: string
    providerKind?: ToolProviderKind
  }[]>
  execute(
    call: ToolCallLike,
    context: ToolHostContext,
    onUpdate?: (item: TurnItem) => Promise<void> | void
  ): Promise<ToolHostResult>
  /** Optional runtime hygiene hook used when compaction/discard invalidates read context. */
  clearReadTracker?(threadId?: string): void
}
