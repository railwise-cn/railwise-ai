import { PDFDocument, rgb } from 'pdf-lib'
import type { DesignPage } from '@shared/design-document'
import { pageToSvgStringV2 } from './design-svg'

const MAX_PNG_DIMENSION = 8_192
const MAX_PNG_PIXELS = 40_000_000

export function designExportFileStem(value: string): string {
  const normalized = value
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*]/g, '-')
    .split('')
    .map((character) => character.charCodeAt(0) < 32 ? '-' : character)
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 96)
  return normalized || 'design'
}

export function encodeUtf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  const chunkSize = 32_768
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 32_768
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function designPageToSvg(
  page: DesignPage,
  assetDataUrls?: Readonly<Record<string, string>>
): string {
  assertValidCanvas(page)
  assertPageAssetsAvailable(page, assetDataUrls)
  return pageToSvgStringV2(page, { assetDataUrls })
}

export async function designPageToPngBase64(
  page: DesignPage,
  assetDataUrls?: Readonly<Record<string, string>>,
  options?: { maxWidth?: number }
): Promise<string> {
  if (
    page.width > MAX_PNG_DIMENSION ||
    page.height > MAX_PNG_DIMENSION ||
    page.width * page.height > MAX_PNG_PIXELS
  ) {
    throw new Error('Canvas is too large to export as PNG.')
  }

  const svg = designPageToSvg(page, assetDataUrls)
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('PNG canvas is unavailable.')
  }
  const scale = options?.maxWidth && page.width > options.maxWidth
    ? options.maxWidth / page.width
    : 1
  const outW = Math.max(1, Math.round(page.width * scale))
  const outH = Math.max(1, Math.round(page.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const context = canvas.getContext('2d')
  if (!context) throw new Error('PNG canvas is unavailable.')

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const objectUrl = URL.createObjectURL(blob)
  try {
    const image = await loadSvgImage(objectUrl)
    context.drawImage(image, 0, 0, outW, outH)
    const dataUrl = canvas.toDataURL('image/png')
    const separator = dataUrl.indexOf(',')
    if (separator < 0) throw new Error('PNG encoding failed.')
    return dataUrl.slice(separator + 1)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function designPageToPngDataUrl(
  page: DesignPage,
  assetDataUrls?: Readonly<Record<string, string>>,
  options?: { maxWidth?: number }
): Promise<string> {
  const base64 = await designPageToPngBase64(page, assetDataUrls, options)
  return `data:image/png;base64,${base64}`
}

function hexToPdfRgb(hex: string | undefined): ReturnType<typeof rgb> {
  const clean = (hex ?? 'FFFFFF').replace(/^#/, '')
  if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return rgb(1, 1, 1)
  return rgb(
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255
  )
}

/**
 * 多页批量导出为合并 PDF（使用 pdf-lib）。
 * 浏览器渲染环境优先以高保真 PNG 嵌入每页，无 Canvas2D 时自动降级为原生矢量 PDF 图元绘制。
 */
export async function exportPagesToPdfBytes(
  pages: ReadonlyArray<DesignPage>,
  assetDataUrls?: Readonly<Record<string, string>>
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error('No pages to export.')
  const pdfDoc = await PDFDocument.create()
  const pxToPt = 72 / 96

  for (const page of pages) {
    assertValidCanvas(page)
    const ptW = Math.max(1, page.width * pxToPt)
    const ptH = Math.max(1, page.height * pxToPt)
    const pdfPage = pdfDoc.addPage([ptW, ptH])

    let embedded = false
    if (canRasterizeSvgToPng()) {
      try {
        const pngBase64 = await designPageToPngBase64(page, assetDataUrls)
        const pngImage = await pdfDoc.embedPng(decodeBase64ToBytes(pngBase64))
        pdfPage.drawImage(pngImage, { x: 0, y: 0, width: ptW, height: ptH })
        embedded = true
      } catch {
        embedded = false
      }
    }

    if (!embedded) {
      // Vector fallback for headless/non-canvas environments
      pdfPage.drawRectangle({
        x: 0,
        y: 0,
        width: ptW,
        height: ptH,
        color: hexToPdfRgb(page.background ?? 'FFFFFF')
      })
      const sorted = [...page.elements].filter((e) => !e.hidden).sort((a, b) => a.zIndex - b.zIndex)
      for (const el of sorted) {
        const x = el.x * pxToPt
        const yTop = el.y * pxToPt
        const w = Math.abs(el.w) * pxToPt
        const h = Math.abs(el.h) * pxToPt
        const pdfY = ptH - yTop - h
        if (el.type === 'rect' || el.type === 'preset') {
          pdfPage.drawRectangle({
            x,
            y: pdfY,
            width: w,
            height: h,
            ...(el.fill ? { color: hexToPdfRgb(el.fill) } : {}),
            ...(el.stroke ? { borderColor: hexToPdfRgb(el.stroke), borderWidth: (el.strokeWidth ?? 1) * pxToPt } : {}),
            opacity: el.opacity ?? 1
          })
        } else if (el.type === 'ellipse') {
          pdfPage.drawEllipse({
            x: x + w / 2,
            y: pdfY + h / 2,
            xScale: w / 2,
            yScale: h / 2,
            ...(el.fill ? { color: hexToPdfRgb(el.fill) } : {}),
            ...(el.stroke ? { borderColor: hexToPdfRgb(el.stroke), borderWidth: (el.strokeWidth ?? 1) * pxToPt } : {}),
            opacity: el.opacity ?? 1
          })
        } else if (el.type === 'line') {
          pdfPage.drawLine({
            start: { x: el.x * pxToPt, y: ptH - el.y * pxToPt },
            end: { x: (el.x + el.w) * pxToPt, y: ptH - (el.y + el.h) * pxToPt },
            color: hexToPdfRgb(el.stroke ?? '1A1A2E'),
            thickness: (el.strokeWidth ?? 1.5) * pxToPt,
            opacity: el.opacity ?? 1
          })
        }
      }
    }
  }

  return pdfDoc.save()
}

export function exportPagesToSvgBundle(
  documentName: string,
  pages: ReadonlyArray<DesignPage>,
  assetDataUrls?: Readonly<Record<string, string>>
): Array<{ filename: string; svg: string }> {
  const stem = designExportFileStem(documentName)
  return pages.map((page, index) => ({
    filename: `${stem}-${String(index + 1).padStart(2, '0')}-${designExportFileStem(page.name)}.svg`,
    svg: designPageToSvg(page, assetDataUrls)
  }))
}

export async function exportPagesToPngBundle(
  documentName: string,
  pages: ReadonlyArray<DesignPage>,
  assetDataUrls?: Readonly<Record<string, string>>
): Promise<Array<{ filename: string; base64: string }>> {
  const stem = designExportFileStem(documentName)
  const out: Array<{ filename: string; base64: string }> = []
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]!
    const base64 = await designPageToPngBase64(page, assetDataUrls)
    out.push({
      filename: `${stem}-${String(index + 1).padStart(2, '0')}-${designExportFileStem(page.name)}.png`,
      base64
    })
  }
  return out
}

export function triggerBrowserBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function assertValidCanvas(page: DesignPage): void {
  if (
    !Number.isFinite(page.width) ||
    !Number.isFinite(page.height) ||
    !Number.isInteger(page.width) ||
    !Number.isInteger(page.height) ||
    page.width <= 0 ||
    page.height <= 0
  ) {
    throw new Error('Canvas dimensions must be positive finite integers.')
  }
}

function assertPageAssetsAvailable(
  page: DesignPage,
  assetDataUrls?: Readonly<Record<string, string>>
): void {
  for (const element of page.elements) {
    if (element.type !== 'image' || element.hidden) continue
    const dataUrl = element.imageAssetId ? assetDataUrls?.[element.imageAssetId] : undefined
    if (
      !dataUrl ||
      dataUrl.length > 18 * 1024 * 1024 ||
      !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/.test(dataUrl)
    ) {
      throw new Error('A Design image asset is missing or invalid. Re-import the image before exporting.')
    }
  }
}

function canRasterizeSvgToPng(): boolean {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  try {
    return Boolean(document.createElement('canvas').getContext?.('2d'))
  } catch {
    return false
  }
}

function loadSvgImage(source: string, timeoutMs = 4000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('SVG rendering timed out.'))
    }, timeoutMs)
    image.onload = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(image)
    }
    image.onerror = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error('SVG could not be rendered as PNG.'))
    }
    image.src = source
  })
}
