// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeBuiltinAndUserTemplates } from '@shared/write-export-templates'
import i18n from '../../i18n'
import { WriteExportDialog } from './WriteExportDialog'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('WriteExportDialog', () => {
  it('exposes engineering template toggles (cover/TOC/headerFooter/captions/threeLine/autoNumber) and passes featureOverride on export', async () => {
    const templates = mergeBuiltinAndUserTemplates([], 'builtin-engineering-scheme')
    const onExport = vi.fn()
    await act(async () => root.render(createElement(WriteExportDialog, {
      open: true,
      exporting: false,
      format: 'pdf',
      templates,
      defaultTemplateId: 'builtin-engineering-scheme',
      onClose: vi.fn(),
      onExport,
      onSaveTemplate: vi.fn(async () => undefined),
      onDeleteTemplate: vi.fn(async () => undefined),
      onSetDefaultTemplate: vi.fn(async () => undefined)
    })))

    expect(container.textContent).toContain('工程实施方案 / 技术设计书')
    expect(container.textContent).toContain('封面与签署栏')
    expect(container.textContent).toContain('自动目录')
    expect(container.textContent).toContain('页眉页脚页码')
    expect(container.textContent).toContain('图表自动编号')

    const coverToggle = container.querySelector<HTMLInputElement>('[data-testid="write-export-toggle-cover"]')!
    const tocToggle = container.querySelector<HTMLInputElement>('[data-testid="write-export-toggle-toc"]')!
    const headerToggle = container.querySelector<HTMLInputElement>('[data-testid="write-export-toggle-header-footer"]')!
    const captionToggle = container.querySelector<HTMLInputElement>('[data-testid="write-export-toggle-captions"]')!

    expect(coverToggle.checked).toBe(true)
    expect(tocToggle.checked).toBe(true)
    expect(headerToggle.checked).toBe(true)
    expect(captionToggle.checked).toBe(true)

    await act(async () => {
      tocToggle.click()
    })
    expect(tocToggle.checked).toBe(false)

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="write-export-confirm-btn"]')!.click()
    })
    expect(onExport).toHaveBeenCalledWith({
      templateId: 'builtin-engineering-scheme',
      styleOverride: undefined,
      featureOverride: { includeToc: false }
    })
  })
})
