import { ManagedDocumentTool } from './connectors/ManagedDocumentTool'
import { GitHubConnectorSetup } from './connectors/GitHubConnectorSetup'
import { isGitHubMcpServer } from '@shared/github-connector'
import { currentMcpConnectionCheck, mcpToolDiscoveryPassed } from '@shared/mcp-connection-check'
import { ENGINEERING_FEATURED_PACKAGE_IDS, OPTIONAL_ENGINEERING_SKILLS, isCatalogInstallable } from '@shared/engineering-marketplace'
import { declaredMarketplaceSkills, isMarketplaceSkillWorkspace, marketplaceLoadedSkills, marketplaceSkillReadiness, readMarketplaceSkillSnapshot, type MarketplaceSkillReadiness } from '@shared/marketplace-skill-readiness'
import type { ReactElement, ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  FolderOpen,
  Import,
  KeyRound,
  LayoutGrid,
  Loader2,
  Package as PackageIcon,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Settings2,
  Sparkles,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import { marketplaceHasBundledPayload } from '@shared/marketplace'
import type {
  CatalogCredentialStatusV1,
  CatalogSourceV1,
  InstalledPackagePermissionV1,
  InstalledPackageV1,
  MarketplaceIconV1,
  MarketplaceCatalogPackageEntryV1,
  MarketplaceCatalogSyncResultV1,
  MarketplacePackageV1,
  MarketplaceProductTypeV1,
  PackagePermissionV1,
  PreparedPluginImportV1,
  PluginUpdateDiagnosticV1
} from '@shared/marketplace'
import type { SkillListItem } from '@shared/workwise-api'
import type { McpServerConfigV2 } from '@shared/agent-workbench'
import brand from '@shared/product-brand.json'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import { useChatStore } from '../store/chat-store'
import { friendlyMarketplaceError, skillValidationWarning } from './plugin-marketplace-compat'
import { marketplaceNeedsConfiguration, marketplacePackageDelivery, marketplacePackageStatus } from './plugin-marketplace-status'
import { ConnectorCatalog } from './connectors/ConnectorCatalog'
import { SidebarTitlebarToggleButton } from './sidebar/SidebarPrimitives'
import { AccessibleSelect } from './ui/AccessibleSelect'
import { CapabilityGlyph } from './ui/CapabilityGlyph'

export * from './plugin-marketplace-compat'

type StatusFilter = 'recommended' | 'all' | 'installed' | 'updates' | 'configuration'
type MarketplaceView = 'connectors' | 'skills' | 'plugins'
type AudienceFilter = 'official' | 'personal'
type SkillBrowseFilter = 'overview' | 'workwise' | 'personal' | 'project' | 'integrations' | 'attention'
type SkillGroupCounts = Record<Exclude<SkillBrowseFilter, 'overview'>, number>
type Text = (key: string, fallback: string, values?: Record<string, unknown>) => string
type Notice = { tone: 'success' | 'error' | 'info'; message: string }
type PermissionSelections = Record<string, boolean>
type SourceDraft = {
  type: 'github' | 'git' | 'https' | 'local' | 'project'
  name: string
  location: string
  scope: 'user' | 'workspace'
  defaultBranch: string
  requiresToken: boolean
  token: string
}

function uuid(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function packageKey(entry: MarketplaceCatalogPackageEntryV1): string {
  return `${entry.sourceId}:${entry.package.id}`
}

function componentTypes(item: MarketplacePackageV1): string[] {
  return [...new Set(item.components.map((component) => component.type))]
}

function isManagedConnector(item: MarketplacePackageV1): boolean {
  return item.installation.mode === 'system-managed' && productType(item) === 'connector'
}

function packageDisplayName(item: MarketplacePackageV1, text: Text): string {
  return text(`pluginCatalogPackage_${item.id}_name`, item.name)
}

function packageDisplaySummary(item: MarketplacePackageV1, text: Text): string {
  return text(`pluginCatalogPackage_${item.id}_summary`, item.summary)
}

function sourceLabel(source: CatalogSourceV1 | undefined, fallback: string, text: Text): string {
  const id = source?.id || fallback
  return text(`pluginCatalogSource_${id}`, source?.name || fallback)
}

function packageDeliveryLabel(item: MarketplacePackageV1, text: Text): string | undefined {
  const delivery = marketplacePackageDelivery(item)
  if (delivery === 'builtin') return text('pluginDeliveryBuiltin', 'Built in')
  if (delivery === 'railwise') return marketplaceHasBundledPayload(item)
    ? text('pluginDeliveryOfflinePackage', 'Available offline')
    : text('pluginDeliveryRailWise', 'Download from RailWise')
  if (delivery === 'external') return text('pluginDeliveryExternal', 'External setup required')
  if (delivery === 'upstream') return text('pluginDeliveryUpstream', 'Upstream download')
  return undefined
}

function permissionKindLabel(kind: PackagePermissionV1['kind'], text: Text): string {
  return text(`pluginPermissionKind_${kind}`, kind)
}

function permissionAccessLabel(access: PackagePermissionV1['access'], text: Text): string {
  return text(`pluginPermissionAccess_${access}`, access)
}

function permissionDescription(permission: PackagePermissionV1, text: Text): string {
  return text(`pluginPermission_${permission.id.replace(/[^a-z0-9]+/gi, '_')}_description`, permission.description)
}

function updatePolicyLabel(item: MarketplacePackageV1, text: Text): string {
  const strategy = text(`pluginUpdateStrategy_${item.updatePolicy.strategy}`, item.updatePolicy.strategy)
  const channel = text(`pluginUpdateChannel_${item.updatePolicy.channel}`, item.updatePolicy.channel)
  return `${strategy} · ${channel}`
}

function packageHealthLabel(status: string, text: Text): string {
  return text(`pluginHealth_${status.replace(/[^a-z0-9]+/gi, '_')}`, status)
}

function isHttpUrl(value: string): boolean {
  return /^https:\/\//i.test(value)
}

function installedServerForPackage(
  item: MarketplacePackageV1,
  servers: McpServerConfigV2[]
): McpServerConfigV2 | undefined {
  if (item.id === 'github-mcp') return servers.find(server => server.id === item.id && isGitHubMcpServer(server)) ?? servers.find(isGitHubMcpServer)
  if (item.id === 'railwise-kb') return servers.find(server => server.id === 'railwise-kb-server' || server.managedPreset === 'railwise-kb-readonly')
  if (item.id === 'amap-maps') return servers.find(server => server.id === 'amap-maps-server' || server.managedPreset === 'amap-readonly')
  if (item.id === 'zotero-mcp') return servers.find(server => server.id === 'zotero-mcp-server' || server.managedPreset === 'zotero-readonly')
  const mcpIds = new Set(item.components.filter((component) => component.type === 'mcp').map((component) => component.id))
  return servers.find((server) => server.id === item.id || mcpIds.has(server.id))
}

function isManagedInstalled(item: MarketplacePackageV1): boolean {
  return item.installation.mode === 'system-managed' && item.installation.installedByDefault
}

function hasSkillComponent(item: MarketplacePackageV1): boolean {
  return item.components.some((component) => component.type === 'skill')
}

const NATIVE_CONNECTOR_PACKAGE_IDS = new Set(['browser-skill', 'dingtalk', 'cua-driver', 'lark-cli', 'lark-openapi-mcp'])

function findLocalSkillForPackage(
  item: MarketplacePackageV1,
  localSkills: readonly SkillListItem[]
): SkillListItem | undefined {
  if (!localSkills.length) return undefined
  const names = declaredMarketplaceSkills(item.components, item)
  const expected = new Set<string>([item.id.trim().toLowerCase()])
  for (const name of names ?? []) {
    if (name.trim()) expected.add(name.trim().toLowerCase())
  }
  return localSkills.find((skill) => {
    const id = skill.id.trim().toLowerCase()
    const name = (skill.name || '').trim().toLowerCase()
    return expected.has(id) || (Boolean(name) && expected.has(name))
  })
}

function isInstalled(
  item: MarketplacePackageV1,
  installed: Map<string, InstalledPackageV1>,
  servers: McpServerConfigV2[],
  localSkills: readonly SkillListItem[] = []
): boolean {
  return (
    installed.has(item.id) ||
    isManagedInstalled(item) ||
    Boolean(installedServerForPackage(item, servers)) ||
    Boolean(findLocalSkillForPackage(item, localSkills))
  )
}

function hasUpdate(
  item: MarketplacePackageV1,
  record: InstalledPackageV1 | undefined,
  _reviewSha256?: string,
  diagnostic?: PluginUpdateDiagnosticV1
): boolean {
  if (!record || item.availability.status !== 'available' || !isCatalogInstallable(item)) return false
  return (
    diagnostic?.state === 'metadata-refresh' ||
    diagnostic?.state === 'update-available' ||
    diagnostic?.state === 'runtime-drift'
  )
}

function diagnosticLabel(diagnostic: PluginUpdateDiagnosticV1, text: Text): string {
  const labels = {
    current: ['pluginUpdateCurrent', 'Up to date'],
    'metadata-refresh': ['pluginUpdateReview', 'Review metadata changes'],
    'update-available': ['pluginUnifiedUpdateAvailable', 'Update available'],
    'runtime-drift': ['pluginUpdateFull', 'Complete update required'],
    unavailable: ['pluginUpdateUnavailable', 'Source unavailable']
  } as const
  const [key, fallback] = labels[diagnostic.state]
  return text(key, fallback)
}

function needsConfiguration(
  item: MarketplacePackageV1,
  record: InstalledPackageV1 | undefined,
  server: McpServerConfigV2 | undefined
): boolean {
  return marketplaceNeedsConfiguration(item, record, server)
}

function permissionExpanded(
  item: MarketplacePackageV1,
  record: InstalledPackageV1 | undefined,
  reviewSha256?: string
): boolean {
  if (!record) return false
  const reviewed = new Set(record.permissions.map((permission) => permission.permissionId))
  return Boolean((reviewSha256 && record.reviewSha256 !== reviewSha256) ||
    item.permissions.some((permission) => !reviewed.has(permission.id)))
}

function defaultPermissions(item: MarketplacePackageV1): PermissionSelections {
  return Object.fromEntries(item.permissions.map((permission) => [
    permission.id,
    permission.default === 'granted'
  ]))
}

function reviewedPermissions(
  item: MarketplacePackageV1,
  record: InstalledPackageV1 | undefined
): PermissionSelections {
  const selections = defaultPermissions(item)
  for (const permission of record?.permissions ?? []) {
    if (permission.permissionId in selections) {
      selections[permission.permissionId] = permission.decision === 'granted'
    }
  }
  return selections
}

function catalogSourceFromDraft(draft: SourceDraft): CatalogSourceV1 {
  const idBase = draft.name.trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'catalog'
  const id = `${idBase}-${uuid().slice(0, 8)}`
  const base = {
    schemaVersion: 1 as const,
    id,
    name: draft.name.trim(),
    scope: draft.type === 'project' ? 'workspace' as const : draft.scope,
    location: draft.location.trim(),
    trust: 'unverified' as const,
    searchable: true,
    auth: draft.requiresToken
      ? { type: 'token' as const, secretKey: `catalog.${id}.token` }
      : { type: 'none' as const },
    sync: {
      mode: draft.type === 'local' || draft.type === 'project' ? 'watched' as const : 'manual' as const,
      state: 'idle' as const,
      mirroredByDefault: false,
      installedByDefault: false
    }
  }
  if (draft.type === 'github') {
    const parsed = new URL(draft.location)
    const [owner, repository] = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || !owner || !repository) {
      throw new Error('GitHub catalog URL must identify a repository on github.com.')
    }
    return {
      ...base,
      type: 'github',
      owner,
      repository: repository.replace(/\.git$/i, ''),
      defaultBranch: draft.defaultBranch.trim() || 'main'
    }
  }
  if (draft.type === 'git') return { ...base, type: 'git', defaultBranch: draft.defaultBranch.trim() || 'main' }
  if (draft.type === 'https') return { ...base, type: 'https' }
  if (draft.type === 'project') return { ...base, type: 'project', scope: 'workspace', auth: { type: 'none' } }
  return { ...base, type: 'local', auth: { type: 'none' } }
}

function statusTone(tone: Notice['tone']): string {
  if (tone === 'error') return 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200'
  if (tone === 'success') return 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
  return 'border-ds-border bg-ds-subtle text-ds-muted'
}

function skillRuntimeLabel(state: MarketplaceSkillReadiness, text: Text): string {
  switch (state) {
    case 'loaded': return text('pluginSkillRuntimeLoaded', 'Installed · loaded by Runtime')
    case 'pending': return text('pluginSkillRuntimePending', 'Installed · Runtime load pending')
    case 'disabled': return text('pluginSkillRuntimeDisabled', 'Installed · Runtime Skills disabled')
    case 'unavailable': return text('pluginSkillRuntimeUnavailable', 'Could not check whether the skills are ready.')
    case 'different-workspace': return text('pluginSkillDifferentWorkspace', 'Available in the workspace where it was installed.')
  }
}

function skillSourceUrl(skill: SkillListItem): string | null {
  if (skill.source?.type !== 'github') return null
  const path = skill.source.path ? `/${skill.source.path.replace(/^\/+/, '')}` : ''
  return `https://github.com/${skill.source.owner}/${skill.source.repo}/tree/${encodeURIComponent(skill.source.ref)}${path}`
}

const SKILL_RESULT_LIMIT = 50
const FEATURED_SKILL_HINTS = [
  'ppt-master',
  'browser-skill',
  'blender-skills',
  'video-shotcraft',
  'diagram-design',
  'arch-diagram-skill',
  'report-writing',
  'data-analysis',
  'frontend-design',
  'humanizer'
] as const
const MARKETPLACE_CATEGORY_ORDER = [
  'development',
  'documents',
  'writing',
  'productivity',
  'data',
  'collaboration',
  'engineering'
] as const
const FEATURED_PACKAGE_IDS = [
  'github-mcp',
  'playwright-mcp',
  'context7-mcp',
  'markitdown',
  'officecli'
] as const

function isFeaturedPackage(item: MarketplacePackageV1): boolean {
  return FEATURED_PACKAGE_IDS.includes(item.id as typeof FEATURED_PACKAGE_IDS[number])
}

function marketplaceCollection(item: MarketplacePackageV1): string {
  if (item.collections?.[0]) return item.collections[0]
  const legacy = item.categories?.[0]
  if (legacy === 'browser' || legacy === 'browser-automation' || legacy === 'system') return 'productivity'
  if (legacy === 'agent-workflows' || legacy === 'knowledge') return 'development'
  if (legacy === 'visualization') return 'data'
  return legacy ?? 'productivity'
}

function marketplaceCategoryLabel(category: string, text: Text): string {
  const labels: Record<string, string> = {
    featured: text('pluginCategoryFeatured', 'Featured'),
    development: text('pluginCategoryDevelopment', 'Development & debugging'),
    productivity: text('pluginCategoryProductivity', 'Productivity & automation'),
    data: text('pluginCategoryData', 'Data & visualization'),
    documents: text('pluginCategoryDocuments', 'Documents & reports'),
    writing: text('pluginCategoryWriting', 'Writing & editing'),
    collaboration: text('pluginCategoryCollaboration', 'Team collaboration'),
    engineering: text('pluginCategoryEngineering', 'Engineering & monitoring'),
    'browser-automation': text('pluginCategoryProductivity', 'Productivity & automation'),
    browser: text('pluginCategoryProductivity', 'Productivity & automation'),
    'agent-workflows': text('pluginCategoryDevelopment', 'Development & code'),
    knowledge: text('pluginCategoryDevelopment', 'Development & code'),
    visualization: text('pluginCategoryData', 'Data & databases'),
    system: text('pluginCategoryProductivity', 'Productivity & automation'),
    other: text('pluginCategoryOther', 'Other')
  }
  return labels[category] ?? category
}

function sourceAudience(source: CatalogSourceV1 | undefined, sourceId?: string): AudienceFilter {
  if (source?.id === 'workwise-official' || sourceId === 'workwise-official' || source?.trust === 'system' || source?.trust === 'official') return 'official'
  return 'personal'
}

function catalogCredentialStatusLabel(status: CatalogCredentialStatusV1 | undefined, text: Text): string {
  if (!status) return text('pluginUnifiedCredentialUnchecked', 'Credential status not checked')
  if (status.message) return status.message
  return status.configured
    ? text('pluginUnifiedCredentialConfigured', 'Credential configured')
    : text('pluginUnifiedCredentialMissing', 'Credential required')
}

function catalogSourceStateLabel(source: CatalogSourceV1, text: Text): string {
  if (source.id === 'workwise-official') {
    return text('pluginUnifiedSourceBundled', 'Built in and available offline')
  }
  if (source.sync.state === 'error') {
    return source.sync.lastSyncedAt
      ? text('pluginUnifiedSourceOffline', 'Offline, using the last verified cache')
      : text('pluginUnifiedSourceUnavailable', 'Online source unavailable')
  }
  if (source.sync.state === 'synced') return text('pluginUnifiedSourceSyncedState', 'Synchronized')
  if (source.sync.state === 'syncing') return text('pluginUnifiedSourceSyncing', 'Synchronizing')
  return text('pluginUnifiedSourceNotSynced', 'Not synchronized')
}

function catalogSyncNotice(
  result: MarketplaceCatalogSyncResultV1,
  sourceName: string,
  text: Text
): Notice {
  if (result.status === 'offline') {
    return {
      tone: 'info',
      message: text('pluginUnifiedSourceOfflineNotice', '{{name}} is temporarily offline. The last verified cache remains available.', { name: sourceName })
    }
  }
  if (result.status === 'failed') {
    return {
      tone: 'error',
      message: text('pluginUnifiedSourceFailed', '{{name}} could not be synchronized. The built-in catalog remains available.', { name: sourceName })
    }
  }
  return {
    tone: 'success',
    message: result.status === 'unchanged'
      ? text('pluginUnifiedSourceUnchanged', '{{name}} is already up to date.', { name: sourceName })
      : text('pluginUnifiedSourceSynced', '{{name}} catalog synchronized.', { name: sourceName })
  }
}

function normalizedSkillRoot(skill: SkillListItem): string {
  return skill.root.replace(/\\/g, '/').toLowerCase()
}

export function skillMatchesGroup(
  skill: SkillListItem,
  filter: Exclude<SkillBrowseFilter, 'overview'>,
  invalidRoots: Set<string>,
  duplicateNames: Set<string>
): boolean {
  const root = normalizedSkillRoot(skill)
  const name = (skill.name || skill.id).trim().toLowerCase()
  const integration = root.includes('/.codex/plugins/cache/')
  const workwise = skill.source?.type === 'bundled' ||
    root.includes('/.workwise/') ||
    root.includes('/contents/resources/app.asar') ||
    root.includes('/resources/app.asar') ||
    root.includes('/src/asset/skills/') ||
    root.includes('/src/asset/agent-packs/')

  if (filter === 'workwise') return workwise
  if (filter === 'project') return skill.scope === 'project'
  if (filter === 'integrations') return integration
  if (filter === 'attention') return invalidRoots.has(skill.root) || duplicateNames.has(name)
  return skill.scope === 'global' && !workwise && !integration
}

export type PluginMarketplaceViewProps = {
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
}

type SkillCategoryFilter = 'all' | 'engineering' | 'documents' | 'creative' | 'dev'

const SKILL_FEATURED_IDS = [
  'ppt-master',
  'di-bao-monitoring',
  'operational-monitoring',
  'tender-master',
  'writing-agent',
  'document-illustrator'
] as const

const SKILL_TRY_PROMPTS: Record<string, { zh: string; en: string }> = {
  'ppt-master': {
    zh: '请用 PPT Master 帮我规划并制作一份 12 页的地铁保护区监测阶段成果汇报 PPT。',
    en: 'Use PPT Master to plan and create a 12-slide engineering monitoring briefing deck.'
  },
  'di-bao-monitoring': {
    zh: '请依据 GB 50911-2013 为我起草一份地铁保护区盾构穿越第三方监测实施方案大纲。',
    en: 'Draft a metro protection zone third-party monitoring scheme outline based on GB 50911-2013.'
  },
  'operational-monitoring': {
    zh: '请结合运营期长期变形监测规范，帮我生成一份运营期结构沉降监测期报模板与限差核验清单。',
    en: 'Generate an operational structural settlement monitoring report template and tolerance checklist.'
  },
  'rail-any-station-control-network': {
    zh: '我想导入任意设站控制网观测数据进行预检与严密平差，请告诉我需要准备哪些文件。',
    en: 'I want to import free-station control network observations for QA and adjustment. What files do I need?'
  },
  'tender-master': {
    zh: '我将上传一份工程招标文件，请帮我提取评分标准、废标项并生成可追溯响应矩阵。',
    en: 'I will attach a tender document. Please extract evaluation criteria and build a traceable response matrix.'
  },
  'writing-agent': {
    zh: '请帮我从选题、大纲到成稿分阶段撰写一篇关于轨道交通智能监测技术路线的深度文章。',
    en: 'Help me outline and draft an in-depth technical article on intelligent rail transit monitoring.'
  },
  'document-illustrator': {
    zh: '请为我当前的监测技术报告规划 3 张风格统一的工程示意图与封面视觉方案。',
    en: 'Plan 3 cohesive engineering diagrams and a cover illustration style for my technical report.'
  },
  'humanizer-zh': {
    zh: '请帮我润色以下报告段落，去掉明显的 AI 腔并保持专业严谨的工程表达：',
    en: 'Polish the following technical text to sound natural and authoritative while preserving technical accuracy:'
  },
  'nuwa-skill': {
    zh: '请帮我把我们团队的工程监测评审方法论蒸馏成一个可复用的自定义 Skill。',
    en: 'Distill our engineering review methodology into a reusable custom Skill.'
  },
  'video-shotcraft': {
    zh: '请用 Video Shotcraft 为 RailWise AI 规划一段 45 秒的产品亮点介绍视频分镜。',
    en: 'Use Video Shotcraft to storyboard a 45-second product highlight video for RailWise AI.'
  },
  'diagram-design': {
    zh: '请帮我制作一张用于技术汇报的自动化监测系统架构 SVG 矢量图。',
    en: 'Create a presentation-ready SVG architecture diagram for our automated monitoring system.'
  },
  'arch-diagram-skill': {
    zh: '请分析当前工作区结构并生成一张可交互的系统架构图。',
    en: 'Analyze the current workspace and generate an interactive system architecture diagram.'
  },
  'project-source-index': {
    zh: '请盘点当前工作区里的所有工程资料、版本与缺失项，整理一份可追溯来源索引表。',
    en: 'Audit all project documents in this workspace and compile a traceable source index.'
  },
  'monitoring-data-check': {
    zh: '请检查我上传的监测数据表的单位、缺失值、重复记录与时序连续性，并生成统计图表。',
    en: 'Validate units, missing values, duplicates, and continuity in my monitoring table and plot trends.'
  },
  'document-change-review': {
    zh: '请对照基线版本和修改稿，逐条列出关键变更来源、冲突点与待确认事项。',
    en: 'Compare the baseline and revised draft, listing key changes, conflicts, and open questions.'
  },
  'meeting-action-items': {
    zh: '请从以下工程例会记录中提取已确认决议、责任人、截止时间与待确认风险项：',
    en: 'Extract confirmed decisions, owners, deadlines, and open risks from these meeting notes:'
  },
  'geotech-deformation-diagnosis': {
    zh: '请结合本地地勘资料和属地规范，分析本次深基坑测斜突增的岩土变形机理并给出监测加密建议：',
    en: 'Diagnose the geotechnical deformation mechanism behind this deep-excavation inclinometer spike using local geotech docs and regional standards:'
  }
}

function skillCategoryBucket(item: MarketplacePackageV1): Exclude<SkillCategoryFilter, 'all'> {
  const id = item.id
  if (
    ['di-bao-monitoring', 'operational-monitoring', 'rail-any-station-control-network', 'autocad-dwg-redraw', 'autocad-image-redraw'].includes(id) ||
    item.categories?.includes('engineering')
  ) {
    return 'engineering'
  }
  if (
    ['ppt-master', 'tender-master', 'writing-agent', 'humanizer-zh', 'antv-chart-skill'].includes(id) ||
    item.categories?.includes('documents')
  ) {
    return 'documents'
  }
  if (['document-illustrator', 'video-shotcraft', 'blender-skills', 'diagram-design', 'arch-diagram-skill'].includes(id)) {
    return 'creative'
  }
  return 'dev'
}

type CachedMarketplaceHubSnapshot = {
  sources: CatalogSourceV1[]
  entries: MarketplaceCatalogPackageEntryV1[]
  installedPackages: InstalledPackageV1[]
  updateDiagnostics: PluginUpdateDiagnosticV1[]
  mcpServers: McpServerConfigV2[]
  skills: SkillListItem[]
  skillValidationErrors: Array<{ root: string; message: string }>
}

const marketplaceHubCache = new WeakMap<object, CachedMarketplaceHubSnapshot>()

function readMarketplaceHubCache(): CachedMarketplaceHubSnapshot | undefined {
  if (typeof window === 'undefined' || !window.workwise) return undefined
  return marketplaceHubCache.get(window.workwise)
}

function patchMarketplaceHubCache(partial: Partial<CachedMarketplaceHubSnapshot>): void {
  if (typeof window === 'undefined' || !window.workwise) return
  const prev = marketplaceHubCache.get(window.workwise) ?? {
    sources: [],
    entries: [],
    installedPackages: [],
    updateDiagnostics: [],
    mcpServers: [],
    skills: [],
    skillValidationErrors: []
  }
  marketplaceHubCache.set(window.workwise, { ...prev, ...partial })
}

export function PluginMarketplaceView({
  leftSidebarCollapsed = false,
  onToggleLeftSidebar
}: PluginMarketplaceViewProps = {}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const text = useCallback<Text>((key, fallback, values) => {
    const translated = t(key, { defaultValue: fallback, ...values })
    return typeof translated === 'string' ? translated : fallback
  }, [t])
  const workspaceRoot = normalizeWorkspaceRoot(useChatStore((state) => state.workspaceRoot))
  const openSettings = useChatStore(state => state.openSettings)
  const connectorTarget = useChatStore(state => state.pluginConnectorTarget)
  const initialCache = readMarketplaceHubCache()
  const [sources, setSources] = useState<CatalogSourceV1[]>(() => initialCache?.sources ?? [])
  const [catalogCredentials, setCatalogCredentials] = useState<CatalogCredentialStatusV1[]>([])
  const credentialRefreshRevision = useRef(0)
  const [entries, setEntries] = useState<MarketplaceCatalogPackageEntryV1[]>(() => initialCache?.entries ?? [])
  const [installedPackages, setInstalledPackages] = useState<InstalledPackageV1[]>(() => initialCache?.installedPackages ?? [])
  const [updateDiagnostics, setUpdateDiagnostics] = useState<PluginUpdateDiagnosticV1[]>(() => initialCache?.updateDiagnostics ?? [])
  const diagnosticMap = useMemo(() => new Map(updateDiagnostics.map((item) => [item.packageId, item])), [updateDiagnostics])
  const [mcpServers, setMcpServers] = useState<McpServerConfigV2[]>(() => initialCache?.mcpServers ?? [])
  const [skillSnapshot, setSkillSnapshot] = useState<{
    workspace: string
    snapshot: ReturnType<typeof readMarketplaceSkillSnapshot>
  }>()
  const runtimeSkills = skillSnapshot?.workspace === workspaceRoot ? skillSnapshot?.snapshot : undefined
  const refreshRevision = useRef(0)
  const [checkingRuntimeSkills, setCheckingRuntimeSkills] = useState(false)
  const [skills, setSkills] = useState<SkillListItem[]>(() => initialCache?.skills ?? [])
  const [skillValidationErrors, setSkillValidationErrors] = useState<Array<{ root: string; message: string }>>(() => initialCache?.skillValidationErrors ?? [])
  const [skillCount, setSkillCount] = useState(() => initialCache?.skills.length ?? 0)
  const [loading, setLoading] = useState(() => !initialCache || initialCache.entries.length === 0)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('recommended')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [audienceFilter, setAudienceFilter] = useState<AudienceFilter>('official')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [selectedKey, setSelectedKey] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [githubOpen, setGithubOpen] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [prepared, setPrepared] = useState<PreparedPluginImportV1 | null>(null)
  const [permissions, setPermissions] = useState<PermissionSelections>({})
  const [scope, setScope] = useState<'user' | 'workspace'>('user')
  const [oauth, setOauth] = useState<{
    serverId: string
    state: string
    url: string
    code: string
    callback: 'loopback' | 'manual'
  } | null>(null)
  const [viewMode, setViewMode] = useState<MarketplaceView>('skills')
  const [skillsSubView, setSkillsSubView] = useState<'discover' | 'installed'>('discover')
  const [skillCategoryFilter, setSkillCategoryFilter] = useState<SkillCategoryFilter>('all')
  const [connectionRefresh, setConnectionRefresh] = useState(0)
  const [skillFilter, setSkillFilter] = useState<SkillBrowseFilter>('overview')

  useEffect(() => {
    setNotice(null)
  }, [viewMode])

  useEffect(() => {
    if (connectorTarget) { setViewMode('connectors'); setQuery(''); setDetailsOpen(false) }
  }, [connectorTarget])

  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')

  const launchSkillInChat = useCallback((prompt: string) => {
    const clean = prompt.trim()
    if (!clean) return
    setDetailsOpen(false)
    useChatStore.getState().setRoute('chat')
    window.dispatchEvent(new CustomEvent('workwise:chat-prefill-prompt', { detail: { prompt: clean } }))
  }, [])

  const tryPromptForPackage = useCallback((item: MarketplacePackageV1): string | undefined => {
    const curated = SKILL_TRY_PROMPTS[item.id]
    if (curated) return isZh ? curated.zh : curated.en
    const firstExample = item.usage?.examples?.[0]?.trim()
    if (firstExample) return firstExample
    return undefined
  }, [isZh])

  const installed = useMemo(
    () => new Map(installedPackages.map((item) => [item.packageId, item])),
    [installedPackages]
  )
  const sourceMap = useMemo(() => new Map(sources.map((source) => [source.id, source])), [sources])
  const runtimeStateForSkill = (item: MarketplacePackageV1): MarketplaceSkillReadiness | undefined => {
    const record = installed.get(item.id)
    const names = declaredMarketplaceSkills(item.components, item)
    if (!record?.artifact.location || names === undefined) return undefined
    if (!isMarketplaceSkillWorkspace(record.workspaceRoot, workspaceRoot)) return 'different-workspace'
    return marketplaceSkillReadiness(runtimeSkills, record.artifact.location, names)
  }

  const refresh = useCallback(async (showSpinner = false): Promise<void> => {
    if (showSpinner && !readMarketplaceHubCache()?.entries.length) setLoading(true)
    const revision = ++refreshRevision.current
    const credentialRevision = ++credentialRefreshRevision.current
    // Protected storage can await a system prompt. Local catalogs remain
    // usable while per-source credential statuses arrive independently.
    void window.workwise.listCatalogCredentialStatuses().then(statuses => {
      if (credentialRevision === credentialRefreshRevision.current) setCatalogCredentials(statuses)
    }).catch(() => {
      if (credentialRevision === credentialRefreshRevision.current) setNotice({
        tone: 'info',
        message: text('pluginUnifiedPartialOffline', 'Featured catalog remains available offline while some online sources are unavailable.')
      })
    })
    // Commit fast offline catalog & local skills progressively as each IPC
    // settles so Featured Skills never flash empty while waiting on slower
    // runtime/update probes (especially on fresh Windows machines).
    const sourcesPromise = window.workwise.listCatalogSources().then((value) => {
      if (revision === refreshRevision.current) {
        setSources(value)
        patchMarketplaceHubCache({ sources: value })
      }
      return value
    })
    const catalogPromise = window.workwise.listCatalogPackages().then((value) => {
      if (revision === refreshRevision.current) {
        setEntries(value.packages)
        patchMarketplaceHubCache({ entries: value.packages })
      }
      return value
    })
    const packagesPromise = window.workwise.listInstalledPlugins().then((value) => {
      if (revision === refreshRevision.current) {
        setInstalledPackages(value)
        patchMarketplaceHubCache({ installedPackages: value })
      }
      return value
    })
    const diagnosticsPromise = (window.workwise.listPluginUpdateDiagnostics?.() ?? Promise.resolve([])).then((value) => {
      if (revision === refreshRevision.current) {
        setUpdateDiagnostics(value)
        patchMarketplaceHubCache({ updateDiagnostics: value })
      }
      return value
    })
    const serversPromise = window.workwise.listMcpServers(workspaceRoot || undefined).then((value) => {
      if (revision === refreshRevision.current) {
        setMcpServers(value)
        patchMarketplaceHubCache({ mcpServers: value })
      }
      return value
    })
    const skillsPromise = window.workwise.listSkills(workspaceRoot || undefined).then((value) => {
      if (revision === refreshRevision.current && value?.ok) {
        setSkills(value.skills)
        setSkillCount(value.skills.length)
        setSkillValidationErrors(value.validationErrors)
        patchMarketplaceHubCache({ skills: value.skills, skillValidationErrors: value.validationErrors })
      }
      return value
    })
    const runtimeSkillsPromise = window.workwise.runtimeRequest?.(
      `/v1/skills?${new URLSearchParams({ scope: 'available', workspace: workspaceRoot })}`, 'GET'
    )
    const results = await Promise.allSettled([
      sourcesPromise,
      catalogPromise,
      packagesPromise,
      diagnosticsPromise,
      serversPromise,
      skillsPromise,
      runtimeSkillsPromise
    ])
    if (revision !== refreshRevision.current) return
    const [sourcesResult, catalogResult, packagesResult, diagnosticsResult, serversResult, skillsResult, runtimeSkillsResult] = results
    const failures: string[] = []
    if (sourcesResult.status === 'rejected') failures.push('sources')
    if (catalogResult.status === 'rejected') failures.push('catalog')
    if (packagesResult.status === 'rejected') failures.push('installed')
    if (diagnosticsResult.status === 'rejected') failures.push('diagnostics')
    if (serversResult.status === 'rejected') failures.push('mcp')
    setSkillSnapshot({
      workspace: workspaceRoot,
      snapshot: runtimeSkillsResult.status === 'fulfilled' ? readMarketplaceSkillSnapshot(runtimeSkillsResult.value) : undefined
    })
    if (skillsResult.status === 'rejected') {
      failures.push('skills')
    }
    const catalog = catalogResult.status === 'fulfilled' ? catalogResult.value : null
    const diagnostics = diagnosticsResult.status === 'fulfilled' ? diagnosticsResult.value : []
    const blocked = diagnostics.filter((item) => item.state === 'unavailable')
    const hasCatalog = catalogResult.status === 'fulfilled' && catalogResult.value.packages.length > 0
    if (failures.length > 0) {
      setNotice({
        tone: hasCatalog ? 'info' : 'error',
        message: hasCatalog
          ? text('pluginUnifiedPartialOffline', 'Featured catalog remains available offline while some online sources are unavailable.')
          : text('pluginUnifiedCatalogUnavailable', 'The plugin catalog is temporarily unavailable. Try again later.')
      })
    } else if (catalog?.conflicts.length) {
      setNotice({
        tone: 'info',
        message: text('pluginUnifiedCatalogConflicts', '{{count}} package name conflicts are isolated by source.', { count: catalog.conflicts.length })
      })
    } else if (blocked.length > 0) {
      setNotice({
        tone: 'info',
        message: text('pluginUnifiedUpdateDiagnostics', '{{count}} installed plugins need attention before updating: {{packages}}.', { count: blocked.length, packages: blocked.map((item) => item.packageId).join(', ') })
      })
    }
    setLoading(false)
  }, [text, workspaceRoot])

  const recheckSkillRuntime = async (enable: boolean): Promise<void> => {
    setCheckingRuntimeSkills(true)
    try {
      await window.workwise.refreshSkills(workspaceRoot || undefined, enable ? { enable: true } : undefined)
      setNotice(null)
    } catch {
      setNotice({ tone: 'info', message: skillRuntimeLabel('unavailable', text) })
    } finally {
      await refresh()
      setCheckingRuntimeSkills(false)
    }
  }

  useEffect(() => {
    void refresh(true)
  }, [refresh])

  useEffect(() => window.workwise.onSkillsChanged(() => {
    void Promise.allSettled([
      window.workwise.listSkills(workspaceRoot || undefined),
      window.workwise.listInstalledPlugins(),
      window.workwise.runtimeRequest?.(
        `/v1/skills?${new URLSearchParams({ scope: 'available', workspace: workspaceRoot })}`, 'GET'
      )
    ]).then(([skillsResult, packagesResult, runtimeSkillsResult]) => {
      if (skillsResult.status === 'fulfilled' && skillsResult.value?.ok) {
        setSkills(skillsResult.value.skills)
        setSkillCount(skillsResult.value.skills.length)
        setSkillValidationErrors(skillsResult.value.validationErrors)
      }
      if (packagesResult.status === 'fulfilled') {
        setInstalledPackages(packagesResult.value)
      }
      if (runtimeSkillsResult.status === 'fulfilled') {
        setSkillSnapshot({
          workspace: workspaceRoot,
          snapshot: readMarketplaceSkillSnapshot(runtimeSkillsResult.value)
        })
      }
    }).catch(() => undefined)
  }), [workspaceRoot])

  // Keep Plugins, Skills, and Connectors strictly mutually exclusive:
  // - Connectors own productType==='connector' and NATIVE_CONNECTOR_PACKAGE_IDS
  //   (Lark / DingTalk / BrowserSkill / CUA Driver).
  // - Skills own all non-connector packages that ship a skill component.
  // - Plugins own all remaining standalone tools, CLIs, and utilities.
  const pluginEntries = useMemo(
    () => entries.filter((entry) =>
      productType(entry.package) !== 'connector' &&
      !hasSkillComponent(entry.package) &&
      !NATIVE_CONNECTOR_PACKAGE_IDS.has(entry.package.id)
    ),
    [entries]
  )
  const categories = useMemo(() => {
    const available = new Set(
      pluginEntries
        .flatMap((entry) => [marketplaceCollection(entry.package)])
    )
    return [
      ...MARKETPLACE_CATEGORY_ORDER.filter((category) => available.delete(category)),
      ...[...available].sort()
    ]
  }, [pluginEntries])
  const visibleEntries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return pluginEntries.filter((entry) => {
      const item = entry.package
      const record = installed.get(item.id)
      const server = installedServerForPackage(item, mcpServers)
      const added = isInstalled(item, installed, mcpServers)
      if (sourceAudience(sourceMap.get(entry.sourceId), entry.sourceId) !== audienceFilter) return false
      if (sourceFilter !== 'all' && entry.sourceId !== sourceFilter) return false
      if (categoryFilter !== 'all' && marketplaceCollection(item) !== categoryFilter) return false
      if (statusFilter === 'recommended' && !isFeaturedPackage(item) && item.tier !== 'recommended') return false
      if (statusFilter === 'installed' && !added) return false
      if (statusFilter === 'updates' && !hasUpdate(item, record, entry.reviewSha256, diagnosticMap.get(item.id))) return false
      if (statusFilter === 'configuration' && !needsConfiguration(item, record, server)) return false
      if (!needle) return true
      return [
        packageDisplayName(item, text),
        packageDisplaySummary(item, text),
        item.publisher.name,
        item.id,
        sourceLabel(sourceMap.get(entry.sourceId), entry.sourceId, text),
        ...componentTypes(item),
        ...(item.categories ?? []),
        ...(item.collections ?? []),
        item.productType ?? ''
      ].some((value) => value.toLowerCase().includes(needle))
    }).sort((left, right) => {
      const leftInstalled = isInstalled(left.package, installed, mcpServers) ? 0 : 1
      const rightInstalled = isInstalled(right.package, installed, mcpServers) ? 0 : 1
      if (leftInstalled !== rightInstalled) return leftInstalled - rightInstalled
      if (left.package.tier !== right.package.tier) return left.package.tier === 'recommended' ? -1 : 1
      return left.package.name.localeCompare(right.package.name)
    })
  }, [diagnosticMap, audienceFilter, categoryFilter, pluginEntries, installed, mcpServers, query, sourceFilter, sourceMap, statusFilter, text])

  const installedEntries = useMemo(
    () => pluginEntries.filter((entry) => isInstalled(entry.package, installed, mcpServers)),
    [pluginEntries, installed, mcpServers]
  )
  const connectorEntries = useMemo(() => entries.filter(entry => productType(entry.package) === 'connector'), [entries])
  const skillCatalogEntries = useMemo(() => entries.filter(entry => {
    if (NATIVE_CONNECTOR_PACKAGE_IDS.has(entry.package.id)) return false
    if (productType(entry.package) === 'connector') return false
    if (!entry.package.components.some(component => component.type === 'skill')) return false
    const needle = query.trim().toLowerCase()
    return !needle || [packageDisplayName(entry.package, text), packageDisplaySummary(entry.package, text), entry.package.id]
      .some(value => value.toLowerCase().includes(needle))
  }), [entries, query, text])

  const statusCounts = useMemo<Record<StatusFilter, number>>(() => {
    const scoped = pluginEntries.filter((entry) => {
      if (sourceAudience(sourceMap.get(entry.sourceId), entry.sourceId) !== audienceFilter) return false
      return sourceFilter === 'all' || entry.sourceId === sourceFilter
    })
    return {
      recommended: scoped.filter((entry) => isFeaturedPackage(entry.package) || entry.package.tier === 'recommended').length,
      all: scoped.length,
      installed: scoped.filter((entry) => isInstalled(entry.package, installed, mcpServers)).length,
      updates: scoped.filter((entry) => hasUpdate(
        entry.package,
        installed.get(entry.package.id),
        entry.reviewSha256,
        diagnosticMap.get(entry.package.id)
      )).length,
      configuration: scoped.filter((entry) => needsConfiguration(
        entry.package,
        installed.get(entry.package.id),
        installedServerForPackage(entry.package, mcpServers)
      )).length
    }
  }, [diagnosticMap, audienceFilter, pluginEntries, installed, mcpServers, sourceFilter, sourceMap])

  const visibleEntryGroups = useMemo(() => {
    const showFeatured = categoryFilter === 'all' && statusFilter === 'recommended' && !query.trim()
    const showEngineering = showFeatured && audienceFilter === 'official' && sourceFilter === 'all'
    const groupedEntries = showEngineering ? visibleEntries.filter(entry => !ENGINEERING_FEATURED_PACKAGE_IDS.some(id => id === entry.package.id)) : visibleEntries
    const preferred = showFeatured
      ? groupedEntries.filter((entry) => isFeaturedPackage(entry.package))
      : []
    const featured = preferred.length ? preferred : showFeatured ? groupedEntries.slice(0, 2) : []
    const featuredKeys = new Set(featured.map(packageKey))
    const grouped = new Map<string, MarketplaceCatalogPackageEntryV1[]>()
    for (const entry of groupedEntries.filter((entry) => !featuredKeys.has(packageKey(entry)))) {
      const category = marketplaceCollection(entry.package)
      const group = grouped.get(category) ?? []
      group.push(entry)
      grouped.set(category, group)
    }
    const order = [
      ...MARKETPLACE_CATEGORY_ORDER,
      ...[...grouped.keys()].filter((category) => !MARKETPLACE_CATEGORY_ORDER.includes(
        category as typeof MARKETPLACE_CATEGORY_ORDER[number]
      )).sort()
    ]
    const categoryGroups = order.flatMap((category) => {
      const packages = grouped.get(category)
      return packages?.length ? [{ category, packages }] : []
    })
    return featured.length ? [{ category: 'featured', packages: featured }, ...categoryGroups] : categoryGroups
  }, [audienceFilter, sourceFilter, categoryFilter, query, statusFilter, visibleEntries])

  const duplicateSkillNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const skill of skills) {
      const name = (skill.name || skill.id).trim().toLowerCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name))
  }, [skills])

  const invalidSkillRoots = useMemo(
    () => new Set(skillValidationErrors.map((item) => item.root)),
    [skillValidationErrors]
  )

  const skillGroupCounts = useMemo<SkillGroupCounts>(() => ({
    workwise: skills.filter((skill) => skillMatchesGroup(skill, 'workwise', invalidSkillRoots, duplicateSkillNames)).length,
    personal: skills.filter((skill) => skillMatchesGroup(skill, 'personal', invalidSkillRoots, duplicateSkillNames)).length,
    project: skills.filter((skill) => skillMatchesGroup(skill, 'project', invalidSkillRoots, duplicateSkillNames)).length,
    integrations: skills.filter((skill) => skillMatchesGroup(skill, 'integrations', invalidSkillRoots, duplicateSkillNames)).length,
    attention: skills.filter((skill) => skillMatchesGroup(skill, 'attention', invalidSkillRoots, duplicateSkillNames)).length
  }), [duplicateSkillNames, invalidSkillRoots, skills])

  const matchingSkills = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle && skillFilter === 'overview') return []
    return skills.filter((skill) => {
      if (skillFilter !== 'overview' && !skillMatchesGroup(
        skill,
        skillFilter,
        invalidSkillRoots,
        duplicateSkillNames
      )) return false
      if (!needle) return true
      return [skill.name, skill.id, skill.description ?? '', skill.root, skill.scope, skill.source?.type ?? '']
        .some((value) => value.toLowerCase().includes(needle))
    }).sort((left, right) => {
      const leftInvalid = invalidSkillRoots.has(left.root) ? 1 : 0
      const rightInvalid = invalidSkillRoots.has(right.root) ? 1 : 0
      if (leftInvalid !== rightInvalid) return leftInvalid - rightInvalid
      return (left.name || left.id).localeCompare(right.name || right.id)
    })
  }, [duplicateSkillNames, invalidSkillRoots, query, skillFilter, skills])

  const visibleSkills = useMemo(
    () => matchingSkills.slice(0, SKILL_RESULT_LIMIT),
    [matchingSkills]
  )

  const selected = entries.find((entry) => packageKey(entry) === selectedKey) ?? visibleEntries[0]

  useEffect(() => {
    if (!selectedKey && visibleEntries[0]) setSelectedKey(packageKey(visibleEntries[0]))
  }, [selectedKey, visibleEntries])

  const openPrepared = useCallback((value: PreparedPluginImportV1): void => {
    const current = installed.get(value.package.id)
    setPrepared(value)
    setPermissions(reviewedPermissions(value.package, current))
    setScope(current?.scope === 'workspace' ? 'workspace' : 'user')
    setImportOpen(false)
    setDetailsOpen(false)
  }, [installed])

  const prepareCatalog = async (entry: MarketplaceCatalogPackageEntryV1): Promise<void> => {
    const key = packageKey(entry)
    setBusy(key)
    setNotice(null)
    try {
      openPrepared(await window.workwise.prepareCatalogPlugin({
        sourceId: entry.sourceId,
        packageId: entry.package.id
      }))
    } catch (error) {
      setNotice({ tone: 'error', message: friendlyMarketplaceError(
        error instanceof Error ? error.message : String(error), t, marketplacePackageDelivery(entry.package)
      ) })
    } finally {
      setBusy('')
    }
  }

  const importPackage = async (mode: 'file' | 'directory'): Promise<void> => {
    setBusy(`import:${mode}`)
    setNotice(null)
    try {
      const picked = await window.workwise.pickPluginPackage(mode)
      if (picked.canceled || !picked.path) return
      const lower = picked.path.toLowerCase()
      const format = mode === 'directory'
        ? 'codex'
        : lower.endsWith('.rwplug')
          ? 'rwplug'
          : lower.endsWith('.monitorpack')
            ? 'monitorpack'
            : lower.endsWith('.mcpb')
              ? 'mcpb'
              : 'wwx'
      openPrepared(await window.workwise.preparePluginImport({ sourcePath: picked.path, format }))
    } catch (error) {
      setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
    } finally {
      setBusy('')
    }
  }

  const closePrepared = async (): Promise<void> => {
    const current = prepared
    setPrepared(null)
    if (current) await window.workwise.cancelPluginImport(current.id).catch(() => undefined)
  }

  const installPrepared = async (): Promise<void> => {
    if (!prepared) return
    setBusy(`prepared:${prepared.id}`)
    try {
      const current = installed.get(prepared.package.id)
      const diagnostic = diagnosticMap.get(prepared.package.id)
      const permissionOnlyUpdate =
        current?.version === prepared.package.version &&
        prepared.format === 'catalog' &&
        diagnostic?.state !== 'runtime-drift'
      let skillRuntime: MarketplaceSkillReadiness | undefined
      if (permissionOnlyUpdate) {
        await window.workwise.updatePluginPermissions({
          packageId: prepared.package.id,
          expectedCurrentVersion: current.version,
          reviewSha256: prepared.reviewSha256,
          ...(scope === 'user' && current.scope === 'workspace'
            ? { scope: 'user' as const }
            : current.workspaceRoot
              ? { workspaceRoot: current.workspaceRoot }
              : {}),
          permissions: prepared.package.permissions.map((permission): InstalledPackagePermissionV1 => ({
            permissionId: permission.id,
            decision: permissions[permission.id] ? 'granted' : 'denied'
          })),
          idempotencyKey: uuid()
        })
      } else {
        const installWorkspace = current?.workspaceRoot ?? workspaceRoot
        const receipt = await window.workwise.installPreparedPlugin({
          preparedId: prepared.id,
          reviewSha256: prepared.reviewSha256,
          expectedCurrentVersion: current?.version ?? null,
          scope,
          ...(scope === 'workspace' && installWorkspace ? { workspaceRoot: installWorkspace } : {}),
          permissions: prepared.package.permissions.map((permission): InstalledPackagePermissionV1 => ({
            permissionId: permission.id,
            decision: permissions[permission.id] ? 'granted' : 'denied'
          })),
          idempotencyKey: uuid()
        })
        skillRuntime = receipt.skillRuntime
      }
      await window.workwise.cancelPluginImport(prepared.id).catch(() => false)
      setPrepared(null)
      const name = packageDisplayName(prepared.package, text)
      const fromMirror = prepared.format === 'catalog' && marketplacePackageDelivery(prepared.package) === 'railwise'
      const confirmation = permissionOnlyUpdate
        ? text('pluginUnifiedPermissionsUpdated', '{{name}} permissions updated.', { name })
        : fromMirror && !marketplaceHasBundledPayload(prepared.package)
          ? text('pluginDeliveryRailWiseInstalled', '{{name}} was downloaded from RailWise, verified, and installed.', { name })
          : text('pluginUnifiedInstalled', '{{name}} installed.', { name })
      setNotice({
        tone: skillRuntime && skillRuntime !== 'loaded' ? 'info' : 'success',
        message: skillRuntime && skillRuntime !== 'loaded'
          ? `${confirmation} ${skillRuntimeLabel(skillRuntime, text)}`
          : confirmation
      })
      if (typeof window.workwise.refreshSkills === 'function') {
        await window.workwise.refreshSkills(workspaceRoot || undefined).catch(() => undefined)
      }
      await refresh()
    } catch (error) {
      await refresh()
      setNotice({ tone: 'error', message: friendlyMarketplaceError(
        error instanceof Error ? error.message : String(error), t, marketplacePackageDelivery(prepared.package)
      ) })
    } finally {
      setBusy('')
    }
  }

  const promoteToGlobal = async (
    entry: MarketplaceCatalogPackageEntryV1,
    record: InstalledPackageV1
  ): Promise<void> => {
    if (record.scope !== 'workspace') return
    setBusy(`promote:${record.packageId}`)
    setNotice(null)
    try {
      await window.workwise.updatePluginPermissions({
        packageId: record.packageId,
        expectedCurrentVersion: record.version,
        reviewSha256: record.reviewSha256,
        scope: 'user',
        permissions: record.permissions,
        idempotencyKey: uuid()
      })
      if (typeof window.workwise.refreshSkills === 'function') {
        await window.workwise.refreshSkills(workspaceRoot || undefined).catch(() => undefined)
      }
      const name = packageDisplayName(entry.package, text)
      setNotice({
        tone: 'success',
        message: text('pluginPromotedGlobalNotice', '{{name}} is now enabled across all workspaces.', { name })
      })
      await refresh()
    } catch (error) {
      setNotice({
        tone: 'error',
        message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t)
      })
    } finally {
      setBusy('')
    }
  }

  const rollback = async (record: InstalledPackageV1): Promise<void> => {
    setBusy(`rollback:${record.packageId}`)
    try {
      const receipt = await window.workwise.rollbackPlugin({
        packageId: record.packageId,
        expectedCurrentVersion: record.version,
        idempotencyKey: uuid()
      })
      setNotice(receipt.skillRuntime && receipt.skillRuntime !== 'loaded'
        ? { tone: 'info', message: `${record.packageId} · ${skillRuntimeLabel(receipt.skillRuntime, text)}` }
        : { tone: 'success', message: text('pluginUnifiedRolledBack', '{{name}} rolled back.', { name: record.packageId }) })
      await refresh()
    } catch (error) {
      setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
    } finally {
      setBusy('')
    }
  }

  const connectRemote = async (item: MarketplacePackageV1): Promise<void> => {
    if (item.id === 'github-mcp') {
      setViewMode('connectors'); setDetailsOpen(false); setGithubOpen(true)
      return
    }
    const component = item.components.find((candidate) =>
      candidate.type === 'mcp' && candidate.runtime.kind === 'remote'
    )
    if (!component || component.type !== 'mcp' || component.runtime.kind !== 'remote') return
    setBusy(`connect:${item.id}`)
    try {
      const existing = installedServerForPackage(item, mcpServers)
      const saved = await window.workwise.saveMcpServer({
        config: {
          id: item.id,
          name: item.name,
          scope: 'global',
          transport: 'http',
          url: component.runtime.endpoint,
          timeoutMs: 30_000,
          source: 'managed-tool',
          ...(item.auth.type === 'oauth'
            ? {
                oauth: {
                  resource: component.runtime.oauthResource ?? component.runtime.endpoint,
                  redirectUri: 'http://127.0.0.1:17864/oauth/callback',
                  scopes: item.auth.scopes ?? []
                }
              }
            : {}),
          toolPolicy: {},
          enabled: true,
          revision: existing?.revision
        },
        expectedRevision: existing?.revision ?? 0,
        idempotencyKey: uuid()
      })
      if (item.auth.type === 'oauth') {
        const authorization = await window.workwise.authorizeMcpServer({
          serverId: saved.id,
          useLocalCallback: true
        })
        if (authorization.authorizationUrl && authorization.authorizationState) {
          setOauth({
            serverId: saved.id,
            state: authorization.authorizationState,
            url: authorization.authorizationUrl,
            code: '',
            callback: authorization.authorizationCallback ?? 'manual'
          })
          await window.workwise.openExternal(authorization.authorizationUrl)
          if (authorization.authorizationCallback === 'loopback') {
            const result = await window.workwise.waitForMcpAuthorization(
              saved.id,
              authorization.authorizationState
            )
            if (result.state !== 'connected' || !result.authorized) {
              throw new Error(result.message || 'OAuth authorization failed.')
            }
            setOauth(null)
          } else {
            setNotice({ tone: 'info', message: authorization.message || text('pluginUnifiedOauthTitle', 'Complete authorization') })
            await refresh()
            return
          }
        }
      }
      // Saving a server is configuration, not a successful remote connection or an authorization check.
      setNotice({ tone: 'info', message: text('settings:pluginConfiguredUnverified', 'Configured · verification pending') })
      await refresh()
    } catch (error) {
      setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
    } finally {
      setBusy('')
    }
  }

  const finishOauth = async (): Promise<void> => {
    if (!oauth?.code.trim()) return
    setBusy(`oauth:${oauth.serverId}`)
    try {
      const result = await window.workwise.authorizeMcpServer({
        serverId: oauth.serverId,
        state: oauth.state,
        authorizationCode: oauth.code.trim()
      })
      if (result.state !== 'connected' || !result.authorized) throw new Error(result.message || 'OAuth authorization failed.')
      setOauth(null)
      setNotice({ tone: 'success', message: text('pluginUnifiedAuthorized', 'Authorization completed.') })
      await refresh()
    } catch (error) {
      setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
    } finally {
      setBusy('')
    }
  }

  const installEngineeringSkill = async (id: string): Promise<void> => {
    setBusy(`skill:${id}`)
    try {
      const result = await window.workwise.installBundledSkill('railwise:global-skills', { id })
      if (!result.ok) throw new Error(result.message)
      await refresh()
      setNotice({ tone: 'success', message: text('engineeringSkillInstalled', 'Skill installed and available for task selection.') })
    } catch (error) { setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) }) }
    finally { setBusy('') }
  }

  const invokePrimaryAction = async (entry: MarketplaceCatalogPackageEntryV1): Promise<void> => {
    const item = entry.package
    if (item.availability.status === 'unavailable') {
      if (isHttpUrl(item.source.location)) await window.workwise.openExternal(item.source.location)
      return
    }
    const diagnostic = diagnosticMap.get(item.id)
    if (diagnostic?.state === 'unavailable') {
      setSelectedKey(packageKey(entry))
      setDetailsOpen(true)
      return
    }
    if (isCatalogInstallable(item)) {
      await prepareCatalog(entry)
      return
    }
    if (item.components.some((component) => component.type === 'mcp' && component.runtime.kind === 'remote') &&
        item.availability.status === 'available') {
      await connectRemote(item)
      return
    }
    if (isHttpUrl(item.source.location)) await window.workwise.openExternal(item.source.location)
  }

  return (
    <div className="plugin-marketplace-shell ds-no-drag ds-opaque-work-surface flex h-full min-h-0 flex-col bg-ds-main text-ds-ink">
      <header className="shrink-0 bg-ds-card">
        <div className="ds-drag flex h-12 flex-nowrap items-center gap-3 border-b border-ds-border-muted px-3.5">
          <div
            className={`flex min-w-0 items-center gap-2 ${
              leftSidebarCollapsed && onToggleLeftSidebar ? 'ds-window-controls-safe-inset' : ''
            }`}
          >
            {leftSidebarCollapsed && onToggleLeftSidebar ? (
              <SidebarTitlebarToggleButton
                onClick={onToggleLeftSidebar}
                title={t('sidebarExpand')}
                ariaLabel={t('sidebarExpand')}
              />
            ) : null}
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <LayoutGrid className="h-3.5 w-3.5" />
            </span>
            <h1 className="plugin-hub-title-text truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">
              {text('connectorHubHeading', 'Skills & connectors')}
            </h1>
          </div>

          <div role="tablist" aria-label={text('connectorHubSections', 'Skills and connector sections')} className="ds-no-drag flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5">
            {([
              ['skills', text('pluginUnifiedSkillsTab', 'Skills')],
              ['plugins', text('pluginUnifiedPluginsTab', 'Plugins')],
              ['connectors', text('connectorHubTab', 'Connectors')]
            ] as Array<[MarketplaceView, string]>).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                data-testid={`plugins-tab-${value}`}
                aria-selected={viewMode === value}
                onClick={() => {
                  setViewMode(value)
                  setQuery('')
                  setDetailsOpen(false)
                  if (value === 'skills') setSkillFilter('overview')
                }}
                className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition ${viewMode === value ? 'bg-ds-card text-ds-ink shadow-2xs ring-1 ring-ds-border-muted/80' : 'text-ds-muted hover:text-ds-ink'}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ds-no-drag ml-auto flex shrink-0 items-center gap-1.5">
            {viewMode === 'plugins' ? <IconButton
              label={text('pluginUnifiedFilters', 'Filters')}
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </IconButton> : null}
            <IconButton
              label={text('pluginUnifiedSources', 'Catalog sources')}
              onClick={() => setSourcesOpen(true)}
            >
              <Settings2 className="h-4 w-4" />
            </IconButton>
            <IconButton label={text('pluginUnifiedRefresh', 'Refresh')} onClick={() => { void refresh(true); setConnectionRefresh(value => value + 1) }} disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </IconButton>
            <button
              type="button"
              onClick={() => viewMode === 'connectors' ? openSettings('mcp') : setImportOpen(true)}
              title={viewMode === 'connectors' ? text('connectorHubCustom', 'Custom connector') : text('pluginUnifiedAddPlugin', 'Add plugin')}
              aria-label={viewMode === 'connectors' ? text('connectorHubCustom', 'Custom connector') : text('pluginUnifiedAddPlugin', 'Add plugin')}
              className="plugin-hub-cta-btn inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
            >
              {viewMode === 'connectors' ? <Plus className="h-3.5 w-3.5 shrink-0" /> : <Import className="h-3.5 w-3.5 shrink-0" />}
              <span className="plugin-hub-cta-label">
                {viewMode === 'connectors' ? text('connectorHubCustom', 'Custom connector') : text('pluginUnifiedAddPlugin', 'Add plugin')}
              </span>
              {viewMode !== 'connectors' ? <ChevronDown className="h-3 w-3 shrink-0 opacity-80" /> : null}
            </button>
          </div>
        </div>

        <div className="border-b border-ds-border-muted bg-ds-card px-5 py-3 md:px-7">
          <div className={`grid gap-2 ${viewMode !== 'skills' ? '' : 'plugin-hub-filter-bar'}`}>
            <label className="relative min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ds-faint" />
              <input
                data-testid="plugins-search-input"
                aria-label={viewMode === 'skills'
                  ? text('pluginUnifiedSearchSkills', 'Search indexed Skills by name or capability')
                  : viewMode === 'connectors' ? text('connectorHubSearch', 'Search connectors')
                  : text('pluginUnifiedSearch', 'Search plugins, publishers, and capabilities')}
                value={query}
                onChange={(event) => {
                  const value = event.target.value
                  setQuery(value)
                  if (viewMode === 'plugins' && value.trim() && statusFilter === 'recommended') {
                    setStatusFilter('all')
                  }
                }}
                placeholder={viewMode === 'skills'
                  ? text('pluginUnifiedSearchSkills', 'Search indexed Skills by name or capability')
                  : viewMode === 'connectors' ? text('connectorHubSearch', 'Search connectors')
                  : text('pluginUnifiedSearch', 'Search plugins, publishers, and capabilities')}
                className="h-9 w-full rounded-lg border border-ds-border bg-ds-main/60 pl-9 pr-3 text-[13px] outline-none transition focus:border-accent/50 focus:bg-ds-card focus:ring-1 focus:ring-accent/30"
              />
            </label>
            {viewMode !== 'skills' ? null : (
              <div className="flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-subtle/60 px-3 text-[12px] font-medium text-ds-muted">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
                {text('pluginUnifiedSkillsRootCount', '{{count}} Skills indexed', { count: skills.length })}
              </div>
            )}
          </div>

        {viewMode === 'skills' ? (() => {
          const discoverTotal = OPTIONAL_ENGINEERING_SKILLS.length +
            skillCatalogEntries.filter(entry => !OPTIONAL_ENGINEERING_SKILLS.some(skill => skill.id === entry.package.id)).length
          return (
            <div className="mt-3 flex items-center justify-between gap-3 border-b border-ds-border">
              <div
                className="flex min-w-0 items-center gap-1"
                role="tablist"
                data-testid="skills-subview-tabs"
                aria-label={text('pluginSkillsSubtabsLabel', 'Skills view')}
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="skills-subtab-discover"
                  aria-selected={skillsSubView === 'discover'}
                  onClick={() => setSkillsSubView('discover')}
                  className={`h-9 shrink-0 whitespace-nowrap border-b-2 px-2.5 text-[12px] font-medium transition ${
                    skillsSubView === 'discover' ? 'border-accent text-ds-ink' : 'border-transparent text-ds-muted hover:text-ds-ink'
                  }`}
                >
                  {text('connectorHubSkillCatalog', 'Discover skills')} <span className="text-[11px] text-ds-faint">{discoverTotal}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="skills-subtab-installed"
                  aria-selected={skillsSubView === 'installed'}
                  onClick={() => setSkillsSubView('installed')}
                  className={`h-9 shrink-0 whitespace-nowrap border-b-2 px-2.5 text-[12px] font-medium transition ${
                    skillsSubView === 'installed' ? 'border-accent text-ds-ink' : 'border-transparent text-ds-muted hover:text-ds-ink'
                  }`}
                >
                  {text('pluginFilterInstalled', 'Installed')} <span className="text-[11px] text-ds-faint">{skills.length}</span>
                </button>
              </div>
            </div>
          )
        })() : null}

        {viewMode === 'plugins' ? <>
          <InstalledPluginStrip entries={installedEntries} text={text} onSelect={(entry) => {
            setSelectedKey(packageKey(entry))
            setDetailsOpen(true)
          }} />
          <div className="mt-3 flex items-center justify-between gap-3 border-b border-ds-border">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={text('pluginUnifiedStatus', 'Plugin status')}>
              {([
                ['recommended', text('pluginUnifiedFeatured', 'Featured')],
                ['all', text('pluginUnifiedAllPlugins', 'All plugins')],
                ['installed', text('pluginFilterInstalled', 'Installed')],
                ['updates', text('pluginUnifiedUpdates', 'Updates')],
                ['configuration', text('pluginUnifiedNeedsConfig', 'Needs configuration')]
              ] as Array<[StatusFilter, string]>).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === value}
                  onClick={() => setStatusFilter(value)}
                  className={`h-9 shrink-0 whitespace-nowrap border-b-2 px-2.5 text-[12px] font-medium transition ${statusFilter === value ? 'border-accent text-ds-ink' : 'border-transparent text-ds-muted hover:text-ds-ink'}`}
                >
                  {label} <span className="text-[11px] text-ds-faint">{statusCounts[value]}</span>
                </button>
              ))}
            </div>
            <span className="plugin-hub-catalog-count shrink-0 whitespace-nowrap pb-2 text-[11px] text-ds-faint">
              {text('pluginUnifiedCatalogCount', '{{featured}} featured · {{total}} total', {
                featured: statusCounts.recommended,
                total: statusCounts.all
              })}
            </span>
          </div>
          {filtersOpen ? (() => {
            const hasCustomSources = sources.some((source) => sourceAudience(source, source.id) !== 'official')
            const showAudienceToggle = hasCustomSources || audienceFilter !== 'official'
            return <div className={`${showAudienceToggle ? 'plugin-hub-grid-3' : 'plugin-hub-grid-2'} mt-2 gap-2 rounded-lg border border-ds-border bg-ds-subtle/40 p-2`}>
            <AccessibleSelect
              value={categoryFilter}
              onChange={setCategoryFilter}
              ariaLabel={text('pluginUnifiedCategory', 'Category')}
              testId="plugins-filter-category"
              options={[
                { value: 'all', label: text('pluginUnifiedAllCategories', 'All categories') },
                ...categories.map((category) => ({ value: category, label: marketplaceCategoryLabel(category, text) }))
              ]}
            />
            <AccessibleSelect
              value={sourceFilter}
              onChange={setSourceFilter}
              ariaLabel={text('pluginUnifiedSource', 'Source')}
              testId="plugins-filter-source"
              options={[
                { value: 'all', label: text('pluginUnifiedAllSources', 'All sources') },
                ...sources.filter((source) => source.searchable).map((source) => ({ value: source.id, label: sourceLabel(source, source.id, text) }))
              ]}
            />
            {showAudienceToggle ? <div className="flex h-9 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={text('pluginUnifiedAudience', 'Catalog audience')}>
              {([
                ['official', text('pluginAudienceOfficial', 'Official')],
                ['personal', text('pluginAudiencePersonal', 'Custom')]
              ] as Array<[AudienceFilter, string]>).map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={audienceFilter === value} onClick={() => setAudienceFilter(value)} className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-2.5 text-[11.5px] font-medium transition ${audienceFilter === value ? 'bg-ds-card text-ds-ink shadow-sm' : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'}`}>{label}</button>)}
            </div> : null}
          </div>
          })() : null}
        </> : null}
        </div>
      </header>

      {notice ? (
        <div className={`mx-5 mt-3 flex shrink-0 items-start justify-between gap-3 rounded-lg border px-3 py-2 text-[12px] ${statusTone(notice.tone)}`}>
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label={text('pluginCloseDetails', 'Close')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <main className="min-h-0 flex-1 overflow-y-auto">
        {viewMode === 'connectors' ? <ConnectorCatalog
          onInstall={entry => void invokePrimaryAction(entry)}
          entries={connectorEntries}
          query={query}
          refreshKey={connectionRefresh}
          target={connectorTarget}
          onTargetOpened={() => useChatStore.setState({ pluginConnectorTarget: null })}
          name={entry => packageDisplayName(entry.package, text)}
          summary={entry => packageDisplaySummary(entry.package, text)}
          status={entry => packageStatusLabel(entry.package, installed.get(entry.package.id), installedServerForPackage(entry.package, mcpServers), diagnosticMap.get(entry.package.id), text, entry.reviewSha256)}
          isReady={entry => {
            const server = installedServerForPackage(entry.package, mcpServers)
            const state = marketplacePackageStatus(entry.package, installed.get(entry.package.id), server, diagnosticMap.get(entry.package.id)).state
            return state === 'connection_checked'
          }}
          onDetails={entry => {
            if (entry.package.id === 'github-mcp') { setGithubOpen(true); return }
            setSelectedKey(packageKey(entry)); setDetailsOpen(true)
          }}
          onRefresh={() => refresh()}
        /> : viewMode === 'skills' ? (() => {
          const allDiscoverEntries = skillCatalogEntries.filter(
            entry => !OPTIONAL_ENGINEERING_SKILLS.some(skill => skill.id === entry.package.id)
          )
          const upstreamCommunityEntries = allDiscoverEntries.filter(
            entry => entry.package.installation.mode === 'upstream-only'
          )
          const officialDiscoverEntries = allDiscoverEntries.filter(
            entry => entry.package.installation.mode !== 'upstream-only'
          )
          const showFeaturedShelf = !query.trim() && skillCategoryFilter === 'all'
          const featuredEntries = showFeaturedShelf
            ? SKILL_FEATURED_IDS
                .map((id) => officialDiscoverEntries.find((entry) => entry.package.id === id))
                .filter((entry): entry is MarketplaceCatalogPackageEntryV1 => Boolean(entry))
            : []
          const featuredIdSet = new Set(featuredEntries.map((entry) => entry.package.id))
          const filteredOfficialEntries = officialDiscoverEntries.filter((entry) => {
            if (showFeaturedShelf && featuredIdSet.has(entry.package.id)) return false
            if (skillCategoryFilter === 'all') return true
            return skillCategoryBucket(entry.package) === skillCategoryFilter
          })
          const filteredCommunityEntries = upstreamCommunityEntries.filter((entry) => {
            if (skillCategoryFilter === 'all') return true
            return skillCategoryBucket(entry.package) === skillCategoryFilter
          })
          const localizedEngineeringSkills = OPTIONAL_ENGINEERING_SKILLS.map((skill) => ({
            ...skill,
            displayName: text(`pluginCatalogPackage_${skill.id}_name`, skill.name),
            displaySummary: text(`pluginCatalogPackage_${skill.id}_summary`, skill.summary)
          }))
          const matchingEngineeringSkills = localizedEngineeringSkills.filter((skill) => {
            if (skillCategoryFilter !== 'all' && skillCategoryFilter !== 'engineering') return false
            return !query || `${skill.displayName} ${skill.displaySummary} ${skill.name} ${skill.id}`.toLowerCase().includes(query.toLowerCase())
          })
          const showLocalInDiscover = skillsSubView === 'discover' && Boolean(query.trim()) && matchingSkills.length > 0
          const categoryPills: Array<{ id: SkillCategoryFilter; label: string }> = [
            { id: 'all', label: text('pluginSkillsCatAll', '全部') },
            { id: 'engineering', label: text('pluginSkillsCatEngineering', '工程监测') },
            { id: 'documents', label: text('pluginSkillsCatDocuments', '文档与演示') },
            { id: 'creative', label: text('pluginSkillsCatCreative', '视觉与创意') },
            { id: 'dev', label: text('pluginSkillsCatDev', '开发与效率') }
          ]
          return skillsSubView === 'installed' ? (
            <LocalSkillsList
              skills={visibleSkills}
              allSkills={skills}
              totalIndexed={skillCount}
              totalMatches={matchingSkills.length}
              filter={skillFilter}
              groupCounts={skillGroupCounts}
              query={query}
              validationErrors={skillValidationErrors}
              duplicateNames={duplicateSkillNames}
              text={text}
              onFilter={setSkillFilter}
              onRefresh={() => void refresh(true)}
              onOpenSource={(skill) => {
                const url = skillSourceUrl(skill)
                if (url) void window.workwise.openExternal(url)
              }}
            />
          ) : loading && entries.length === 0 && skills.length === 0 ? (
            <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-3 px-5 py-6 md:px-7" data-testid="skills-catalog-loading">
              <div className="flex items-center gap-2 text-[12px] text-ds-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                {text('pluginLoading', 'Loading…')}
              </div>
              <div className="plugin-hub-grid-2 gap-3">
                {[0, 1, 2, 3].map((slot) => (
                  <div key={slot} className="h-[104px] animate-pulse rounded-xl border border-ds-border bg-ds-subtle/50" />
                ))}
              </div>
            </div>
          ) : (
            <div className="pb-10">
              {/* Shelf 1: Curated Featured Picks */}
              {featuredEntries.length > 0 ? (
                <section
                  data-testid="skills-featured-section"
                  className="mx-auto w-full max-w-[1040px] px-5 pt-5 md:px-7"
                  aria-label={text('pluginSkillsFeaturedTitle', '精选推荐')}
                >
                  <div className="mb-3 flex items-baseline justify-between gap-2">
                    <div>
                      <h2 className="text-[13.5px] font-semibold text-ds-ink">{text('pluginSkillsFeaturedTitle', '精选推荐')}</h2>
                      <p className="mt-0.5 text-[11.5px] text-ds-muted">{text('pluginSkillsFeaturedDesc', '开箱即用的高频核心能力，点击「去使用」即可在对话中直接调用。')}</p>
                    </div>
                  </div>
                  <div className="plugin-hub-grid-2 gap-3">
                    {featuredEntries.map((entry) => {
                      const record = installed.get(entry.package.id)
                      const localSkill = findLocalSkillForPackage(entry.package, skills)
                      const tryPrompt = tryPromptForPackage(entry.package)
                      return (
                        <PluginRow
                          key={packageKey(entry)}
                          entry={entry}
                          installed={record}
                          localSkill={localSkill}
                          skillRuntime={runtimeStateForSkill(entry.package)}
                          diagnostic={diagnosticMap.get(entry.package.id)}
                          reviewSha256={entry.reviewSha256}
                          server={installedServerForPackage(entry.package, mcpServers)}
                          busy={busy === packageKey(entry) || busy === `promote:${entry.package.id}`}
                          featured
                          text={text}
                          onSelect={() => { setSelectedKey(packageKey(entry)); setDetailsOpen(true) }}
                          onAction={() => void invokePrimaryAction(entry)}
                          onTry={tryPrompt ? () => launchSkillInChat(tryPrompt) : undefined}
                          onPromoteGlobal={record?.scope === 'workspace' ? () => void promoteToGlobal(entry, record) : undefined}
                        />
                      )
                    })}
                  </div>
                </section>
              ) : null}

              {/* Category filter pills */}
              <div
                data-testid="skills-category-pills"
                className="mx-auto flex w-full max-w-[1040px] flex-wrap items-center gap-1.5 px-5 pt-5 md:px-7"
                role="group"
                aria-label={text('pluginSkillsCategoryFilterLabel', '按场景筛选技能')}
              >
                {categoryPills.map((pill) => {
                  const active = skillCategoryFilter === pill.id
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      data-testid={`skills-cat-${pill.id}`}
                      aria-pressed={active}
                      onClick={() => setSkillCategoryFilter(pill.id)}
                      className={`h-7 rounded-full border px-3 text-[11.5px] font-medium transition ${
                        active
                          ? 'border-accent/40 bg-accent/10 text-accent'
                          : 'border-ds-border-muted bg-ds-card text-ds-muted hover:border-ds-border hover:text-ds-ink'
                      }`}
                    >
                      {pill.label}
                    </button>
                  )
                })}
              </div>

              {/* Shelf 2: Engineering workflow skills */}
              {matchingEngineeringSkills.length > 0 ? (
                <section className="mx-auto w-full max-w-[1040px] px-5 pt-5 md:px-7" aria-label={text('engineeringSkillSelection', 'Engineering skills')}>
                  <div className="mb-2.5 flex items-center justify-between">
                    <h2 className="text-[13px] font-semibold text-ds-ink">{text('engineeringSkillSelection', 'Engineering skills')}</h2>
                    <span className="text-[11px] text-ds-faint">{matchingEngineeringSkills.length}</span>
                  </div>
                  <div className="plugin-hub-grid-2 gap-3">{matchingEngineeringSkills.map(skill => {
                    const added = skills.some(item => item.id === skill.id || item.name === skill.id)
                    const actionLabel = added ? text('pluginInstalled', 'Installed') : busy === `skill:${skill.id}` ? text('pluginInstalling', 'Installing…') : text('pluginUnifiedInstall', 'Install')
                    const tryPrompt = SKILL_TRY_PROMPTS[skill.id]?.[isZh ? 'zh' : 'en']
                    return (
                      <article key={skill.id} className="flex items-start justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-4 py-3.5 transition hover:border-accent/40 hover:shadow-xs">
                        <div className="flex min-w-0 items-start gap-3">
                          <CapabilityGlyph id={skill.id} size="lg" className="mt-0.5" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="truncate text-[13.5px] font-semibold text-ds-ink">{skill.displayName}</h3>
                              {added ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" /> : null}
                            </div>
                            <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-ds-muted">{skill.displaySummary}</p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {added && tryPrompt ? (
                            <button
                              type="button"
                              data-testid={`skill-try-${skill.id}`}
                              onClick={() => launchSkillInChat(tryPrompt)}
                              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent/35 bg-accent/10 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15"
                            >
                              {text('pluginSkillTryAction', '去使用')}
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            data-testid={`skill-action-${skill.id}`}
                            aria-label={`${actionLabel} ${skill.displayName}`}
                            disabled={added || busy === `skill:${skill.id}`}
                            onClick={() => void installEngineeringSkill(skill.id)}
                            className={`inline-flex h-8 min-w-[70px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border px-3 text-[11.5px] font-semibold transition disabled:opacity-60 ${
                              added
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-ds-border bg-ds-card text-ds-ink hover:border-accent/40 hover:bg-ds-hover'
                            }`}
                          >
                            {actionLabel}
                          </button>
                        </div>
                      </article>
                    )
                  })}</div>
                </section>
              ) : null}

              {/* Shelf 3: More curated official skills */}
              {filteredOfficialEntries.length > 0 ? (
                <section className="mx-auto w-full max-w-[1040px] px-5 pt-5 md:px-7" aria-label={text('connectorHubSkillCatalog', 'Discover skills')}>
                  <div className="mb-2.5 flex items-center justify-between">
                    <h2 className="text-[13px] font-semibold text-ds-ink">
                      {showFeaturedShelf ? text('pluginSkillsMoreTitle', '更多技能') : text('connectorHubSkillCatalog', 'Discover skills')}
                    </h2>
                    <span className="text-[11px] text-ds-faint">{filteredOfficialEntries.length}</span>
                  </div>
                  <div className="plugin-hub-grid-2 gap-3">{filteredOfficialEntries.map(entry => {
                    const record = installed.get(entry.package.id)
                    const localSkill = findLocalSkillForPackage(entry.package, skills)
                    const tryPrompt = tryPromptForPackage(entry.package)
                    return <PluginRow key={packageKey(entry)} entry={entry} installed={record} localSkill={localSkill} skillRuntime={runtimeStateForSkill(entry.package)} diagnostic={diagnosticMap.get(entry.package.id)} reviewSha256={entry.reviewSha256} server={installedServerForPackage(entry.package, mcpServers)} busy={busy === packageKey(entry) || busy === `promote:${entry.package.id}`} text={text} onSelect={() => { setSelectedKey(packageKey(entry)); setDetailsOpen(true) }} onAction={() => void invokePrimaryAction(entry)} onTry={tryPrompt ? () => launchSkillInChat(tryPrompt) : undefined} onPromoteGlobal={record?.scope === 'workspace' ? () => void promoteToGlobal(entry, record) : undefined} />
                  })}</div>
                </section>
              ) : null}

              {/* Shelf 4: Community Extensions (Pinned Upstream Sources) */}
              {filteredCommunityEntries.length > 0 ? (
                <section
                  data-testid="skills-community-upstream-section"
                  className="mx-auto w-full max-w-[1040px] px-5 pt-7 md:px-7"
                  aria-label={text('pluginCommunityUpstreamTitle', '社区扩展（外部开源源）')}
                >
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-ds-border-muted pt-5">
                    <div>
                      <h2 className="text-[13px] font-semibold text-ds-ink">{text('pluginCommunityUpstreamTitle', '社区扩展（外部开源源）')}</h2>
                      <p className="mt-0.5 text-[11.5px] text-ds-muted">{text('pluginCommunityUpstreamDesc', '由开源社区维护，安装时直接从固定版本源校验拉取，许可证与运行依赖可在详情中核对。')}</p>
                    </div>
                    <span className="text-[11px] text-ds-faint">{filteredCommunityEntries.length}</span>
                  </div>
                  <div className="plugin-hub-grid-2 gap-3">{filteredCommunityEntries.map(entry => {
                    const record = installed.get(entry.package.id)
                    const localSkill = findLocalSkillForPackage(entry.package, skills)
                    const tryPrompt = tryPromptForPackage(entry.package)
                    return <PluginRow key={packageKey(entry)} entry={entry} installed={record} localSkill={localSkill} skillRuntime={runtimeStateForSkill(entry.package)} diagnostic={diagnosticMap.get(entry.package.id)} reviewSha256={entry.reviewSha256} server={installedServerForPackage(entry.package, mcpServers)} busy={busy === packageKey(entry) || busy === `promote:${entry.package.id}`} text={text} onSelect={() => { setSelectedKey(packageKey(entry)); setDetailsOpen(true) }} onAction={() => void invokePrimaryAction(entry)} onTry={tryPrompt ? () => launchSkillInChat(tryPrompt) : undefined} onPromoteGlobal={record?.scope === 'workspace' ? () => void promoteToGlobal(entry, record) : undefined} />
                  })}</div>
                </section>
              ) : null}

              {showLocalInDiscover ? (
                <div className="mt-4 border-t border-ds-border-muted">
                  <LocalSkillsList
                    skills={visibleSkills}
                    allSkills={skills}
                    totalIndexed={skillCount}
                    totalMatches={matchingSkills.length}
                    filter={skillFilter}
                    groupCounts={skillGroupCounts}
                    query={query}
                    validationErrors={skillValidationErrors}
                    duplicateNames={duplicateSkillNames}
                    text={text}
                    onFilter={setSkillFilter}
                    onRefresh={() => void refresh(true)}
                    onOpenSource={(skill) => {
                      const url = skillSourceUrl(skill)
                      if (url) void window.workwise.openExternal(url)
                    }}
                  />
                </div>
              ) : null}
              {featuredEntries.length === 0 && matchingEngineeringSkills.length === 0 && filteredOfficialEntries.length === 0 && filteredCommunityEntries.length === 0 && !showLocalInDiscover ? (
                <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                  <Search className="h-7 w-7 text-ds-faint" />
                  <p className="mt-3 text-[14px] font-medium text-ds-ink">{text('pluginUnifiedNoLocalSkills', 'No matching local Skills.')}</p>
                </div>
              ) : null}
            </div>
          )
        })() : loading && entries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-ds-muted">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <Search className="h-7 w-7 text-ds-faint" />
            <p className="mt-3 text-[14px] font-medium">{text('pluginNoResults', 'No matching plugins.')}</p>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[1040px] px-5 pb-8 md:px-7">
            {!query && statusFilter === 'recommended' && categoryFilter === 'all' && audienceFilter === 'official' && sourceFilter === 'all' ? <section className="pt-5" aria-label={text('engineeringPluginSelection', 'Engineering essentials')}><h2 className="mb-2.5 text-[13px] font-semibold text-ds-ink">{text('engineeringPluginSelection', 'Engineering essentials')}</h2><div className="plugin-hub-grid-2 gap-3">{pluginEntries.filter(entry => ENGINEERING_FEATURED_PACKAGE_IDS.some(id => id === entry.package.id)).map(entry => <PluginRow key={packageKey(entry)} entry={entry} installed={installed.get(entry.package.id)} localSkill={findLocalSkillForPackage(entry.package, skills)} skillRuntime={runtimeStateForSkill(entry.package)} diagnostic={diagnosticMap.get(entry.package.id)} reviewSha256={entry.reviewSha256} server={installedServerForPackage(entry.package, mcpServers)} busy={busy === packageKey(entry)} text={text} onSelect={() => { setSelectedKey(packageKey(entry)); setDetailsOpen(true) }} onAction={() => void invokePrimaryAction(entry)} />)}</div></section> : null}
            {visibleEntryGroups.map((group) => (
              <section key={group.category} className="pt-5">
                <div className="mb-2.5 flex items-center justify-between">
                  <h2 className="text-[13px] font-semibold text-ds-ink">
                    {marketplaceCategoryLabel(group.category, text)}
                  </h2>
                  <span className="text-[11px] text-ds-faint">{group.packages.length}</span>
                </div>
                <div className="plugin-hub-grid-2 gap-3">
                  {group.packages.map((entry) => {
                    const record = installed.get(entry.package.id)
                    return (
                      <PluginRow
                        key={packageKey(entry)}
                        entry={entry}
                        installed={record}
                        skillRuntime={runtimeStateForSkill(entry.package)}
                        diagnostic={diagnosticMap.get(entry.package.id)}
                        reviewSha256={entry.reviewSha256}
                        server={installedServerForPackage(entry.package, mcpServers)}
                        busy={busy === packageKey(entry) || busy === `connect:${entry.package.id}` || busy === `promote:${entry.package.id}`}
                        text={text}
                        onSelect={() => {
                          setSelectedKey(packageKey(entry))
                          setDetailsOpen(true)
                        }}
                        onAction={() => void invokePrimaryAction(entry)}
                        onPromoteGlobal={record?.scope === 'workspace' ? () => void promoteToGlobal(entry, record) : undefined}
                      />
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
          )}
      </main>

      {detailsOpen && selected ? (
        <DetailsDrawer
          entry={selected}
          diagnostic={diagnosticMap.get(selected.package.id)}
          source={sourceMap.get(selected.sourceId)}
          installed={installed.get(selected.package.id)}
          localSkill={findLocalSkillForPackage(selected.package, skills)}
          skillRuntime={runtimeStateForSkill(selected.package)}
          runtimeSkills={runtimeSkills}
          checkingRuntimeSkills={checkingRuntimeSkills}
          server={installedServerForPackage(selected.package, mcpServers)}
          busy={busy}
          text={text}
          onClose={() => setDetailsOpen(false)}
          onAction={() => void invokePrimaryAction(selected)}
          onRollback={(record) => void rollback(record)}
          onPromoteGlobal={(record) => void promoteToGlobal(selected, record)}
          onRefreshSkillRuntime={(enable) => void recheckSkillRuntime(enable)}
          onOpenSource={() => {
            if (isHttpUrl(selected.package.source.location)) void window.workwise.openExternal(selected.package.source.location)
          }}
          onTryExample={(prompt) => launchSkillInChat(prompt)}
        />
      ) : null}

      {sourcesOpen ? (
        <SourceDrawer
          sources={sources}
          credentialStatuses={catalogCredentials}
          busy={busy}
          text={text}
          onClose={() => setSourcesOpen(false)}
          workspaceAvailable={Boolean(workspaceRoot)}
          onAdd={async (draft) => {
            setBusy('source:add')
            try {
              const source = await window.workwise.upsertCatalogSource(catalogSourceFromDraft(draft))
              if (source.auth.type === 'token') {
                try {
                  await window.workwise.setCatalogSourceCredential(source.id, draft.token)
                } catch (error) {
                  await window.workwise.removeCatalogSource(source.id).catch(() => undefined)
                  throw error
                }
              }
              const result = await window.workwise.syncCatalogSource(source.id)
              setNotice(catalogSyncNotice(result, source.name, text))
              await refresh()
              return true
            } catch (error) {
              setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
              return false
            } finally {
              setBusy('')
            }
          }}
          onRemove={async (source) => {
            const confirmed = await window.workwise.confirmDialog({
              message: text('pluginUnifiedRemoveSourceConfirm', 'Remove {{name}} and its cached snapshot?', { name: source.name }),
              confirmLabel: text('pluginUnifiedRemove', 'Remove'),
              cancelLabel: text('pluginUnifiedCancel', 'Cancel')
            })
            if (!confirmed) return
            setBusy(`source:${source.id}`)
            try {
              await window.workwise.removeCatalogSource(source.id)
              await refresh()
            } catch (error) {
              setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
            } finally {
              setBusy('')
            }
          }}
          onCredential={async (source, token) => {
            setBusy(`credential:${source.id}`)
            try {
              if (token.trim()) await window.workwise.setCatalogSourceCredential(source.id, token)
              else await window.workwise.clearCatalogSourceCredential(source.id)
              setNotice({
                tone: 'success',
                message: token.trim()
                  ? text('pluginUnifiedCredentialSaved', '{{name}} credential saved securely.', { name: source.name })
                  : text('pluginUnifiedCredentialCleared', '{{name}} credential cleared.', { name: source.name })
              })
              await refresh()
              return true
            } catch (error) {
              setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
              return false
            } finally {
              setBusy('')
            }
          }}
          onSync={async (source) => {
            setBusy(`source:${source.id}`)
            try {
              const result = await window.workwise.syncCatalogSource(source.id)
              setNotice(catalogSyncNotice(result, source.name, text))
              await refresh()
            } catch (error) {
              setNotice({ tone: 'error', message: friendlyMarketplaceError(error instanceof Error ? error.message : String(error), t) })
            } finally {
              setBusy('')
            }
          }}
        />
      ) : null}

      {importOpen ? (
        <Modal title={text('pluginUnifiedImportTitle', 'Import plugin')} onClose={() => setImportOpen(false)}>
          <div className="grid gap-2 sm:grid-cols-2">
            <ImportChoice
              icon={<PackageIcon className="h-5 w-5" />}
              title={text('pluginUnifiedImportArchive', 'WWX or MCPB package')}
              description={text('pluginUnifiedImportArchiveDesc', 'Choose a signed or locally reviewed package archive.')}
              busy={busy === 'import:file'}
              onClick={() => void importPackage('file')}
            />
            <ImportChoice
              icon={<FolderOpen className="h-5 w-5" />}
              title={text('pluginUnifiedImportCodex', 'Codex plugin directory')}
              description={text('pluginUnifiedImportCodexDesc', 'Review a local .codex-plugin directory before installation.')}
              busy={busy === 'import:directory'}
              onClick={() => void importPackage('directory')}
            />
          </div>
        </Modal>
      ) : null}

      {prepared ? (
        <ReviewModal
          prepared={prepared}
          selections={permissions}
          scope={scope}
          permissionUpdate={
            installed.get(prepared.package.id)?.version === prepared.package.version &&
            diagnosticMap.get(prepared.package.id)?.state !== 'runtime-drift'
          }
          workspaceAvailable={Boolean(workspaceRoot)}
          busy={busy === `prepared:${prepared.id}`}
          text={text}
          onSelection={(permissionId, value) => setPermissions((current) => ({ ...current, [permissionId]: value }))}
          onScope={setScope}
          onClose={() => void closePrepared()}
          onInstall={() => void installPrepared()}
        />
      ) : null}

      {githubOpen ? <GitHubConnectorSetup workspaceRoot={workspaceRoot || undefined} onClose={() => setGithubOpen(false)} onChanged={() => refresh()} onAdvanced={() => { setGithubOpen(false); openSettings('mcp') }} /> : null}
      {oauth ? (
        <Modal title={text('pluginUnifiedOauthTitle', 'Complete authorization')} onClose={() => {
          const current = oauth
          setOauth(null)
          if (current.callback === 'loopback') {
            void window.workwise.cancelMcpAuthorization(current.serverId, current.state)
          }
        }}>
          {oauth.callback === 'loopback' ? (
            <div className="flex items-center gap-3 text-[12px] text-ds-muted">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span>{text('pluginUnifiedOauthWaiting', 'Waiting for authorization in your browser...')}</span>
            </div>
          ) : (
            <label className="block text-[12px] font-medium text-ds-muted">
              {text('pluginUnifiedOauthCode', 'Authorization code')}
              <input
                autoFocus
                value={oauth.code}
                onChange={(event) => setOauth({ ...oauth, code: event.target.value })}
                className="mt-2 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink outline-none focus:border-accent/50"
              />
            </label>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => void window.workwise.openExternal(oauth.url)} className="h-9 rounded-lg border border-ds-border px-3 text-[12px] font-medium transition hover:bg-ds-hover">
              {text('pluginUnifiedOpenAuthorization', 'Open authorization page')}
            </button>
            {oauth.callback === 'manual' ? <button type="button" disabled={!oauth.code.trim() || busy === `oauth:${oauth.serverId}`} onClick={() => void finishOauth()} className="h-9 rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50">
              {busy === `oauth:${oauth.serverId}` ? <Loader2 className="h-4 w-4 animate-spin" /> : text('pluginUnifiedAuthorize', 'Authorize')}
            </button> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}

function LocalSkillsList({
  skills,
  allSkills,
  totalIndexed,
  totalMatches,
  filter,
  groupCounts,
  query,
  validationErrors,
  duplicateNames,
  text,
  onFilter,
  onRefresh,
  onOpenSource
}: {
  skills: SkillListItem[]
  allSkills: SkillListItem[]
  totalIndexed: number
  totalMatches: number
  filter: SkillBrowseFilter
  groupCounts: SkillGroupCounts
  query: string
  validationErrors: Array<{ root: string; message: string }>
  duplicateNames: Set<string>
  text: Text
  onFilter: (filter: SkillBrowseFilter) => void
  onRefresh: () => void
  onOpenSource: (skill: SkillListItem) => void
}): ReactElement {
  const invalidRoots = new Set(validationErrors.map((item) => item.root))
  const browsing = filter !== 'overview' || Boolean(query.trim())
  const featuredSkills = useMemo(() => {
    const candidates = allSkills.filter((skill) => skill.source?.type === 'bundled' || skill.source?.type === 'github')
    return [...candidates].sort((left, right) => {
      const leftText = `${left.id} ${left.name} ${left.description ?? ''}`.toLowerCase()
      const rightText = `${right.id} ${right.name} ${right.description ?? ''}`.toLowerCase()
      const leftRank = FEATURED_SKILL_HINTS.findIndex((hint) => leftText.includes(hint))
      const rightRank = FEATURED_SKILL_HINTS.findIndex((hint) => rightText.includes(hint))
      const normalizedLeft = leftRank < 0 ? FEATURED_SKILL_HINTS.length : leftRank
      const normalizedRight = rightRank < 0 ? FEATURED_SKILL_HINTS.length : rightRank
      if (normalizedLeft !== normalizedRight) return normalizedLeft - normalizedRight
      return (left.name || left.id).localeCompare(right.name || right.id)
    }).slice(0, 8)
  }, [allSkills])
  const filters: Array<[SkillBrowseFilter, string, number | null]> = [
    ['overview', text('pluginUnifiedSkillOverview', 'Overview'), null],
    ['workwise', text('pluginUnifiedSkillWorkWise', brand.platform, { productName: brand.platform }), groupCounts.workwise],
    ['personal', text('pluginUnifiedSkillPersonal', 'Personal'), groupCounts.personal],
    ['project', text('pluginUnifiedSkillProject', 'Project'), groupCounts.project],
    ['integrations', text('pluginUnifiedSkillIntegrations', 'Codex plugins'), groupCounts.integrations],
    ['attention', text('pluginUnifiedSkillAttention', 'Needs attention'), groupCounts.attention]
  ]
  return (
    <div className="min-h-full">
      <div className="flex items-center justify-between gap-3 border-b border-ds-border px-5 py-3 md:px-7">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-ds-ink">{text('pluginUnifiedLocalSkillsTitle', 'Local Skills')}</h2>
          <p className="mt-0.5 text-[12px] text-ds-muted">
            {text('pluginUnifiedLocalSkillsDesc', 'Indexed by source and health. Skill files remain in their original folders.')}
          </p>
        </div>
        <IconButton label={text('pluginUnifiedRefreshSkills', 'Refresh Skills')} onClick={onRefresh}>
          <RefreshCw className="h-4 w-4" />
        </IconButton>
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-ds-border px-5 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:px-7" role="tablist" aria-label={text('pluginUnifiedLocalSkillsTitle', 'Local Skills')}>
        {filters.map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={filter === value}
            onClick={() => onFilter(value)}
            className={`h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-[12px] font-medium transition ${
              filter === value ? 'bg-ds-subtle text-ds-ink' : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
          >
            {label}{count === null ? '' : ` (${count})`}
          </button>
        ))}
      </div>

      {validationErrors.length > 0 ? (
        <div className="mx-5 mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/25 dark:text-amber-100 md:mx-7">
          <div className="flex items-center gap-2 font-semibold">
            <CircleAlert className="h-4 w-4 shrink-0" />
            {text('pluginUnifiedSkillScanIssues', '{{count}} Skill roots need attention.', { count: validationErrors.length })}
          </div>
          <div className="mt-1 space-y-1 opacity-80">
            {validationErrors.slice(0, 3).map((error) => <div key={`${error.root}:${error.message}`} className="break-words">{skillValidationWarning(error.root, error.message, (key) => text(key, key))}</div>)}
          </div>
        </div>
      ) : null}

      {!browsing ? (
        <div className="px-5 pb-8 md:px-7">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-ds-border py-4">
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-ds-ink">
                {text('pluginUnifiedSkillFeaturedTitle', '精选推荐')}
              </h3>
              <p className="mt-1 text-[12px] text-ds-muted">
                {text('pluginUnifiedSkillFeaturedDesc', '从当前已索引技能中挑选适合直接开始的工作流。')}
              </p>
            </div>
            <span className="shrink-0 whitespace-nowrap text-[11px] text-ds-faint">
              {text('pluginUnifiedSkillOverviewTitle', '{{count}} Skills indexed', { count: totalIndexed })}
            </span>
          </div>
          {featuredSkills.length > 0 ? (
            <div className="plugin-hub-grid-2 gap-3 py-4">
              {featuredSkills.map((skill) => {
                const source = skill.source?.type === 'github'
                  ? `${skill.source.owner}/${skill.source.repo}`
                  : text('pluginUnifiedSkillBundled', `${brand.platform} bundled`, { productName: brand.platform })
                return (
                  <div key={`${skill.root}:${skill.id}`} className="flex min-w-0 items-start gap-3 rounded-lg border border-ds-border bg-ds-card p-3">
                    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-ds-subtle text-accent">
                      <Sparkles className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-ds-ink">{skill.name || skill.id}</div>
                      <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-ds-muted">{skill.description || skill.id}</div>
                      <div className="mt-2 text-[11px] text-ds-faint">{source}</div>
                    </div>
                    {skillSourceUrl(skill) ? (
                      <IconButton
                        label={`${text('pluginUnifiedSkillOpenSource', 'Open Skill source')} ${skill.name || skill.id}`}
                        testId={`skill-open-source-${skill.id}`}
                        onClick={() => onOpenSource(skill)}
                      >
                        <ExternalLink className="h-4 w-4" />
                      </IconButton>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex min-h-[180px] flex-col items-center justify-center px-6 text-center text-ds-muted">
              <Sparkles className="h-7 w-7 text-accent" />
              <p className="mt-3 max-w-[520px] text-[12px] leading-5">
                {text('pluginUnifiedSkillOverviewDesc', 'These Skills remain in their source folders and are not added to the curated plugin catalog.')}
              </p>
            </div>
          )}
        </div>
      ) : skills.length === 0 ? (
        <div className="flex min-h-[240px] flex-col items-center justify-center px-6 text-center text-ds-muted">
          <Sparkles className="h-7 w-7 text-ds-faint" />
          <p className="mt-3 text-[14px] font-medium">{text('pluginUnifiedNoLocalSkills', 'No matching local Skills.')}</p>
        </div>
      ) : (
        <div>
          <div className="border-b border-ds-border px-5 py-2 text-[11px] text-ds-faint md:px-7">
            {totalMatches > skills.length
              ? text('pluginUnifiedSkillResultsLimited', 'Showing {{shown}} of {{total}} matches. Narrow the search to see a specific Skill.', { shown: skills.length, total: totalMatches })
              : text('pluginUnifiedSkillResults', '{{count}} matching Skills', { count: totalMatches })}
          </div>
          <div className="divide-y divide-ds-border">
          {skills.map((skill) => {
            const name = skill.name || skill.id
            const duplicate = duplicateNames.has(name.trim().toLowerCase())
            const invalid = invalidRoots.has(skill.root)
            const source = skill.source?.type === 'github'
              ? `${skill.source.owner}/${skill.source.repo}`
              : skill.source?.type === 'bundled'
                ? text('pluginUnifiedSkillBundled', `${brand.platform} bundled`, { productName: brand.platform })
                : text('pluginUnifiedSkillLocal', 'Local folder')
            return (
              <div key={`${skill.root}:${skill.id}`} className="flex min-w-0 items-start gap-3 px-5 py-3.5 md:px-7">
                <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ds-subtle text-accent">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="truncate text-[13px] font-semibold text-ds-ink">{name}</div>
                    <span className="shrink-0 whitespace-nowrap rounded bg-ds-subtle px-1.5 py-0.5 text-[11px] font-medium text-ds-muted">
                      {skill.scope === 'project' ? text('pluginUnifiedScopeWorkspace', 'Workspace') : text('pluginUnifiedScopeUser', 'User')}
                    </span>
                    {skill.id === 'browser-skill' ? (
                      <span className="shrink-0 whitespace-nowrap rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-sky-950/40 dark:text-sky-200">
                        {text('pluginSkillManagedByConnector', '由连接器托管')}
                      </span>
                    ) : null}
                    {duplicate ? <span className="shrink-0 whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{text('pluginUnifiedSkillDuplicate', 'Duplicate')}</span> : null}
                    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-semibold ${invalid ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                      {invalid ? <CircleAlert className="h-3 w-3 shrink-0" /> : <CheckCircle2 className="h-3 w-3 shrink-0" />}
                      {invalid ? text('pluginUnifiedSkillNeedsAttention', 'Needs attention') : text('pluginUnifiedSkillHealthy', 'Healthy')}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-ds-muted">{skill.description || skill.id}</div>
                  <div className="mt-1.5 flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-[11px] text-ds-faint">
                    <span className="max-w-full break-all">{skill.root}</span>
                    <span>{source}</span>
                    {skill.source?.type === 'github' ? <span>{skill.source.autoUpdate ? text('pluginUnifiedSkillAutoUpdate', 'Auto update on') : text('pluginUnifiedSkillManualUpdate', 'Manual update')}</span> : null}
                  </div>
                </div>
                {skillSourceUrl(skill) ? (
                  <IconButton
                    label={`${text('pluginUnifiedSkillOpenSource', 'Open Skill source')} ${name}`}
                    testId={`skill-open-source-${skill.id}`}
                    onClick={() => onOpenSource(skill)}
                  >
                    <ExternalLink className="h-4 w-4" />
                  </IconButton>
                ) : null}
              </div>
            )
          })}
          </div>
        </div>
      )}
    </div>
  )
}

function IconButton({ label, testId, onClick, disabled, children }: {
  label: string
  testId?: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}): ReactElement {
  return (
    <button type="button" title={label} aria-label={label} data-testid={testId} onClick={onClick} disabled={disabled} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50">
      {children}
    </button>
  )
}

function ComponentBadge({ type }: { type: string }): ReactElement {
  const icon = type === 'mcp' ? <Server className="h-3 w-3 shrink-0" /> : type === 'cli' ? <Terminal className="h-3 w-3 shrink-0" /> : <Sparkles className="h-3 w-3 shrink-0" />
  return <span className="inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[11px] font-semibold uppercase text-ds-muted ring-1 ring-inset ring-ds-border">{icon}{type}</span>
}

function productType(item: MarketplacePackageV1): MarketplaceProductTypeV1 {
  if (item.productType) return item.productType
  if (item.components.some((component) => component.type === 'skill')) return 'workflow'
  if (item.components.some((component) => component.type === 'cli')) return 'utility'
  return 'connector'
}

function productTypeLabel(type: MarketplaceProductTypeV1, text: Text): string {
  return text(`pluginProductType_${type}`, type)
}

function ProductTypeBadge({ item, text }: { item: MarketplacePackageV1; text: Text }): ReactElement {
  const type = productType(item)
  return <span className="inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded px-1.5 text-[11px] font-medium text-ds-muted ring-1 ring-inset ring-ds-border">{productTypeLabel(type, text)}</span>
}

export function fallbackPluginMonogram(item: MarketplacePackageV1): string {
  const source = item.name.trim() || item.id.trim()
  const latin = source.replace(/[^A-Za-z0-9]+/g, '').slice(0, 2).toUpperCase()
  if (latin) return latin
  const unicode = Array.from(source).filter((character) => /[\p{L}\p{N}]/u.test(character)).slice(0, 2).join('')
  return unicode || 'RW'
}

function PluginIcon({ item, text, compact = false }: { item: MarketplacePackageV1; text: Text; compact?: boolean }): ReactElement {
  const [assetFailed, setAssetFailed] = useState(false)
  const configuredIcon = item.icon
  const size = compact ? 'h-7 w-7' : 'h-10 w-10'
  const alt = configuredIcon?.alt?.trim() || packageDisplayName(item, text)
  if (configuredIcon?.kind === 'asset' && /^(?:\/|\.\/)/i.test(configuredIcon.value) && !assetFailed) {
    return <img src={configuredIcon.value} alt={alt} onError={() => setAssetFailed(true)} className={`${size} shrink-0 rounded-[10px] object-cover ring-1 ring-inset ring-black/10 dark:ring-white/10`} />
  }
  return (
    <CapabilityGlyph
      id={item.id}
      category={item.categories?.[0]}
      size={compact ? 'sm' : 'lg'}
      label={alt}
    />
  )
}

function InstalledPluginStrip({ entries, text, onSelect }: {
  entries: MarketplaceCatalogPackageEntryV1[]
  text: Text
  onSelect: (entry: MarketplaceCatalogPackageEntryV1) => void
}): ReactElement | null {
  if (!entries.length) return null
  return (
    <section className="mt-3 border-b border-ds-border pb-3" aria-label={text('pluginUnifiedInstalledSection', 'Installed')}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[12px] font-semibold text-ds-ink">{text('pluginFilterInstalled', 'Installed')}</h2>
        <span className="text-[11px] text-ds-faint">{text('pluginUnifiedManageInstalled', 'Manage from plugin details')}</span>
      </div>
      <div className="mt-2 flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {entries.slice(0, 12).map((entry) => {
          const displayName = packageDisplayName(entry.package, text)
          return (
            <button
              key={packageKey(entry)}
              type="button"
              title={displayName}
              aria-label={displayName}
              onClick={() => onSelect(entry)}
              className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-card pl-1 pr-2.5 text-[12px] font-medium text-ds-ink transition hover:border-accent/40 hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
            >
              <PluginIcon item={entry.package} text={text} compact />
              <span className="max-w-[136px] truncate">{displayName}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function packageStatusLabel(
  item: MarketplacePackageV1,
  installed: InstalledPackageV1 | undefined,
  server: McpServerConfigV2 | undefined,
  diagnostic: PluginUpdateDiagnosticV1 | undefined,
  text: Text,
  reviewSha256?: string
): string {
  const check = currentMcpConnectionCheck(server)
  const checkedAt = check ? new Date(check.checkedAt).toLocaleString() : ''
  if (item.id === 'railwise-kb') {
    if (!server) {
      return text('connectorRailwiseKbBuiltinReady', '内置检索可用 · MCP 未启用')
    }
    if (server.enabled && mcpToolDiscoveryPassed(server)) {
      return text('connectorRailwiseKbMcpEnabled', '已启用 · {{count}} 项只读工具', { count: check?.toolCount ?? 6 })
    }
    if (!server.enabled && mcpToolDiscoveryPassed(server)) {
      return text('connectorRailwiseKbCheckedDisabled', '检查通过（{{count}} 项工具）· 待启用', { count: check?.toolCount ?? 6 })
    }
    if (check && (check.state !== 'connected' || !check.authorized)) {
      return `${text('settings:pluginConnectionFailed', 'Connection check failed')} · ${checkedAt}`
    }
    return text('connectorHubDisabled', '已停用')
  }
  switch (marketplacePackageStatus(item, installed, server, diagnostic).state) {
    case 'available': return text('settings:pluginAvailableToInstall', 'Available to install')
    case 'installed': return item.id === 'browser-skill' ? text('browserSkillFilesInstalled', 'Skill installed · configure browser connection') : text('pluginFilterInstalled', 'Installed')
    case 'configuration': return server && !server.enabled && mcpToolDiscoveryPassed(server)
      ? text('connectorRailwiseKbCheckedDisabled', '检查通过（{{count}} 项工具）· 待启用', { count: check?.toolCount ?? 0 })
      : text('pluginUnifiedNeedsConfig', 'Needs configuration')
    case 'configured_unverified': return text('settings:pluginConfiguredUnverified', 'Configured · verification pending')
    case 'connection_checked': return `${text('settings:pluginConnectionChecked', 'Connection check passed ({{count}} tools)', { count: check?.toolCount ?? 0 })} · ${checkedAt}`
    case 'connection_failed': return `${text('settings:pluginConnectionFailed', 'Connection check failed')} · ${checkedAt}`
    case 'installed_unavailable': return text('settings:pluginInstalledUnavailable', 'Installed · currently unavailable')
    case 'installed_source_unavailable': return text('settings:pluginInstalledSourceUnavailable', 'Installed · source unavailable')
    case 'source_unavailable': return text('pluginUpdateUnavailable', 'Source unavailable')
    case 'unavailable': return text('pluginUnifiedUnavailable', 'Currently unavailable')
    case 'runtime_drift': return text('pluginUpdateFull', 'Complete update required')
    case 'metadata_refresh': return text('pluginUpdateReview', 'Review metadata changes')
    case 'update_available': return permissionExpanded(item, installed, reviewSha256)
      ? text('pluginUnifiedPermissionsChanged', 'Permissions changed')
      : text('pluginUnifiedUpdateAvailable', 'Update available')
  }
}

function PackageStatus({ item, installed, localSkill, server, reviewSha256, diagnostic, text }: {
  item: MarketplacePackageV1
  installed?: InstalledPackageV1
  localSkill?: SkillListItem
  server?: McpServerConfigV2
  reviewSha256?: string
  diagnostic?: PluginUpdateDiagnosticV1
  text: Text
}): ReactElement {
  if (!installed && !server && localSkill) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" />
        {text('pluginFilterInstalled', 'Installed')}
      </span>
    )
  }
  const status = marketplacePackageStatus(item, installed, server, diagnostic)
  const tone = status.tone === 'success' ? 'text-emerald-700 dark:text-emerald-300'
    : status.tone === 'attention' ? 'text-amber-700 dark:text-amber-300' : 'text-ds-muted'
  return <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${tone}`}>
    {status.state === 'installed' || status.state === 'connection_checked' ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
    {packageStatusLabel(item, installed, server, diagnostic, text, reviewSha256)}
  </span>
}

function PrimaryAction({ item, installed, localSkill, server, reviewSha256, diagnostic, busy, text, onClick }: {
  item: MarketplacePackageV1
  installed?: InstalledPackageV1
  localSkill?: SkillListItem
  server?: McpServerConfigV2
  reviewSha256?: string
  diagnostic?: PluginUpdateDiagnosticV1
  busy: boolean
  text: Text
  onClick: () => void
}): ReactElement | null {
  if (item.installation.mode === 'system-managed') return null
  const sourceOnly = item.availability.status === 'unavailable'
  if (sourceOnly && !isHttpUrl(item.source.location)) return null
  const addedByDiskSkill = Boolean(!installed && !server && localSkill)
  const added = Boolean(installed || server || isManagedInstalled(item) || addedByDiskSkill)
  const update = hasUpdate(item, installed, reviewSha256, diagnostic)
  const blocked = diagnostic?.state === 'unavailable'
  const managesPermissions = isCatalogInstallable(item) && added && !update && !addedByDiskSkill
  const remote = item.components.some((component) => component.type === 'mcp' && component.runtime.kind === 'remote')
  const canAct = isCatalogInstallable(item) || remote || isHttpUrl(item.source.location)
  if (!canAct) return null
  const itemName = packageDisplayName(item, text)
  if (addedByDiskSkill && !sourceOnly) {
    const installedLabel = text('pluginInstalled', 'Installed')
    return (
      <span
        data-testid={`skill-installed-${item.id}`}
        aria-label={`${installedLabel} ${itemName}`}
        className="inline-flex h-8 min-w-[76px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300"
      >
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        {installedLabel}
      </span>
    )
  }
  const installLabel = item.installation.mode === 'upstream-only'
    ? text('pluginUnifiedInstallUpstream', 'Install from upstream') : text('pluginUnifiedInstall', 'Install')
  const label = sourceOnly ? text('pluginOpenSource', 'Open source') : blocked ? diagnosticLabel(diagnostic!, text) : update
    ? permissionExpanded(item, installed, reviewSha256) ? text('pluginUnifiedReviewUpdate', 'Review update')
      : item.installation.mode === 'upstream-only' ? text('pluginDeliveryUpdateUpstream', 'Update from upstream') : text('pluginUnifiedUpdate', 'Update')
    : isCatalogInstallable(item) && !added ? installLabel
    : remote && !added ? text('pluginUnifiedConnect', 'Connect')
    : managesPermissions ? text('pluginUnifiedPermissions', 'Permissions')
    : text('pluginOpenSource', 'Open source')
  return (
    <button type="button" data-testid={`skill-action-${item.id}`} aria-label={`${label} ${itemName}`} disabled={busy || (!sourceOnly && Boolean(blocked))} onClick={(event) => { event.stopPropagation(); onClick() }} className="inline-flex h-8 min-w-[76px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[11.5px] font-semibold transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-50">
      {busy ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : sourceOnly || item.installation.mode === 'external' ? <ExternalLink className="h-3.5 w-3.5 shrink-0" /> : update ? <RefreshCw className="h-3.5 w-3.5 shrink-0" /> : managesPermissions ? <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" /> : <Download className="h-3.5 w-3.5 shrink-0" />}
      {label}
    </button>
  )
}

function PluginRow({ entry, installed, localSkill, skillRuntime, server, reviewSha256, diagnostic, busy, featured = false, text, onSelect, onAction, onTry, onPromoteGlobal }: {
  entry: MarketplaceCatalogPackageEntryV1
  installed?: InstalledPackageV1
  localSkill?: SkillListItem
  skillRuntime?: MarketplaceSkillReadiness
  server?: McpServerConfigV2
  reviewSha256?: string
  diagnostic?: PluginUpdateDiagnosticV1
  busy: boolean
  featured?: boolean
  text: Text
  onSelect: () => void
  onAction: () => void
  onTry?: () => void
  onPromoteGlobal?: () => void
}): ReactElement {
  const item = entry.package
  const addedByDiskSkill = Boolean(!installed && !server && localSkill)
  const isReady = Boolean(installed || server || isManagedInstalled(item) || addedByDiskSkill)
  const hasPendingUpdate = hasUpdate(item, installed, reviewSha256, diagnostic)
  const showTryButton = Boolean(onTry && isReady && !hasPendingUpdate && item.availability.status !== 'unavailable')
  const showPrimaryAction = !showTryButton || Boolean(installed && item.permissions.length > 0)
  return (
    <div
      data-marketplace-package={item.id}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => { if (event.key === 'Enter') onSelect() }}
      className="group flex min-h-[104px] cursor-pointer items-start justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-4 py-3.5 transition hover:border-accent/40 hover:shadow-xs"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <PluginIcon item={item} text={text} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-[13.5px] font-semibold text-ds-ink group-hover:text-accent">
              {packageDisplayName(item, text)}
            </span>
            {featured ? (
              <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                {text('pluginUnifiedFeatured', 'Featured')}
              </span>
            ) : null}
          </div>
          <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-ds-muted">{packageDisplaySummary(item, text)}</p>
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ds-faint">
            {addedByDiskSkill && showTryButton ? (
              <span data-testid={`skill-installed-${item.id}`} className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {text('pluginInstalled', 'Installed')}
              </span>
            ) : skillRuntime && item.id !== 'browser-skill' && !hasPendingUpdate
              ? <span>{skillRuntimeLabel(skillRuntime, text)}</span>
              : <PackageStatus item={item} installed={installed} localSkill={localSkill} server={server} diagnostic={diagnostic} reviewSha256={reviewSha256} text={text} />}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between self-stretch">
        <div className="flex shrink-0 items-center gap-1.5">
          {skillRuntime === 'different-workspace' && onPromoteGlobal ? (
            <button
              type="button"
              data-testid={`skill-promote-${item.id}`}
              aria-label={`${text('pluginPromoteGlobalShort', 'Use globally')} ${packageDisplayName(item, text)}`}
              disabled={busy}
              onClick={(event) => { event.stopPropagation(); onPromoteGlobal() }}
              className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-accent/40 bg-accent/10 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15 disabled:opacity-50"
            >
              {text('pluginPromoteGlobalShort', 'Use globally')}
            </button>
          ) : null}
          {showTryButton && onTry ? (
            <button
              type="button"
              data-testid={`skill-try-${item.id}`}
              aria-label={`${text('pluginSkillTryAction', '去使用')} ${packageDisplayName(item, text)}`}
              onClick={(event) => { event.stopPropagation(); onTry() }}
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent/35 bg-accent/10 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15"
            >
              {text('pluginSkillTryAction', '去使用')}
              <ArrowRight className="h-3 w-3" />
            </button>
          ) : null}
          {showPrimaryAction ? (
            <PrimaryAction item={item} installed={installed} localSkill={localSkill} server={server} diagnostic={diagnostic} reviewSha256={reviewSha256} busy={busy} text={text} onClick={onAction} />
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Drawer({ title, closeLabel, onClose, children }: { title: string; closeLabel: string; onClose: () => void; children: ReactNode }): ReactElement {
  return (
    <div className="ds-connector-overlay fixed inset-0 z-40 bg-black/30" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-[480px] flex-col border-l border-ds-border bg-ds-card shadow-2xl">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-ds-border-muted px-4">
          <h2 className="truncate text-[14px] font-semibold">{title}</h2>
          <IconButton label={closeLabel} onClick={onClose}><X className="h-4 w-4" /></IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </aside>
    </div>
  )
}

function DetailSection({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return <section className="border-b border-ds-border px-5 py-4"><h3 className="mb-2 text-[11px] font-semibold uppercase text-ds-faint">{title}</h3>{children}</section>
}

function DetailsDrawer({ entry, source, installed, localSkill, skillRuntime, runtimeSkills, checkingRuntimeSkills, server, diagnostic, busy, text, onClose, onAction, onRollback, onPromoteGlobal, onRefreshSkillRuntime, onOpenSource, onTryExample }: {
  entry: MarketplaceCatalogPackageEntryV1
  source?: CatalogSourceV1
  installed?: InstalledPackageV1
  localSkill?: SkillListItem
  skillRuntime?: MarketplaceSkillReadiness
  runtimeSkills: ReturnType<typeof readMarketplaceSkillSnapshot>
  checkingRuntimeSkills: boolean
  server?: McpServerConfigV2
  diagnostic?: PluginUpdateDiagnosticV1
  busy: string
  text: Text
  onClose: () => void
  onAction: () => void
  onRollback: (record: InstalledPackageV1) => void
  onPromoteGlobal?: (record: InstalledPackageV1) => void
  onRefreshSkillRuntime: (enable: boolean) => void
  onOpenSource: () => void
  onTryExample?: (prompt: string) => void
}): ReactElement {
  const item = entry.package
  const delivery = packageDeliveryLabel(item, text)
  const activeSkills = installed && skillRuntime !== 'different-workspace'
    ? marketplaceLoadedSkills(runtimeSkills, installed.artifact.location)
    : []
  return (
    <Drawer title={packageDisplayName(item, text)} closeLabel={text('pluginUnifiedClose', 'Close')} onClose={onClose}>
      <div className="px-5 py-5">
        <div className="flex items-start gap-3">
          <PluginIcon item={item} text={text} />
          <div className="min-w-0">
            <ProductTypeBadge item={item} text={text} />
            <p className="mt-2 text-[13px] leading-5 text-ds-muted">{packageDisplaySummary(item, text)}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <PrimaryAction item={item} installed={installed} localSkill={localSkill} server={server} diagnostic={diagnostic} reviewSha256={entry.reviewSha256} busy={busy === packageKey(entry) || busy === `connect:${item.id}`} text={text} onClick={onAction} />
          {installed?.rollback.available ? (
            <button type="button" disabled={busy === `rollback:${item.id}`} onClick={() => onRollback(installed)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border px-3 text-[11.5px] font-semibold transition hover:bg-ds-hover disabled:opacity-50">
              <RotateCcw className="h-3.5 w-3.5" />{text('pluginUnifiedRollback', 'Rollback')}
            </button>
          ) : null}
        </div>
      </div>
      {skillRuntime ? <DetailSection title={text('pluginSkillRuntimeTitle', 'Available in chat')}>
        <p className="text-[13px]">{skillRuntimeLabel(skillRuntime, text)}</p>
        {activeSkills.length ? (
          <details className="mt-2 text-[12px] text-ds-muted">
            <summary className="cursor-pointer">{text('pluginSkillList', 'Skills in this package ({{count}})', { count: activeSkills.length })}</summary>
            <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto ps-4">
              {activeSkills.map(skill => <li key={skill.id} className="break-words">{skill.name}</li>)}
            </ul>
          </details>
        ) : null}
        {skillRuntime === 'different-workspace' && installed?.scope === 'workspace' && onPromoteGlobal ? (
          <button
            type="button"
            disabled={busy === `promote:${installed.packageId}`}
            onClick={() => onPromoteGlobal(installed)}
            className="mt-2 h-8 rounded-lg border border-accent/40 bg-accent/10 px-3 text-[12px] font-medium text-accent transition hover:bg-accent/15 disabled:opacity-50"
          >
            {text('pluginPromoteGlobalScope', 'Enable in all workspaces')}
          </button>
        ) : null}
        {skillRuntime !== 'loaded' && skillRuntime !== 'different-workspace' ? <button type="button" disabled={checkingRuntimeSkills} onClick={() => onRefreshSkillRuntime(skillRuntime === 'disabled')} className="mt-2 h-8 rounded-lg border border-ds-border px-3 text-[12px] transition hover:bg-ds-hover disabled:opacity-50">
          {skillRuntime === 'disabled' ? text('pluginSkillRuntimeEnable', 'Enable and load Skills') : text('pluginSkillRuntimeCheck', 'Recheck Skill load')}
        </button> : null}
      </DetailSection> : null}
      {item.id === 'officecli' || item.id === 'markitdown' ? <div className="px-5"><ManagedDocumentTool id={item.id} /></div> : null}
      {item.id === 'docling-mcp' && item.source.catalogSourceId === 'workwise-official' ? (
        <DetailSection title={text('pluginUnifiedHowToUse', 'How to use')}>
          <p className="text-[12px] leading-5 text-ds-muted">
            {text('pluginDoclingPdfRequirements', 'Installation starts the connector. To convert PDFs with Docling, set up Docling Serve or a Docling installation with local conversion support first. To read PDF text, attach the file to your chat.')}
          </p>
        </DetailSection>
      ) : null}
      {diagnostic ? <DetailSection title={text('pluginUpdateDiagnosis', 'Update diagnosis')}><p className="text-[13px] font-medium">{diagnosticLabel(diagnostic, text)}</p>{diagnostic.state === 'runtime-drift' ? <p className="mt-2 text-[12px] text-ds-muted">{text('pluginUpdateFullReason', 'Runtime or source verification changed. Install a verified new package version; metadata review cannot replace runtime validation.')}</p> : null}</DetailSection> : null}
      <DetailSection title={text('pluginUnifiedPackageInfo', 'Package')}>
        <DefinitionList values={[
          [text('pluginUnifiedVersion', 'Version'), installed ? `${installed.version} / ${item.version}` : item.version],
          [text('pluginUnifiedProductType', 'Product type'), productTypeLabel(productType(item), text)],
          [text('pluginUnifiedPublisher', 'Publisher'), `${item.publisher.name}${item.publisher.verified ? ` · ${text('pluginUnifiedVerified', 'Verified')}` : ''}`],
          [text('pluginUnifiedLicense', 'License'), item.license ?? text('pluginUnifiedUnknownLicense', 'Unknown')],
          [text('pluginUnifiedSource', 'Source'), sourceLabel(source, entry.sourceId, text)],
          ...(delivery ? [[text('pluginDeliveryMethod', 'Distribution'), delivery] as [string, string]] : []),
          [text('pluginUnifiedUpdatePolicy', 'Update policy'), updatePolicyLabel(item, text)]
        ]} />
        {item.installation.mode === 'upstream-only' && !item.license ? <p className="mt-3 text-[12px] leading-5 text-amber-700 dark:text-amber-300">{text('pluginUnifiedUndeclaredLicenseNotice', 'The upstream repository has no declared license. Installation uses its pinned source version.')}</p> : null}
        {isHttpUrl(item.source.location) ? <button type="button" onClick={onOpenSource} className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"><ExternalLink className="h-3.5 w-3.5" />{text('pluginOpenSource', 'Open source')}</button> : null}
      </DetailSection>
      {item.usage ? (
        <DetailSection title={text('pluginUnifiedHowToUse', 'How to use')}>
          <p className="whitespace-pre-wrap text-[12px] leading-5 text-ds-muted">{item.usage.howToUse}</p>
          {item.usage.requirements?.length ? <p className="mt-2 text-[11px] text-ds-faint">{text('pluginUnifiedRequirements', 'Requirements')}: {item.usage.requirements.join(' · ')}</p> : null}
          {item.usage.examples?.length ? (
            <div className="mt-2.5 space-y-1.5">
              {item.usage.examples.map((example) =>
                onTryExample ? (
                  <button
                    key={example}
                    type="button"
                    onClick={() => onTryExample(example)}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-subtle/70 px-2.5 py-2 text-left text-[11.5px] leading-5 text-ds-ink transition hover:border-accent/40 hover:bg-accent/5"
                  >
                    <span className="min-w-0 flex-1">{example}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ds-faint transition group-hover:translate-x-0.5 group-hover:text-accent" />
                  </button>
                ) : (
                  <code key={example} className="block rounded bg-ds-subtle px-2 py-1 text-[11px] text-ds-ink">{example}</code>
                )
              )}
            </div>
          ) : null}
        </DetailSection>
      ) : null}
      <DetailSection title={text('pluginUnifiedImplementation', 'Implementation')}>
        {isManagedConnector(item)
          ? <p className="text-[12px] text-ds-muted">{text('pluginUnifiedManagedConnector', `${brand.platform} managed connector`, { productName: brand.platform })}</p>
          : <div className="flex flex-wrap gap-1.5">{componentTypes(item).map((type) => <ComponentBadge key={type} type={type} />)}</div>}
      </DetailSection>
      <DetailSection title={text('pluginUnifiedPermissions', 'Permissions')}>
        {item.permissions.length ? <div className="space-y-2">{item.permissions.map((permission) => <PermissionLine key={permission.id} permission={permission} text={text} />)}</div> : <p className="text-[12px] text-ds-faint">{text('pluginUnifiedNoPermissions', 'No additional permissions declared.')}</p>}
      </DetailSection>
      <DetailSection title={text('pluginUnifiedAuthDependencies', 'Authentication and dependencies')}>
        <DefinitionList values={[
          [text('pluginUnifiedAuthentication', 'Authentication'), item.auth.type === 'none' ? text('pluginUnifiedNone', 'None') : `${item.auth.type} · ${item.auth.provider}`],
          [text('pluginUnifiedDependencies', 'Dependencies'), item.dependencies.length ? item.dependencies.map((dependency) => dependency.requirement).join(', ') : text('pluginUnifiedNone', 'None')]
        ]} />
        {marketplacePackageDelivery(item) === 'railwise' && item.dependencies.some(dependency => dependency.managedBy === 'user' && !dependency.optional)
          ? <p className="mt-2 text-[11px] text-ds-muted">{text('pluginDeliveryExternalDependency', 'Set up the listed external requirements before using this package.')}</p>
          : null}
      </DetailSection>
      <DetailSection title={text('pluginUnifiedHealth', 'Health')}>
        <DefinitionList values={[
          [text('pluginUnifiedStatus', 'Status'), packageStatusLabel(item, installed, server, diagnostic, text, entry.reviewSha256)],
          ...(installed ? [[text('settings:pluginInstallationHealth', 'Installation health'), packageHealthLabel(installed.health.status, text)] as [string, string]] : []),
          ...(isManagedInstalled(item) ? [[text('pluginUnifiedImplementation', 'Implementation'), packageHealthLabel('managed', text)] as [string, string]] : []),
          [text('pluginUnifiedLastCheck', 'Last check'), installed?.health.checkedAt ?? installed?.timestamps.lastCheckedAt ?? (isManagedInstalled(item) ? text('pluginUnifiedManagedCheck', `Managed with ${brand.platform} releases`, { productName: brand.platform }) : text('pluginUnifiedNever', 'Never'))]
        ]} />
      </DetailSection>
    </Drawer>
  )
}

function DefinitionList({ values }: { values: Array<[string, string]> }): ReactElement {
  return <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12px]">{values.map(([label, value]) => <div key={label} className="contents"><dt className="text-ds-faint">{label}</dt><dd className="break-words text-ds-ink">{value}</dd></div>)}</dl>
}

function PermissionLine({ permission, text }: { permission: PackagePermissionV1; text: Text }): ReactElement {
  return <div className="flex items-start gap-2 text-[12px]"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ds-faint" /><div><div className="font-medium">{permissionKindLabel(permission.kind, text)} · {permissionAccessLabel(permission.access, text)}</div><p className="mt-0.5 leading-5 text-ds-muted">{permissionDescription(permission, text)}</p>{permission.resources?.length ? <p className="mt-0.5 break-all text-[11px] text-ds-faint">{permission.resources.join(', ')}</p> : null}</div></div>
}

function emptySourceDraft(): SourceDraft {
  return {
    type: 'github',
    name: '',
    location: '',
    scope: 'user',
    defaultBranch: 'main',
    requiresToken: false,
    token: ''
  }
}

function SourceDrawer({ sources, credentialStatuses, busy, text, workspaceAvailable, onClose, onSync, onAdd, onRemove, onCredential }: {
  sources: CatalogSourceV1[]
  credentialStatuses: CatalogCredentialStatusV1[]
  busy: string
  text: Text
  workspaceAvailable: boolean
  onClose: () => void
  onSync: (source: CatalogSourceV1) => void
  onAdd: (draft: SourceDraft) => Promise<boolean>
  onRemove: (source: CatalogSourceV1) => void
  onCredential: (source: CatalogSourceV1, token: string) => Promise<boolean>
}): ReactElement {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<SourceDraft>(emptySourceDraft)
  const [credentialSourceId, setCredentialSourceId] = useState('')
  const [credentialToken, setCredentialToken] = useState('')
  const credentialMap = new Map(credentialStatuses.map((status) => [status.sourceId, status]))
  return (
    <Drawer title={text('pluginUnifiedSources', 'Catalog sources')} closeLabel={text('pluginUnifiedClose', 'Close')} onClose={onClose}>
      <div className="border-b border-ds-border px-5 py-4">
        <button type="button" onClick={() => setAdding((value) => !value)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border px-3 text-[11.5px] font-semibold transition hover:bg-ds-hover">
          <Plus className="h-3.5 w-3.5" />{text('pluginUnifiedAddSource', 'Add source')}
        </button>
        {adding ? (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <AccessibleSelect<SourceDraft['type']>
                value={draft.type}
                onChange={(value) => setDraft({ ...draft, type: value, scope: value === 'project' ? 'workspace' : draft.scope, requiresToken: value === 'github' || value === 'https' ? draft.requiresToken : false, token: value === 'github' || value === 'https' ? draft.token : '' })}
                ariaLabel={text('pluginUnifiedSourceType', 'Source type')}
                testId="plugins-source-type"
                options={[
                  { value: 'github', label: 'GitHub' },
                  { value: 'git', label: 'Git' },
                  { value: 'https', label: 'HTTPS' },
                  { value: 'local', label: text('pluginUnifiedLocalFile', 'Local file') },
                  { value: 'project', label: text('pluginUnifiedProjectFile', 'Project file'), disabled: !workspaceAvailable }
                ]}
              />
              <AccessibleSelect<SourceDraft['scope']>
                value={draft.scope}
                onChange={(value) => setDraft({ ...draft, scope: value })}
                ariaLabel={text('pluginUnifiedScope', 'Scope')}
                testId="plugins-source-scope"
                options={[
                  { value: 'user', label: text('pluginUnifiedScopeUser', 'This computer') },
                  { value: 'workspace', label: text('pluginUnifiedScopeWorkspace', 'Current workspace'), disabled: !workspaceAvailable }
                ]}
              />
            </div>
            <input aria-label={text('pluginUnifiedSourceName', 'Catalog name')} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder={text('pluginUnifiedSourceName', 'Catalog name')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] outline-none focus:border-accent/50" />
            <input aria-label={text('pluginUnifiedSourceLocation', 'Catalog location')} value={draft.location} onChange={(event) => setDraft({ ...draft, location: event.target.value })} placeholder={draft.type === 'project' ? '.agents/plugins/marketplace.json' : draft.type === 'local' ? '/path/to/marketplace.json' : 'https://...'} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] outline-none focus:border-accent/50" />
            {draft.type === 'github' || draft.type === 'git' ? <input aria-label={text('pluginUnifiedDefaultBranch', 'Default branch')} value={draft.defaultBranch} onChange={(event) => setDraft({ ...draft, defaultBranch: event.target.value })} placeholder={text('pluginUnifiedDefaultBranch', 'Default branch')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] outline-none focus:border-accent/50" /> : null}
            {draft.type === 'github' || draft.type === 'https' ? (
              <label className="flex items-center gap-2 text-[11.5px] text-ds-muted">
                <input type="checkbox" checked={draft.requiresToken} onChange={(event) => setDraft({ ...draft, requiresToken: event.target.checked, token: event.target.checked ? draft.token : '' })} />
                {text('pluginUnifiedPrivateSource', 'Private catalog')}
              </label>
            ) : null}
            {draft.requiresToken ? <input type="password" aria-label={text('pluginUnifiedCatalogToken', 'Access token')} autoComplete="off" value={draft.token} onChange={(event) => setDraft({ ...draft, token: event.target.value })} placeholder={text('pluginUnifiedCatalogToken', 'Access token')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] outline-none focus:border-accent/50" /> : null}
            <div className="flex justify-end gap-2"><button type="button" onClick={() => { setAdding(false); setDraft(emptySourceDraft()) }} className="h-8 rounded-lg px-3 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover">{text('pluginUnifiedCancel', 'Cancel')}</button><button type="button" disabled={!draft.name.trim() || !draft.location.trim() || (draft.requiresToken && !draft.token.trim()) || busy === 'source:add'} onClick={() => void onAdd(draft).then((added) => { if (added) { setAdding(false); setDraft(emptySourceDraft()) } })} className="inline-flex h-8 min-w-[72px] items-center justify-center rounded-lg bg-accent px-3 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50">{busy === 'source:add' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : text('pluginUnifiedAdd', 'Add')}</button></div>
          </div>
        ) : null}
      </div>
      <div className="divide-y divide-ds-border">
        {sources.map((source) => (
          <div key={source.id} className="px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><div className="truncate text-[13px] font-semibold">{sourceLabel(source, source.id, text)}</div><div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-ds-faint"><span>{source.type}</span><span>·</span><span>{source.trust}</span><span>·</span><span>{catalogSourceStateLabel(source, text)}</span></div></div>
              <div className="flex gap-1">{source.auth.type === 'token' ? <IconButton label={text('pluginUnifiedConfigureCredential', 'Configure credential')} disabled={busy === `credential:${source.id}`} onClick={() => { setCredentialSourceId(source.id); setCredentialToken('') }}>{busy === `credential:${source.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}</IconButton> : null}{source.sync.mode !== 'bundled' ? <IconButton label={text('pluginUnifiedSyncSource', 'Sync source')} disabled={busy === `source:${source.id}`} onClick={() => onSync(source)}>{busy === `source:${source.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</IconButton> : null}{source.scope !== 'system' ? <IconButton label={text('pluginUnifiedRemoveSource', 'Remove source')} disabled={busy === `source:${source.id}`} onClick={() => onRemove(source)}><Trash2 className="h-4 w-4" /></IconButton> : null}</div>
            </div>
            <p className="mt-2 break-all text-[11px] leading-4 text-ds-muted">{source.location}</p>
            {source.auth.type === 'token' ? <p className="mt-1 text-[11px] text-ds-faint">{catalogCredentialStatusLabel(credentialMap.get(source.id), text)}</p> : null}
            {credentialSourceId === source.id ? <div className="mt-3 flex gap-2"><input type="password" aria-label={text('pluginUnifiedCatalogToken', 'Access token')} autoFocus autoComplete="off" value={credentialToken} onChange={(event) => setCredentialToken(event.target.value)} placeholder={text('pluginUnifiedCatalogToken', 'Access token')} className="h-8 min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-card px-3 text-[11.5px] outline-none focus:border-accent/50" /><button type="button" disabled={!credentialToken.trim() || busy === `credential:${source.id}`} onClick={() => void onCredential(source, credentialToken).then((saved) => { if (saved) { setCredentialSourceId(''); setCredentialToken('') } })} className="h-8 rounded-lg bg-accent px-3 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50">{text('pluginUnifiedSave', 'Save')}</button>{credentialMap.get(source.id)?.configured ? <button type="button" disabled={busy === `credential:${source.id}`} onClick={() => void onCredential(source, '').then((saved) => { if (saved) { setCredentialSourceId(''); setCredentialToken('') } })} className="h-8 rounded-lg border border-ds-border px-3 text-[11.5px] font-medium transition hover:bg-ds-hover">{text('pluginUnifiedClear', 'Clear')}</button> : null}</div> : null}
            {source.sync.error && source.id !== 'workwise-official' ? (
              <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                {catalogSourceStateLabel(source, text)}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </Drawer>
  )
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }): ReactElement {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="max-h-full w-full max-w-[620px] overflow-y-auto rounded-2xl border border-ds-border bg-ds-card shadow-2xl">
        <header className="flex h-12 items-center justify-between border-b border-ds-border-muted px-4"><h2 className="text-[14px] font-semibold">{title}</h2><IconButton label="Close" onClick={onClose}><X className="h-4 w-4" /></IconButton></header>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

function ImportChoice({ icon, title, description, busy, onClick }: { icon: ReactNode; title: string; description: string; busy: boolean; onClick: () => void }): ReactElement {
  return <button type="button" disabled={busy} onClick={onClick} className="min-h-[120px] rounded-xl border border-ds-border p-4 text-left transition hover:bg-ds-hover disabled:opacity-50"><div className="text-ds-muted">{busy ? <Loader2 className="h-5 w-5 animate-spin" /> : icon}</div><div className="mt-3 text-[13px] font-semibold">{title}</div><p className="mt-1 text-[11.5px] leading-4 text-ds-muted">{description}</p></button>
}

function ReviewModal({ prepared, selections, scope, permissionUpdate, workspaceAvailable, busy, text, onSelection, onScope, onClose, onInstall }: {
  prepared: PreparedPluginImportV1
  selections: PermissionSelections
  scope: 'user' | 'workspace'
  permissionUpdate: boolean
  workspaceAvailable: boolean
  busy: boolean
  text: Text
  onSelection: (permissionId: string, value: boolean) => void
  onScope: (scope: 'user' | 'workspace') => void
  onClose: () => void
  onInstall: () => void
}): ReactElement {
  const item = prepared.package
  const installLabel = item.installation.mode === 'upstream-only'
    ? text('pluginUnifiedInstallUpstream', 'Install from upstream') : text('pluginUnifiedInstall', 'Install')
  return (
    <Modal title={text('pluginUnifiedReviewTitle', 'Review {{name}}', { name: item.name })} onClose={onClose}>
      <div className="flex items-start gap-3 rounded-lg border border-ds-border bg-ds-subtle p-3"><ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /><div><div className="text-[12px] font-semibold">{text('pluginUnifiedVerifiedReview', 'Content and metadata review')}</div>{!permissionUpdate && prepared.format === 'catalog' && marketplacePackageDelivery(item) === 'railwise' ? <p className="mt-1 text-[11px] text-ds-muted">{marketplaceHasBundledPayload(item)
          ? text('pluginDeliveryOfflineVerified', 'Verified package from this app.')
          : text('pluginDeliveryRailWiseVerified', 'Download from RailWise verified.')}</p> : null}<details className="mt-1 text-[11px] text-ds-muted"><summary className="cursor-pointer">{text('pluginInstallVerificationDetails', 'Verification details')}</summary><p className="break-all text-[11px]">SHA-256 {prepared.contentSha256}</p></details></div></div>
      {item.installation.mode === 'upstream-only' && !item.license ? <p className="mt-3 text-[12px] leading-5 text-amber-700 dark:text-amber-300">{text('pluginUnifiedUndeclaredLicenseNotice', 'The upstream repository has no declared license. Installation uses its pinned source version.')}</p> : null}
      {!prepared.compatibility.workwiseCompatible ? <div className="mt-3 flex gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-[12px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"><CircleAlert className="h-4 w-4 shrink-0" /><span>{prepared.compatibility.reasons.join(' ')}</span></div> : null}
      <div className="mt-4"><h3 className="text-[11px] font-semibold uppercase text-ds-faint">{text('pluginUnifiedPermissions', 'Permissions')}</h3><div className="mt-2 max-h-[230px] space-y-2 overflow-y-auto">{item.permissions.length ? item.permissions.map((permission) => <label key={permission.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-ds-border p-3"><input type="checkbox" checked={Boolean(selections[permission.id])} onChange={(event) => onSelection(permission.id, event.target.checked)} className="mt-0.5 h-4 w-4" /><div><div className="text-[12px] font-medium">{permissionKindLabel(permission.kind, text)} · {permissionAccessLabel(permission.access, text)}</div><p className="mt-0.5 text-[11px] leading-4 text-ds-muted">{permissionDescription(permission, text)}</p></div></label>) : <p className="text-[12px] text-ds-faint">{text('pluginUnifiedNoPermissions', 'No additional permissions declared.')}</p>}</div></div>
      {(workspaceAvailable || scope === 'workspace') ? (
        <details className="mt-4 text-[11.5px] text-ds-muted">
          <summary className="cursor-pointer select-none font-medium text-ds-faint hover:text-ds-ink">
            {text('pluginInstallAdvancedOptions', '高级选项')}
          </summary>
          <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-ds-border px-3 py-2 text-[12px] text-ds-ink">
            <span>{text('pluginInstallCurrentWorkspaceOnly', '仅在当前工作区生效（默认本机全局可用）')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={scope === 'workspace'}
              data-testid="plugin-install-workspace-only"
              disabled={permissionUpdate && scope !== 'workspace'}
              onClick={() => onScope(scope === 'workspace' ? 'user' : 'workspace')}
              className={`h-7 shrink-0 rounded-md border px-2.5 text-[11.5px] font-medium transition disabled:opacity-40 ${
                scope === 'workspace'
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-ds-border bg-ds-subtle text-ds-muted hover:bg-ds-hover'
              }`}
            >
              {scope === 'workspace'
                ? text('pluginInstallWorkspaceOnlyOn', '仅当前工作区')
                : text('pluginInstallGlobalDefault', '本机全局')}
            </button>
          </div>
        </details>
      ) : null}
      {prepared.warnings.length ? <div className="mt-4 text-[11px] leading-4 text-amber-700 dark:text-amber-300">{prepared.warnings.join(' ')}</div> : null}
      <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={onClose} className="h-9 rounded-lg border border-ds-border px-3 text-[12px] font-medium transition hover:bg-ds-hover">{text('pluginUnifiedCancel', 'Cancel')}</button><button type="button" disabled={busy || !prepared.compatibility.workwiseCompatible} onClick={onInstall} className="inline-flex h-9 min-w-[96px] items-center justify-center gap-2 rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Check className="h-4 w-4" />{permissionUpdate ? text('pluginUnifiedApplyPermissions', 'Apply') : installLabel}</>}</button></div>
    </Modal>
  )
}
