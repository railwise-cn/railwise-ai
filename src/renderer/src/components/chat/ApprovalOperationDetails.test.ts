// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ApprovalOperationDetails } from './ApprovalOperationDetails'

describe('file approval details', () => {
  it.each([
    { action: 'write', toolName: 'write', title: '写入文件', impact: '允许助手创建此文件或覆盖已有内容。' },
    { action: 'edit', title: '编辑文件', impact: '允许助手修改此文件的内容。' }
  ])('shows the $action target and impact while folding the technical details', async ({ action, toolName, title, impact }) => {
    await i18n.changeLanguage('zh')
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const element = document.createElement('div')
    const root = createRoot(element)
    const digest = 'a'.repeat(64)
    const summary = `Run ${action}\nTarget: <workspace>/reports/token=fixture-secret.md\nRequest SHA256: ${digest}`
    try {
      await act(async () => root.render(createElement(ApprovalOperationDetails, { summary, toolName })))
      expect(element.textContent).toContain(title)
      expect(element.textContent).toContain(impact)
      expect(element.querySelector('dt')?.textContent).toBe('工作区文件')
      expect(element.querySelector('dd')?.textContent).toBe('reports/token=[REDACTED]')
      expect(element.textContent).not.toContain(digest)
      const details = element.querySelector('details')!
      expect(details.open).toBe(false)
      expect(element.querySelector('pre')).toBeNull()
      await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
      expect(element.querySelector('pre')?.textContent).toContain(digest)
      expect(element.textContent).not.toContain('fixture-secret')
    } finally { await act(async () => root.unmount()) }
  })

  it.each([
    { summary: 'Run write\nTarget: <outside-workspace>' },
    { summary: 'Run write\nTarget: <workspace>/../private.md' },
    { summary: 'Run write\nTarget: <workspace>/report.md', toolName: 'unknown' }
  ])('keeps the generic review when the file target or operation is unavailable', async ({ summary, toolName }) => {
    await i18n.changeLanguage('zh')
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const element = document.createElement('div')
    const root = createRoot(element)
    try {
      await act(async () => root.render(createElement(ApprovalOperationDetails, { summary, toolName })))
      expect(element.textContent).toContain('请检查本次操作的目的和权限范围')
      expect(element.textContent).not.toContain('工作区文件')
      expect(element.querySelector('pre')).toBeNull()
    } finally { await act(async () => root.unmount()) }
  })
})

describe('public webpage approval details', () => {
  it('shows the exact site and read-only impact without displaying a URL path or query', async () => {
    await i18n.changeLanguage('zh')
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const element = document.createElement('div')
    const root = createRoot(element)
    const summary = 'Read public web page\nOrigin: https://www.railwise.cn\nEffect: Read page content only.'
    try {
      await act(async () => root.render(createElement(ApprovalOperationDetails, { summary, toolName: 'web_fetch' })))
      expect(element.textContent).toContain('读取公开网页')
      expect(element.textContent).toContain('www.railwise.cn')
      expect(element.textContent).toContain('只读取页面内容，不会提交表单或更改网站数据。')
      expect(element.querySelector('details')?.open).toBe(false)
    } finally { await act(async () => root.unmount()) }
  })
})

describe('CUA desktop approval details', () => {
  it('renders native app icon, access badge, and saves persistent app grant on click', async () => {
    await i18n.changeLanguage('zh')
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const resolveCuaDriverAppIcons = vi.fn(async () => ({
      '/Applications/AutoCAD.app': 'data:image/png;base64,iVBORw0KGgo='
    }))
    const upsertCuaDriverAppGrant = vi.fn(async () => ({ ok: true }))
    const prevWorkwise = (window as unknown as { workwise?: unknown }).workwise
    Object.assign(window, { workwise: { resolveCuaDriverAppIcons, upsertCuaDriverAppGrant } })

    const element = document.createElement('div')
    const root = createRoot(element)
    const meta = {
      appId: 'com.autodesk.autocad',
      displayName: 'AutoCAD',
      executablePath: '/Applications/AutoCAD.app',
      access: 'act' as const,
      actionKind: 'click',
      deliveryMode: 'background' as const
    }
    const summary = `将在 AutoCAD 中执行点击操作。\n[CUA_APPROVAL_META]${JSON.stringify(meta)}`
    try {
      await act(async () => root.render(createElement(ApprovalOperationDetails, { summary, toolName: 'cua_click' })))
      expect(element.textContent).toContain('AutoCAD')
      expect(element.textContent).toContain('com.autodesk.autocad')
      expect(element.textContent).toContain('允许操控')
      expect(element.textContent).toContain('将在 AutoCAD 中执行点击操作。')
      expect(element.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
      const rememberBtn = Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.includes('始终允许此应用'))
      expect(rememberBtn).toBeTruthy()
      await act(async () => { rememberBtn?.click() })
      expect(upsertCuaDriverAppGrant).toHaveBeenCalledWith({
        appId: 'com.autodesk.autocad',
        displayName: 'AutoCAD',
        executablePath: '/Applications/AutoCAD.app',
        decision: 'allow_act'
      })
      expect(element.textContent).toContain('已记住该应用授权')
    } finally {
      await act(async () => root.unmount())
      Object.assign(window, { workwise: prevWorkwise })
    }
  })
})
