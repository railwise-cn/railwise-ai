import { isExplicitCuaRequest } from './cua-driver.js'
import type { TaskInput } from './tasks.js'

/** Browser-neutral source intent. Rendering a local file is not external research. */
export const TASK_SOURCE_INFERENCE_VERSION = 1

const explanatory = /^(?:如何|怎么|怎样|什么是|介绍|解释|how\s+to\b|what\s+is\b)/i
const browserTool = /(?:browser|broswer|browse)[-_ ]?skill/i
const sourceAction = /采集|抓取|爬取|检索|搜索|查询|查找|查阅|读取|获取|收集|调研|调查|访问|\b(?:fetch|scrape|crawl|collect|research|search|retrieve|read|browse)\b/i
const externalSource = /网页|网站|官网|平台|在线|网上|互联网|公告|资讯|新闻|天气|原文|https?:\/\/|\b(?:web(?:page|site)?|sites?|urls?|online|news|weather)\b|\b(?:external|online|web)\s+sources?\b/i
const bareWwwHost = /^www\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

/** A pasted standalone public-style hostname, never a substring of a URL or email. */
export function bareWwwHosts(text: string): string[] {
  return text.split(/\s+/u)
    .map((token) => token.replace(/^[([（「“"']+|[)\]）」，。；、”"'!?,.;]+$/gu, ''))
    .filter((host) => host.length <= 253 && bareWwwHost.test(host))
    .map((host) => host.toLowerCase())
}

/** Resolve a user-facing source address without accepting arbitrary relative URLs. */
export function parseWebSourceAddress(value: string): URL {
  const address = value.trim()
  const host = address.match(/^(www\.[a-z0-9.-]+)(?=[/?#]|$)/i)?.[1]
  return new URL(host && bareWwwHost.test(host) && host.length <= 253 ? `https://${address}` : address)
}

/** Accept one complete user-provided HTTP(S) address without embedded credentials. */
export function explicitWebSourceUrl(value: string): string | undefined {
  const address = value.trim()
  if (!address || /\s/.test(address)) return undefined
  try {
    const url = parseWebSourceAddress(address)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return undefined
    return url.href
  } catch {
    return undefined
  }
}

/** Accept only a single URL the user supplied as a direct task answer. */
export function explicitWebSourceOrigin(value: string): string | undefined {
  const address = explicitWebSourceUrl(value)
  return address ? new URL(address).origin : undefined
}

function userProvidedSourceAnswers(inputs: readonly Pick<TaskInput, 'kind' | 'sourceId' | 'text'>[]): string[] {
  return inputs.flatMap(input => {
    if (input.kind === 'supplement') return input.sourceId === undefined ? [input.text] : []
    if (input.kind !== 'user_answer') return []
    if (explicitWebSourceUrl(input.text)) return [input.text]
    try {
      const parsed = JSON.parse(input.text) as { resolution?: { answers?: unknown } }
      if (!Array.isArray(parsed.resolution?.answers)) return []
      return parsed.resolution.answers.flatMap(answer => {
        if (!answer || typeof answer !== 'object' || !('value' in answer) || typeof answer.value !== 'string') return []
        return [answer.value]
      })
    } catch {
      return []
    }
  })
}

/** Collect URLs from the task and direct user replies for candidate browser review. */
export function taskUserProvidedSourceUrls(
  goal: string,
  inputs: readonly Pick<TaskInput, 'kind' | 'sourceId' | 'text'>[]
): string[] {
  return [...new Set([goal, ...userProvidedSourceAnswers(inputs)].flatMap(text => {
    const direct = explicitWebSourceUrl(text)
    if (direct) return [direct]
    const urls = [...text.matchAll(/https?:\/\/[^\s<>"'`）)，。]+/gi)]
      .map(match => explicitWebSourceUrl(match[0]))
      .filter((url): url is string => Boolean(url))
    return urls
  }))]
}

/** Exact HTTP(S) URLs from direct user answers, for read-only source access. */
export function taskReadOnlySourceUrls(
  acceptance: { requiresWebEvidence?: boolean },
  inputs: readonly Pick<TaskInput, 'kind' | 'sourceId' | 'text'>[]
): string[] {
  if (!acceptance.requiresWebEvidence) return []
  return [...new Set(userProvidedSourceAnswers(inputs)
    .map(explicitWebSourceUrl)
    .filter((url): url is string => Boolean(url)))]
}

/** A task's explicit deliverable contract and direct URL answers define read-only sources. */
export function taskReadOnlySourceOrigins(
  acceptance: { requiresWebEvidence?: boolean; requiredSourceOrigins?: readonly string[] },
  inputs: readonly Pick<TaskInput, 'kind' | 'sourceId' | 'text'>[]
): string[] {
  if (!acceptance.requiresWebEvidence) return []
  return [...new Set([
    ...(acceptance.requiredSourceOrigins ?? []),
    ...userProvidedSourceAnswers(inputs).map(explicitWebSourceOrigin).filter((origin): origin is string => Boolean(origin))
  ])]
}

function asksForExternalRead(text: string): boolean {
  // Explicit local inputs and prohibitions are not requests to fetch a website.
  const request = text.replace(/(?:无需|不需要|不要|禁止|不必)(?:(?:从|在|去)(?:互联网|网上|网站|网页|官网)上?)?(?:联网|采集|抓取|爬取|检索|搜索|查询|查找|查阅|读取|获取|访问)(?:网页|网站|官网|平台|外部(?:资料|数据|来源)|互联网|网上)?/g, '')
    .replace(/(?:读取|解析|查找|查阅|\bread\b|\bparse\b)\s*(?:本地|附件|local|attached)/gi, '')
  return sourceAction.test(request) && (externalSource.test(request) || bareWwwHosts(request).length > 0) ||
    /(?:打开|浏览|访问|\bopen\b|\bvisit\b)[\s\S]{0,100}https?:\/\//i.test(request) ||
    /(?:根据|参照|基于|\b(?:from|based\s+on)\b)[\s\S]{0,60}https?:\/\//i.test(request)
}

/**
 * Strip system-injected Write Assistant / managed-instruction envelopes
 * (`[写作上下文]`, `[RailWise 知识库检索结果]`, `[引用片段]`/`[引用原文]`,
 * `[Code managed instructions]`) so reference URLs or helper boilerplate
 * never trigger false web-evidence or feed-summary gates.
 */
function stripStructuredContextEnvelope(text: string): string {
  let normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n*\[Current Left-Pane Workspace View:[^\]]*\]/g, '')
  const codeMarker = '[Current user request]'
  const codeIdx = normalized.lastIndexOf(codeMarker)
  if (codeIdx >= 0 && normalized.slice(0, codeIdx).includes('[Code managed instructions]')) {
    normalized = normalized.slice(codeIdx + codeMarker.length).trimStart()
  }
  const writeReqMarker = '[用户请求]'
  if (!normalized.includes('[写作上下文]') || !normalized.includes(writeReqMarker)) {
    return normalized
  }
  const requests: string[] = []
  let cursor = 0
  while (cursor < normalized.length) {
    const markerIndex = normalized.indexOf(writeReqMarker, cursor)
    if (markerIndex < 0) break
    const requestStart = markerIndex + writeReqMarker.length
    const nextContext = normalized.indexOf('\n[写作上下文]', requestStart)
    const nextRequest = normalized.indexOf(`\n${writeReqMarker}`, requestStart)
    const candidates = [nextContext, nextRequest].filter((index) => index >= 0)
    const requestEnd = candidates.length > 0 ? Math.min(...candidates) : normalized.length
    const request = normalized.slice(requestStart, requestEnd).trim()
    if (request) requests.push(request)
    cursor = requestEnd > requestStart ? requestEnd : requestStart
  }
  return requests.join('\n\n').trim()
}

/** Positive local creation intent, never a blanket exemption for HTML output. */
export function isLocalHtmlCreativeRequest(text: string): boolean {
  const intent = stripStructuredContextEnvelope(text)
  return !explanatory.test(intent.trim()) &&
    /创建|生成|制作|编写|绘制|设计|写一个|做一个|\b(?:create|generate|make|build|write|draw|design)\b/i.test(intent) &&
    /\bhtml?\b|\bsvg\b|网页|动画|\b(?:webpage|animation)\b/i.test(intent) && !asksForExternalRead(intent)
}

export function requiresWebSourceEvidence(text: string): boolean {
  const intent = stripStructuredContextEnvelope(text)
  if (explanatory.test(intent.trim())) return false
  if (asksForExternalRead(intent) || asksForObservedFeedSummary(intent)) return true
  if (isLocalHtmlCreativeRequest(intent)) return false
  if (isExplicitCuaRequest(intent) && !browserTool.test(intent)) return false
  return browserTool.test(intent) || /浏览器|网页.*(?:点击|填写|填表|操作|截图|提取|打开)|(?:点击|填写|填表|操作|截图|提取).*网页|\b(?:chrome|edge)\b/i.test(intent)
}

/** Literal output names only; wildcard or absolute-path requests remain unmet by an unrelated managed file. */
export function requiredLocalHtmlFileNames(text: string): string[] {
  const names = [...text.matchAll(/(?:命名(?:为)?|文件名(?:为|是|叫)?|保存(?:为|到)|输出(?:为)?|\bname(?:d)?\b|\bfile\s*name\b|\bsave\s+as\b)\s*[:：=]?\s*["“'`「]?([^"“”'`「」，。；\n]{1,300}?\.html?)\b/gi)]
    .map(match => match[1]!.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
  return [...new Set(names)]
}

/** UI hint only. The server additionally checks stopped state, receipts and files. */
export function legacyLocalArtifactSourceMismatch(task: { goal: string; acceptance: {
  kind: string; requiresWebEvidence?: boolean; requiredSourceOrigins?: readonly string[]; requiredFormats?: readonly string[]
  sourceInferenceVersion?: number; requiresExternalEffects?: boolean; schedule?: unknown
} }): boolean {
  return task.acceptance.kind === 'files' && task.acceptance.requiresWebEvidence === true &&
    task.acceptance.sourceInferenceVersion === undefined && !task.acceptance.requiredSourceOrigins?.length &&
    !task.acceptance.requiresExternalEffects && !task.acceptance.schedule &&
    Boolean(task.acceptance.requiredFormats?.length && task.acceptance.requiredFormats.every(format => ['html', 'htm'].includes(format))) &&
    !/(?:生成|导出|保存|输出|制作|创建|\b(?:create|generate|export|save|produce)\b)[^。；\n]{0,80}\b(?:pdf|docx?|pptx?|xlsx?|markdown|png|jpe?g|dxf|dwg)\b/i.test(task.goal) &&
    !/(?:生成|导出|保存|输出|\b(?:create|generate|export|save)\b)[^。；\n]{0,50}\bsvg\s*(?:文件|files?\b)/i.test(task.goal) && isLocalHtmlCreativeRequest(task.goal)
}

/** Chosen only from the original user task; model evidence cannot change this basis. */
export function asksForObservedFeedSummary(text: string): boolean {
  const intent = stripStructuredContextEnvelope(text)
  const subscription = /订阅[\s\S]{0,60}(?:列表|推送|信息流|feed)|(?:列表|推送|信息流|feed)[\s\S]{0,60}订阅|\b(?:subscribed?\s+(?:list|feed)|subscription\s+(?:list|feed)|rss\s+feed|atom\s+feed)\b/i.test(intent)
  const summary = /汇总|整理|筛选|摘要|\b(?:summari[sz]e|digest|filter|aggregate)\b/i.test(intent)
  const affirmative = intent.replace(/(?:无需|不需要|不要|禁止|不必)(?:再|逐条)?(?:打开|读取|查看|核验|采集|抓取)(?:官方|公告|正式)?(?:正文|原文|详情)/g, '')
  const primary = /(?:打开|读取|查看|核验|采集|抓取)[^。；\n]{0,16}(?:公告正文|官方原文|正式正文|原始正文)|\b(?:read|verify|open)\b[^.;\n]{0,40}\b(?:primary\s+(?:source|document)|official\s+(?:text|document))\b/i.test(affirmative)
  return !explanatory.test(intent.trim()) && subscription && summary && !primary && !/(?:模拟|合成数据|synthetic|mock)/i.test(intent) && (sourceAction.test(intent) || /https?:\/\//i.test(intent))
}
