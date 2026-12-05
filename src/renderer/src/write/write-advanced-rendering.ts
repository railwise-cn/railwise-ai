import { createWriteMarkdownIt, escapeWriteHtml, renderWriteMath } from '@shared/write-advanced-markdown'
import { sanitizeWriteMermaidSvg, validateWriteMermaidSource } from '@shared/write-mermaid-policy'
import { loadWriteMarkdownImage } from './markdown-image'
import 'katex/dist/katex.min.css'

const markdown = createWriteMarkdownIt()
markdown.renderer.rules.image = (tokens, index) => {
  const token = tokens[index]
  return `<span data-write-preview-image="${encodeURIComponent(token.attrGet('src') ?? '')}" data-write-alt="${encodeURIComponent(token.content)}"><span>${escapeWriteHtml(token.content || 'Image')}</span></span>`
}
markdown.renderer.rules.link_open = (tokens, index) => `<a data-write-link="${encodeURIComponent(tokens[index].attrGet('href') ?? '')}" href="#">`

export function renderWriteAdvancedPreview(source: string, focusSourceOffset?: number): string {
  if (focusSourceOffset === undefined) return markdown.render(source)
  const env: Record<string, unknown> = {}
  const tokens = markdown.parse(source, env)
  const line = source.slice(0, Math.max(0, focusSourceOffset)).split('\n').length - 1
  const index = tokens.findIndex((token) => token.type !== 'inline' && token.map && token.map[0] <= line && line < token.map[1])
  if (index < 0) return markdown.renderer.render(tokens, markdown.options, env)
  // A trusted inert marker locates the edited syntax without splitting the
  // document parse, so footnote numbering and definitions retain full context.
  return markdown.renderer.render(tokens.slice(0, index), markdown.options, env)
    + '<span data-write-preview-focus="true" aria-hidden="true"></span>'
    + markdown.renderer.render(tokens.slice(index), markdown.options, env)
}

const MAX_RENDERER_DIAGRAM_CACHE = 64
const MAX_RENDERER_IMAGE_CACHE = 96

const diagramCacheByApi = new WeakMap<object, Map<string, string>>()
const imageCacheByApi = new WeakMap<object, Map<string, string>>()

function getApiScopedCache(
  registry: WeakMap<object, Map<string, string>>,
  apiRef: object | undefined
): Map<string, string> | null {
  if (!apiRef) return null
  let cache = registry.get(apiRef)
  if (!cache) {
    cache = new Map()
    registry.set(apiRef, cache)
  }
  return cache
}

function lruGet(cache: Map<string, string> | null, key: string): string | undefined {
  if (!cache) return undefined
  const value = cache.get(key)
  if (value === undefined) return undefined
  cache.delete(key)
  cache.set(key, value)
  return value
}

function lruSet(cache: Map<string, string> | null, key: string, value: string, maxEntries: number): void {
  if (!cache) return
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function currentMermaidTheme(): 'light' | 'dark' {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark') {
    return 'dark'
  }
  return 'light'
}

export async function renderWriteMermaid(source: string): Promise<string> {
  const policy = validateWriteMermaidSource(source)
  if (!policy.ok) throw new Error(policy.message)
  const renderFn = window.workwise?.renderWriteMermaidPreview
  if (typeof renderFn !== 'function') throw new Error('The local diagram renderer is unavailable.')
  const theme = currentMermaidTheme()
  const cacheKey = `${theme}:${source}`
  const cache = getApiScopedCache(diagramCacheByApi, renderFn as unknown as object)
  const cached = lruGet(cache, cacheKey)
  if (cached) return cached
  const result = await renderFn(theme === 'dark' ? { source, theme } : { source })
  if (!result.ok) throw new Error(result.message)
  const sanitized = sanitizeWriteMermaidSvg(result.svg)
  if (sanitized) lruSet(cache, cacheKey, sanitized, MAX_RENDERER_DIAGRAM_CACHE)
  return sanitized
}

export async function hydrateWriteAdvancedDiagrams(root: HTMLElement): Promise<void> {
  await Promise.all(Array.from(root.querySelectorAll<HTMLElement>('[data-write-mermaid]')).map(async (placeholder) => {
    if (placeholder.dataset.writeDiagramReady === 'true') return
    let source: string
    try { source = decodeURIComponent(placeholder.dataset.writeMermaid ?? '') } catch { return }
    try {
      const svg = await renderWriteMermaid(source)
      if (!root.contains(placeholder)) return
      // An SVG image has its own document: diagram styles cannot affect the
      // workbench, and event handlers/resources cannot become live app nodes.
      const image = document.createElement('img')
      image.alt = 'Mermaid diagram'
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      image.dataset.writeDiagramImage = 'true'
      placeholder.replaceChildren(image)
      placeholder.dataset.writeDiagramReady = 'true'
    } catch (error) {
      if (!root.contains(placeholder)) return
      placeholder.dataset.writeDiagramError = 'true'
      placeholder.replaceChildren()
      const message = document.createElement('p')
      message.className = 'write-advanced-error'
      message.setAttribute('role', 'status')
      message.textContent = `Mermaid: ${error instanceof Error ? error.message : String(error)}`
      const code = document.createElement('pre')
      code.textContent = source
      placeholder.append(message, code)
    }
  }))
}

export async function hydrateWriteAdvancedImages(root: HTMLElement, filePath?: string | null, workspaceRoot?: string): Promise<void> {
  const readFn = window.workwise?.readWorkspaceImage
  const cache = getApiScopedCache(
    imageCacheByApi,
    typeof readFn === 'function' ? (readFn as unknown as object) : undefined
  )
  await Promise.all(Array.from(root.querySelectorAll<HTMLElement>('[data-write-preview-image]')).map(async (placeholder) => {
    let source: string; let alt: string
    try { source = decodeURIComponent(placeholder.dataset.writePreviewImage ?? ''); alt = decodeURIComponent(placeholder.dataset.writeAlt ?? '') } catch { return }
    const cacheKey = `${workspaceRoot ?? ''}\0${filePath ?? ''}\0${source}`
    const cachedSrc = lruGet(cache, cacheKey)
    if (cachedSrc) {
      if (!root.contains(placeholder)) return
      const element = document.createElement('img')
      element.alt = alt
      element.src = cachedSrc
      placeholder.replaceChildren(element)
      return
    }
    const image = await loadWriteMarkdownImage(source, filePath, workspaceRoot)
    if (!root.contains(placeholder)) return
    if (!image.ok) { placeholder.title = image.message; return }
    lruSet(cache, cacheKey, image.src, MAX_RENDERER_IMAGE_CACHE)
    const element = document.createElement('img')
    element.alt = alt
    element.src = image.src
    placeholder.replaceChildren(element)
  }))
}

export { renderWriteMath }
