import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import PDFDocument from 'pdfkit'
import { professionalReportCellText, professionalReportPresentation, type ProfessionalReportModel, type ProfessionalReportTable } from './survey-professional-report.js'
import { renderMonitoringTrendChartPng } from './survey-network-png.js'

const fontUrl = new URL('../../assets/fonts/NotoSansSC-Regular.ttf', import.meta.url)
let fontBytes: Promise<Buffer> | undefined

async function reportFont(): Promise<Buffer> {
  fontBytes ??= readFile(fontUrl).then((bytes) => {
    if (createHash('sha256').update(bytes).digest('hex') !== 'eeb06b8a64fd04a2744d95579db1571b51027cda61ed78c62e4b730791525461') {
      throw new Error('bundled report font integrity check failed; reinstall the verified application package')
    }
    return bytes
  }).catch((error) => { fontBytes = undefined; throw error })
  return fontBytes
}

/** Tables are chunked at row boundaries and every continuation repeats the
 * actual header. A pathological cell is rejected rather than clipped. */
export async function makeProfessionalReportPdf(model: ProfessionalReportModel): Promise<Buffer> {
  if (JSON.stringify(model).length > 2_000_000) throw new Error('report exceeds the PDF layout limit; split the selected results into separate reports')
  model = professionalReportPresentation(model)
  const font = await reportFont()
  return new Promise<Buffer>((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 42, bufferPages: true, info: { Title: model.title, Creator: 'RailWise Survey', Subject: '待审查草稿 · 未签认' } })
    const chunks: Buffer[] = []
    document.on('data', (chunk: Buffer) => chunks.push(chunk))
    document.on('error', reject)
    document.on('end', () => resolve(Buffer.concat(chunks)))
    const textValue = professionalReportCellText
    const endY = (): number => document.page.height - 54
    const ensureSpace = (height: number): void => { if (document.y + height > endY()) document.addPage() }
    const renderTable = (table: ProfessionalReportTable): void => {
      const width = document.page.width - 84
      const cellWidth = width / table.columns.length
      const headers = table.columns.map(column => column.unit ? `${column.label} (${column.unit})` : column.label)
      document.fontSize(9)
      const dataRows = table.rows.length ? table.rows.map(row => table.columns.map(column => textValue(row[column.key], column.decimals))) : [table.columns.map((_, index) => index === 0 ? '无可用记录 / 未评估' : '')]
      // Keep displayed numbers intact; text columns absorb the remaining width.
      const columnWidths = table.columns.map((column, index) => column.numeric ? Math.max(cellWidth, ...dataRows.map(row => document.widthOfString(row[index]!) + 10)) : cellWidth)
      const textColumnCount = table.columns.filter(column => !column.numeric).length
      const numericWidth = columnWidths.reduce((total, value, index) => total + (table.columns[index]!.numeric ? value : 0), 0)
      if (numericWidth > width - textColumnCount * 32) throw new Error(`professional table ${table.id} contains numbers too wide for one printable page; split this result before exporting`)
      if (textColumnCount) for (let index = 0; index < columnWidths.length; index += 1) if (!table.columns[index]!.numeric) columnWidths[index] = (width - numericWidth) / textColumnCount
      const rowHeight = (cells: string[]): number => Math.max(...cells.map((cell, index) => document.heightOfString(cell, { width: columnWidths[index]! - 10, lineGap: 1 }))) + 10
      const headerHeight = rowHeight(headers)
      const firstRowHeight = rowHeight(dataRows[0]!)
      document.fontSize(12)
      const titleHeight = document.heightOfString(table.title, { width }) + 8
      const firstSectionHeight = titleHeight + headerHeight + firstRowHeight
      if (firstSectionHeight > document.page.height - 96) throw new Error(`professional table ${table.id} contains a heading and first row too tall for one printable page; split this result before exporting`)
      document.fontSize(9)
      const noteHeight = table.note ? document.heightOfString(`说明：${table.note}`, { width, lineGap: 1 }) + 12 : 0
      const shortTableHeight = headerHeight + dataRows.reduce((total, row) => total + rowHeight(row), 0)
      const completeSectionHeight = titleHeight + shortTableHeight + noteHeight + 18
      const canKeepShortTableTogether = dataRows.length <= 3 && completeSectionHeight <= document.page.height - 96
      const continuationTitle = `${table.title}（续）`
      document.fontSize(10)
      const continuationTitleHeight = document.heightOfString(continuationTitle, { width }) + 8
      document.fontSize(9)
      ensureSpace(canKeepShortTableTogether ? completeSectionHeight : firstSectionHeight)
      document.fontSize(12)
      document.fillColor('#17212B').text(table.title, { width, paragraphGap: 8 })
      document.fontSize(9)
      let start = 0
      while (start < dataRows.length) {
        let required = headerHeight
        let end = start
        while (end < dataRows.length) {
          const height = rowHeight(dataRows[end]!)
          // Continuation pages reserve space for their title before the repeated
          // header. Include that reservation in the pathological-row guard so a
          // row that cannot fit after the title fails instead of retrying forever.
          const continuationSpace = start > 0 ? continuationTitleHeight : 0
          if (height + headerHeight + continuationSpace > document.page.height - 114) throw new Error(`professional table ${table.id} contains a cell too long for one printable page; split this result before exporting`)
          const isFinalRow = end === dataRows.length - 1
          const canKeepNoteWithFinalRow = table.note !== undefined && isFinalRow
            && headerHeight + height + noteHeight + continuationSpace <= document.page.height - 126
          if (document.y + required + height + (canKeepNoteWithFinalRow ? noteHeight : 0) > endY()) break
          required += height
          end += 1
        }
        if (end === start) {
          document.addPage()
          if (start > 0) {
            document.fontSize(10).fillColor('#17212B').text(continuationTitle, { paragraphGap: 6 })
            document.fontSize(9)
          }
          continue
        }
        const data = [headers.map(text => ({ text, type: 'TH' as const, backgroundColor: '#E8EEF3' })), ...dataRows.slice(start, end).map(row => row.map(text => ({ text }))) ]
        document.table({ maxWidth: width, columnStyles: columnWidths, defaultStyle: { border: 0.4, borderColor: '#B5BEC8', padding: 5, textOptions: { lineGap: 1 } }, data })
        start = end
        if (start < dataRows.length) {
          document.addPage()
          document.fontSize(10).fillColor('#17212B').text(`${table.title}（续）`, { paragraphGap: 6 })
          document.fontSize(9)
        }
      }
      if (table.note) {
        ensureSpace(document.heightOfString(table.note, { width }) + 12)
        document.fontSize(9).fillColor('#475564').text(`说明：${table.note}`, { width, paragraphGap: 8 })
      }
      document.moveDown(0.6)
    }
    const splitWideTableForPrint = (table: ProfessionalReportTable): ProfessionalReportTable[] => {
      if (table.id !== 'monitoring-daily' || table.columns.length <= 12) return [table]
      const coreKeys = new Set([
        'item', 'point', 'currentEpoch', 'initial', 'previous', 'current',
        'periodChange', 'cumulative', 'rate', 'unit', 'threshold', 'status'
      ])
      const primaryCols = table.columns.filter((col) => coreKeys.has(col.key))
      const secondaryCols = table.columns.filter((col) => col.key === 'item' || col.key === 'point' || !coreKeys.has(col.key))
      if (primaryCols.length === 0 || secondaryCols.length <= 2) return [table]
      return [
        { ...table, id: `${table.id}-core`, title: `${table.title}（核心指标表）`, columns: primaryCols, note: undefined },
        { ...table, id: `${table.id}-audit`, title: `${table.title}（期次连续性与溯源核查表）`, columns: secondaryCols }
      ]
    }
    try {
      document.font(font).fontSize(18).fillColor('#17212B').text(model.title, { paragraphGap: 12 })
      document.fontSize(10.5).text(`项目：${model.projectName}    作业类型：${model.taskType}`, { paragraphGap: 5 })
      document.text(`生成时间：${model.generatedAt}    状态：待审查草稿 · 未签认`, { paragraphGap: 8 })
      for (const note of model.notes) document.fontSize(9).fillColor('#475564').text(note, { paragraphGap: 4 })
      document.moveDown(0.8)
      for (const table of model.tables.flatMap(splitWideTableForPrint)) renderTable(table)
      if (model.monitoringTrendSeries?.length) {
        const contentWidth = document.page.width - 84
        const chartHeight = Math.round(contentWidth * 0.35)
        model.monitoringTrendSeries.forEach((panel, idx) => {
          const rendered = renderMonitoringTrendChartPng(panel)
          if (rendered.sampleCount === 0) return
          ensureSpace(chartHeight + 56)
          if (idx === 0) {
            document.fontSize(12).fillColor('#17212B').text('监测变形时程趋势图', { width: contentWidth, paragraphGap: 6 })
          }
          document.image(rendered.pngBytes, 42, document.y, { width: contentWidth, height: chartHeight })
          document.y += chartHeight + 6
          document.fontSize(9).fillColor('#475564').text(
            `图 ${idx + 1} ${panel.item}（${panel.unit}）时程趋势图（展示 ${rendered.seriesCount} 个代表测点，共 ${rendered.sampleCount} 条观测）`,
            42,
            document.y,
            { width: contentWidth, align: 'center', paragraphGap: 8 }
          )
        })
      }
      renderTable({ id: 'signoff', title: '签认栏（空白 / 未签认）', columns: [{ key: 'role', label: '角色' }, { key: 'name', label: '姓名' }, { key: 'date', label: '日期' }, { key: 'signature', label: '签名' }], rows: model.signoff.map(item => ({ ...item, name: '________________', date: '________________', signature: '________________' })) })
      if (model.appendix?.length) {
        document.addPage()
        document.fontSize(12).fillColor('#17212B').text('计算与来源明细附件', { paragraphGap: 8 })
        document.fontSize(9)
        for (const line of model.appendix) {
          if (!line) { document.moveDown(0.4); continue }
          document.text(line, { width: document.page.width - 84, lineGap: 2, paragraphGap: 4 })
        }
      }
      const pages = document.bufferedPageRange()
      for (let index = pages.start; index < pages.start + pages.count; index += 1) {
        document.switchToPage(index)
        document.fontSize(8).fillColor('#566372').text(`RailWise Survey · 待审查 · ${index + 1} / ${pages.count}`, 42, document.page.height - 27, { lineBreak: false })
      }
      document.end()
    } catch (error) {
      ;(document as unknown as Readable).destroy()
      reject(error)
    }
  })
}

export async function loadBundledReportFont(): Promise<Buffer> {
  return reportFont()
}

/** Offline Unicode layout with a bundled OFL font; never truncate report facts. */
export async function makeReportPdf(text: string): Promise<Buffer> {
  if (text.length > 2_000_000) throw new Error('report exceeds the PDF layout limit; split the selected results into separate reports')
  const font = await reportFont()
  return new Promise<Buffer>((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true, info: { Title: 'RailWise Survey - Review Draft', Creator: 'RailWise AI' } })
    const chunks: Buffer[] = []
    document.on('data', (chunk: Buffer) => chunks.push(chunk))
    document.on('error', reject)
    document.on('end', () => resolve(Buffer.concat(chunks)))
    try {
      document.font(font).fontSize(10.5).fillColor('#222222')
      for (const line of text.split('\n')) {
        if (!line) { document.moveDown(0.5); continue }
        document.text(line, { width: document.page.width - 100, lineGap: 3, paragraphGap: 5 })
      }
      const pages = document.bufferedPageRange()
      for (let index = pages.start; index < pages.start + pages.count; index += 1) {
        document.switchToPage(index)
        document.fontSize(8).fillColor('#555555').text(`${index + 1} / ${pages.count}`, 50, document.page.height - 32, { lineBreak: false })
      }
      document.end()
    } catch (error) {
      ;(document as unknown as Readable).destroy()
      reject(error)
    }
  })
}
