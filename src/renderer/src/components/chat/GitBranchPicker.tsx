import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AlertCircle, Check, ChevronDown, GitBranch, Loader2, Plus, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { GitBranchesResult, GitRepositoryRow } from '@shared/git-branches'

type Props = {
  workspaceRoot: string
  onRepositoryRootChange?: (repositoryRoot: string) => void
}

export function GitBranchPicker({ workspaceRoot, onRepositoryRootChange }: Props): ReactElement | null {
  const { t } = useTranslation('common')
  const root = workspaceRoot.trim()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<GitBranchesResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [actingBranch, setActingBranch] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [requestRoot, setRequestRoot] = useState(root)
  const [repositoryRoot, setRepositoryRoot] = useState(root)
  const [repositories, setRepositories] = useState<GitRepositoryRow[]>([])
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const load = useCallback(async (targetRoot = root): Promise<void> => {
    const resolvedTargetRoot = targetRoot.trim() || root
    if (!resolvedTargetRoot || typeof window.workwise?.getGitBranches !== 'function') return
    setLoading(true)
    setError(null)
    try {
      const next = await window.workwise.getGitBranches(resolvedTargetRoot)
      setResult(next)
      if (!next.ok) {
        setError(next.message)
      } else {
        setRequestRoot(resolvedTargetRoot)
        setRepositoryRoot(next.repositoryRoot)
        onRepositoryRootChange?.(next.repositoryRoot)
        setRepositories((previous) => {
          const combined = [...previous, ...next.repositories]
          return [...new Map(combined.map((repository) => [repository.root, repository])).values()]
        })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [onRepositoryRootChange, root])

  useEffect(() => {
    setOpen(false)
    setQuery('')
    setResult(null)
    setError(null)
    setActingBranch(null)
    setRequestRoot(root)
    setRepositoryRoot(root)
    setRepositories([])
  }, [root])

  useEffect(() => {
    void load(root)
  }, [load, root])

  useEffect(() => {
    if (!open) return
    void load(requestRoot)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [load, open, requestRoot])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && wrapRef.current?.contains(target)) return
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const branches = useMemo(() => (result?.ok ? result.branches : []), [result])
  const filteredBranches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return branches
    return branches.filter((branch) => branch.name.toLowerCase().includes(q))
  }, [branches, query])

  const exactBranchExists = branches.some((branch) => branch.name === query.trim())
  const canCreate = query.trim().length > 0 && !exactBranchExists
  const currentBranch = result?.ok ? result.currentBranch : null
  const label = currentBranch || (result?.ok ? t('gitDetached') : t('gitBranchUnavailable'))

  const switchBranch = async (branch: string): Promise<void> => {
    if (!root || !branch || branch === currentBranch) {
      setOpen(false)
      return
    }
    setActingBranch(branch)
    setError(null)
    try {
      const next = await window.workwise.switchGitBranch(requestRoot, branch)
      setResult(next)
      if (!next.ok) {
        setError(next.message)
        return
      }
      setOpen(false)
      setQuery('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setActingBranch(null)
    }
  }

  const createBranch = async (): Promise<void> => {
    const branch = query.trim()
    if (!root || !branch) return
    setActingBranch(branch)
    setError(null)
    try {
      const next = await window.workwise.createAndSwitchGitBranch(requestRoot, branch)
      setResult(next)
      if (!next.ok) {
        setError(next.message)
        return
      }
      setOpen(false)
      setQuery('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setActingBranch(null)
    }
  }

  if (!root || !result?.ok) return null

  return (
    <div ref={wrapRef} className="ds-git-branch-picker ds-no-drag relative min-w-0">
      <button
        type="button"
        className="flex h-7 max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        onClick={() => setOpen((v) => !v)}
        title={t('gitBranch')}
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="min-w-0 max-w-[260px] truncate">{label}</span>
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-ds-faint" strokeWidth={2} />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={2} />
        )}
      </button>

      {open ? (
        <div
          style={{ width: 'min(420px, calc(100vw / var(--ds-ui-scale, 1) - 48px))' }}
          className="absolute bottom-[calc(100%+8px)] left-0 z-50 overflow-hidden rounded-xl border border-ds-border bg-ds-elevated shadow-panel"
        >
          <div className="flex items-center gap-2 border-b border-ds-border-muted px-3.5 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.8} />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setOpen(false)
                }
                if (e.key === 'Enter' && canCreate) {
                  e.preventDefault()
                  void createBranch()
                }
              }}
              placeholder={t('gitSearchBranches')}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ds-ink outline-none placeholder:text-ds-faint"
            />
          </div>

          <div className="max-h-[320px] overflow-y-auto px-2.5 py-2.5">
            {repositories.length > 1 ? (
              <div className="mb-2.5 border-b border-ds-border-muted pb-2.5">
                <div className="mb-1.5 px-1.5 text-[12px] font-medium text-ds-faint">
                  {t('gitRepositories')}
                </div>
                {repositories.map((repository) => (
                  <button
                    key={repository.root}
                    type="button"
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-ds-ink transition hover:bg-ds-hover"
                    onClick={() => void load(repository.root)}
                    disabled={loading || actingBranch != null}
                  >
                    <span className="min-w-0 flex-1 truncate">{repository.relativePath}</span>
                    {repository.root === repositoryRoot ? (
                      <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} />
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="mb-1.5 px-1.5 text-[12px] font-medium text-ds-faint">
              {t('gitBranches')}
            </div>

            {loading && !result ? (
              <div className="flex items-center gap-2 px-1.5 py-2.5 text-[13px] text-ds-muted">
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
                {t('gitBranchLoading')}
              </div>
            ) : null}

            {error ? (
              <div className="mb-2 flex gap-2 rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-[12px] leading-5 text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-100">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            ) : null}

            {filteredBranches.map((branch) => (
              <button
                key={branch.name}
                type="button"
                className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-ds-ink transition hover:bg-ds-hover"
                onClick={() => void switchBranch(branch.name)}
                disabled={actingBranch != null}
              >
                <GitBranch className="mt-0.5 h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.8} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{branch.name}</span>
                  {branch.current && result?.ok && result.dirtyCount > 0 ? (
                    <span className="mt-0.5 block text-[11.5px] text-ds-faint">
                      {t('gitDirtyFiles', { count: result.dirtyCount })}
                    </span>
                  ) : null}
                </span>
                {actingBranch === branch.name ? (
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-ds-muted" strokeWidth={2} />
                ) : branch.current ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" strokeWidth={2} />
                ) : null}
              </button>
            ))}

            {!loading && result?.ok && filteredBranches.length === 0 ? (
              <div className="px-1.5 py-2.5 text-[13px] text-ds-faint">{t('gitNoBranches')}</div>
            ) : null}
          </div>

          <div className="border-t border-ds-border-muted px-2.5 py-2">
            <button
              type="button"
              disabled={!canCreate || actingBranch != null}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
              onClick={() => void createBranch()}
            >
              {actingBranch === query.trim() ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ds-muted" strokeWidth={2} />
              ) : (
                <Plus className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.9} />
              )}
              <span className="min-w-0 truncate">
                {query.trim()
                  ? t('gitCreateNamedBranch', { branch: query.trim() })
                  : t('gitCreateBranch')}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
