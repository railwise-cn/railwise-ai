// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { engineeringImportKind } from './engineering-import'
import { isSurveyImportFile } from './survey-file-selection'

describe('shared engineering import entry', () => {
  it('routes monitoring CSV by headers (including banner rows and parenthesized units) without treating survey CSV as monitoring', async () => {
    expect(await engineeringImportKind(new File(['点号,时间,观测值\nP1,2026-01-01,1'], 'data.csv'), 'auto')).toBe('monitoring')
    expect(
      await engineeringImportKind(
        new File(['宁波轨道交通地保监测日报表\n观测日期：2026-11-08\n测点编号,本次变化量(mm),累计变化量(mm)\nDB-01,-0.8,-3.2'], 'dibao.csv'),
        'auto'
      )
    ).toBe('monitoring')
    expect(await engineeringImportKind(new File(['from,to,distance\nP1,P2,100'], 'network.csv'), 'auto')).toBe('survey')
    expect(await engineeringImportKind(new File(['后视点,前视点,观测高差(m),测段长(km)\nBM01,CP01,1.2034,0.45'], 'leveling.csv'), 'auto')).toBe('survey')
    expect(await engineeringImportKind(new File(['from,to,distance'], 'network.csv'), 'monitoring')).toBe('monitoring')
    expect(await engineeringImportKind(new File([], 'network.xlsx'), 'survey')).toBe('survey')
    expect(await engineeringImportKind(new File([], '二等水准控制网观测手簿.xlsx'), 'auto')).toBe('survey')
    expect(await engineeringImportKind(new File([], '区间沉降监测日报.xlsx'), 'auto', 'control-network')).toBe('monitoring')
  })
  it('routes the same computation formats out of AI upload while retaining documents as attachments', () => {
    for (const name of ['source.csv', 'monitor.xlsx', 'observations.IN2', 'instrument.gsi']) expect(isSurveyImportFile({ name })).toBe(true)
    for (const name of ['brief.docx', 'drawing.pdf', 'photo.png']) expect(isSurveyImportFile({ name })).toBe(false)
  })
})
