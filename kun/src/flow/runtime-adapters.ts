import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
import type { AttachmentStore } from '../attachments/attachment-store.js'
import type { ModelClient } from '../ports/model-client.js'
import type { FlowNodeAdapter } from './executor.js'
import { assertFlowNodeExecutable, FlowExecutionPolicyError } from './execution-policy.js'
import { externalProviderAmbiguity, externalTaskIntent } from '../services/external-task-capability.js'

const MAX_MODEL_TEXT = 256_000
const MAX_HTTP_BYTES = 1024 * 1024

export type RuntimeFlowAdapterDependencies = {
  model: ModelClient
  defaultModel: string
  defaultWorkspace?: string
  attachments?: AttachmentStore
  runSubagent?: (input: { parentThreadId: string; parentTurnId: string; label: string; prompt: string; workspace?: string; model?: string; signal: AbortSignal; maxDurationMs: number }) => Promise<unknown>
  fetch?: typeof globalThis.fetch
}

export function buildRuntimeFlowAdapters(deps: RuntimeFlowAdapterDependencies): Map<string, FlowNodeAdapter> {
  const adapters = new Map<string, FlowNodeAdapter>()
  adapters.set('agent', modelAdapter(deps, 'Respond to the Flow input and configured prompt.'))
  adapters.set('classification', modelAdapter(deps, 'Classify the input. Return one JSON object with a category field.', true))
  adapters.set('parameter_extraction', modelAdapter(deps, 'Extract the requested parameters. Return one JSON object only.', true))
  adapters.set('subagent', async ({ run, node, input, signal, definition }) => {
    assertFlowNodeExecutable('subagent')
    if (!deps.runSubagent) throw new Error('subagent capability is unavailable')
    return { kind: 'output', output: await deps.runSubagent({ parentThreadId: run.id, parentTurnId: node.id, label: node.label, prompt: promptFor(node.config, input), workspace: definition.workspace, model: stringValue(node.config.model), signal, maxDurationMs: node.policy.timeoutMs }) }
  })
  adapters.set('knowledge_retrieval', async ({ node, input, definition }) => {
    if (!deps.attachments) throw new Error('attachment retrieval capability is unavailable')
    const record = objectValue(input); const attachmentId = stringValue(node.config.attachmentId) ?? stringValue(record.attachmentId) ?? stringValue(record.document); const query = stringValue(node.config.query) ?? stringValue(record.query)
    if (!attachmentId || !query) throw new Error('knowledge retrieval requires attachmentId and query')
    const results = await deps.attachments.searchSections(attachmentId, query, { workspace: definition.workspace }, integer(node.config.limit, 8))
    return { kind: 'output', output: { untrusted: true, attachmentId, query, results } }
  })
  adapters.set('http', httpAdapter(deps.fetch ?? globalThis.fetch))
  for (const format of ['docx', 'xlsx', 'pdf', 'pptx'] as const) adapters.set(`${format}_output`, outputAdapter(format, deps.defaultWorkspace))
  return adapters
}

function modelAdapter(deps: RuntimeFlowAdapterDependencies, instruction: string, json = false): FlowNodeAdapter {
  return async ({ run, node, input, signal }) => {
    // A generic text-generation node has no task authority, typed connector or
    // receipt ledger. It cannot turn an external action into a successful answer.
    if (!json && [stringValue(node.config.prompt) ?? '', ...flowRequestTexts(input)].some(text => externalTaskIntent(text) || externalProviderAmbiguity(text))) {
      throw new FlowExecutionPolicyError('A generic Agent node cannot execute or verify DingTalk or Feishu/Lark work. The model was not called.')
    }
    const text = await collectModelText(deps.model, { threadId: run.id, turnId: `${run.id}_${node.id}`, model: stringValue(node.config.model) ?? deps.defaultModel, prompt: `${instruction}\n\n${promptFor(node.config, input)}`, signal, json })
    if (!json) return { kind: 'output', output: { role: 'assistant', text, model: stringValue(node.config.model) ?? deps.defaultModel } }
    try { return { kind: 'output', output: JSON.parse(extractJson(text)) } } catch { throw new Error(`model did not return valid JSON: ${text.slice(0, 500)}`) }
  }
}

/** Preserve user text boundaries so a how-to question stays a knowledge request. */
function flowRequestTexts(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value.slice(0, MAX_MODEL_TEXT)]
  if (!value || typeof value !== 'object' || depth >= 6) return []
  if (Array.isArray(value)) return value.slice(0, 64).flatMap(item => flowRequestTexts(item, depth + 1))
  const entries = Object.entries(value).slice(0, 64)
  const requestKeys = new Set(['displayText', 'prompt', 'request', 'text', 'message', 'instruction', 'goal'])
  const requests = entries.filter(([key, item]) => requestKeys.has(key) && typeof item === 'string').map(([, item]) => String(item).slice(0, MAX_MODEL_TEXT))
  const descriptors = entries.filter(([key, item]) => !requestKeys.has(key) && (typeof item === 'string' || typeof item === 'number')).map(([, item]) => String(item)).join('\n').slice(0, MAX_MODEL_TEXT)
  return [...requests, ...(descriptors ? [descriptors] : []), ...entries.filter(([, item]) => item && typeof item === 'object').flatMap(([, item]) => flowRequestTexts(item, depth + 1))]
}

async function collectModelText(model: ModelClient, input: { threadId: string; turnId: string; model: string; prompt: string; signal: AbortSignal; json: boolean }): Promise<string> {
  let text = ''
  const createdAt = new Date().toISOString()
  for await (const chunk of model.stream({ threadId: input.threadId, turnId: input.turnId, model: input.model, prefix: [], history: [{ id: `flow_input_${input.turnId}`, turnId: input.turnId, threadId: input.threadId, role: 'user', status: 'completed', kind: 'user_message', text: input.prompt, createdAt, finishedAt: createdAt }], tools: [], responseFormat: input.json ? 'json_object' : undefined, temperature: input.json ? 0 : undefined, ...(input.json ? { reasoningEffort: 'off' } : {}), abortSignal: input.signal })) {
    if (chunk.kind === 'assistant_text_delta') { text += chunk.text; if (text.length > MAX_MODEL_TEXT) throw new Error('Flow model output exceeds limit') }
    if (chunk.kind === 'error') throw new Error(chunk.message)
  }
  return text.trim()
}

function httpAdapter(fetchImpl: typeof globalThis.fetch): FlowNodeAdapter {
  return async ({ node, input, signal }) => {
    const record = objectValue(input); const rawUrl = stringValue(node.config.url) ?? stringValue(record.url); if (!rawUrl) throw new Error('HTTP node requires url')
    const url = new URL(rawUrl); const loopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
    const method = (stringValue(node.config.method) ?? 'GET').toUpperCase()
    if (!['GET', 'HEAD'].includes(method)) throw new FlowExecutionPolicyError(`Generic HTTP supports GET/HEAD reads only; ${method} was not sent.`)
    const hostname = url.hostname.toLowerCase().replace(/\.+$/, '')
    if (['dingtalk.com', 'dingtalk.cn', 'feishu.cn', 'larksuite.com', 'larkoffice.com'].some(domain => hostname === domain || hostname.endsWith(`.${domain}`))) {
      throw new FlowExecutionPolicyError('DingTalk and Feishu/Lark operations, including reads, require their own typed Provider; the request was not sent.')
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && node.config.allowLoopback === true)) throw new Error('HTTP node requires HTTPS; loopback HTTP must be explicitly enabled')
    if (url.username || url.password) throw new Error('HTTP URL credentials are forbidden')
    const headers = stringRecord(node.config.headers)
    if (Object.keys(headers).some(name => ['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name.toLowerCase()))) throw new FlowExecutionPolicyError('HTTP method override headers are not allowed; the request was not sent.')
    // Do not follow redirects into platform APIs or another method/authority.
    const response = await fetchImpl(url, { method, headers, redirect: 'error', signal }); const bytes = Buffer.from(await response.arrayBuffer()); if (bytes.length > MAX_HTTP_BYTES) throw new Error('HTTP response exceeds 1 MiB')
    const contentType = response.headers.get('content-type') ?? ''; const responseBody = contentType.includes('json') ? JSON.parse(bytes.toString('utf8') || 'null') : bytes.toString('utf8')
    return { kind: 'output', output: { status: response.status, ok: response.ok, headers: Object.fromEntries(response.headers.entries()), body: responseBody } }
  }
}

function outputAdapter(format: 'docx' | 'xlsx' | 'pdf' | 'pptx', defaultWorkspace?: string): FlowNodeAdapter {
  return async ({ node, input, definition }) => {
    const workspace = definition.workspace?.trim() || defaultWorkspace?.trim() || ''
    if (!workspace) throw new Error(`${format.toUpperCase()} output requires a Flow workspace`)
    const outputPath = await containedOutput(workspace, stringValue(node.config.outputPath) ?? `flow-output/${node.id}.${format}`, format)
    const text = outputText(input); await mkdir(dirname(outputPath), { recursive: true })
    if (format === 'docx') await writeFile(outputPath, await docxBytes(text))
    else if (format === 'xlsx') await writeFile(outputPath, await xlsxBytes(input))
    else if (format === 'pdf') await writeFile(outputPath, pdfBytes(text))
    else await pptxFile(outputPath, text)
    return { kind: 'output', output: { kind: 'file', format, path: outputPath, relativePath: relative(resolve(workspace), outputPath) } }
  }
}

async function containedOutput(workspace: string, configured: string, format: string): Promise<string> { const root = resolve(workspace); const target = resolve(root, configured); const rel = relative(root, target); if (!rel || rel.startsWith('..') || resolve(target) === root) throw new Error('Flow output path escapes or replaces the workspace root'); if (!target.toLowerCase().endsWith(`.${format}`)) throw new Error(`Flow output path must end in .${format}`); return target }
function flowInlineRuns(text: string, defaultBold = false): string {
  const runs: string[] = []
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`/g
  let lastIndex = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > lastIndex) {
      runs.push(`<w:r>${defaultBold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xml(text.slice(lastIndex, start))}</w:t></w:r>`)
    }
    if (match[1] !== undefined) {
      runs.push(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xml(match[1])}</w:t></w:r>`)
    } else if (match[2] !== undefined) {
      runs.push(`<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:eastAsia="Noto Sans SC"/><w:shd w:val="clear" w:fill="EEF2F7"/></w:rPr><w:t xml:space="preserve">${xml(match[2])}</w:t></w:r>`)
    }
    lastIndex = start + match[0].length
  }
  if (lastIndex < text.length) {
    runs.push(`<w:r>${defaultBold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xml(text.slice(lastIndex))}</w:t></w:r>`)
  }
  return runs.length ? runs.join('') : '<w:r><w:t xml:space="preserve"></w:t></w:r>'
}

function splitFlowTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

function flowMarkdownToWordBody(text: string): string {
  const body = text.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/, '')
  const lines = body.split('\n')
  const blocks: string[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? ''
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      blocks.push(`<w:p><w:pPr><w:shd w:val="clear" w:fill="F3F4F6"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:eastAsia="Noto Sans SC"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${xml(rawLine)}</w:t></w:r></w:p>`)
      continue
    }
    if (!trimmed) continue
    const nextTrimmed = (lines[i + 1] ?? '').trim()
    if (trimmed.includes('|') && /^\|?[\s:-]+\|[\s|:-]*$/.test(nextTrimmed)) {
      const headers = splitFlowTableRow(trimmed)
      const rows: string[][] = []
      i += 2
      while (i < lines.length) {
        const rowLine = (lines[i] ?? '').trim()
        if (!rowLine || !rowLine.includes('|')) {
          i -= 1
          break
        }
        rows.push(splitFlowTableRow(rowLine))
        i += 1
      }
      const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 1)
      const pad = (cells: string[]): string[] => cells.length >= colCount ? cells : [...cells, ...Array.from({ length: colCount - cells.length }, () => '')]
      const borders = '<w:tblBorders><w:top w:val="single" w:sz="12" w:color="1E293B"/><w:bottom w:val="single" w:sz="12" w:color="1E293B"/><w:left w:val="none"/><w:right w:val="none"/><w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideV w:val="none"/></w:tblBorders>'
      const headerXml = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${pad(headers).map((cell) => `<w:tc><w:tcPr><w:shd w:val="clear" w:fill="F1F5F9"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${flowInlineRuns(cell, true)}</w:p></w:tc>`).join('')}</w:tr>`
      const bodyXml = rows.map((row) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${pad(row).map((cell) => `<w:tc><w:p>${flowInlineRuns(cell)}</w:p></w:tc>`).join('')}</w:tr>`).join('')
      blocks.push(`<w:tbl><w:tblPr><w:tblW w:w="9026" w:type="dxa"/>${borders}<w:tblLayout w:type="autofit"/></w:tblPr>${headerXml}${bodyXml}</w:tbl>`)
      continue
    }
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const style = level === 1 ? 'Heading1' : level === 2 ? 'Heading2' : 'Heading3'
      blocks.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${flowInlineRuns(headingMatch[2]!.trim())}</w:p>`)
      continue
    }
    const bulletMatch = trimmed.match(/^[-*+]\s+(.+)$/)
    if (bulletMatch) {
      blocks.push(`<w:p><w:pPr><w:ind w:left="360" w:hanging="180"/></w:pPr>${flowInlineRuns(`• ${bulletMatch[1]!.trim()}`)}</w:p>`)
      continue
    }
    blocks.push(`<w:p>${flowInlineRuns(trimmed)}</w:p>`)
  }
  return blocks.length ? blocks.join('') : '<w:p/>'
}

async function docxBytes(text: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>')
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>')
  zip.file('word/styles.xml', '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:hint="eastAsia"/><w:sz w:val="22"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="140"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="黑体" w:hint="eastAsia"/><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="黑体" w:hint="eastAsia"/><w:b/><w:sz w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="Heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="100"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="黑体" w:hint="eastAsia"/><w:b/><w:sz w:val="24"/></w:rPr></w:style></w:styles>')
  zip.file('word/footer1.xml', '<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">第 </w:t></w:r><w:fldSimple w:instr="PAGE"/><w:r><w:t xml:space="preserve"> 页 / 共 </w:t></w:r><w:fldSimple w:instr="NUMPAGES"/><w:r><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>')
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${flowMarkdownToWordBody(text)}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}
async function xlsxBytes(input: unknown): Promise<Buffer> { const rows = Array.isArray(input) ? input : [input]; const values = rows.map((row) => Array.isArray(row) ? row : Object.values(objectValue(row))); const zip = new JSZip(); zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'); zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'); zip.file('xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Flow Output" sheetId="1" r:id="rId1"/></sheets></workbook>'); zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'); zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${values.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => `<c r="${column(c)}${r + 1}" t="inlineStr"><is><t>${xml(String(value ?? ''))}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`); return zip.generateAsync({ type: 'nodebuffer' }) }
function encodePdfUtf16BeHex(line: string): string {
  const chunks: string[] = []
  for (let i = 0; i < line.length; i += 1) {
    chunks.push(line.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase())
  }
  return `<${chunks.join('')}>`
}

type PdfRenderLine = {
  text: string
  fontSize: number
  lineHeight: number
  indentX: number
  ruleAbove?: boolean
  ruleBelow?: boolean
}

function wrapSinglePdfLine(rawLine: string, maxUnits: number): string[] {
  if (!rawLine) return ['']
  const out: string[] = []
  let current = ''
  let units = 0
  for (const ch of rawLine) {
    const charUnits = ch.charCodeAt(0) > 0x7f ? 2 : 1
    if (units + charUnits > maxUnits && current) {
      out.push(current)
      current = ch
      units = charUnits
    } else {
      current += ch
      units += charUnits
    }
  }
  if (current) out.push(current)
  return out
}

function stripInlineMarkdown(line: string): string {
  return line.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
}

function buildStructuredPdfLines(text: string, hasNonAscii: boolean): PdfRenderLine[] {
  const cleaned = text.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/, '')
  const rawLines = cleaned.split('\n')
  const baseMaxUnits = hasNonAscii ? 74 : 88
  const output: PdfRenderLine[] = []
  let inFence = false

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i] ?? ''
    const trimmed = raw.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      for (const wrapped of wrapSinglePdfLine(raw, baseMaxUnits - 4)) {
        output.push({ text: wrapped, fontSize: 9.5, lineHeight: 13.5, indentX: 56 })
      }
      continue
    }
    if (!trimmed) {
      output.push({ text: '', fontSize: 10.5, lineHeight: 8, indentX: 48 })
      continue
    }
    const nextTrimmed = (rawLines[i + 1] ?? '').trim()
    if (trimmed.includes('|') && /^\|?[\s:-]+\|[\s|:-]*$/.test(nextTrimmed)) {
      const headers = splitFlowTableRow(trimmed).map(stripInlineMarkdown)
      const rows: string[][] = []
      i += 2
      while (i < rawLines.length) {
        const rowLine = (rawLines[i] ?? '').trim()
        if (!rowLine || !rowLine.includes('|')) {
          i -= 1
          break
        }
        rows.push(splitFlowTableRow(rowLine).map(stripInlineMarkdown))
        i += 1
      }
      const formatRow = (cells: string[]): string => cells.join('  |  ')
      const headerWrapped = wrapSinglePdfLine(formatRow(headers), baseMaxUnits)
      headerWrapped.forEach((line, idx) => {
        output.push({
          text: line,
          fontSize: 10,
          lineHeight: 15,
          indentX: 48,
          ruleAbove: idx === 0,
          ruleBelow: idx === headerWrapped.length - 1
        })
      })
      rows.forEach((row, rIdx) => {
        const wrappedRow = wrapSinglePdfLine(formatRow(row), baseMaxUnits)
        wrappedRow.forEach((line, idx) => {
          output.push({
            text: line,
            fontSize: 9.5,
            lineHeight: 14,
            indentX: 48,
            ruleBelow: rIdx === rows.length - 1 && idx === wrappedRow.length - 1
          })
        })
      })
      output.push({ text: '', fontSize: 10, lineHeight: 6, indentX: 48 })
      continue
    }
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const fontSize = level === 1 ? 16 : level === 2 ? 13.5 : 12
      const lineHeight = level === 1 ? 24 : level === 2 ? 20 : 17.5
      const maxUnits = Math.max(36, Math.round((baseMaxUnits * 10.5) / fontSize))
      for (const wrapped of wrapSinglePdfLine(stripInlineMarkdown(headingMatch[2]!.trim()), maxUnits)) {
        output.push({ text: wrapped, fontSize, lineHeight, indentX: 48, ruleBelow: level === 1 })
      }
      continue
    }
    const bulletMatch = trimmed.match(/^[-*+]\s+(.+)$/)
    if (bulletMatch) {
      const wrapped = wrapSinglePdfLine(stripInlineMarkdown(bulletMatch[1]!.trim()), baseMaxUnits - 4)
      wrapped.forEach((line, idx) => {
        output.push({ text: idx === 0 ? `• ${line}` : `  ${line}`, fontSize: 10.5, lineHeight: 15, indentX: 58 })
      })
      continue
    }
    for (const wrapped of wrapSinglePdfLine(stripInlineMarkdown(trimmed), baseMaxUnits)) {
      output.push({ text: wrapped, fontSize: 10.5, lineHeight: 15.5, indentX: 48 })
    }
  }
  return output.length ? output : [{ text: '', fontSize: 10.5, lineHeight: 15, indentX: 48 }]
}

function pdfTextOp(line: string, fontSize: number, x: number, y: number, hasNonAscii: boolean): string {
  const encoded = hasNonAscii
    ? encodePdfUtf16BeHex(line)
    : `(${line.replace(/[()\\]/g, '\\$&')})`
  return `BT /F1 ${fontSize} Tf 1 0 0 1 ${x} ${y.toFixed(1)} Tm ${encoded} Tj ET`
}

function pdfBytes(text: string): Buffer {
  const hasNonAscii = /[^\x20-\x7e\r\n\t]/.test(text)
  const structuredLines = buildStructuredPdfLines(text, hasNonAscii)
  const topY = 792
  const minY = 66
  const pages: Array<Array<PdfRenderLine & { y: number }>> = []
  let currentPage: Array<PdfRenderLine & { y: number }> = []
  let cursorY = topY

  for (const item of structuredLines) {
    if (cursorY - item.lineHeight < minY && currentPage.length > 0) {
      pages.push(currentPage)
      currentPage = []
      cursorY = topY
    }
    currentPage.push({ ...item, y: cursorY })
    cursorY -= item.lineHeight
  }
  if (currentPage.length > 0 || pages.length === 0) pages.push(currentPage)

  const objects: string[] = []
  const pushObj = (body: string): number => {
    objects.push(body)
    return objects.length
  }

  // Reserve 1 = Catalog, 2 = Pages
  pushObj('')
  pushObj('')

  let fontObjId: number
  if (hasNonAscii) {
    // Type0 CIDFont using Adobe-GB1 / STSong-Light + UniGB-UTF16-H renders CJK & Unicode cleanly across Preview, Chrome, Acrobat, pdf.js
    const descendantId = pushObj(
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>'
    )
    fontObjId = pushObj(
      `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light-UniGB-UTF16-H /Encoding /UniGB-UTF16-H /DescendantFonts [${descendantId} 0 R] >>`
    )
  } else {
    fontObjId = pushObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  }

  const totalPages = pages.length
  const pageIds: number[] = []
  pages.forEach((pageLines, pageIndex) => {
    const ops: string[] = []
    for (const line of pageLines) {
      if (line.ruleAbove) {
        ops.push(`0.8 w 48 ${(line.y + line.fontSize + 2).toFixed(1)} m 547 ${(line.y + line.fontSize + 2).toFixed(1)} l S`)
      }
      if (line.text) {
        ops.push(pdfTextOp(line.text, line.fontSize, line.indentX, line.y, hasNonAscii))
      }
      if (line.ruleBelow) {
        ops.push(`0.5 w 48 ${(line.y - 3.5).toFixed(1)} m 547 ${(line.y - 3.5).toFixed(1)} l S`)
      }
    }
    // 页脚分隔线与页码（第 X 页 / 共 N 页 或 Page X / N）
    const footerLabel = hasNonAscii
      ? `第 ${pageIndex + 1} 页 / 共 ${totalPages} 页`
      : `Page ${pageIndex + 1} / ${totalPages}`
    ops.push('0.4 w 48 48 m 547 48 l S')
    ops.push(pdfTextOp(footerLabel, 9, 260, 34, hasNonAscii))
    const stream = ops.join('\n')
    const contentId = pushObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`)
    const pageId = pushObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>`
    )
    pageIds.push(pageId)
  })

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  let output = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'utf8'))
    output += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(output, 'utf8')
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(output, 'utf8')
}
async function pptxFile(path: string, text: string): Promise<void> { const pptx = new PptxGenJS(); pptx.layout = 'LAYOUT_WIDE'; const slide = pptx.addSlide(); slide.addText(text.slice(0, 5000), { x: 0.6, y: 0.6, w: 12, h: 6, fontSize: 18, breakLine: false }); await pptx.writeFile({ fileName: path, compression: true }) }
function promptFor(config: Record<string, unknown>, input: unknown): string { return `${stringValue(config.prompt) ?? ''}\n${JSON.stringify(input)}`.trim().slice(0, 256_000) }
function outputText(value: unknown): string { if (typeof value === 'string') return value; const record = objectValue(value); if (typeof record.text === 'string') return record.text; return JSON.stringify(value, null, 2) }
function objectValue(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} }
function stringValue(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined }
function integer(value: unknown, fallback: number): number { return typeof value === 'number' && Number.isInteger(value) ? value : fallback }
function stringRecord(value: unknown): Record<string, string> { return Object.fromEntries(Object.entries(objectValue(value)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
function extractJson(value: string): string { const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i); return fenced?.[1]?.trim() ?? value.trim() }
function xml(value: string): string { return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;') }
function column(index: number): string { let value = index + 1; let result = ''; while (value) { value -= 1; result = String.fromCharCode(65 + value % 26) + result; value = Math.floor(value / 26) } return result }
