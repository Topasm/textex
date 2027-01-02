import { describe, expect, it } from 'vitest'
import { parseDelimitedTable } from '../../shared/delimitedTable'
import { latexTabular } from '../../shared/latexTabular'
import { tableRowOrder } from '../../shared/tableView'

const table = {
  rows: [
    ['b', '10'],
    ['a', 'nan'],
    ['c', '9.5'],
    ['d', ''],
    ['B2', '-inf']
  ]
}

describe('tableRowOrder', () => {
  it('sorts numbers by value and keeps blanks and NaN last both ways', () => {
    expect(tableRowOrder(table, '', null)).toEqual([0, 1, 2, 3, 4])
    expect(tableRowOrder(table, '', { column: 1, descending: false })).toEqual([4, 2, 0, 1, 3])
    expect(tableRowOrder(table, '', { column: 1, descending: true })).toEqual([0, 2, 4, 1, 3])
  })

  it('filters on any cell without regard to case', () => {
    expect(tableRowOrder(table, ' b', { column: 0, descending: true })).toEqual([4, 0])
  })
})

describe('latexTabular', () => {
  it('escapes text and aligns numeric columns right', () => {
    const parsed = parseDelimitedTable('run_id,acc\nbase & 50%,0.5\n')
    expect(latexTabular(parsed.header, parsed.rows, parsed.columnCount)).toBe(
      [
        '\\begin{tabular}{lr}',
        '  \\toprule',
        '  run\\_id & acc \\\\',
        '  \\midrule',
        '  base \\& 50\\% & 0.5 \\\\',
        '  \\bottomrule',
        '\\end{tabular}',
        ''
      ].join('\n')
    )
  })
})
