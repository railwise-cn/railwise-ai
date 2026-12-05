import { useEffect, useState } from 'react'
import { parseUsageResponse } from './usage-response'

export type ThreadUsageSummary = {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cachedTokens: number
  cacheMissTokens: number
  cacheHitRate: number | null
  totalTokens: number
  costUsd: number
  costCny: number | null
  costKnown: boolean
  cacheSavingsUsd: number
  cacheSavingsCny: number | null
  tokenEconomySavingsTokens: number
  tokenEconomySavingsUsd: number
  tokenEconomySavingsCny: number | null
  lastPromptTokens: number | null
  contextWindowTokens: number | null
  turns: number
}

export type ThreadUsageState = {
  usage: ThreadUsageSummary | null
  loading: boolean
  loaded: boolean
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function hasFiniteNumber(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === 'number' && Number.isFinite(record[key])
}

function usageRate(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return new Intl.NumberFormat().format(value)
}

function isChineseLocale(locale?: string): boolean {
  const normalized = (locale ?? '').trim().toLowerCase()
  return normalized === 'zh' || normalized.startsWith('zh-')
}

function fallbackLocale(): string {
  return typeof navigator !== 'undefined' ? navigator.language : 'en'
}

function formatMoneyValue(value: number): string {
  const safeValue = Number.isFinite(value) ? value : 0
  return safeValue.toFixed(safeValue >= 1 ? 2 : 4)
}

export function formatCost(
  costUsd: number,
  locale = fallbackLocale(),
  costCny?: number | null,
  costKnown = true
): string {
  if (!costKnown) return '—'
  if (isChineseLocale(locale)) {
    const safeUsd = Number.isFinite(costUsd) ? costUsd : 0
    const value = typeof costCny === 'number' && Number.isFinite(costCny) ? costCny : safeUsd * 7.2
    return `￥${formatMoneyValue(value)}`
  }
  return `$${formatMoneyValue(costUsd)}`
}

export function formatPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '-'
  const percent = Math.max(0, Math.min(100, value * 100))
  if (percent === 0 || percent >= 10) return `${Math.round(percent)}%`
  return `${percent.toFixed(1)}%`
}

export async function loadThreadUsage(threadId: string): Promise<ThreadUsageSummary | null> {
  if (typeof window.workwise?.runtimeRequest !== 'function') return null
  const params = new URLSearchParams({
    group_by: 'thread',
    thread_id: threadId
  })
  const r = await window.workwise.runtimeRequest(`/v1/usage?${params.toString()}`, 'GET')
  if (!r.ok || !r.body.trim()) return null
  const parsed = parseUsageResponse<{
    buckets?: Array<Record<string, unknown>>
  }>(r.body, 'thread usage')
  const bucket = parsed.buckets?.find((item) => {
    const candidates = [item.thread_id, item.key, item.id, item.label]
    return candidates.some((candidate) => candidate === threadId)
  })
  if (!bucket) return null
  const inputTokens = usageNumber(bucket.input_tokens)
  const outputTokens = usageNumber(bucket.output_tokens)
  const reasoningTokens = usageNumber(bucket.reasoning_tokens ?? bucket.reasoningTokens)
  const bucketCacheHitRate = usageRate(bucket.cache_hit_rate)
  const hasBucketCacheTelemetry = bucketCacheHitRate !== null
  const cachedTokens = hasBucketCacheTelemetry
      ? usageNumber(bucket.cached_tokens)
      : 0
  const cacheMissTokens = hasBucketCacheTelemetry
      ? usageNumber(bucket.cache_miss_tokens)
      : 0
  const cacheHitRate = bucketCacheHitRate
  const totalTokens = inputTokens + outputTokens
  const costUsd = usageNumber(bucket.cost_usd)
  const costCny = hasFiniteNumber(bucket, 'cost_cny') ? usageNumber(bucket.cost_cny) : null
  const rawCostKnown = bucket.cost_known ?? bucket.costKnown
  const costKnown = typeof rawCostKnown === 'boolean'
    ? rawCostKnown
    : (costUsd > 0 || (costCny ?? 0) > 0 || hasFiniteNumber(bucket, 'cost_usd') || hasFiniteNumber(bucket, 'cost_cny'))
  const cacheSavingsUsd = usageNumber(bucket.cache_savings_usd ?? bucket.cacheSavingsUsd)
  const cacheSavingsCny = hasFiniteNumber(bucket, 'cache_savings_cny')
    ? usageNumber(bucket.cache_savings_cny)
    : hasFiniteNumber(bucket, 'cacheSavingsCny')
      ? usageNumber(bucket.cacheSavingsCny)
      : null
  const tokenEconomySavingsTokens = usageNumber(bucket.token_economy_savings_tokens)
  const tokenEconomySavingsUsd = usageNumber(bucket.token_economy_savings_usd)
  const tokenEconomySavingsCny = hasFiniteNumber(bucket, 'token_economy_savings_cny')
    ? usageNumber(bucket.token_economy_savings_cny)
    : null
  const rawLastPromptTokens = usageNumber(bucket.last_prompt_tokens ?? bucket.lastPromptTokens)
  const lastPromptTokens = rawLastPromptTokens > 0 ? rawLastPromptTokens : null
  const rawContextWindowTokens = usageNumber(bucket.context_window_tokens ?? bucket.contextWindowTokens)
  const contextWindowTokens = rawContextWindowTokens > 0 ? rawContextWindowTokens : null
  const turns = usageNumber(bucket.turns)
  if (
    totalTokens <= 0 &&
    cachedTokens <= 0 &&
    costUsd <= 0 &&
    (costCny ?? 0) <= 0 &&
    cacheSavingsUsd <= 0 &&
    (cacheSavingsCny ?? 0) <= 0 &&
    tokenEconomySavingsTokens <= 0 &&
    tokenEconomySavingsUsd <= 0 &&
    (tokenEconomySavingsCny ?? 0) <= 0 &&
    turns <= 0
  ) return null
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cachedTokens,
    cacheMissTokens,
    cacheHitRate,
    totalTokens,
    costUsd,
    costCny,
    costKnown,
    cacheSavingsUsd,
    cacheSavingsCny,
    tokenEconomySavingsTokens,
    tokenEconomySavingsUsd,
    tokenEconomySavingsCny,
    lastPromptTokens,
    contextWindowTokens,
    turns
  }
}

export function useThreadUsageState(
  threadId: string | null | undefined,
  enabled: boolean,
  refreshKey: unknown
): ThreadUsageState {
  const [state, setState] = useState<ThreadUsageState>({
    usage: null,
    loading: false,
    loaded: false
  })

  useEffect(() => {
    let cancelled = false
    if (!threadId || !enabled) {
      setState({ usage: null, loading: false, loaded: false })
      return
    }
    setState((current) => ({ ...current, loading: true }))
    void loadThreadUsage(threadId)
      .then((usage) => {
        if (!cancelled) setState({ usage, loading: false, loaded: true })
      })
      .catch(() => {
        if (!cancelled) setState({ usage: null, loading: false, loaded: true })
      })
    return () => {
      cancelled = true
    }
  }, [enabled, refreshKey, threadId])

  return state
}

export function useThreadUsage(
  threadId: string | null | undefined,
  enabled: boolean,
  refreshKey: unknown
): ThreadUsageSummary | null {
  return useThreadUsageState(threadId, enabled, refreshKey).usage
}
