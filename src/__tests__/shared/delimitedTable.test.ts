import { describe, expect, it } from 'vitest'
import { isNumericCell, parseDelimitedTable } from '../../shared/delimitedTable'

describe('parseDelimitedTable', () => {
  it('reads quoted separators, quotes, and line breaks, and keeps source lines', () => {
    const table = parseDelimitedTable('name,note\r\na,"x, ""y""\nz"\r\n\r\nb,2\r\n')
    expect(table.header).toEqual(['name', 'note'])
    expect(table.rows).toEqual([
      ['a', 'x, "y"\nz'],
      ['b', '2']
    ])
    expect(table.rowLines).toEqual([2, 5])
  })

  it('keeps empty, uneven, and half-written rows', () => {
    const table = parseDelimitedTable('a,b,c\n1,,3\n4\n5,6,7,8\n9,"unfin')
    expect(table.rows).toEqual([['1', '', '3'], ['4'], ['5', '6', '7', '8'], ['9', 'unfin']])
    expect(table.columnCount).toBe(4)
  })

  it('treats a first row of numbers as data, and a blank index name as a header', () => {
    expect(parseDelimitedTable('0.1,2\n3,4').header).toBeNull()
    expect(parseDelimitedTable(',0,1\na,3,4').header).toEqual(['', '0', '1'])
  })

  it('detects semicolons and tabs, and honors the TSV extension', () => {
    expect(parseDelimitedTable('a;b\n1,5;2').rows).toEqual([['1,5', '2']])
    expect(parseDelimitedTable('a\tb\n1\t2').rows).toEqual([['1', '2']])
    expect(parseDelimitedTable('a,b\tc\n1,2\t3', { tabSeparated: true }).rows).toEqual([
      ['1,2', '3']
    ])
  })

  it('handles empty input, a byte order mark, and the row limit', () => {
    expect(parseDelimitedTable('').columnCount).toBe(0)
    expect(parseDelimitedTable('\ufeffa,b\n1,2').header).toEqual(['a', 'b'])
    const exact = parseDelimitedTable('a\n1\n2', { maxRows: 2 })
    expect([exact.rows.length, exact.truncated]).toEqual([2, false])
    for (const text of ['a\n1\n2\n3', '1\n2\n3', 'a\n1\n2\n3\n4']) {
      const cut = parseDelimitedTable(text, { maxRows: 2 })
      expect([cut.rows.length, cut.truncated]).toEqual([2, true])
    }
  })

  it('recognizes measurement values as numbers', () => {
    for (const value of ['1', '-0.5', '3e-4', '.5', '5.', '12%', 'nan', 'inf', ' 7 ']) {
      expect(isNumericCell(value), value).toBe(true)
    }
    for (const value of ['', 'loss', '1a', '.', '1,5']) {
      expect(isNumericCell(value), value).toBe(false)
    }
  })
})
