import { isNumericCell, type DelimitedTable } from './delimitedTable'

export interface TableSort {
  column: number
  descending: boolean
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The number in a cell, or null for text, blanks, and NaN, which have no place in an order. */
function cellNumber(value: string): number | null {
  if (!isNumericCell(value)) return null
  const text = value.trim().replace(/%$/, '')
  const infinite = /^([+-]?)inf/i.exec(text)
  const number = infinite ? (infinite[1] === '-' ? -Infinity : Infinity) : Number(text)
  return Number.isNaN(number) ? null : number
}

/**
 * Indexes of the rows to show, filtered and then sorted. Numbers sort by value
 * and before text. Blank and NaN cells stay last in both directions, so the
 * best and worst results are always at the top.
 */
export function tableRowOrder(
  table: Pick<DelimitedTable, 'rows'>,
  query: string,
  sort: TableSort | null
): readonly number[] {
  const needle = query.trim().toLocaleLowerCase()
  const order: number[] = []
  table.rows.forEach((row, index) => {
    if (!needle || row.some((cell) => cell.toLocaleLowerCase().includes(needle))) order.push(index)
  })
  if (!sort) return order

  const direction = sort.descending ? -1 : 1
  const keys = new Map(
    order.map((index) => {
      const text = (table.rows[index][sort.column] ?? '').trim()
      const number = cellNumber(text)
      const rank = number !== null ? 0 : text === '' || /^[+-]?nan$/i.test(text) ? 2 : 1
      return [index, { text, number: number ?? 0, rank }] as const
    })
  )
  return order.sort((left, right) => {
    const a = keys.get(left)!
    const b = keys.get(right)!
    if (a.rank !== b.rank) return a.rank - b.rank
    const difference =
      a.rank === 0
        ? a.number === b.number
          ? 0
          : a.number < b.number
            ? -1
            : 1
        : a.rank === 1
          ? collator.compare(a.text, b.text)
          : 0
    // Equal values keep the order of the file.
    return difference * direction || left - right
  })
}
