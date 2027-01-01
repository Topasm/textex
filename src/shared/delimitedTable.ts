/** Read-only parsing of CSV and TSV text for the table view. */

export interface DelimitedTable {
  /** Column names, or null when the first record already holds data. */
  header: readonly string[] | null
  rows: readonly (readonly string[])[]
  /** 1-based source line on which each row starts. */
  rowLines: readonly number[]
  columnCount: number
  /** True when rows past the limit were left out. */
  truncated: boolean
}

/** Keeps the grid below the element height browsers can lay out. */
export const MAX_TABLE_ROWS = 500_000

const QUOTE = 34
const LINE_FEED = 10
const CARRIAGE_RETURN = 13

export function isNumericCell(value: string): boolean {
  const text = value.trim()
  return /^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?|inf(?:inity)?|nan)$/iu.test(text)
}

/** Picks the separator that occurs most in the first record, outside quotes. */
function detectDelimiter(text: string): string {
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0 }
  let quoted = false
  let seen = false
  for (const character of text) {
    if (character === '"') quoted = !quoted
    else if (character === '\n' && !quoted && seen) break
    else if (!quoted && character in counts) counts[character] += 1
    if (character !== '\n' && character !== '\r') seen = true
  }
  return Object.keys(counts).reduce((best, next) => (counts[next] > counts[best] ? next : best))
}

/** A row of numbers alone is data; names, or a blank index name, are a header. */
function isHeader(record: readonly string[]): boolean {
  return !record.every(isNumericCell)
}

/**
 * Parses RFC 4180 text, tolerating uneven rows, blank lines, and an unfinished
 * last row, since experiments are often read while they are still writing.
 */
export function parseDelimitedTable(
  source: string,
  options: { tabSeparated?: boolean; maxRows?: number } = {}
): DelimitedTable {
  const maxRows = options.maxRows ?? MAX_TABLE_ROWS
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  const delimiter = options.tabSeparated ? '\t' : detectDelimiter(text)
  const separator = delimiter.charCodeAt(0)

  const records: string[][] = []
  const lines: number[] = []
  let columnCount = 0
  let truncated = false
  let line = 1
  let index = 0

  while (index < text.length) {
    const startLine = line
    const record: string[] = []
    let recordEnded = false

    while (!recordEnded) {
      let value = ''
      if (text.charCodeAt(index) === QUOTE) {
        index += 1
        for (;;) {
          const close = text.indexOf('"', index)
          const end = close === -1 ? text.length : close
          value += text.slice(index, end)
          index = end + 1
          if (close === -1 || text.charCodeAt(index) !== QUOTE) break
          value += '"'
          index += 1
        }
        for (let at = value.indexOf('\n'); at !== -1; at = value.indexOf('\n', at + 1)) line += 1
      }

      // An unquoted field, or stray text after a closing quote.
      const start = index
      let code = text.charCodeAt(index)
      while (index < text.length && code !== separator && code !== LINE_FEED) {
        index += 1
        code = text.charCodeAt(index)
      }
      const atRecordEnd = index >= text.length || code === LINE_FEED
      const end =
        atRecordEnd && index > start && text.charCodeAt(index - 1) === CARRIAGE_RETURN
          ? index - 1
          : index
      if (end > start) value += text.slice(start, end)
      record.push(value)
      index += 1
      if (atRecordEnd) {
        line += 1
        recordEnded = true
      }
    }

    if (record.length === 1 && record[0].trim() === '') continue
    // One extra record leaves room for the header.
    if (records.length > maxRows) {
      truncated = true
      break
    }
    records.push(record)
    lines.push(startLine)
    if (record.length > columnCount) columnCount = record.length
  }

  const header = records.length > 0 && isHeader(records[0]) ? records[0] : null
  const first = header ? 1 : 0
  return {
    header,
    rows: records.slice(first, first + maxRows),
    rowLines: lines.slice(first, first + maxRows),
    columnCount,
    truncated: truncated || records.length - first > maxRows
  }
}
