import { TechnicalDetails } from '../ui/TechnicalDetails'
import { useConnectionNotice } from './use-connection-notice'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Loader2, X } from 'lucide-react'
import type { McpServerConfigV2 } from '@shared/agent-workbench'
import type { MarketplaceCatalogPackageEntryV1 } from '@shared/marketplace'
import { AMAP_READ_TOOLS, RAILWISE_KB_MCP_ENDPOINT, RAILWISE_KB_READ_TOOLS } from '@shared/engineering-marketplace'
import { currentMcpConnectionCheck, mcpToolDiscoveryPassed } from '@shared/mcp-connection-check'

export function ReadonlyConnectorSetup({ entry, onClose, onInstall, onChanged }: {
  entry: MarketplaceCatalogPackageEntryV1
  onClose: () => void
  onInstall: () => void
  onChanged: () => void | Promise<void>
}): ReactElement {
  const { t } = useTranslation('common')
  const amap = entry.package.id === 'amap-maps'
  const railwiseKb = entry.package.id === 'railwise-kb'
  const serverId = amap
    ? 'amap-maps-server'
    : railwiseKb
      ? 'railwise-kb-server'
      : 'zotero-mcp-server'
  const expectedPreset = amap
    ? 'amap-readonly'
    : railwiseKb
      ? 'railwise-kb-readonly'
      : 'zotero-readonly'
  const [server, setServer] = useState<McpServerConfigV2>()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const { message, detail, setMessage, reportError } = useConnectionNotice()
  const [connected, setConnected] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const keydown = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', keydown)
    return () => { window.removeEventListener('keydown', keydown); previous?.focus() }
  }, [onClose])
  useEffect(() => {
    let active = true
    void window.workwise.listMcpServers().then(servers => {
      if (!active) return
      const current = servers.find(item => item.id === serverId)
      setServer(current)
      setConnected(mcpToolDiscoveryPassed(current))
    })
      .catch(() => { if (active) setMessage(t('readonlyConnectorLoadFailed', '读取连接配置失败，请重试。')) })
    return () => { active = false }
  }, [serverId, setMessage, t])

  const check = async (): Promise<void> => {
    setBusy(true); setMessage(''); setConnected(false)
    try {
      let current = (await window.workwise.listMcpServers()).find(item => item.id === serverId)
      if (amap && (key.trim() || !current)) {
        if (current && (current.source !== 'managed-tool' || current.managedPreset !== 'amap-readonly')) {
          setMessage(t('readonlyConnectorSameNamePreserved', '同名的已有连接配置已保留，请在高级连接设置中管理。'))
          return
        }
        if (!key.trim()) {
          setMessage(t('readonlyConnectorAmapKeyRequired', '请输入高德 Web 服务 Key。'))
          return
        }
        current = await window.workwise.saveMcpServer({ config: {
          id: serverId, name: t('readonlyConnectorAmapName', '高德地图'), scope: 'global', transport: 'http', url: 'https://mcp.amap.com/mcp',
          timeoutMs: 30_000, source: 'managed-tool', managedPreset: 'amap-readonly',
          toolPolicy: { '*': 'deny', ...Object.fromEntries(AMAP_READ_TOOLS.map(name => [name, 'allow' as const])) },
          readOnlyTools: [...AMAP_READ_TOOLS], enabled: false, ...(current?.credentialRef ? { credentialRef: current.credentialRef } : {})
        }, expectedRevision: current?.revision ?? 0, idempotencyKey: crypto.randomUUID() })
        current = await window.workwise.setMcpServerCredential({ serverId, accessToken: key.trim(), expectedRevision: current.revision, idempotencyKey: crypto.randomUUID() })
        setKey('')
        setServer(current)
      }
      if (railwiseKb && !current) {
        current = await window.workwise.saveMcpServer({ config: {
          id: serverId, name: t('readonlyConnectorRailwiseKbName', 'RailWise 官方工程知识库'), scope: 'global', transport: 'http', url: RAILWISE_KB_MCP_ENDPOINT,
          timeoutMs: 30_000, source: 'managed-tool', managedPreset: 'railwise-kb-readonly',
          toolPolicy: { '*': 'deny', ...Object.fromEntries(RAILWISE_KB_READ_TOOLS.map(name => [name, 'allow' as const])) },
          readOnlyTools: [...RAILWISE_KB_READ_TOOLS], enabled: false
        }, expectedRevision: 0, idempotencyKey: crypto.randomUUID() })
        setServer(current)
      }
      if (!current) { setMessage(t('readonlyConnectorInstallFirst', '请先安装连接器。')); return }
      if (current.managedPreset !== expectedPreset) {
        setMessage(t('readonlyConnectorExistingConfigPreserved', '同名的已有配置已保留，请在高级连接设置中管理。'))
        return
      }
      const result = await window.workwise.testMcpServer(serverId, current.workspaceRoot)
      const updated = (await window.workwise.listMcpServers()).find(item => item.id === serverId)
      await onChanged()
      setServer(updated)
      setConnected(mcpToolDiscoveryPassed(updated))
      if (result.state === 'connected' && result.authorized) setMessage('')
      else reportError(result.message, t('readonlyConnectorNotReady', '连接尚未就绪。请核对配置后再检查连接。'))
    } catch (error) { reportError(error) }
    finally { setBusy(false) }
  }

  const toggle = async (): Promise<void> => {
    if (!server) return
    setBusy(true)
    try {
      const current = (await window.workwise.listMcpServers()).find(item => item.id === serverId)
      if (!current) { setMessage(t('readonlyConnectorConfigChanged', '连接配置有变，请重新打开详情。')); return }
      const saved = await window.workwise.saveMcpServer({ config: { ...current, enabled: !server.enabled }, expectedRevision: current.revision, idempotencyKey: crypto.randomUUID() })
      await onChanged()
      setServer(saved)
      setConnected(mcpToolDiscoveryPassed(saved))
      setMessage(saved.enabled
        ? t('readonlyConnectorEnabledNotice', '已启用只读工具。')
        : t('readonlyConnectorDisabledNotice', '已停用，重新启用前请检查连接。'))
    } catch (error) { reportError(error) }
    finally { setBusy(false) }
  }

  const displayName = t(`pluginCatalogPackage_${entry.package.id}_name`, { defaultValue: entry.package.name })
  const displaySummary = t(`pluginCatalogPackage_${entry.package.id}_summary`, {
    productName: t('productName', 'RailWise AI'),
    defaultValue: entry.package.summary
  })
  const checkEvidence = currentMcpConnectionCheck(server)
  return <div className="ds-connector-overlay fixed inset-0 z-40 bg-black/30" onMouseDown={event => { if (event.currentTarget === event.target) onClose() }}>
    <aside role="dialog" aria-modal="true" aria-label={displayName} className="absolute inset-y-0 right-0 flex w-full max-w-[600px] flex-col border-l border-ds-border bg-ds-card shadow-xl">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-ds-border-muted px-4"><h2 className="truncate text-[14px] font-semibold">{displayName}</h2><button ref={closeRef} type="button" onClick={onClose} aria-label={t('readonlyConnectorCloseLabel', '关闭连接详情')} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"><X className="h-4 w-4" /></button></header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <p className="mt-5 text-sm leading-6 text-ds-muted">{displaySummary}</p>
        {amap ? <>
          <button type="button" onClick={() => void window.workwise.openExternal('https://console.amap.com/dev/key/app').catch(() => setMessage(t('readonlyConnectorOpenAmapConsoleFailed', '无法打开高德控制台，请检查默认浏览器。')))} className="mt-4 inline-flex items-center gap-2 text-sm text-accent hover:underline">{t('readonlyConnectorGetAmapKey', '获取高德 Web 服务 Key')}<ExternalLink className="h-3.5 w-3.5" /></button>
          <label className="mt-4 block text-sm">{t('readonlyConnectorAmapKeyLabel', 'Web 服务 Key')}<input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} placeholder={server?.credentialRef ? t('readonlyConnectorAmapKeyPlaceholderExisting', '已保存，可填写新的 Key') : t('readonlyConnectorAmapKeyPlaceholderNew', '在高德控制台创建的 Key')} className="mt-2 h-9 w-full rounded-lg border border-ds-border bg-ds-main px-3 text-[13px]" /></label>
        </> : railwiseKb ? <>
          <p className="mt-4 text-sm leading-6">{t('readonlyConnectorRailwiseKbSetup', '官方匿名只读 MCP 服务（无需 API Key），覆盖 703+ 篇轨道交通、测绘与工程监测编译知识库。支持语义检索、章节读取与知识图谱关联查询。')}</p>
          <p className="mt-2 text-xs leading-5 text-ds-muted">{t('readonlyConnectorRailwiseKbEndpoint', '固定只读服务地址：https://kb.railwise.cn/api/mcp（仅开放 6 项只读工具，不上传本地文档或路径）')}</p>
          <button type="button" onClick={() => void window.workwise.openExternal('https://kb.railwise.cn').catch(() => setMessage(t('readonlyConnectorOpenRailwiseKbFailed', '无法打开 RailWise 官方知识库网页，请检查默认浏览器。')))} className="mt-3 inline-flex items-center gap-2 text-sm text-accent hover:underline">{t('readonlyConnectorOpenRailwiseKb', '在浏览器中访问 RailWise 工程知识库')}<ExternalLink className="h-3.5 w-3.5" /></button>
        </> : <>
          <p className="mt-4 text-sm leading-6">{t('readonlyConnectorZoteroSetup', '打开 Zotero，在“设置 → 高级”中允许本机应用连接。此连接器仅访问本机已同步文献。')}</p>
          <p className="mt-3 text-xs leading-5 text-ds-muted">{t('readonlyConnectorZoteroLicense', '固定版本 0.18.0，采用 MIT AND AGPL-3.0-or-later，由用户独立从上游安装。保留完整许可证，仅启用本机只读工具。semantic、PDF 扩展和写入授权保持关闭。')}</p>
          {!server ? <button type="button" onClick={onInstall} className="mt-4 h-9 rounded-lg border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium transition hover:bg-ds-hover">{t('readonlyConnectorReviewInstall', '审阅并安装')}</button> : null}
        </>}
        <div className="mt-5 flex flex-wrap gap-2.5">
          <button type="button" disabled={busy || (!amap && !railwiseKb && !server)} onClick={() => void check()} className="inline-flex h-9 items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium transition hover:bg-ds-hover disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{amap && key ? t('readonlyConnectorSaveAndCheck', '保存并检查') : t('readonlyConnectorCheck', '检查连接')}</button>
          {server ? <button type="button" disabled={busy || (!server.enabled && !connected)} onClick={() => void toggle()} className={`h-9 rounded-lg px-3.5 text-[13px] font-semibold transition disabled:opacity-50 ${server.enabled ? 'border border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover' : 'bg-accent text-white hover:brightness-105'}`}>{server.enabled ? t('readonlyConnectorDisable', '停用') : t('readonlyConnectorEnable', '启用只读工具')}</button> : null}
        </div>
        <p className="mt-3 text-xs leading-5 text-ds-muted">{t('readonlyConnectorEnableHint', '检查连接后启用工具，再从原任务选择继续。')}</p>
        {checkEvidence ? <div className="mt-4 rounded-lg border border-ds-border p-3 text-sm leading-6">
          <p role="status">{mcpToolDiscoveryPassed(server) ? t('readonlyConnectorCheckPassed', { count: checkEvidence.toolCount, defaultValue: '连接检查通过（{{count}} 项工具）' }) : t('readonlyConnectorCheckFailed', '连接检查未通过')}</p>
          <time dateTime={checkEvidence.checkedAt} className="text-xs text-ds-muted">{new Date(checkEvidence.checkedAt).toLocaleString()}</time>
          <p className="text-xs text-ds-muted">{t('readonlyConnectorReceiptHint', '业务调用结果见任务详情中的操作回执。')}</p>
        </div> : null}
        {message ? <p role="status" className="mt-4 rounded-lg border border-ds-border p-3 text-sm leading-6">{message}</p> : null}
        <TechnicalDetails detail={detail} />
      </div>
    </aside>
  </div>
}
