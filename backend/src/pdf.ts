import { randomUUID } from 'node:crypto'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

export const PDF_BUCKET = 'exam-pdfs'

export function isPdf(content: Buffer): boolean {
  return content.subarray(0, 5).toString('ascii') === '%PDF-'
}

export function storagePath(courseId: string): string {
  return `${courseId}/${randomUUID()}.pdf`
}

export function cleanTitle(value: string | undefined, fallback: string): string {
  const title = value?.trim() || fallback.replace(/\.pdf$/i, '')
  return title.slice(0, 200)
}

export async function extractPdfPages(content: Buffer, maxPages = 200): Promise<string[]> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(content),
    useSystemFonts: true,
    disableFontFace: true,
  })
  const pdf = await task.promise
  if (!pdf.numPages || pdf.numPages > maxPages) {
    await task.destroy()
    throw new Error(`PDF must contain between 1 and ${maxPages} pages`)
  }
  const pages: string[] = []
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const contentItems = await page.getTextContent()
      pages.push(contentItems.items.map((item) => 'str' in item ? item.str : '').join(' ').slice(0, 100_000))
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
  return pages
}
