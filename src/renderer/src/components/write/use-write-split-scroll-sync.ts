import { useEffect, type RefObject } from 'react'

type UseWriteSplitScrollSyncOptions = {
  enabled: boolean
  editorRootRef: RefObject<HTMLElement | null>
  previewRef: RefObject<HTMLElement | null>
  rebindKey?: unknown
}

export function useWriteSplitScrollSync({
  enabled,
  editorRootRef,
  previewRef,
  rebindKey
}: UseWriteSplitScrollSyncOptions): void {
  useEffect(() => {
    if (!enabled) return

    const editor = editorRootRef.current?.querySelector<HTMLElement>('.cm-scroller') ?? null
    const preview = previewRef.current
    if (!editor || !preview) return

    const echo = { editor: 0, preview: 0 }

    let editorFrame = 0
    let previewFrame = 0

    const collectHeadingAnchors = (): Array<{ editorTop: number; previewTop: number }> => {
      const editorHeadings = Array.from(editor.querySelectorAll<HTMLElement>('.cm-write-md-heading, .cm-line'))
        .filter((el) => el.classList.contains('cm-write-md-heading') || /^#{1,6}\s+/.test(el.textContent ?? ''))
      const previewHeadings = Array.from(preview.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))
      if (editorHeadings.length === 0 || previewHeadings.length === 0) return []
      const normalizeText = (raw: string): string =>
        raw.replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase()
      const editorRect = editor.getBoundingClientRect()
      const previewRect = preview.getBoundingClientRect()
      const previewByText = new Map<string, HTMLElement[]>()
      for (const h of previewHeadings) {
        const key = normalizeText(h.textContent ?? '')
        if (!key) continue
        const list = previewByText.get(key)
        if (list) list.push(h)
        else previewByText.set(key, [h])
      }
      const usedCounts = new Map<string, number>()
      const anchors: Array<{ editorTop: number; previewTop: number }> = []
      for (const eh of editorHeadings) {
        const key = normalizeText(eh.textContent ?? '')
        if (!key) continue
        const matches = previewByText.get(key)
        const idx = usedCounts.get(key) ?? 0
        if (!matches || idx >= matches.length) continue
        usedCounts.set(key, idx + 1)
        const ph = matches[idx]!
        const editorTop = eh.getBoundingClientRect().top - editorRect.top + editor.scrollTop
        const previewTop = ph.getBoundingClientRect().top - previewRect.top + preview.scrollTop
        if (anchors.length === 0 || (editorTop > anchors[anchors.length - 1]!.editorTop && previewTop > anchors[anchors.length - 1]!.previewTop)) {
          anchors.push({ editorTop, previewTop })
        }
      }
      return anchors
    }

    const computeAnchoredTargetTop = (
      source: HTMLElement,
      target: HTMLElement,
      sourceKey: 'editor' | 'preview'
    ): number => {
      const sourceRange = source.scrollHeight - source.clientHeight
      const targetRange = target.scrollHeight - target.clientHeight
      if (sourceRange <= 0 || targetRange <= 0) return 0
      const anchors = collectHeadingAnchors()
      if (anchors.length > 0) {
        const pts = [
          { s: 0, t: 0 },
          ...anchors.map((a) => sourceKey === 'editor' ? { s: a.editorTop, t: a.previewTop } : { s: a.previewTop, t: a.editorTop }),
          { s: sourceRange, t: targetRange }
        ]
        const cur = source.scrollTop
        for (let i = 0; i < pts.length - 1; i += 1) {
          const a = pts[i]!
          const b = pts[i + 1]!
          if (cur >= a.s && cur <= b.s && b.s > a.s) {
            const frac = (cur - a.s) / (b.s - a.s)
            return Math.max(0, Math.min(targetRange, a.t + frac * (b.t - a.t)))
          }
        }
      }
      return (source.scrollTop / sourceRange) * targetRange
    }

    const bindSync = (
      source: HTMLElement,
      target: HTMLElement,
      sourceKey: 'editor' | 'preview',
      targetKey: 'editor' | 'preview'
    ) => {
      let pending = false

      return () => {
        if (echo[sourceKey] > 0) {
          echo[sourceKey] -= 1
          return
        }
        if (pending) return

        pending = true
        const frameId = window.requestAnimationFrame(() => {
          pending = false
          const sourceRange = source.scrollHeight - source.clientHeight
          const targetRange = target.scrollHeight - target.clientHeight
          if (sourceRange <= 0 || targetRange <= 0) return

          const nextTop = computeAnchoredTargetTop(source, target, sourceKey)
          if (Math.abs(target.scrollTop - nextTop) < 1) return

          echo[targetKey] += 1
          target.scrollTop = nextTop
        })
        if (sourceKey === 'editor') editorFrame = frameId
        else previewFrame = frameId
      }
    }

    const onEditorScroll = bindSync(editor, preview, 'editor', 'preview')
    const onPreviewScroll = bindSync(preview, editor, 'preview', 'editor')

    editor.addEventListener('scroll', onEditorScroll, { passive: true })
    preview.addEventListener('scroll', onPreviewScroll, { passive: true })

    return () => {
      if (editorFrame) window.cancelAnimationFrame(editorFrame)
      if (previewFrame) window.cancelAnimationFrame(previewFrame)
      editor.removeEventListener('scroll', onEditorScroll)
      preview.removeEventListener('scroll', onPreviewScroll)
    }
  }, [enabled, editorRootRef, previewRef, rebindKey])
}
