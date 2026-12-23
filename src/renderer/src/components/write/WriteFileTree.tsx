import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, FileText, FilePlus2, Folder, FolderInput, FolderPlus, Image, MoreHorizontal, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { isWriteImageFileExtension, isWriteWorkspaceEntry } from '@shared/write-text-file'
import {
  normalizeWorkspaceSlash,
  stripWorkspacePathPrefix,
  workspacePathsEqual
} from '../../lib/workspace-file-key'
import {
  SidebarIconButton,
  SidebarSectionHeader,
  SidebarTreeRow
} from '../sidebar/SidebarPrimitives'

type Props = {
  rootDirectory: string
  entriesByDir: Record<string, WorkspaceEntry[]>
  expandedDirs: Set<string>
  loadingDirs: Record<string, boolean>
  selectedFilePath: string | null
  error: string | null
  rootLoading?: boolean
  onToggleDir: (path: string) => void
  onSelectFile: (path: string) => void
  onCreateFile: (directoryPath?: string) => void
  onCreateDirectory: (directoryPath?: string) => void
  onRenameEntry: (entry: WorkspaceEntry) => void
  onMoveEntry?: (entry: WorkspaceEntry) => void
  onDeleteEntry: (entry: WorkspaceEntry) => void
  onRefresh: () => void
  showHeader?: boolean
  showRootLabel?: boolean
}

function normalizePath(value: string): string {
  return normalizeWorkspaceSlash(value)
}

function basenameFromPath(value: string): string {
  const normalized = normalizePath(value)
  const segments = normalized.split('/').filter(Boolean)
  return segments[segments.length - 1] || normalized
}

function relativeDisplayPath(root: string, target: string): string {
  if (workspacePathsEqual(root, target)) return basenameFromPath(target)
  const stripped = stripWorkspacePathPrefix(target, root)
  if (stripped !== null) return stripped
  return basenameFromPath(target)
}

function isAssistantInternalDirectory(entry: WorkspaceEntry): boolean {
  return entry.type === 'directory' && entry.name === '.deepseek'
}

function isWriteDocument(entry: WorkspaceEntry): boolean {
  return !isAssistantInternalDirectory(entry) && isWriteWorkspaceEntry(entry)
}

function isImageEntry(entry: WorkspaceEntry): boolean {
  return entry.type === 'file' && isWriteImageFileExtension(entry.ext)
}

type TreeActionButtonProps = {
  title: string
  children: ReactNode
  onClick: () => void
  tone?: 'default' | 'accent' | 'danger'
}

function TreeActionButton({
  title,
  children,
  onClick,
  tone = 'default'
}: TreeActionButtonProps): ReactElement {
  return (
    <SidebarIconButton
      onClick={onClick}
      title={title}
      tone={tone}
      stopPropagation
    >
      {children}
    </SidebarIconButton>
  )
}

export function WriteFileTree({
  rootDirectory,
  entriesByDir,
  expandedDirs,
  loadingDirs,
  selectedFilePath,
  error,
  rootLoading = false,
  onToggleDir,
  onSelectFile,
  onCreateFile,
  onCreateDirectory,
  onRenameEntry,
  onMoveEntry,
  onDeleteEntry,
  onRefresh,
  showHeader = true,
  showRootLabel = true
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null)
  const menuContainerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!openMenuPath) return
    const onPointerDown = (event: MouseEvent): void => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenuPath(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpenMenuPath(null)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openMenuPath])
  const hasRootSnapshot = Object.prototype.hasOwnProperty.call(entriesByDir, rootDirectory)
  const rootEntries = (entriesByDir[rootDirectory] ?? []).filter(isWriteDocument)

  const renderEntries = (dirPath: string, depth: number): ReactElement[] => {
    const entries = (entriesByDir[dirPath] ?? []).filter(isWriteDocument)
    return entries.flatMap((entry) => {
      const isDirectory = entry.type === 'directory'
      const expanded = isDirectory && expandedDirs.has(entry.path)
      const loading = isDirectory && loadingDirs[entry.path]
      const selected = !isDirectory && Boolean(selectedFilePath && workspacePathsEqual(selectedFilePath, entry.path))
      const imageEntry = isImageEntry(entry)
      const menuOpen = openMenuPath === entry.path
      const row = (
        <div key={entry.path} className="relative">
          <SidebarTreeRow
            active={selected}
            onClick={() => (isDirectory ? onToggleDir(entry.path) : onSelectFile(entry.path))}
            className="min-h-[32px]"
            buttonClassName="items-center gap-2 py-1.5 pr-2.5"
            buttonStyle={{ paddingLeft: 10 + depth * 14 }}
            title={relativeDisplayPath(rootDirectory, entry.path)}
            actionsVisibility={menuOpen ? 'visible' : 'hidden'}
            actionsLayout="overlay"
            actions={
              <TreeActionButton
                title={t('writeMoreActions')}
                onClick={() => setOpenMenuPath((current) => (current === entry.path ? null : entry.path))}
              >
                <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.9} />
              </TreeActionButton>
            }
          >
            {isDirectory ? (
              expanded ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
              )
            ) : (
              <span className="h-3 w-3 shrink-0" aria-hidden />
            )}
            {isDirectory ? (
              <Folder className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.75} />
            ) : imageEntry ? (
              <Image className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-accent' : 'text-emerald-600/75 dark:text-emerald-300/80'}`} strokeWidth={1.8} />
            ) : (
              <FileText className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-accent' : 'text-ds-faint/90'}`} strokeWidth={1.8} />
            )}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {loading ? (
              <span className="shrink-0 text-[11px] text-ds-faint">{t('writeLoadingShort')}</span>
            ) : null}
          </SidebarTreeRow>
          {menuOpen ? (
            <div
              ref={menuContainerRef}
              role="menu"
              className="absolute right-1.5 top-full z-40 mt-1 w-40 overflow-hidden rounded-xl border border-ds-border bg-ds-card p-1 shadow-[0_14px_32px_rgba(15,23,42,0.16)]"
            >
              {isDirectory ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setOpenMenuPath(null); onCreateFile(entry.path) }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-accent" strokeWidth={1.8} />
                    <span>{t('writeCreateFileInFolder')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setOpenMenuPath(null); onCreateDirectory(entry.path) }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.8} />
                    <span>{t('writeCreateFolderInFolder')}</span>
                  </button>
                  <div className="my-1 h-px bg-ds-border-muted" />
                </>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpenMenuPath(null); onRenameEntry(entry) }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover"
              >
                <Pencil className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.85} />
                <span>{t('writeRenameEntry')}</span>
              </button>
              {onMoveEntry ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setOpenMenuPath(null); onMoveEntry(entry) }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ds-ink transition hover:bg-ds-hover"
                >
                  <FolderInput className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.85} />
                  <span>{t('writeMoveEntry')}</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpenMenuPath(null); onDeleteEntry(entry) }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-red-600 transition hover:bg-red-500/10 dark:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                <span>{isDirectory ? t('writeDeleteFolder') : t('writeDeleteFile')}</span>
              </button>
            </div>
          ) : null}
          {isDirectory && expanded ? <div>{renderEntries(entry.path, depth + 1)}</div> : null}
        </div>
      )
      return row
    })
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {showHeader ? (
        <SidebarSectionHeader
          label={t('writeWorkspaceFiles')}
          actions={
            <>
              <TreeActionButton
                title={t('writeCreateFile')}
                onClick={() => onCreateFile()}
                tone="accent"
              >
                <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              </TreeActionButton>
              <TreeActionButton
                title={t('writeCreateFolder')}
                onClick={() => onCreateDirectory()}
              >
                <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
              </TreeActionButton>
              <TreeActionButton
                title={t('writeRefreshWorkspace')}
                onClick={onRefresh}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              </TreeActionButton>
            </>
          }
        />
      ) : null}

      {showRootLabel ? (
        <div className="px-2 pb-1 text-[11.5px] text-ds-faint">
          <span className="block truncate" title={rootDirectory}>
            {basenameFromPath(rootDirectory)}
          </span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {error ? (
          <div className="mx-2 mt-2 rounded-lg border border-red-200/70 bg-red-50/80 px-2.5 py-2 text-[12px] leading-5 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
            {error}
          </div>
        ) : rootLoading || !hasRootSnapshot ? (
          <div className="space-y-1.5 px-2 py-2" aria-label={t('writeLoadingWorkspace')}>
            {[0, 1, 2, 3, 4].map((item) => (
              <div
                key={item}
                className="h-8 animate-pulse rounded-lg bg-ds-hover/70"
                style={{ width: `${92 - item * 8}%` }}
              />
            ))}
          </div>
        ) : rootEntries.length === 0 ? (
          <div className="mx-2 mt-2 rounded-2xl border border-dashed border-ds-border-muted bg-ds-main/35 px-3 py-4">
            <p className="text-[14px] font-medium text-ds-muted">
              {t('writeWorkspaceEmpty')}
            </p>
            <p className="mt-1 text-[13px] leading-5 text-ds-faint">
              {t('writeWorkspaceEmptySub')}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onCreateFile()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-accent" strokeWidth={1.9} />
                {t('writeCreateFirstFile')}
              </button>
              <button
                type="button"
                onClick={() => onCreateDirectory()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
              >
                <FolderPlus className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
                {t('writeCreateFirstFolder')}
              </button>
            </div>
          </div>
        ) : (
          <div>{renderEntries(rootDirectory, 0)}</div>
        )}
      </div>
    </div>
  )
}
