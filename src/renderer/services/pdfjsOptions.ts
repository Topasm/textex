/**
 * Character maps for Korean, Japanese and Chinese fonts that a PDF names
 * without embedding. Without them pdf.js drops that text. The build copies the
 * files there (`scripts/pdf-cmaps.ts`), and pdf.js loads one only when needed.
 */
export const PDFJS_OPTIONS = { cMapUrl: '/pdf-cmaps/', cMapPacked: true }
