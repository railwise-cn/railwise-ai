// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
  OFFLINE_FIELD_RETURN_KIND,
  signOfflineFieldReturnPacket
} from '../../../../../kun/src/engineering/survey-offline-field-packet'
import { SurveyFieldGuidancePanel } from './SurveyFieldGuidancePanel'

let host: HTMLDivElement
let root: Root

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  vi.restoreAllMocks()
})

describe('SurveyFieldGuidancePanel', () => {
  it('renders all 5 sub-tabs with AccessibleSelect and zero native <select> elements', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldGuidancePanel, { referenceDateIso: '2026-06-10' }))
    })

    expect(host.querySelector('[data-testid="field-tab-calibration"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="field-tab-rapid-qc"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="field-tab-burial-alias"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="field-tab-work-order"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="field-tab-offline-packet"]')).not.toBeNull()
    expect(host.querySelectorAll('select')).toHaveLength(0)

    // Default i-angle calculation passes (4.95" <= 15")
    const iResult = host.querySelector('[data-testid="field-i-angle-result"]')
    expect(iResult?.textContent).toContain('4.95″')
    expect(iResult?.textContent).toContain('合格')
  })

  it('flags expired certificate blocking banner when referenceDateIso passes validity date', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldGuidancePanel, { referenceDateIso: '2026-07-01' }))
    })

    expect(host.textContent).toContain('存在检定证书已过期仪器，严禁用于外业')
    expect(host.textContent).toContain('已过期（阻断）')
  })

  it('computes instant REMEASURE verdict in rapid QC tab and promotes to work order tab', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldGuidancePanel, { referenceDateIso: '2026-06-10' }))
    })

    const rapidTab = host.querySelector<HTMLButtonElement>('[data-testid="field-tab-rapid-qc"]')!
    await act(async () => {
      rapidTab.click()
    })

    const verdict = host.querySelector('[data-testid="field-rapid-verdict"]')
    expect(verdict?.textContent).toContain('REMEASURE')
    expect(verdict?.textContent).toContain('14.5″')
    expect(verdict?.textContent).toContain('保持仪架不动')
    expect(host.querySelectorAll('select')).toHaveLength(0)

    // Promote failed station to work order tab
    const promoteBtn = host.querySelector<HTMLButtonElement>('[data-testid="field-promote-to-order"]')!
    await act(async () => {
      promoteBtn.click()
    })

    expect(host.querySelector('[data-testid="field-panel-work-order"]')).not.toBeNull()
    const md = host.querySelector('[data-testid="field-work-order-markdown"]')
    expect(md?.textContent).toContain('# 外业复测任务单')
    expect(md?.textContent).toContain('第 2 测站')
  })

  it('evaluates 3-round initial value repeatability and damaged-point alias continuity in burial tab', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldGuidancePanel, { referenceDateIso: '2026-06-10' }))
    })

    const burialTab = host.querySelector<HTMLButtonElement>('[data-testid="field-tab-burial-alias"]')!
    await act(async () => {
      burialTab.click()
    })

    const initResult = host.querySelector('[data-testid="field-initial-value-result"]')
    expect(initResult?.textContent).toContain('0.55 mm')

    const aliasResult = host.querySelector('[data-testid="field-alias-result"]')
    expect(aliasResult?.textContent).toContain('JC-08 -> JC-08R')
    expect(aliasResult?.textContent).toContain('-13.900 mm')

    // Introduce an outlier reading and verify warning
    const readingsInput = host.querySelector<HTMLInputElement>('input[aria-label="初值观测读数"]')!
    await act(async () => {
      setInputValue(readingsInput, '1250.0, 1250.2, 1252.5')
    })
    expect(host.querySelector('[data-testid="field-initial-value-result"]')?.textContent).toContain('疑似异常测回')
  })

  it('invokes onPushWorkOrder callback when pushing work order to field IM channel', async () => {
    const onPushWorkOrder = vi.fn().mockResolvedValue({ ok: true })
    await act(async () => {
      root.render(
        createElement(SurveyFieldGuidancePanel, {
          projectName: '地铁 6 号线保护区监测',
          initialTab: 'work-order',
          referenceDateIso: '2026-06-10',
          onPushWorkOrder
        })
      )
    })

    const pushBtn = host.querySelector<HTMLButtonElement>('[data-testid="field-push-work-order"]')!
    await act(async () => {
      pushBtn.click()
    })

    expect(onPushWorkOrder).toHaveBeenCalledOnce()
    expect(onPushWorkOrder.mock.calls[0]?.[0]).toMatchObject({
      workOrderId: 'RWO-20260610-01'
    })
    expect(onPushWorkOrder.mock.calls[0]?.[0].markdownText).toContain('地铁 6 号线保护区监测')
    expect(host.textContent).toContain('已推送至已绑定外业移动群')
  })

  it('loads and checks raw Leica DNA03 .gsi fieldbook text in rapid QC mode', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldGuidancePanel, { initialTab: 'rapid-qc', referenceDateIso: '2026-06-10' }))
    })

    // Switch mode via AccessibleSelect to raw mode
    const modeTrigger = host.querySelector<HTMLButtonElement>('[data-testid="field-rapid-mode-select"]')!
    await act(async () => {
      modeTrigger.click()
    })
    const rawOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
      el.textContent?.includes('.gsi')
    )!
    await act(async () => {
      rawOption.click()
    })

    const sampleBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('载入示例 GSI')
    )!
    await act(async () => {
      sampleBtn.click()
    })

    const verdict = host.querySelector('[data-testid="field-rapid-verdict"]')
    expect(verdict?.textContent).toContain('REMEASURE')
    expect(verdict?.textContent).toContain('前后视距差')
  })

  it('exports an offline tunnel packet with SHA-256 preview and checklist count while keeping zero native <select> elements', async () => {
    await act(async () => {
      root.render(
        createElement(SurveyFieldGuidancePanel, {
          projectName: '宁波地铁 6 号线保护区监测',
          referenceDateIso: '2026-06-10'
        })
      )
    })

    const offlineTab = host.querySelector<HTMLButtonElement>('[data-testid="field-tab-offline-packet"]')!
    await act(async () => {
      offlineTab.click()
    })

    expect(host.querySelector('[data-testid="field-panel-offline-packet"]')).not.toBeNull()
    expect(host.querySelectorAll('select')).toHaveLength(0)

    const shiftInput = host.querySelector<HTMLInputElement>('input[aria-label="离线包班次名称"]')!
    const sectionInput = host.querySelector<HTMLInputElement>('input[aria-label="隧道区段名称"]')!
    const csvInput = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="放样点表 CSV 片段"]')!

    await act(async () => {
      setInputValue(shiftInput, '2026-06-10 凌晨天窗点 #2')
      setInputValue(sectionInput, 'K15+000~K15+800 右线盾构隧道')
      setInputValue(csvInput, 'ZDC-10,3345200.111,512400.222,11.500,右线道床')
    })

    const exportBtn = host.querySelector<HTMLButtonElement>('[data-testid="field-export-offline-packet-btn"]')!
    await act(async () => {
      exportBtn.click()
    })

    const preview = host.querySelector('[data-testid="field-offline-packet-preview"]')
    expect(preview).not.toBeNull()

    const shaText = host.querySelector('[data-testid="field-offline-packet-sha256"]')?.textContent?.trim() ?? ''
    expect(shaText).toMatch(/^[0-9a-f]{64}$/)

    const checklistCount = host.querySelector('[data-testid="field-offline-checklist-count"]')?.textContent ?? ''
    expect(checklistCount).toMatch(/\d+\s*项/)
    expect(host.querySelector('[data-testid="field-download-offline-html-btn"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="field-download-offline-json-btn"]')).not.toBeNull()
  })

  it('verifies valid returned offline packets (PASS), warns on incomplete shifts (WARNING), and rejects tampered JSON (BLOCKED)', async () => {
    await act(async () => {
      root.render(
        createElement(SurveyFieldGuidancePanel, {
          projectName: '地铁 6 号线保护区监测',
          initialTab: 'offline-packet',
          referenceDateIso: '2026-06-10'
        })
      )
    })

    // Generate parent offline packet first
    const exportBtn = host.querySelector<HTMLButtonElement>('[data-testid="field-export-offline-packet-btn"]')!
    await act(async () => {
      exportBtn.click()
    })
    const parentSha = host.querySelector('[data-testid="field-offline-packet-sha256"]')?.textContent?.trim() ?? ''
    expect(parentSha).toMatch(/^[0-9a-f]{64}$/)

    const intakeInput = host.querySelector<HTMLTextAreaElement>('[data-testid="field-intake-offline-packet-input"]')!

    // 1. Valid signed complete return packet -> PASS
    const validReturn = signOfflineFieldReturnPacket({
      schemaVersion: OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
      packetKind: OFFLINE_FIELD_RETURN_KIND,
      parentPacketSha256: parentSha,
      projectName: '地铁 6 号线保护区监测',
      shiftName: '2026-06-10 夜班天窗点 #1',
      operatorName: '张工',
      monitoringGrade: 'monitoring-2',
      exportedAtIso: '2026-06-10T19:30:00.000Z',
      meteorology: { temperatureC: 18.5, pressureHpa: 1012.3, humidityPct: 75 },
      iAngleRecords: [
        {
          instrumentId: 'LVL-01',
          a1Mm: 1520.4,
          b1Mm: 1310.2,
          a2Mm: 1605.0,
          b2Mm: 1396.0,
          distanceM: 50,
          grade: 'monitoring-2',
          previousIAngleArcsec: 3.5
        }
      ],
      checklistResponses: [
        { id: 'chk-1', title: '天窗点请点许可', mandatory: true, checked: true },
        { id: 'chk-2', title: '仪器 i 角自检', mandatory: true, checked: true }
      ],
      burialInspections: [
        {
          pointId: 'ZDC-01',
          status: 'intact',
          stable: true,
          protectionCapOk: true,
          sketchCompleted: true,
          photoDataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        }
      ]
    })

    await act(async () => {
      setInputValue(intakeInput, JSON.stringify(validReturn, null, 2))
    })

    expect(host.querySelector('[data-testid="field-intake-verdict-badge"]')?.textContent).toContain('PASS')
    expect(host.querySelector('[data-testid="field-intake-markdown-summary"]')?.textContent).toContain(
      '# 离线隧道外业回传验收单'
    )

    // 2. Incomplete signed return packet (missing meteorology + missing burial photo) -> WARNING
    const incompleteReturn = signOfflineFieldReturnPacket({
      schemaVersion: OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
      packetKind: OFFLINE_FIELD_RETURN_KIND,
      parentPacketSha256: parentSha,
      projectName: '地铁 6 号线保护区监测',
      shiftName: '2026-06-10 夜班天窗点 #1',
      monitoringGrade: 'monitoring-2',
      exportedAtIso: '2026-06-10T19:30:00.000Z',
      iAngleRecords: [],
      checklistResponses: [{ id: 'chk-1', title: '天窗点请点许可', mandatory: true, checked: false }],
      burialInspections: [{ pointId: 'ZDC-01', status: 'newly-buried', stable: true }]
    })

    await act(async () => {
      setInputValue(intakeInput, JSON.stringify(incompleteReturn, null, 2))
    })

    expect(host.querySelector('[data-testid="field-intake-verdict-badge"]')?.textContent).toContain('WARNING')

    // 3. Tampered return packet (altered without re-signing returnSha256) -> BLOCKED
    const tampered = {
      ...validReturn,
      meteorology: { temperatureC: 29.9, pressureHpa: 1012.3, humidityPct: 75 }
    }
    await act(async () => {
      setInputValue(intakeInput, JSON.stringify(tampered, null, 2))
    })

    expect(host.querySelector('[data-testid="field-intake-verdict-badge"]')?.textContent).toContain('BLOCKED')
    expect(host.querySelector('[data-testid="field-intake-offline-packet-result"]')?.textContent).toContain(
      'SHA-256 防篡改校验失败'
    )
  })
})
