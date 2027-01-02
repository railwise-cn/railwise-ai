import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import brand from '@shared/product-brand.json'
import { CheckCircle2, KeyRound, LockOpen, RefreshCw, ShieldCheck, Trash2, Upload } from 'lucide-react'
import { SettingsCard, SettingRow } from './settings-controls'

type RwlicCommercialEntitlement =
  | 'ruiyan-geotech'
  | 'ruijian-vision'
  | 'cad-pro'
  | 'enterprise-connectors'

export type OpenCoreLicenseStatusView = {
  edition: 'community' | 'pro' | 'enterprise'
  openCoreCommunityUnlocked: true
  offlineOnly: true
  telemetryDisabled: true
  activeEntitlements: RwlicCommercialEntitlement[]
  licenseState: 'community_default' | 'verified' | 'expired' | 'invalid'
  licenseId?: string
  licenseeName?: string
  organization?: string
  maxSeats?: number
  expiresAt?: string | null
  reason?: string
}

const DEFAULT_COMMUNITY_STATUS: OpenCoreLicenseStatusView = {
  edition: 'community',
  openCoreCommunityUnlocked: true,
  offlineOnly: true,
  telemetryDisabled: true,
  activeEntitlements: [],
  licenseState: 'community_default'
}

const ENTITLEMENT_CATALOG: ReadonlyArray<{
  id: RwlicCommercialEntitlement
  titleZh: string
  titleEn: string
  descZh: string
}> = [
  {
    id: 'ruiyan-geotech',
    titleZh: '睿岩 · 岩土反演扩展',
    titleEn: 'RuiYan Geotech Pack',
    descZh: '高阶三维土体反演与行业扩展算子'
  },
  {
    id: 'ruijian-vision',
    titleZh: '睿鉴 · 隧道视觉巡检',
    titleEn: 'RuiJian Vision Engine',
    descZh: '本机 ONNX 表观病害批量识别与展开图分析'
  },
  {
    id: 'cad-pro',
    titleZh: '安全 CAD Pro (COM 桥接)',
    titleEn: 'Safe CAD Pro (COM)',
    descZh: 'Windows AutoCAD / ZWCAD 实时 COM 安全制图'
  },
  {
    id: 'enterprise-connectors',
    titleZh: '企业级生态连接器',
    titleEn: 'Enterprise Connectors',
    descZh: '睿境 Datum V11 · 睿治 OS v6.0 · 睿测 TSM'
  }
]

const SUITE_ENTRIES = Object.values(brand.suite)

export function OpenCoreLicenseSettingsCard(): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.resolvedLanguage?.toLowerCase().startsWith('zh') ?? true
  const [status, setStatus] = useState<OpenCoreLicenseStatusView>(DEFAULT_COMMUNITY_STATUS)
  const [loading, setLoading] = useState(false)
  const [rawLicenseJson, setRawLicenseJson] = useState('')
  const [showImportBox, setShowImportBox] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const callRuntime = useCallback(
    async (path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown) => {
      if (typeof window === 'undefined' || typeof window.workwise?.runtimeRequest !== 'function') {
        return null
      }
      const res = await window.workwise.runtimeRequest(
        path,
        method,
        body !== undefined ? JSON.stringify(body) : undefined
      )
      const parsed = res.body ? JSON.parse(res.body) : {}
      if (!res.ok) {
        throw new Error(parsed.message || `HTTP ${res.status}`)
      }
      return parsed
    },
    []
  )

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const data = await callRuntime('/v1/licensing/status', 'GET')
      if (data?.status) {
        setStatus(data.status as OpenCoreLicenseStatusView)
      }
    } catch {
      // Fall back cleanly to Community MIT offline status when runtime is stopped
      setStatus(DEFAULT_COMMUNITY_STATUS)
    } finally {
      setLoading(false)
    }
  }, [callRuntime])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleImportLicense = async (): Promise<void> => {
    setError(null)
    setNotice(null)
    const trimmed = rawLicenseJson.trim()
    if (!trimmed) {
      setError(zh ? '请先粘贴或载入 .rwlic 离线授权 JSON 内容。' : 'Please paste .rwlic JSON content first.')
      return
    }
    let envelope: unknown
    try {
      envelope = JSON.parse(trimmed)
    } catch {
      setError(zh ? '无效的 JSON 格式，请检查 .rwlic 文件内容是否完整。' : 'Invalid JSON format.')
      return
    }

    setLoading(true)
    try {
      const data = await callRuntime('/v1/licensing/import', 'POST', { envelope })
      if (data?.status) {
        setStatus(data.status as OpenCoreLicenseStatusView)
        setRawLicenseJson('')
        setShowImportBox(false)
        setNotice(
          zh
            ? `离线 Ed25519 验签通过：已激活 ${String(data.status.edition).toUpperCase()} 授权（${data.status.licenseId ?? ''}）。`
            : `Verified offline Ed25519 .rwlic license (${data.status.edition}).`
        )
      } else {
        setError(zh ? '当前运行态未就绪，请先启动本机运行态后再导入授权。' : 'Local runtime is not ready.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const handleClearLicense = async (): Promise<void> => {
    setError(null)
    setNotice(null)
    setLoading(true)
    try {
      const data = await callRuntime('/v1/licensing/current', 'DELETE')
      if (data?.status) {
        setStatus(data.status as OpenCoreLicenseStatusView)
      } else {
        setStatus(DEFAULT_COMMUNITY_STATUS)
      }
      setNotice(
        zh
          ? '已移除商业扩展授权，当前回到 Community MIT 开源社区版（全部核心能力持续离线可用）。'
          : 'Cleared commercial license; Community MIT core remains 100% unlocked offline.'
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const editionBadgeLabel =
    status.edition === 'enterprise'
      ? zh
        ? 'Enterprise 企业版 (Ed25519 离线已验签)'
        : 'Enterprise (Offline Verified)'
      : status.edition === 'pro'
        ? zh
          ? 'Pro 专业版 (Ed25519 离线已验签)'
          : 'Pro (Offline Verified)'
        : zh
          ? 'Community MIT 开源社区版 · 永久免费离线可用'
          : 'Community MIT · Free & Offline Forever'

  return (
    <SettingsCard
      title={zh ? `${brand.cnFullTitle} · Open Core 离线授权与产品矩阵` : `${brand.platform} · Open Core Offline License`}
      className="mt-6"
    >
      <SettingRow
        title={zh ? '当前版本与离线承诺' : 'Edition & Offline Guarantee'}
        description={
          zh
            ? '采用 Open Core 架构：开源社区版核心能力永久免费、100% 断网运行、零遥测上报；商业扩展通过离线 Ed25519 .rwlic 文件本地验签解锁。'
            : 'Open Core: Community MIT core stays 100% unlocked offline with zero telemetry; commercial packs unlock locally via Ed25519 .rwlic files.'
        }
        wideControl
        control={
          <div data-testid="settings-opencore-license-card" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                  {status.edition === 'community' ? (
                    <LockOpen className="h-4 w-4" />
                  ) : (
                    <ShieldCheck className="h-4 w-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <div data-testid="settings-license-edition" className="text-[13px] font-semibold text-ds-ink">
                    {editionBadgeLabel}
                  </div>
                  <div className="text-[11.5px] text-ds-muted">
                    {status.licenseId
                      ? `${status.organization ?? ''} · ${status.licenseId}${status.expiresAt ? ` · 有效期至 ${status.expiresAt.slice(0, 10)}` : ''}`
                      : zh
                        ? '对话 / 写作 / 本地知识库 (.rwkb) / 监测分析 / 报告硬护栏 / 安全 CAD DXF / 插件宿主全部已解锁'
                        : 'Chat, Write, Local KB (.rwkb), Monitoring, Guardrails, Safe CAD DXF & Plugin Host all unlocked'}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="settings-license-toggle-import"
                  onClick={() => setShowImportBox((v) => !v)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <KeyRound className="h-3.5 w-3.5 text-accent" />
                  <span>{zh ? '导入 .rwlic 离线授权' : 'Import .rwlic'}</span>
                </button>
                {status.licenseId ? (
                  <button
                    type="button"
                    data-testid="settings-license-clear"
                    disabled={loading}
                    onClick={() => void handleClearLicense()}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-300/70 bg-rose-500/10 px-2.5 text-[12px] font-medium text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{zh ? '清除授权' : 'Clear'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="settings-license-refresh"
                  aria-label={zh ? '刷新离线授权状态' : 'Refresh license status'}
                  disabled={loading}
                  onClick={() => void refresh()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>{zh ? '刷新' : 'Refresh'}</span>
                </button>
              </div>
            </div>

            {/* Commercial Entitlements Grid */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ENTITLEMENT_CATALOG.map((item) => {
                const active = status.activeEntitlements.includes(item.id)
                return (
                  <div
                    key={item.id}
                    data-testid={`settings-entitlement-${item.id}`}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-[12px] ${
                      active
                        ? 'border-emerald-500/40 bg-emerald-500/8'
                        : 'border-ds-border-muted bg-ds-card'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-ds-ink">{zh ? item.titleZh : item.titleEn}</div>
                      <div className="text-[11px] text-ds-muted">{item.descZh}</div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                        active
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-ds-subtle text-ds-muted'
                      }`}
                    >
                      {active ? (zh ? '已授权' : 'Active') : (zh ? '社区预览' : 'Preview')}
                    </span>
                  </div>
                )
              })}
            </div>

            {showImportBox ? (
              <div className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                <label
                  htmlFor="rwlic-json-textarea"
                  className="block text-[12px] font-medium text-ds-ink"
                >
                  {zh ? '粘贴 Ed25519 签名 .rwlic JSON 内容（纯本机离线校验，绝不联网）：' : 'Paste signed .rwlic JSON:'}
                </label>
                <textarea
                  id="rwlic-json-textarea"
                  data-testid="settings-license-json-input"
                  rows={4}
                  value={rawLicenseJson}
                  onChange={(e) => setRawLicenseJson(e.target.value)}
                  placeholder='{"payload":{"schemaVersion":1,"licenseId":"RWLIC-..."},"algorithm":"Ed25519","signature":"..."}'
                  className="w-full rounded-lg border border-ds-border bg-ds-card p-2.5 font-mono text-[11.5px] text-ds-ink outline-none focus:border-accent/60"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowImportBox(false)}
                    className="h-8 rounded-lg border border-ds-border-muted bg-ds-card px-3 text-[12px] text-ds-muted hover:text-ds-ink"
                  >
                    {zh ? '取消' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    data-testid="settings-license-submit-import"
                    disabled={loading}
                    onClick={() => void handleImportLicense()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white hover:brightness-105 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{zh ? '执行离线验签并激活' : 'Verify & Activate Offline'}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {notice ? (
              <div
                data-testid="settings-license-notice"
                role="status"
                className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{notice}</span>
              </div>
            ) : null}
            {error ? (
              <div
                data-testid="settings-license-error"
                role="alert"
                className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
              >
                {error}
              </div>
            ) : null}
          </div>
        }
      />

      <SettingRow
        title={zh ? '「睿坤」全系产品协同矩阵' : 'RailWise Product Suite'}
        description={
          zh
            ? '中英文双轨品牌体系：统一承接知识库、岩土反演、隧道视觉巡检、三维实景、业务治理与自动化采集。'
            : 'Unified bilingual product suite spanning KB, geotech, vision, 3D point clouds, OS governance, and TSM.'
        }
        wideControl
        control={
          <div
            data-testid="settings-ruikun-suite-matrix"
            className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,155px),1fr))] gap-2"
          >
            {SUITE_ENTRIES.map((item) => (
              <div
                key={item.en}
                className="rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-2"
              >
                <div className="text-[12px] font-semibold text-ds-ink">
                  {item.cn} · <span className="font-mono text-[11px] font-normal text-ds-muted">{item.en}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-ds-muted">{item.roleZh}</div>
              </div>
            ))}
          </div>
        }
      />
    </SettingsCard>
  )
}
