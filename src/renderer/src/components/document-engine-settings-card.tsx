import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { DocumentEngineId, DocumentEngineStatusV1, DocumentParsingMode } from '@shared/agent-workbench'
import type { DocumentSettingsV1 } from '@shared/app-settings'
import { CheckCircle2, CircleAlert, Download, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { SettingsCard, SettingRow } from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'

type Props = {
  documents: DocumentSettingsV1
  workspaceRoot: string
  selectControlClass: string
  update: (patch: { documents: Partial<DocumentSettingsV1> }) => void
  t: (key: string, options?: Record<string, unknown>) => string
}

function engineName(id: DocumentEngineId, zh: boolean): string {
  if (id === 'markitdown') return 'Microsoft MarkItDown'
  if (id === 'unlimited-ocr-local') return zh ? 'Unlimited-OCR（本机服务）' : 'Unlimited-OCR (Local Server)'
  if (id === 'mineru-local') return zh ? 'MinerU（本机）' : 'MinerU (Local)'
  return zh ? 'MinerU（企业私有服务）' : 'MinerU (Private Enterprise)'
}

export function DocumentEngineSettingsCard({ documents, update, t }: Props): ReactElement {
  const { t: tCommon, i18n } = useTranslation('common')
  const zh = i18n.resolvedLanguage?.toLowerCase().startsWith('zh') ?? true
  const refreshLabel = tCommon('taskWorkspaceRefresh', { defaultValue: zh ? '刷新' : 'Refresh' })
  const [engines, setEngines] = useState<DocumentEngineStatusV1[]>([])
  const [loading, setLoading] = useState(true)
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      setEngines(await window.workwise.listDocumentEngines())
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const installMineru = async (): Promise<void> => {
    const confirmed = await window.workwise.confirmDialog({
      message: t('documentMineruInstallConfirm'),
      detail: t('documentMineruInstallDetail'),
      confirmLabel: t('documentMineruInstall'),
      cancelLabel: t('cancel')
    })
    if (!confirmed) return
    setInstalling(true)
    setError(null)
    try {
      await window.workwise.installDocumentEngine('mineru-local')
      await refresh()
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      setInstalling(false)
    }
  }

  const visibleEngines = engines.filter((engine) => engine.id !== 'mineru-private')
  const hasLegacyPrivateUrl = Boolean(documents.privateMineruServerUrl.trim())

  return (
    <SettingsCard title={t('documentEngineTitle')} className="mt-6">
      <SettingRow
        title={t('documentParsingMode')}
        description={t('documentParsingModeDesc')}
        control={
          <AccessibleSelect<DocumentParsingMode>
            value={documents.parsingMode}
            ariaLabel={t('documentParsingMode')}
            testId="settings-select-document-parsing-mode"
            options={[
              { value: 'auto', label: t('documentParsingAuto') },
              { value: 'fast', label: t('documentParsingFast') },
              { value: 'accurate', label: t('documentParsingAccurate') }
            ]}
            onChange={(parsingMode) => update({ documents: { parsingMode } })}
          />
        }
      />
      <SettingRow
        title={t('documentEngines')}
        description={t('documentEnginesDesc')}
        wideControl
        control={
          <div className="space-y-2">
            {visibleEngines.map((engine) => (
              <div key={engine.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-ds-border-muted bg-ds-main/45 px-3 py-3">
                <span className={`grid h-8 w-8 place-items-center rounded-lg ${engine.state === 'available' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'}`}>{engine.state === 'available' ? <CheckCircle2 className="h-4 w-4" /> : <CircleAlert className="h-4 w-4" />}</span>
                <span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold text-ds-ink">{engineName(engine.id, zh)}</span><span className="block text-[11.5px] leading-5 text-ds-faint">{engine.version || t(`documentEngineState_${engine.state}`)} · {engine.attribution}</span>{engine.message ? <span className="block text-[11.5px] leading-5 text-ds-muted">{engine.message}</span> : null}</span>
                {engine.id === 'mineru-local' && engine.state === 'not_installed' ? <button type="button" disabled={installing} onClick={() => void installMineru()} className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-50">{installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}{installing ? t('documentMineruInstalling') : t('documentMineruInstall')}</button> : null}
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.5px] text-ds-faint"><span>{t('documentLocalPrivacy')}</span><div className="flex gap-2"><button type="button" onClick={() => void window.workwise.openExternal('https://github.com/opendatalab/MinerU/blob/master/LICENSE.md')} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-ds-hover hover:text-ds-ink"><ExternalLink className="h-3 w-3" />{t('documentMineruLicense')}</button><button type="button" data-testid="settings-document-engines-refresh" aria-label={zh ? '刷新文档解析引擎状态' : 'Refresh document engine status'} disabled={loading} onClick={() => void refresh()} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-ds-hover hover:text-ds-ink">{loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}{refreshLabel}</button></div></div>
          </div>
        }
      />
      <SettingRow
        title={t('documentUnlimitedOcr')}
        description={t('documentUnlimitedOcrDesc')}
        wideControl
        control={<input aria-label={t('documentUnlimitedOcr')} data-testid="settings-input-unlimited-ocr-url" className="w-full rounded-xl border border-ds-border bg-ds-main/50 px-3 py-2 text-[13px] text-ds-ink outline-none focus:border-accent/40" value={documents.unlimitedOcrServerUrl} placeholder="http://127.0.0.1:3000" onChange={(event) => update({ documents: { unlimitedOcrServerUrl: event.target.value } })} />}
      />
      {hasLegacyPrivateUrl ? (
        <div className="mx-3 my-3 rounded-xl border border-amber-300/70 bg-amber-50/70 px-3 py-2.5 text-[12px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/25 dark:text-amber-200">
          {zh
            ? `检测到旧版已保存的私有 MinerU 地址（${documents.privateMineruServerUrl}），配置已保留但当前版本暂未开放私有远端传输，请优先使用本机 MinerU 或本机 Unlimited-OCR。`
            : `Legacy private MinerU URL (${documents.privateMineruServerUrl}) is preserved in config, but private remote upload is not enabled in this build. Use local MinerU or local Unlimited-OCR instead.`}
        </div>
      ) : null}
      {error ? <div className="mx-3 my-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-[12px] text-red-800 dark:bg-red-950/20 dark:text-red-200">{error}</div> : null}
    </SettingsCard>
  )
}
