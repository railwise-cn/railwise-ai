import { getModelProviderPreset } from '@shared/app-settings'

export type ProviderConnectionTestPayload = {
  baseUrl: string
  apiKey?: string
  model?: string
  apiFormat?: string
  timeoutMs?: number
}

export type ProviderConnectionTestResult = {
  ok: boolean
  status?: number
  latencyMs: number
  code?: string
  message: string
  models?: string[]
}

export type ProviderReferenceLinks = {
  apiKeyUrl?: string
  docsUrl?: string
}

const BUILTIN_PROVIDER_LINKS: Record<string, ProviderReferenceLinks> = {
  deepseek: {
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com/'
  },
  openai: {
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/api-reference'
  },
  anthropic: {
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    docsUrl: 'https://docs.anthropic.com/en/api/messages'
  },
  openrouter: {
    apiKeyUrl: 'https://openrouter.ai/keys',
    docsUrl: 'https://openrouter.ai/docs/quickstart'
  },
  ollama: {
    docsUrl: 'https://ollama.com/library'
  },
  moonshot: {
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys',
    docsUrl: 'https://platform.moonshot.cn/docs/intro'
  },
  zhipu: {
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    docsUrl: 'https://open.bigmodel.cn/dev/api'
  },
  dashscope: {
    apiKeyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/developer-reference/compatibility-of-openai-with-dashscope'
  },
  siliconflow: {
    apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak',
    docsUrl: 'https://docs.siliconflow.cn/'
  },
  xiaomi: {
    apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys',
    docsUrl: 'https://platform.xiaomimimo.com/#/docs'
  },
  minimax: {
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    docsUrl: 'https://platform.minimax.io/docs/api-reference/text-anthropic-api'
  }
}

export function getProviderReferenceLinks(providerId: string | undefined): ProviderReferenceLinks {
  const normalized = (providerId ?? '').trim().toLowerCase()
  if (!normalized) return {}
  const preset = getModelProviderPreset(normalized)
  const fallback = BUILTIN_PROVIDER_LINKS[normalized]
  return {
    apiKeyUrl: preset?.apiKeyUrl?.trim() || fallback?.apiKeyUrl,
    docsUrl: preset?.docsUrl?.trim() || fallback?.docsUrl
  }
}

export function isLocalProviderWithoutKey(provider: { id?: string; baseUrl?: string } | null | undefined): boolean {
  if (!provider) return false
  const id = (provider.id ?? '').trim().toLowerCase()
  if (id === 'ollama') return true
  const rawUrl = (provider.baseUrl ?? '').trim()
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function isProviderConfigured(
  provider: { id?: string; apiKey?: string; baseUrl?: string } | null | undefined
): boolean {
  if (!provider) return false
  return Boolean(provider.apiKey?.trim()) || isLocalProviderWithoutKey(provider)
}

type WorkWiseWindowApi = {
  testModelProviderConnection?: (
    payload: ProviderConnectionTestPayload
  ) => Promise<ProviderConnectionTestResult>
}

export function getProviderConnectionTester():
  | ((payload: ProviderConnectionTestPayload) => Promise<ProviderConnectionTestResult>)
  | null {
  if (typeof window === 'undefined') return null
  const api = window.workwise as WorkWiseWindowApi | undefined
  return typeof api?.testModelProviderConnection === 'function'
    ? api.testModelProviderConnection.bind(api)
    : null
}

function isZhLanguage(lang?: string): boolean {
  const normalized = (lang ?? '').trim().toLowerCase()
  return normalized === 'zh' || normalized.startsWith('zh-')
}

export function formatProviderConnectionMessage(
  result: ProviderConnectionTestResult,
  language = 'zh'
): string {
  const zh = isZhLanguage(language)
  const latency = Number.isFinite(result.latencyMs) ? Math.max(0, Math.round(result.latencyMs)) : null
  if (result.ok) {
    const latencySuffix = latency != null ? ` · ${latency}ms` : ''
    const modelCount = Array.isArray(result.models) ? result.models.length : 0
    if (modelCount > 0) {
      return zh
        ? `连接成功${latencySuffix}（发现 ${modelCount} 个模型）`
        : `Connected${latencySuffix} (${modelCount} models found)`
    }
    return zh ? `连接成功${latencySuffix}` : `Connected${latencySuffix}`
  }

  const code = (result.code ?? '').trim().toLowerCase()
  const status = result.status
  const rawMessage = (result.message ?? '').trim()

  if (status === 401 || code === 'http_401' || code === 'unauthorized' || code === 'invalid_api_key') {
    return zh ? 'API Key 无效 (401)' : 'Invalid API key (401)'
  }
  if (status === 402 || code === 'http_402' || code === 'insufficient_balance') {
    return zh ? '账户余额不足 (402)' : 'Insufficient balance (402)'
  }
  if (status === 403 || code === 'http_403' || code === 'forbidden') {
    return zh ? '无权访问该接口或模型 (403)' : 'Access forbidden (403)'
  }
  if (status === 404 || code === 'http_404' || code === 'not_found') {
    return zh ? '接口地址或模型不存在 (404)' : 'Endpoint or model not found (404)'
  }
  if (status === 429 || code === 'http_429' || code === 'rate_limited') {
    return zh ? '请求限流 (429)' : 'Rate limited (429)'
  }
  if (
    code === 'timeout' ||
    code === 'timed_out' ||
    code === 'abort' ||
    /timeout|timed out|aborted/i.test(rawMessage)
  ) {
    return zh ? '连接超时' : 'Connection timed out'
  }
  if (
    code === 'unreachable' ||
    code === 'network_error' ||
    /econnrefused|enotfound|fetch failed|network/i.test(rawMessage)
  ) {
    return zh ? '无法连接到服务地址，请检查网络或 Base URL' : 'Could not reach the endpoint; check network or Base URL'
  }
  if (rawMessage) {
    return status ? `${rawMessage} (${status})` : rawMessage
  }
  if (status) {
    return zh ? `连接失败 (HTTP ${status})` : `Connection failed (HTTP ${status})`
  }
  return zh ? '连接失败' : 'Connection failed'
}
