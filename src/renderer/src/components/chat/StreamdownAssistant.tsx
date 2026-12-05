import { memo, useMemo } from 'react'
import type { ComponentPropsWithRef, MouseEvent, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Streamdown, type AnimateOptions, type StreamdownProps } from 'streamdown'
import remarkGfm from 'remark-gfm'
import { harden } from 'rehype-harden'
import 'streamdown/styles.css'
import {
  FILE_REFERENCE_PROTOCOL,
  parseFileReferenceHref,
  rehypeFileReferences
} from '../../lib/file-references'
import { useValidatedFileReference } from '../../lib/file-reference-validation'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { MarkdownWorkspaceContext, useMarkdownWorkspaceRoot } from './MarkdownWorkspaceContext'
import { StreamdownCode } from './StreamdownCode'

/**
 * Tuned for faster, cleaner single-line streaming:
 * - keep per-character reveal for short CJK/plain text
 * - use a quick fade instead of blur
 * - reduce stagger so chunks don't "crawl" across the screen
 */
const STREAMING_ANIMATED: AnimateOptions = {
  sep: 'char',
  duration: 120,
  stagger: 8,
  easing: 'ease-out',
  animation: 'fadeIn'
}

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

const BLOCK_MARKDOWN_REGEX =
  /(^|\n)\s{0,3}(#{1,6}\s|[-+*]\s|\d+\.\s|>\s|```|~~~)|(^|\n)\|.+\|/m

const INLINE_STRUCTURED_MARKDOWN_REGEX =
  /`[^`\n]+`|!\[[^\]]*]\([^)\n]+\)|\[[^\]]+]\([^)\n]+\)/
const MULTILINE_TEXT_REGEX = /\r?\n/
const MAX_ANIMATED_STREAMING_CHARS = 600

export function shouldAnimateStreamingText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (trimmed.length > MAX_ANIMATED_STREAMING_CHARS) return false
  if (MULTILINE_TEXT_REGEX.test(trimmed)) return false
  return !(
    BLOCK_MARKDOWN_REGEX.test(trimmed) ||
    INLINE_STRUCTURED_MARKDOWN_REGEX.test(trimmed)
  )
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
}

const REMARK_PLUGINS: StreamdownProps['remarkPlugins'] = [remarkGfm]

export const StreamdownAssistant = memo(function StreamdownAssistant({ text, streaming, className, workspaceRoot, restricted }: Props): ReactElement {
  const { t } = useTranslation('common')
  const animated = streaming && shouldAnimateStreamingText(text) ? STREAMING_ANIMATED : false
  const isAnimating = animated !== false
  const translations = useMemo(() => ({
    copyTable: t('markdownCopyTable'),
    downloadTable: t('markdownDownloadTable'),
    viewFullscreen: t('markdownViewFullscreen')
  }), [t])

  return (
    <MarkdownWorkspaceContext.Provider value={workspaceRoot}>
      <Streamdown
        className={className}
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown={streaming}
        isAnimating={isAnimating}
        animated={animated}
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={restricted ? restrictedComponents : components}
        skipHtml={restricted || undefined}
        translations={translations}
      >
        {text}
      </Streamdown>
    </MarkdownWorkspaceContext.Provider>
  )
})
