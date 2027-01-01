const LATEX_EXTENSIONS: ReadonlySet<string> = new Set([
  'tex',
  'ltx',
  'latex',
  'sty',
  'cls',
  'tikz',
  'pgf'
])

/** Whether LaTeX-only features such as the formatter apply. An unsaved document is LaTeX. */
export function isLatexDocument(filePath: string | null): boolean {
  if (!filePath) return true
  const extension = /\.([^.\\/]+)$/u.exec(filePath)?.[1]
  return extension !== undefined && LATEX_EXTENSIONS.has(extension.toLocaleLowerCase('en-US'))
}
