import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EngineeringPluginManifestV1,
  InstalledMonitorPackRecordV1,
  MANDATORY_PLUGIN_AI_DISCLAIMER_ZH,
  MonitorPackManifestV1,
  PLUGIN_PROTOCOL_VERSION,
  PluginEd25519SignatureEnvelopeV1,
  PluginInvokeRequestV1,
  PluginInvokeResponseV1,
  PluginSignatureVerificationResultV1,
  PluginUiEventV1,
  type MonitorPackDomainV1,
  type MonitorPackThresholdRuleV1,
  type PluginHealthResponseV1,
  type PluginUiEventKindV1
} from '../contracts/engineering-plugin-protocol.js'

export interface TrustedPluginEd25519Key {
  keyId: string
  publicKeyPem: string | Buffer
  signer?: string
}

export interface InProcessPluginHandler {
  manifest: EngineeringPluginManifestV1
  onHealth?: () => Promise<Partial<PluginHealthResponseV1>> | Partial<PluginHealthResponseV1>
  onInvoke: (request: PluginInvokeRequestV1) => Promise<{
    output: Record<string, unknown>
    groundedFields?: PluginInvokeResponseV1['groundedFields']
    uiEvents?: Array<{ kind: PluginUiEventKindV1; payload?: Record<string, unknown> }>
    disclaimer?: string
  }>
  onUiEvent?: (event: PluginUiEventV1) => Promise<void> | void
}

export interface RegisteredPluginSummary {
  manifest: EngineeringPluginManifestV1
  signature: PluginSignatureVerificationResultV1
  registeredAt: string
  enabled: boolean
}

export class EngineeringPluginHostError extends Error {
  constructor(
    public readonly code:
      | 'not_found'
      | 'invalid_manifest'
      | 'unsafe_endpoint'
      | 'signature_invalid'
      | 'permission_denied'
      | 'invoke_failed',
    message: string
  ) {
    super(message)
    this.name = 'EngineeringPluginHostError'
  }
}

export function canonicalizePluginJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalizePluginJson).join(',') + ']'
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const record = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalizePluginJson(record[k]))
      .join(',') +
    '}'
  )
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export function signPluginFilesEd25519(
  filesContent: Record<string, string | Buffer>,
  privateKeyPem: string | Buffer,
  meta: { keyId: string; signer?: string }
): PluginEd25519SignatureEnvelopeV1 {
  const files: Record<string, string> = {}
  for (const relPath of Object.keys(filesContent).sort()) {
    files[relPath] = sha256Hex(filesContent[relPath]!)
  }
  const unsigned = {
    schemaVersion: 1 as const,
    algorithm: 'ed25519' as const,
    keyId: meta.keyId,
    ...(meta.signer ? { signer: meta.signer } : {}),
    files
  }
  const payload = Buffer.from(canonicalizePluginJson(unsigned), 'utf8')
  const signature = sign(null, payload, createPrivateKey(privateKeyPem)).toString('base64')
  return PluginEd25519SignatureEnvelopeV1.parse({ ...unsigned, signature })
}

export function verifyPluginFilesEd25519(
  envelopeInput: unknown,
  filesContent: Record<string, string | Buffer>,
  trustedKeys: readonly TrustedPluginEd25519Key[]
): PluginSignatureVerificationResultV1 {
  if (envelopeInput === undefined || envelopeInput === null) {
    return { status: 'unsigned' }
  }
  const parsed = PluginEd25519SignatureEnvelopeV1.safeParse(envelopeInput)
  if (!parsed.success) {
    return {
      status: 'invalid',
      algorithm: 'ed25519',
      reason: parsed.error.issues[0]?.message ?? 'Invalid Ed25519 signature envelope'
    }
  }
  const env = parsed.data
  const actualPaths = Object.keys(filesContent).sort()
  const declaredPaths = Object.keys(env.files).sort()
  if (canonicalizePluginJson(actualPaths) !== canonicalizePluginJson(declaredPaths)) {
    return {
      status: 'invalid',
      algorithm: 'ed25519',
      keyId: env.keyId,
      reason: 'Signed file list does not match actual bundle contents'
    }
  }
  const normalizedFiles: Record<string, string> = {}
  for (const relPath of actualPaths) {
    const expected = env.files[relPath]!.toLowerCase()
    const actual = sha256Hex(filesContent[relPath]!).toLowerCase()
    if (actual !== expected) {
      return {
        status: 'invalid',
        algorithm: 'ed25519',
        keyId: env.keyId,
        reason: `File SHA-256 mismatch for ${relPath}`
      }
    }
    normalizedFiles[relPath] = expected
  }
  const sigBytes = Buffer.from(env.signature, 'base64')
  if (sigBytes.byteLength !== 64) {
    return {
      status: 'invalid',
      algorithm: 'ed25519',
      keyId: env.keyId,
      reason: 'Ed25519 signature must decode to 64 bytes'
    }
  }
  const trusted = trustedKeys.find((k) => k.keyId === env.keyId)
  if (!trusted) {
    return {
      status: 'untrusted',
      algorithm: 'ed25519',
      keyId: env.keyId,
      ...(env.signer ? { signer: env.signer } : {}),
      reason: 'Signing key is not in trusted keyring'
    }
  }
  const payload = Buffer.from(
    canonicalizePluginJson({
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId: env.keyId,
      ...(env.signer ? { signer: env.signer } : {}),
      files: normalizedFiles
    }),
    'utf8'
  )
  let ok = false
  try {
    ok = verify(null, payload, createPublicKey(trusted.publicKeyPem), sigBytes)
  } catch {
    return {
      status: 'invalid',
      algorithm: 'ed25519',
      keyId: env.keyId,
      reason: 'Trusted Ed25519 public key could not be parsed'
    }
  }
  if (!ok) {
    return {
      status: 'invalid',
      algorithm: 'ed25519',
      keyId: env.keyId,
      reason: 'Ed25519 cryptographic verification failed'
    }
  }
  return {
    status: 'verified',
    algorithm: 'ed25519',
    keyId: env.keyId,
    ...(trusted.signer ?? env.signer ? { signer: trusted.signer ?? env.signer } : {})
  }
}

function assertLoopbackBaseUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new EngineeringPluginHostError('unsafe_endpoint', `Invalid plugin baseUrl: ${rawUrl}`)
  }
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new EngineeringPluginHostError(
      'unsafe_endpoint',
      `Local 4-endpoint plugins must bind exclusively to loopback (127.0.0.1 / localhost / ::1); got ${parsed.hostname}`
    )
  }
  if (parsed.username || parsed.password) {
    throw new EngineeringPluginHostError('unsafe_endpoint', 'Plugin baseUrl must not embed credentials')
  }
  return parsed.toString().replace(/\/+$/, '')
}

interface InternalPluginEntry {
  manifest: EngineeringPluginManifestV1
  signature: PluginSignatureVerificationResultV1
  registeredAt: string
  startedAtMs: number
  enabled: boolean
  handler?: InProcessPluginHandler
}

interface PersistedState {
  schemaVersion: 1
  monitorPacks: InstalledMonitorPackRecordV1[]
}

export interface EngineeringPluginHostOptions {
  dataDir?: string
  inMemory?: boolean
  trustedKeys?: TrustedPluginEd25519Key[]
  fetchFn?: typeof fetch
  nowIso?: () => string
}

export class EngineeringPluginHost {
  private readonly plugins = new Map<string, InternalPluginEntry>()
  private readonly monitorPacks = new Map<string, InstalledMonitorPackRecordV1>()
  private readonly uiEvents: PluginUiEventV1[] = []
  private readonly trustedKeys: TrustedPluginEd25519Key[]
  private readonly fetchFn: typeof fetch
  private readonly nowIso: () => string
  private readonly persistPath: string | null

  constructor(options: EngineeringPluginHostOptions = {}) {
    this.trustedKeys = [...(options.trustedKeys ?? [])]
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    if (!options.inMemory && options.dataDir) {
      const dir = join(options.dataDir, 'engineering-plugins')
      mkdirSync(dir, { recursive: true })
      this.persistPath = join(dir, 'registry-v1.json')
      this.loadPersisted()
    } else {
      this.persistPath = null
    }
  }

  private loadPersisted(): void {
    if (!this.persistPath || !existsSync(this.persistPath)) return
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, 'utf8')) as Partial<PersistedState>
      if (raw?.schemaVersion === 1 && Array.isArray(raw.monitorPacks)) {
        for (const item of raw.monitorPacks) {
          const parsed = InstalledMonitorPackRecordV1.safeParse(item)
          if (parsed.success) {
            this.monitorPacks.set(parsed.data.manifest.packId, parsed.data)
          }
        }
      }
    } catch {
      // Preserve existing file on read parse error; never delete user files silently.
    }
  }

  private savePersisted(): void {
    if (!this.persistPath) return
    const snapshot: PersistedState = {
      schemaVersion: 1,
      monitorPacks: [...this.monitorPacks.values()]
    }
    writeFileSync(this.persistPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  }

  addTrustedKey(key: TrustedPluginEd25519Key): void {
    const idx = this.trustedKeys.findIndex((k) => k.keyId === key.keyId)
    if (idx >= 0) this.trustedKeys[idx] = key
    else this.trustedKeys.push(key)
  }

  registerInProcessPlugin(
    handler: InProcessPluginHandler,
    options?: {
      signatureEnvelope?: PluginEd25519SignatureEnvelopeV1
      signedFiles?: Record<string, string | Buffer>
      requireVerifiedSignature?: boolean
    }
  ): RegisteredPluginSummary {
    const manifest = EngineeringPluginManifestV1.parse({ ...handler.manifest, transport: 'in-process' })
    const signature = options?.signatureEnvelope
      ? verifyPluginFilesEd25519(
          options.signatureEnvelope,
          options.signedFiles ?? { 'railwise.plugin.json': canonicalizePluginJson(manifest) },
          this.trustedKeys
        )
      : ({ status: 'unsigned' } as const)

    if (signature.status === 'invalid') {
      throw new EngineeringPluginHostError('signature_invalid', signature.reason ?? 'Plugin Ed25519 signature invalid')
    }
    if (options?.requireVerifiedSignature && signature.status !== 'verified') {
      throw new EngineeringPluginHostError(
        'signature_invalid',
        `Plugin "${manifest.pluginId}" requires a verified Ed25519 signature (got ${signature.status})`
      )
    }

    const entry: InternalPluginEntry = {
      manifest,
      signature,
      registeredAt: this.nowIso(),
      startedAtMs: Date.now(),
      enabled: true,
      handler: { ...handler, manifest }
    }
    this.plugins.set(manifest.pluginId, entry)
    return {
      manifest: entry.manifest,
      signature: entry.signature,
      registeredAt: entry.registeredAt,
      enabled: entry.enabled
    }
  }

  registerLocalHttpPlugin(
    manifestInput: unknown,
    options?: {
      signatureEnvelope?: PluginEd25519SignatureEnvelopeV1
      signedFiles?: Record<string, string | Buffer>
      requireVerifiedSignature?: boolean
    }
  ): RegisteredPluginSummary {
    const parsed = EngineeringPluginManifestV1.safeParse(manifestInput)
    if (!parsed.success) {
      throw new EngineeringPluginHostError(
        'invalid_manifest',
        parsed.error.issues[0]?.message ?? 'Invalid engineering plugin manifest'
      )
    }
    if (parsed.data.transport !== 'http-local' || !parsed.data.baseUrl) {
      throw new EngineeringPluginHostError('invalid_manifest', 'http-local plugins require a loopback baseUrl')
    }
    const safeBaseUrl = assertLoopbackBaseUrl(parsed.data.baseUrl)
    const manifest: EngineeringPluginManifestV1 = { ...parsed.data, baseUrl: safeBaseUrl }
    const signature = options?.signatureEnvelope
      ? verifyPluginFilesEd25519(
          options.signatureEnvelope,
          options.signedFiles ?? { 'railwise.plugin.json': canonicalizePluginJson(manifest) },
          this.trustedKeys
        )
      : ({ status: 'unsigned' } as const)

    if (signature.status === 'invalid') {
      throw new EngineeringPluginHostError('signature_invalid', signature.reason ?? 'Plugin Ed25519 signature invalid')
    }
    if (options?.requireVerifiedSignature && signature.status !== 'verified') {
      throw new EngineeringPluginHostError(
        'signature_invalid',
        `Plugin "${manifest.pluginId}" requires a verified Ed25519 signature (got ${signature.status})`
      )
    }

    const entry: InternalPluginEntry = {
      manifest,
      signature,
      registeredAt: this.nowIso(),
      startedAtMs: Date.now(),
      enabled: true
    }
    this.plugins.set(manifest.pluginId, entry)
    return {
      manifest: entry.manifest,
      signature: entry.signature,
      registeredAt: entry.registeredAt,
      enabled: entry.enabled
    }
  }

  listPlugins(): RegisteredPluginSummary[] {
    return [...this.plugins.values()].map((e) => ({
      manifest: e.manifest,
      signature: e.signature,
      registeredAt: e.registeredAt,
      enabled: e.enabled
    }))
  }

  // Endpoint 1: GET /health
  async checkHealth(pluginId: string): Promise<PluginHealthResponseV1> {
    const entry = this.plugins.get(pluginId)
    if (!entry) throw new EngineeringPluginHostError('not_found', `Plugin not found: ${pluginId}`)

    if (entry.manifest.transport === 'http-local' && entry.manifest.baseUrl) {
      try {
        const res = await this.fetchFn(`${entry.manifest.baseUrl}/health`, { method: 'GET' })
        if (!res.ok) {
          return {
            status: 'unavailable',
            protocolVersion: PLUGIN_PROTOCOL_VERSION,
            pluginId: entry.manifest.pluginId,
            version: entry.manifest.version,
            uptimeMs: Math.max(0, Date.now() - entry.startedAtMs),
            checkedAt: this.nowIso(),
            detail: `HTTP ${res.status}`
          }
        }
        const json = (await res.json()) as Partial<PluginHealthResponseV1>
        return {
          status: json.status ?? 'healthy',
          protocolVersion: PLUGIN_PROTOCOL_VERSION,
          pluginId: entry.manifest.pluginId,
          version: json.version ?? entry.manifest.version,
          uptimeMs: typeof json.uptimeMs === 'number' ? json.uptimeMs : Math.max(0, Date.now() - entry.startedAtMs),
          checkedAt: this.nowIso(),
          ...(json.detail ? { detail: json.detail } : {})
        }
      } catch (error) {
        return {
          status: 'unavailable',
          protocolVersion: PLUGIN_PROTOCOL_VERSION,
          pluginId: entry.manifest.pluginId,
          version: entry.manifest.version,
          uptimeMs: Math.max(0, Date.now() - entry.startedAtMs),
          checkedAt: this.nowIso(),
          detail: error instanceof Error ? error.message : String(error)
        }
      }
    }

    const custom = (await entry.handler?.onHealth?.()) ?? {}
    return {
      status: custom.status ?? (entry.enabled ? 'healthy' : 'unavailable'),
      protocolVersion: PLUGIN_PROTOCOL_VERSION,
      pluginId: entry.manifest.pluginId,
      version: entry.manifest.version,
      uptimeMs: Math.max(0, Date.now() - entry.startedAtMs),
      checkedAt: this.nowIso(),
      ...(custom.detail ? { detail: custom.detail } : {})
    }
  }

  // Endpoint 2: GET /manifest
  async getManifest(pluginId: string): Promise<EngineeringPluginManifestV1> {
    const entry = this.plugins.get(pluginId)
    if (!entry) throw new EngineeringPluginHostError('not_found', `Plugin not found: ${pluginId}`)
    if (entry.manifest.transport === 'http-local' && entry.manifest.baseUrl) {
      try {
        const res = await this.fetchFn(`${entry.manifest.baseUrl}/manifest`, { method: 'GET' })
        if (res.ok) {
          const remote = EngineeringPluginManifestV1.safeParse(await res.json())
          if (remote.success && remote.data.pluginId === entry.manifest.pluginId) {
            return { ...remote.data, transport: 'http-local', baseUrl: entry.manifest.baseUrl }
          }
        }
      } catch {
        // Fallback to verified registered manifest when local bridge is asleep
      }
    }
    return entry.manifest
  }

  // Endpoint 3: POST /invoke
  async invoke(pluginId: string, requestInput: unknown): Promise<PluginInvokeResponseV1> {
    const entry = this.plugins.get(pluginId)
    if (!entry) throw new EngineeringPluginHostError('not_found', `Plugin not found: ${pluginId}`)
    if (!entry.enabled) {
      throw new EngineeringPluginHostError('permission_denied', `Plugin "${pluginId}" is currently disabled`)
    }
    const req = PluginInvokeRequestV1.parse(requestInput)
    const invocationId = req.invocationId ?? `inv_${randomUUID()}`
    const actionSpec = entry.manifest.actions.find((a) => a.actionId === req.action)
    if (!actionSpec) {
      throw new EngineeringPluginHostError('invalid_manifest', `Unknown action "${req.action}" on plugin "${pluginId}"`)
    }
    const startMs = Date.now()

    if (entry.manifest.transport === 'http-local' && entry.manifest.baseUrl) {
      try {
        const res = await this.fetchFn(`${entry.manifest.baseUrl}/invoke`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...req, invocationId })
        })
        const json = (await res.json()) as Record<string, unknown>
        const disclaimer = entry.manifest.aiDisclaimerRequired
          ? (typeof json.disclaimer === 'string' && json.disclaimer.trim() ? json.disclaimer : MANDATORY_PLUGIN_AI_DISCLAIMER_ZH)
          : undefined
        return PluginInvokeResponseV1.parse({
          ok: res.ok && json.ok !== false,
          invocationId,
          pluginId,
          action: req.action,
          output: (json.output && typeof json.output === 'object' ? json.output : {}) as Record<string, unknown>,
          ...(Array.isArray(json.groundedFields) ? { groundedFields: json.groundedFields } : {}),
          ...(disclaimer ? { disclaimer } : {}),
          durationMs: Math.max(0, Date.now() - startMs),
          ...(typeof json.error === 'string' ? { error: json.error } : {})
        })
      } catch (error) {
        return {
          ok: false,
          invocationId,
          pluginId,
          action: req.action,
          output: {},
          durationMs: Math.max(0, Date.now() - startMs),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }

    if (!entry.handler) {
      throw new EngineeringPluginHostError('invoke_failed', `Plugin "${pluginId}" has no in-process handler`)
    }
    try {
      const result = await entry.handler.onInvoke({ ...req, invocationId })
      const emittedEvents: PluginUiEventV1[] = (result.uiEvents ?? []).map((ev) => {
        const full: PluginUiEventV1 = {
          eventId: `evt_${randomUUID()}`,
          pluginId,
          direction: 'plugin_to_host',
          kind: ev.kind,
          payload: ev.payload ?? {},
          timestamp: this.nowIso()
        }
        this.recordUiEvent(full)
        return full
      })
      const disclaimer = entry.manifest.aiDisclaimerRequired
        ? (result.disclaimer?.trim() || MANDATORY_PLUGIN_AI_DISCLAIMER_ZH)
        : result.disclaimer
      return PluginInvokeResponseV1.parse({
        ok: true,
        invocationId,
        pluginId,
        action: req.action,
        output: result.output,
        ...(result.groundedFields ? { groundedFields: result.groundedFields } : {}),
        ...(emittedEvents.length > 0 ? { uiEvents: emittedEvents } : {}),
        ...(disclaimer ? { disclaimer } : {}),
        durationMs: Math.max(0, Date.now() - startMs)
      })
    } catch (error) {
      return {
        ok: false,
        invocationId,
        pluginId,
        action: req.action,
        output: {},
        durationMs: Math.max(0, Date.now() - startMs),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  // Endpoint 4: POST /ui-events (bidirectional host <-> plugin event channel)
  async dispatchUiEvent(
    pluginId: string,
    input: { direction: 'host_to_plugin' | 'plugin_to_host'; kind: PluginUiEventKindV1; payload?: Record<string, unknown> }
  ): Promise<PluginUiEventV1> {
    const entry = this.plugins.get(pluginId)
    if (!entry) throw new EngineeringPluginHostError('not_found', `Plugin not found: ${pluginId}`)
    const event = PluginUiEventV1.parse({
      eventId: `evt_${randomUUID()}`,
      pluginId,
      direction: input.direction,
      kind: input.kind,
      payload: input.payload ?? {},
      timestamp: this.nowIso()
    })
    this.recordUiEvent(event)

    if (input.direction === 'host_to_plugin') {
      if (entry.manifest.transport === 'http-local' && entry.manifest.baseUrl) {
        await this.fetchFn(`${entry.manifest.baseUrl}/ui-events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event)
        }).catch(() => undefined)
      } else {
        await entry.handler?.onUiEvent?.(event)
      }
    }
    return event
  }

  listUiEvents(pluginId?: string, limit = 50): PluginUiEventV1[] {
    const filtered = pluginId ? this.uiEvents.filter((e) => e.pluginId === pluginId) : this.uiEvents
    return filtered.slice(-Math.max(1, Math.min(200, limit)))
  }

  private recordUiEvent(event: PluginUiEventV1): void {
    this.uiEvents.push(event)
    if (this.uiEvents.length > 400) {
      this.uiEvents.splice(0, this.uiEvents.length - 400)
    }
  }

  // ==================== .monitorpack Domain Extension Management ====================

  installMonitorPack(input: {
    manifest: unknown
    files?: Record<string, string | Buffer>
    signature?: unknown
    requireVerifiedSignature?: boolean
  }): { record: InstalledMonitorPackRecordV1; hotSwapped: boolean; previousVersion?: string } {
    const parsed = MonitorPackManifestV1.safeParse(input.manifest)
    if (!parsed.success) {
      throw new EngineeringPluginHostError(
        'invalid_manifest',
        parsed.error.issues[0]?.message ?? 'Invalid .monitorpack manifest'
      )
    }
    const manifest = parsed.data
    const signedFiles = input.files ?? { 'monitorpack.json': canonicalizePluginJson(manifest) }
    const sigResult = verifyPluginFilesEd25519(input.signature, signedFiles, this.trustedKeys)

    if (sigResult.status === 'invalid') {
      throw new EngineeringPluginHostError('signature_invalid', sigResult.reason ?? '.monitorpack Ed25519 signature invalid')
    }
    if (input.requireVerifiedSignature && sigResult.status !== 'verified') {
      throw new EngineeringPluginHostError(
        'signature_invalid',
        `.monitorpack "${manifest.packId}" requires a verified Ed25519 signature (got ${sigResult.status})`
      )
    }

    const existing = this.monitorPacks.get(manifest.packId)
    const now = this.nowIso()
    const record: InstalledMonitorPackRecordV1 = {
      manifest,
      enabled: existing ? existing.enabled : true,
      signature: sigResult,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now
    }
    this.monitorPacks.set(manifest.packId, record)
    this.savePersisted()
    return {
      record,
      hotSwapped: Boolean(existing),
      ...(existing ? { previousVersion: existing.manifest.version } : {})
    }
  }

  listMonitorPacks(): InstalledMonitorPackRecordV1[] {
    return [...this.monitorPacks.values()]
  }

  toggleMonitorPack(packId: string, enabled: boolean): InstalledMonitorPackRecordV1 {
    const existing = this.monitorPacks.get(packId)
    if (!existing) throw new EngineeringPluginHostError('not_found', `MonitorPack not found: ${packId}`)
    const updated: InstalledMonitorPackRecordV1 = {
      ...existing,
      enabled: Boolean(enabled),
      updatedAt: this.nowIso()
    }
    this.monitorPacks.set(packId, updated)
    this.savePersisted()
    return updated
  }

  removeMonitorPack(packId: string): boolean {
    const removed = this.monitorPacks.delete(packId)
    if (removed) this.savePersisted()
    return removed
  }

  resolveEffectiveThresholds(domain?: MonitorPackDomainV1): Array<MonitorPackThresholdRuleV1 & { packId: string; packName: string }> {
    const out: Array<MonitorPackThresholdRuleV1 & { packId: string; packName: string }> = []
    for (const pack of this.monitorPacks.values()) {
      if (!pack.enabled) continue
      if (domain && pack.manifest.domain !== domain) continue
      for (const rule of pack.manifest.thresholdRules) {
        out.push({
          ...rule,
          packId: pack.manifest.packId,
          packName: pack.manifest.name
        })
      }
    }
    return out
  }
}
