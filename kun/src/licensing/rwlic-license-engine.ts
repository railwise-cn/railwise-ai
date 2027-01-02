import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'

export const RwlicEditionV1 = z.enum(['community', 'pro', 'enterprise'])
export type RwlicEdition = z.infer<typeof RwlicEditionV1>

export const RwlicCommercialEntitlementV1 = z.enum([
  'ruiyan-geotech',
  'ruijian-vision',
  'cad-pro',
  'enterprise-connectors'
])
export type RwlicCommercialEntitlement = z.infer<typeof RwlicCommercialEntitlementV1>

export const ALL_COMMERCIAL_ENTITLEMENTS: readonly RwlicCommercialEntitlement[] = [
  'ruiyan-geotech',
  'ruijian-vision',
  'cad-pro',
  'enterprise-connectors'
] as const

export const COMMUNITY_MIT_CORE_CAPABILITIES: readonly string[] = [
  'chat-and-agent-workbench',
  'write-workspace-and-docx',
  'local-knowledge-and-rwkb',
  'monitoring-signal-forecast-datum',
  'report-deterministic-guardrails',
  'safe-cad-dxf-offline',
  'engineering-plugin-host-core'
] as const

export const RwlicPayloadV1 = z
  .object({
    schemaVersion: z.literal(1),
    licenseId: z.string().trim().min(3).max(96),
    edition: RwlicEditionV1,
    licenseeName: z.string().trim().min(1).max(160),
    organization: z.string().trim().min(1).max(160),
    entitlements: z.array(RwlicCommercialEntitlementV1).max(16),
    maxSeats: z.number().int().min(1).max(100_000).default(1),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime().nullable(),
    keyId: z.string().trim().min(2).max(64),
    note: z.string().trim().max(300).optional()
  })
  .strict()

export type RwlicPayload = z.infer<typeof RwlicPayloadV1>

export const RwlicLicenseEnvelopeV1 = z
  .object({
    payload: RwlicPayloadV1,
    algorithm: z.literal('Ed25519'),
    publicKeyPem: z.string().trim().min(32).optional(),
    signature: z.string().trim().min(32)
  })
  .strict()

export type RwlicLicenseEnvelope = z.infer<typeof RwlicLicenseEnvelopeV1>

export type RwlicVerificationStatus = {
  edition: RwlicEdition
  openCoreCommunityUnlocked: true
  offlineOnly: true
  telemetryDisabled: true
  communityCapabilities: readonly string[]
  activeEntitlements: RwlicCommercialEntitlement[]
  licenseState: 'community_default' | 'verified' | 'expired' | 'invalid'
  licenseId?: string
  licenseeName?: string
  organization?: string
  maxSeats?: number
  issuedAt?: string
  expiresAt?: string | null
  keyId?: string
  reason?: string
}

export class RwlicLicenseError extends Error {
  constructor(
    public readonly code:
      | 'invalid_format'
      | 'untrusted_key'
      | 'signature_invalid'
      | 'license_expired',
    message: string
  ) {
    super(message)
    this.name = 'RwlicLicenseError'
  }
}

export function canonicalizeRwlicPayload(payload: RwlicPayload): string {
  const ordered: Record<string, unknown> = {
    schemaVersion: payload.schemaVersion,
    licenseId: payload.licenseId,
    edition: payload.edition,
    licenseeName: payload.licenseeName,
    organization: payload.organization,
    entitlements: [...new Set(payload.entitlements)].sort(),
    maxSeats: payload.maxSeats,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    keyId: payload.keyId,
    ...(payload.note !== undefined ? { note: payload.note } : {})
  }
  return JSON.stringify(ordered)
}

export function signRwlicLicense(
  rawPayload: RwlicPayload,
  privateKeyPem: string,
  publicKeyPem?: string
): RwlicLicenseEnvelope {
  const payload = RwlicPayloadV1.parse(rawPayload)
  const canonical = canonicalizeRwlicPayload(payload)
  const key = createPrivateKey(privateKeyPem)
  const sig = sign(null, Buffer.from(canonical, 'utf8'), key).toString('base64')
  return {
    payload,
    algorithm: 'Ed25519',
    ...(publicKeyPem ? { publicKeyPem } : {}),
    signature: sig
  }
}

export function verifyRwlicEnvelope(
  rawInput: unknown,
  options: {
    trustedPublicKeys?: Readonly<Record<string, string>>
    allowEmbeddedPublicKey?: boolean
    nowMs?: number
  } = {}
): { ok: true; payload: RwlicPayload } | { ok: false; code: RwlicLicenseError['code']; message: string; payload?: RwlicPayload } {
  const parsed = RwlicLicenseEnvelopeV1.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'invalid_format',
      message: '无效的 .rwlic 离线授权格式：请确认包含完整的 payload、algorithm ("Ed25519") 与 signature 字段。'
    }
  }

  const envelope = parsed.data
  const pinnedKey = options.trustedPublicKeys?.[envelope.payload.keyId]
  const verifyKeyPem = pinnedKey ?? (options.allowEmbeddedPublicKey ? envelope.publicKeyPem : undefined)
  if (!verifyKeyPem) {
    return {
      ok: false,
      code: 'untrusted_key',
      message: `Untrusted or unknown .rwlic signing keyId: ${envelope.payload.keyId}`,
      payload: envelope.payload
    }
  }

  let signatureValid = false
  try {
    const publicKey = createPublicKey(verifyKeyPem)
    const canonical = canonicalizeRwlicPayload(envelope.payload)
    signatureValid = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      publicKey,
      Buffer.from(envelope.signature, 'base64')
    )
  } catch {
    signatureValid = false
  }

  if (!signatureValid) {
    return {
      ok: false,
      code: 'signature_invalid',
      message: 'Ed25519 signature verification failed for .rwlic license.',
      payload: envelope.payload
    }
  }

  const now = options.nowMs ?? Date.now()
  if (envelope.payload.expiresAt) {
    const expMs = Date.parse(envelope.payload.expiresAt)
    if (!Number.isFinite(expMs) || now > expMs) {
      return {
        ok: false,
        code: 'license_expired',
        message: `License ${envelope.payload.licenseId} expired at ${envelope.payload.expiresAt}. Community MIT core remains 100% unlocked offline.`,
        payload: envelope.payload
      }
    }
  }

  return { ok: true, payload: envelope.payload }
}

/**
 * Open Core offline license manager. Community MIT capabilities are always
 * available offline with zero telemetry. Commercial .rwlic entitlements are
 * verified strictly locally via Ed25519 signatures.
 */
export class RwlicLicenseEngine {
  private readonly storagePath?: string
  private readonly trustedPublicKeys: Record<string, string>
  private readonly allowEmbeddedPublicKey: boolean
  private readonly nowMs: () => number
  private currentEnvelope: RwlicLicenseEnvelope | null = null

  constructor(options: {
    dataDir?: string
    inMemory?: boolean
    trustedPublicKeys?: Record<string, string>
    allowEmbeddedPublicKey?: boolean
    nowMs?: () => number
  } = {}) {
    this.trustedPublicKeys = { ...(options.trustedPublicKeys ?? {}) }
    this.allowEmbeddedPublicKey = options.allowEmbeddedPublicKey ?? false
    this.nowMs = options.nowMs ?? (() => Date.now())
    if (!options.inMemory && options.dataDir) {
      this.storagePath = resolve(options.dataDir, 'license.rwlic.json')
      this.loadFromDisk()
    }
  }

  private loadFromDisk(): void {
    if (!this.storagePath || !existsSync(this.storagePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.storagePath, 'utf8'))
      const validated = RwlicLicenseEnvelopeV1.safeParse(parsed)
      if (validated.success) {
        this.currentEnvelope = validated.data
      }
    } catch {
      // Never block app startup on corrupt license file; fall back to Community Edition.
      this.currentEnvelope = null
    }
  }

  getStatus(): RwlicVerificationStatus {
    const base = {
      openCoreCommunityUnlocked: true as const,
      offlineOnly: true as const,
      telemetryDisabled: true as const,
      communityCapabilities: COMMUNITY_MIT_CORE_CAPABILITIES
    }

    if (!this.currentEnvelope) {
      return {
        ...base,
        edition: 'community',
        activeEntitlements: [],
        licenseState: 'community_default'
      }
    }

    const verified = verifyRwlicEnvelope(this.currentEnvelope, {
      trustedPublicKeys: this.trustedPublicKeys,
      allowEmbeddedPublicKey: this.allowEmbeddedPublicKey,
      nowMs: this.nowMs()
    })

    if (!verified.ok) {
      return {
        ...base,
        edition: 'community',
        activeEntitlements: [],
        licenseState: verified.code === 'license_expired' ? 'expired' : 'invalid',
        licenseId: verified.payload?.licenseId,
        licenseeName: verified.payload?.licenseeName,
        organization: verified.payload?.organization,
        expiresAt: verified.payload?.expiresAt,
        keyId: verified.payload?.keyId,
        reason: verified.message
      }
    }

    return {
      ...base,
      edition: verified.payload.edition,
      activeEntitlements: [...new Set(verified.payload.entitlements)],
      licenseState: 'verified',
      licenseId: verified.payload.licenseId,
      licenseeName: verified.payload.licenseeName,
      organization: verified.payload.organization,
      maxSeats: verified.payload.maxSeats,
      issuedAt: verified.payload.issuedAt,
      expiresAt: verified.payload.expiresAt,
      keyId: verified.payload.keyId
    }
  }

  hasEntitlement(entitlement: RwlicCommercialEntitlement): boolean {
    return this.getStatus().activeEntitlements.includes(entitlement)
  }

  importLicense(
    rawEnvelope: unknown,
    options: { allowSelfSignedPreview?: boolean } = {}
  ): RwlicVerificationStatus {
    const verified = verifyRwlicEnvelope(rawEnvelope, {
      trustedPublicKeys: this.trustedPublicKeys,
      allowEmbeddedPublicKey: this.allowEmbeddedPublicKey || Boolean(options.allowSelfSignedPreview),
      nowMs: this.nowMs()
    })
    if (!verified.ok) {
      throw new RwlicLicenseError(verified.code, verified.message)
    }

    const envelope = RwlicLicenseEnvelopeV1.parse(rawEnvelope)
    if (options.allowSelfSignedPreview && envelope.publicKeyPem && !this.trustedPublicKeys[envelope.payload.keyId]) {
      this.trustedPublicKeys[envelope.payload.keyId] = envelope.publicKeyPem
    }
    this.currentEnvelope = envelope
    if (this.storagePath) {
      mkdirSync(dirname(this.storagePath), { recursive: true })
      writeFileSync(this.storagePath, JSON.stringify(envelope, null, 2), 'utf8')
    }
    return this.getStatus()
  }

  clearLicense(): RwlicVerificationStatus {
    this.currentEnvelope = null
    if (this.storagePath && existsSync(this.storagePath)) {
      unlinkSync(this.storagePath)
    }
    return this.getStatus()
  }
}
