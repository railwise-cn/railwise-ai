import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ExternalLink, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  PptMasterDeliverableVerifyRequest,
  PptMasterDeliverableVerifyResult
} from '@shared/ppt-master-services'
import { useChatStore } from '../../store/chat-store'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'

function latestAssistantClaim(
  blocks: Array<{ kind: string; text?: string }>
): { text: string; pptxName?: string } | null {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block.kind !== 'assistant' || !block.text) continue
    if (
      /(完整交付|PPT\s*已生成|已交付|交付完成|导出成功|成果文件|输出文件|文件路径)/i.test(block.text) &&
      /\.pptx|ppt_master|slideCount/i.test(block.text)
    ) {
      const pptxMatches = block.text.match(/([^\s`）)\]]+\.pptx)/gi)
      return {
        text: block.text,
        pptxName: pptxMatches ? pptxMatches[pptxMatches.length - 1] : undefined
      }
    }
  }
  return null
}

function projectDirFromClaim(claim: string, workspaceRoot: string): string | null {
  const projectMatch = claim.match(/projects\/([^/\s）)\]]+)/i)
  if (projectMatch) {
    try {
      return `${workspaceRoot.replace(/\/$/, '')}/projects/${decodeURIComponent(projectMatch[1])}`
    } catch {
      return `${workspaceRoot.replace(/\/$/, '')}/projects/${projectMatch[1]}`
    }
  }
  const absoluteMatch = claim.match(/(\/[^\s]*?\/projects\/[^\s]*?)(?:\s|$|，|。)/)
  if (absoluteMatch) {
    return absoluteMatch[1].replace(/\.pptx$/, '').split('/').slice(0, -1).join('/')
  }
  return null
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function PptMasterDeliveryVerification({
  workspaceRoot
}: {
  workspaceRoot: string
}): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language)
  const blocks = useChatStore((state) => state.blocks)
  const [result, setResult] = useState<PptMasterDeliverableVerifyResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [openingDesign, setOpeningDesign] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resolvedProjectDir, setResolvedProjectDir] = useState<string | null>(null)
  const lastClaimRef = useRef<string | null>(null)

  const claim = useMemo(
    () => latestAssistantClaim(blocks as Array<{ kind: string; text?: string }>),
    [blocks]
  )
  const projectDir = useMemo(
    () => (claim ? projectDirFromClaim(claim.text, workspaceRoot) : null),
    [claim, workspaceRoot]
  )

  useEffect(() => {
    if (!claim) {
      setResolvedProjectDir(null)
      return
    }
    if (projectDir) {
      setResolvedProjectDir(projectDir)
      return
    }
    if (!claim.pptxName || !window.workwise?.listWorkspaceDirectory) {
      setResolvedProjectDir(null)
      return
    }
    let cancelled = false
    const fileName = claim.pptxName.split('/').pop() as string
    const scan = async (): Promise<void> => {
      try {
        const rootResult = await window.workwise.listWorkspaceDirectory({ workspaceRoot, path: 'projects' })
        if (!rootResult.ok) {
          if (!cancelled) setResolvedProjectDir(null)
          return
        }
        for (const project of rootResult.entries) {
          if (project.type !== 'directory') continue
          const exportsResult = await window.workwise.listWorkspaceDirectory({
            workspaceRoot,
            path: `${project.path}/exports`
          })
          if (
            exportsResult.ok &&
            exportsResult.entries.some((entry) => entry.type === 'file' && entry.name === fileName)
          ) {
            if (!cancelled) setResolvedProjectDir(project.path)
            return
          }
          const projectRootResult = await window.workwise.listWorkspaceDirectory({
            workspaceRoot,
            path: project.path
          })
          if (
            projectRootResult.ok &&
            projectRootResult.entries.some((entry) => entry.type === 'file' && entry.name === fileName)
          ) {
            if (!cancelled) setResolvedProjectDir(project.path)
            return
          }
        }
        if (!cancelled) setResolvedProjectDir(null)
      } catch {
        if (!cancelled) setResolvedProjectDir(null)
      }
    }
    void scan()
    return () => {
      cancelled = true
    }
  }, [claim, projectDir, workspaceRoot])

  useEffect(() => {
    if (!claim || !resolvedProjectDir || !workspaceRoot.trim()) {
      setResult(null)
      lastClaimRef.current = null
      return
    }
    const claimKey = `${resolvedProjectDir}\u0000${claim.text}`
    if (lastClaimRef.current === claimKey) return
    lastClaimRef.current = claimKey
    let cancelled = false
    const timer = window.setTimeout(() => {
      setBusy(true)
      setError(null)
      const request: PptMasterDeliverableVerifyRequest = { workspaceRoot, projectDir: resolvedProjectDir }
      window.workwise
        .verifyPptMasterDeliverable(request)
        .then((verifyResult) => {
          if (!cancelled) setResult(verifyResult)
        })
        .catch((cause: unknown) => {
          if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
        })
        .finally(() => {
          if (!cancelled) setBusy(false)
        })
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [claim, resolvedProjectDir, workspaceRoot])

  if (!claim || !resolvedProjectDir) return null

  const handleOpenInDesign = async (): Promise<void> => {
    const filePath = result?.file?.path
    if (!filePath || openingDesign || typeof window.workwise?.importPptxToDesign !== 'function') return
    setOpeningDesign(true)
    setError(null)
    try {
      const imported = await window.workwise.importPptxToDesign({
        workspaceRoot,
        sourcePath: filePath
      })
      if (!imported.ok || !imported.document) {
        throw new Error(imported.message || (zh ? '无法在设计工作区打开此 PPTX。' : 'Failed to open PPTX in Design.'))
      }
      useDesignWorkspaceStore.setState({ workspaceRoot })
      useDesignWorkspaceStore.getState().loadDocument(imported.document, {
        activePageId: imported.activePageId,
        persistedRevision: imported.persistedRevision ?? null
      })
      useChatStore.getState().setRoute('design')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOpeningDesign(false)
    }
  }

  const PassIcon = result?.ok ? ShieldCheck : ShieldAlert
  return (
    <div
      className={`mx-3 mb-2 rounded-xl border px-3 py-2 text-[12px] leading-5 ${
        result?.ok
          ? 'border-emerald-300/70 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200'
          : result
            ? 'border-red-300/70 bg-red-50 text-red-800 dark:border-red-800/70 dark:bg-red-950/30 dark:text-red-200'
            : 'border-ds-border bg-ds-card/80 text-ds-muted'
      }`}
    >
      <div className="flex items-start gap-2">
        {busy ? (
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-ds-faint" />
        ) : (
          <PassIcon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.9} />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 truncate font-semibold">
              {busy
                ? t('pptVerifyRunning')
                : result?.ok
                  ? t('pptVerifyPassed')
                  : result
                    ? t('pptVerifyFailed')
                    : t('pptVerifyChecking')}
            </div>
            {result?.file?.path ? (
              <button
                type="button"
                disabled={openingDesign}
                onClick={() => void handleOpenInDesign()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-current/25 bg-white/70 px-2 py-0.5 text-[11px] font-medium transition hover:bg-white dark:bg-white/10 dark:hover:bg-white/15 disabled:opacity-50"
              >
                {openingDesign ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <ExternalLink className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                )}
                {zh ? '在设计中打开' : 'Open in Design'}
              </button>
            ) : null}
          </div>
          {error ? (
            <div className="mt-0.5 text-red-600 dark:text-red-300">{error}</div>
          ) : result ? (
            <div className="mt-0.5 space-y-0.5">
              <div className="truncate">
                {result.file
                  ? `${result.file.path.split('/').pop()} · ${formatBytes(result.file.size)} · ${new Date(result.file.modifiedAt).toLocaleString()}`
                  : resolvedProjectDir}
              </div>
              {result.slideCount !== undefined ? (
                <div>
                  {t('pptVerifySlides', {
                    actual: result.slideCount,
                    expected: result.expectedSlides ?? result.slideCount
                  })}
                </div>
              ) : null}
              {result.notesCount !== undefined ? (
                <div>{t('pptVerifyNotes', { count: result.notesCount })}</div>
              ) : null}
              {!result.ok && result.issues.length > 0 ? (
                <div className="text-red-600 dark:text-red-300">
                  {result.issues.map((issue) => (
                    <div key={issue}>· {issue}</div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
