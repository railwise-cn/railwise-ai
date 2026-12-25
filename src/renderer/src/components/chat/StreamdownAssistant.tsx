import { memo, useMemo } from 'react'
import type { ComponentPropsWithRef, MouseEvent, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Streamdown, type StreamdownProps } from 'streamdown'
import remarkGfm from 'remark-gfm'
import { harden } from 'rehype-harden'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import {
  FILE_REFERENCE_PROTOCOL,
  parseFileReferenceHref,
  rehypeFileReferences
} from '../../lib/file-references'
import { useValidatedFileReference } from '../../lib/file-reference-validation'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import {
  MarkdownLinkHandlerContext,
  MarkdownMathContext,
  MarkdownWorkspaceContext,
  useMarkdownLinkHandler,
  useMarkdownWorkspaceRoot
} from './MarkdownWorkspaceContext'
import { extractAssistantMath } from '../../lib/assistant-math'
import { StreamdownCode } from './StreamdownCode'

const rehypePlugins = [
  rehypeFileReferences,
  [
    harden,
    {
      allowedLinkPrefixes: ['*'],
      // Only WorkWise-generated workspace references use this protocol. The
      // click handler still canonicalizes and contains the path before opening
      // it; dangerous protocols such as file:, data:, and javascript: remain
      // blocked by rehype-harden.
      allowedProtocols: [FILE_REFERENCE_PROTOCOL]
    }
  ]
] satisfies StreamdownProps['rehypePlugins']

const components = {
  code: StreamdownCode,
  a: StreamdownLink
} satisfies StreamdownProps['components']

function MarkdownImageLabel({ alt }: ComponentPropsWithRef<'img'> & { node?: unknown }): ReactElement | null {
  return typeof alt === 'string' && alt ? <span>{alt}</span> : null
}

const restrictedComponents = {
  ...components,
  // Delivery notes describe artifacts; rendering them does not fetch media.
  img: MarkdownImageLabel
} satisfies StreamdownProps['components']

type StreamdownLinkProps = ComponentPropsWithRef<'a'> & { node?: unknown }

function StreamdownLink({
  href,
  children,
  className,
  title
}: StreamdownLinkProps): ReactElement {
  const workspaceRoot = useMarkdownWorkspaceRoot()
  const onLinkClick = useMarkdownLinkHandler()
  const fileTarget = useMemo(() => parseFileReferenceHref(href), [href])
  const validation = useValidatedFileReference(fileTarget, workspaceRoot)
  const isExternal = href ? /^(https?:|mailto:)/i.test(href) : false
  const cleanClassName = className?.replace(/\bds-file-reference-link\b/g, '').trim()

  if (fileTarget && validation.status !== 'valid') {
    return (
      <span className={cleanClassName} title={title}>
        {children}
      </span>
    )
  }

  const resolvedFileTarget =
    fileTarget && validation.status === 'valid'
      ? { ...fileTarget, path: validation.path }
      : null

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (resolvedFileTarget) {
      event.preventDefault()
      previewWorkspaceFile({ ...resolvedFileTarget, workspaceRoot })
      return
    }

    if (href && onLinkClick && onLinkClick(href)) {
      event.preventDefault()
      return
    }

    if (isExternal && href && typeof window.workwise?.openExternal === 'function') {
      event.preventDefault()
      void window.workwise.openExternal(href).catch(() => undefined)
    }
  }

  const handleDoubleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!resolvedFileTarget) return
    event.preventDefault()
    void openWorkspacePathInEditor(resolvedFileTarget, workspaceRoot).then((result) => {
      if (!result.ok) {
        void window.workwise?.logError?.('editor-open', 'Failed to open file reference', {
          message: result.message,
          target: resolvedFileTarget
        })?.catch(() => undefined)
      }
    })
  }

  return (
    <a
      href={href}
      title={title}
      className={[
        resolvedFileTarget ? 'ds-file-reference-link' : '',
        cleanClassName
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      {children}
    </a>
  )
}

/**
 * Per-character `streamdown` animation (`sep: 'char'`) wraps every single glyph
 * in its own animated `<span>`, which breaks DirectWrite shaping/kerning on
 * Windows variable fonts (causing visible glyph overlap such as "a a a BBBCCC")
 * and triggers `streamdown@2.5.0`'s render-phase char-count reset on double
 * renders. Keep streaming animation disabled so incremental SSE markdown
 * renders directly as contiguous text runs.
 */
export function shouldAnimateStreamingText(_text: string): boolean {
  return false
}

type Props = {
  /** Markdown source */
  text: string
  /**
   * When true (live SSE chunking), uses Streamdown `streaming` mode with a
   * fast char-level fade so the output feels responsive without the heavy blur.
   */
  streaming: boolean
  className?: string
  workspaceRoot?: string
  /** Task delivery notes render Markdown without raw HTML or image resources. */
  restricted?: boolean
  /** Optional click interceptor; returning true handles navigation in-app instead of opening external browser. */
  onLinkClick?: (href: string) => boolean
}

type MdastNode = {
  type?: string
  value?: string
  children?: MdastNode[]
}

/**
 * Convert standalone `<br>` / `<br/>` MDAST `html` nodes (commonly emitted by
 * LLMs inside GFM table cells) into safe standard MDAST `break` nodes while
 * leaving all other raw HTML escaped and code spans untouched.
 */
function remarkSafeBr() {
  return (tree: MdastNode): void => {
    const visit = (node: MdastNode): void => {
      if (!Array.isArray(node.children)) return
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i]!
        if (child.type === 'html' && typeof child.value === 'string' && /^<br\s*\/?>$/i.test(child.value.trim())) {
          node.children[i] = { type: 'break' }
        } else {
          visit(child)
        }
      }
    }
    visit(tree)
  }
}

// Disable single-tilde strikethrough (`~foo~`) so Chinese engineering ranges
// like `5~10 m（穿越核心区加密至 3~5 m）` never render as accidental deletions;
// standard GFM double-tilde (`~~deleted~~`) remains fully supported.
const REMARK_PLUGINS: StreamdownProps['remarkPlugins'] = [[remarkGfm, { singleTilde: false }], remarkSafeBr]

export const StreamdownAssistant = memo(function StreamdownAssistant({ text, streaming, className, workspaceRoot, restricted, onLinkClick }: Props): ReactElement {
  const { t } = useTranslation('common')
  const translations = useMemo(() => ({
    copyTable: t('markdownCopyTable'),
    downloadTable: t('markdownDownloadTable'),
    viewFullscreen: t('markdownViewFullscreen')
  }), [t])
  const prepared = useMemo(() => extractAssistantMath(text), [text])

  return (
    <MarkdownWorkspaceContext.Provider value={workspaceRoot}>
      <MarkdownLinkHandlerContext.Provider value={onLinkClick}>
        <MarkdownMathContext.Provider value={prepared.registry}>
          <Streamdown
            className={className}
            mode={streaming ? 'streaming' : 'static'}
            parseIncompleteMarkdown={streaming}
            isAnimating={false}
            animated={false}
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={rehypePlugins}
            components={restricted ? restrictedComponents : components}
            skipHtml={restricted || undefined}
            translations={translations}
          >
            {prepared.text}
          </Streamdown>
        </MarkdownMathContext.Provider>
      </MarkdownLinkHandlerContext.Provider>
    </MarkdownWorkspaceContext.Provider>
  )
})
