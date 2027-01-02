import { isNumericCell } from './delimitedTable'

const SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}'
}

function escapeCell(value: string): string {
  return value
    .replace(/[\\~^&%$#_{}]/g, (character) => SPECIAL[character] ?? `\\${character}`)
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim()
}

/** A `tabular` for plain data cells, with booktabs rules and numbers aligned right. */
export function latexTabular(
  header: readonly string[] | null,
  rows: readonly (readonly string[])[],
  columnCount: number
): string {
  const indexes = Array.from({ length: columnCount }, (_, index) => index)
  const alignment = indexes
    .map((index) => {
      const values = rows.map((row) => row[index] ?? '').filter((value) => value.trim() !== '')
      return values.length > 0 && values.every(isNumericCell) ? 'r' : 'l'
    })
    .join('')
  const line = (cells: readonly string[]): string =>
    `  ${indexes.map((index) => escapeCell(cells[index] ?? '')).join(' & ')} \\\\`
  return [
    `\\begin{tabular}{${alignment}}`,
    '  \\toprule',
    ...(header ? [line(header), '  \\midrule'] : []),
    ...rows.map(line),
    '  \\bottomrule',
    '\\end{tabular}',
    ''
  ].join('\n')
}
