import { z } from 'zod'
import { ReportFieldProvenanceV1 } from './engineering-report-host.js'

/**
 * Wave B · B1: 4-Endpoint Bidirectional Engineering Plugin Protocol (`/health`, `/manifest`, `/invoke`, `/ui-events`),
 * Ed25519 signature envelope, modal container contract, and `.monitorpack` domain extension contract.
 */

export const PLUGIN_PROTOCOL_VERSION = '1.0' as const

export const MANDATORY_PLUGIN_AI_DISCLAIMER_ZH =
  '插件输出及 AI 辅助分析仅供参考，不替代注册岩土/测绘工程师专业判断及法定签章验收。'

export const PluginTierV1 = z.enum(['community', 'commercial'])
export type PluginTierV1 = z.infer<typeof PluginTierV1>

export const PluginTransportKindV1 = z.enum(['in-process', 'http-local'])
export type PluginTransportKindV1 = z.infer<typeof PluginTransportKindV1>

export const PluginEntitlementIdV1 = z.enum([
  'ruiyan-geotech',
  'ruijian-vision',
  'cad-pro',
  'enterprise-connectors'
])
export type PluginEntitlementIdV1 = z.infer<typeof PluginEntitlementIdV1>

export const PluginModalContainerSpecV1 = z
  .object({
    titleZh: z.string().trim().min(1).max(160),
    titleEn: z.string().trim().min(1).max(160).optional(),
    widthPx: z.number().int().min(420).max(1440).default(920),
    heightPx: z.number().int().min(320).max(960).default(640),
    resizable: z.boolean().default(true),
    sandboxMode: z.enum(['strict-iframe', 'native-dialog', 'inline-drawer']).default('native-dialog')
  })
  .strict()
export type PluginModalContainerSpecV1 = z.infer<typeof PluginModalContainerSpecV1>

export const PluginActionDescriptorV1 = z
  .object({
    actionId: z.string().trim().min(1).max(120),
    titleZh: z.string().trim().min(1).max(160),
    titleEn: z.string().trim().min(1).max(160).optional(),
    descriptionZh: z.string().trim().min(1).max(600),
    risk: z.enum(['read', 'compute', 'write', 'export']).default('compute'),
    producesReportFields: z.boolean().default(false)
  })
  .strict()
export type PluginActionDescriptorV1 = z.infer<typeof PluginActionDescriptorV1>

export const EngineeringPluginManifestV1 = z
  .object({
    schemaVersion: z.literal(1),
    protocolVersion: z.literal(PLUGIN_PROTOCOL_VERSION).default(PLUGIN_PROTOCOL_VERSION),
    pluginId: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
    name: z.string().trim().min(1).max(160),
    nameZh: z.string().trim().min(1).max(160),
    version: z.string().trim().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    publisher: z.string().trim().min(1).max(160),
    descriptionZh: z.string().trim().min(1).max(1000),
    tier: PluginTierV1.default('community'),
    requiredEntitlement: PluginEntitlementIdV1.optional(),
    transport: PluginTransportKindV1.default('in-process'),
    baseUrl: z.string().trim().url().optional(),
    permissions: z.array(z.enum(['read-project', 'compute', 'write-workspace', 'emit-report-fields', 'cad-bridge'])).default(['read-project', 'compute']),
    actions: z.array(PluginActionDescriptorV1).min(1).max(64),
    modalContainer: PluginModalContainerSpecV1.optional(),
    aiDisclaimerRequired: z.boolean().default(true)
  })
  .strict()
export type EngineeringPluginManifestV1 = z.infer<typeof EngineeringPluginManifestV1>

// Endpoint 1: GET /health
export const PluginHealthResponseV1 = z
  .object({
    status: z.enum(['healthy', 'degraded', 'unavailable']),
    protocolVersion: z.literal(PLUGIN_PROTOCOL_VERSION),
    pluginId: z.string().trim().min(1),
    version: z.string().trim().min(1),
    uptimeMs: z.number().nonnegative(),
    checkedAt: z.string().min(1),
    detail: z.string().max(400).optional()
  })
  .strict()
export type PluginHealthResponseV1 = z.infer<typeof PluginHealthResponseV1>

// Endpoint 3: POST /invoke
export const PluginInvokeRequestV1 = z
  .object({
    invocationId: z.string().trim().min(1).max(120).optional(),
    action: z.string().trim().min(1).max(120),
    projectId: z.string().trim().min(1).max(160).optional(),
    payload: z.record(z.string(), z.unknown()).default({}),
    hostContext: z
      .object({
        locale: z.string().trim().max(32).default('zh-CN'),
        activeStandardCodes: z.array(z.string().trim().max(80)).max(64).default([]),
        groundedFieldCount: z.number().int().nonnegative().default(0)
      })
      .strict()
      .default({ locale: 'zh-CN', activeStandardCodes: [], groundedFieldCount: 0 })
  })
  .strict()
export type PluginInvokeRequestV1 = z.infer<typeof PluginInvokeRequestV1>

// Endpoint 4: POST /ui-events
export const PluginUiEventKindV1 = z.enum([
  'modal_open',
  'modal_close',
  'field_sync',
  'selection_changed',
  'toast',
  'diagnostics'
])
export type PluginUiEventKindV1 = z.infer<typeof PluginUiEventKindV1>

export const PluginUiEventV1 = z
  .object({
    eventId: z.string().trim().min(1).max(120),
    pluginId: z.string().trim().min(1).max(128),
    direction: z.enum(['host_to_plugin', 'plugin_to_host']),
    kind: PluginUiEventKindV1,
    payload: z.record(z.string(), z.unknown()).default({}),
    timestamp: z.string().min(1)
  })
  .strict()
export type PluginUiEventV1 = z.infer<typeof PluginUiEventV1>

export const PluginInvokeResponseV1 = z
  .object({
    ok: z.boolean(),
    invocationId: z.string().trim().min(1),
    pluginId: z.string().trim().min(1),
    action: z.string().trim().min(1),
    output: z.record(z.string(), z.unknown()).default({}),
    groundedFields: z.array(ReportFieldProvenanceV1).max(200).optional(),
    uiEvents: z.array(PluginUiEventV1).max(50).optional(),
    disclaimer: z.string().max(400).optional(),
    durationMs: z.number().nonnegative(),
    error: z.string().max(1000).optional()
  })
  .strict()
export type PluginInvokeResponseV1 = z.infer<typeof PluginInvokeResponseV1>

// Ed25519 Signature Envelope (aligned with src/main/services/plugin-package-formats.ts)
export const PluginEd25519SignatureEnvelopeV1 = z
  .object({
    schemaVersion: z.literal(1),
    algorithm: z.literal('ed25519'),
    keyId: z.string().trim().min(1).max(128),
    signer: z.string().trim().min(1).max(160).optional(),
    files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/i)),
    signature: z.string().trim().min(1)
  })
  .strict()
export type PluginEd25519SignatureEnvelopeV1 = z.infer<typeof PluginEd25519SignatureEnvelopeV1>

export const PluginSignatureVerificationResultV1 = z
  .object({
    status: z.enum(['verified', 'untrusted', 'unsigned', 'invalid']),
    algorithm: z.literal('ed25519').optional(),
    keyId: z.string().optional(),
    signer: z.string().optional(),
    reason: z.string().optional()
  })
  .strict()
export type PluginSignatureVerificationResultV1 = z.infer<typeof PluginSignatureVerificationResultV1>

// .monitorpack Domain Extension Bundle Contract (backward-compatible with geolibre-monitorpack)
export const MonitorPackDomainV1 = z.enum([
  'metro-protection',
  'deep-pit',
  'slope',
  'bridge',
  'tunnel-lining',
  'hsr-settlement',
  'custom'
])
export type MonitorPackDomainV1 = z.infer<typeof MonitorPackDomainV1>

export const MonitorPackThresholdRuleV1 = z
  .object({
    itemKey: z.string().trim().min(1).max(120),
    labelZh: z.string().trim().min(1).max(160),
    unit: z.string().trim().min(1).max(32),
    yellow: z.number().finite(),
    orange: z.number().finite(),
    red: z.number().finite(),
    rateLimitPerDay: z.number().finite().positive().optional(),
    standardCode: z.string().trim().min(1).max(80)
  })
  .strict()
export type MonitorPackThresholdRuleV1 = z.infer<typeof MonitorPackThresholdRuleV1>

export const MonitorPackManifestV1 = z
  .object({
    schemaVersion: z.literal(1),
    format: z.literal('monitorpack').default('monitorpack'),
    packId: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
    name: z.string().trim().min(1).max(160),
    version: z.string().trim().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    domain: MonitorPackDomainV1,
    organization: z.string().trim().max(160).optional(),
    regionTag: z.string().trim().max(120).optional(),
    descriptionZh: z.string().trim().max(1000).optional(),
    compatibleLegacyFormat: z.literal('geolibre-monitorpack').optional(),
    thresholdRules: z.array(MonitorPackThresholdRuleV1).max(200).default([]),
    reportTemplateIds: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    skillIds: z.array(z.string().trim().min(1).max(120)).max(50).default([])
  })
  .strict()
export type MonitorPackManifestV1 = z.infer<typeof MonitorPackManifestV1>

export const InstalledMonitorPackRecordV1 = z
  .object({
    manifest: MonitorPackManifestV1,
    enabled: z.boolean(),
    signature: PluginSignatureVerificationResultV1,
    installedAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict()
export type InstalledMonitorPackRecordV1 = z.infer<typeof InstalledMonitorPackRecordV1>
