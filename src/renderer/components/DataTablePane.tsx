import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '../platform/mapGetOrInsertComputed'
import { DataGrid, type Column, type DataGridHandle, type SortColumn } from 'react-data-grid'
import { Code, Copy, Search, Table2 } from 'lucide-react'
import 'react-data-grid/lib/styles.css'
import {
  isNumericCell,
  parseDelimitedTable,
  type DelimitedTable
} from '../../shared/delimitedTable'
import { latexTabular } from '../../shared/latexTabular'
import { tableRowOrder } from '../../shared/tableView'
import { useLocalSearchRequest } from '../hooks/useLocalSearchRequest'
import { useNotificationStore } from '../store/useNotificationStore'
import { documentRegistry } from '../models/documentRegistry'
import { useEditorStore } from '../store/useEditorStore'
import { dataTableModeFor, useUiStore } from '../store/useUiStore'
import { ICON_SIZE } from './ui/IconSystem'
import './DataTablePane.css'

/** Index of the row in the file, so numbers and the caret survive sorting. */
type Row = number

const ROW_HEIGHT = 26
/** A longer table does not fit a page of a paper. */
const MAX_LATEX_ROWS = 100
const WIDTH_SAMPLE_ROWS = 100
const MIN_COLUMN_WIDTH = 64
const MAX_COLUMN_WIDTH = 320
const CHARACTER_WIDTH = 8
const CELL_PADDING = 20

/** Estimates display width in Latin characters; Korean and other wide text counts double. */
function textWidth(text: string): number {
  let width = 0
  for (const character of text.slice(0, MAX_COLUMN_WIDTH / CHARACTER_WIDTH)) {
    width += character > '\u10ff' ? 2 : 1
  }
  return width
}

function tableColumns(table: DelimitedTable, rowLabel: string): Column<Row>[] {
  const sample = table.rows.slice(0, WIDTH_SAMPLE_ROWS)
  const columns: Column<Row>[] = [
    {
      key: 'row',
      name: '#',
      frozen: true,
      width: String(table.rows.length).length * CHARACTER_WIDTH + CELL_PADDING,
      cellClass: 'data-table__row-number',
      headerCellClass: 'data-table__row-number',
      renderHeaderCell: () => <span aria-label={rowLabel}>#</span>,
      renderCell: ({ row }) => row + 1
    }
  ]
  for (let index = 0; index < table.columnCount; index += 1) {
    const name = table.header ? (table.header[index] ?? '') : String(index + 1)
    const values = sample.map((row) => row[index] ?? '').filter((value) => value !== '')
    const numeric = values.length > 0 && values.every(isNumericCell)
    const width = Math.max(textWidth(name), ...values.map(textWidth)) * CHARACTER_WIDTH
    columns.push({
      key: String(index),
      name,
      resizable: true,
      sortable: true,
      sortDescendingFirst: numeric,
      width: Math.min(Math.max(width + CELL_PADDING, MIN_COLUMN_WIDTH), MAX_COLUMN_WIDTH),
      cellClass: numeric ? 'data-table__number' : undefined,
      headerCellClass: numeric ? 'data-table__number' : undefined,
      renderCell: ({ row }) => (
        <span title={table.rows[row]?.[index]}>{table.rows[row]?.[index]}</span>
      )
    })
  }
  return columns
}

/** Index of the last row starting at or before a source line. */
function rowAtLine(rowLines: readonly number[], line: number): number {
  let low = 0
  let high = rowLines.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (rowLines[middle] <= line) low = middle + 1
    else high = middle
  }
  return low - 1
}

function DataTable({ filePath }: { filePath: string }) {
  const { t, i18n } = useTranslation()
  const revision = useEditorStore((state) => state.revision)
  const cursorLine = useEditorStore((state) => state.cursorLine)
  const gridRef = useRef<DataGridHandle>(null)

  const table = useMemo(() => {
    // The store's revision signals a reload; the text is read from the registry.
    void revision
    return parseDelimitedTable(documentRegistry.snapshot(filePath)?.text ?? '', {
      tabSeparated: filePath.toLocaleLowerCase('en-US').endsWith('.tsv')
    })
  }, [filePath, revision])
  const columns = useMemo(() => tableColumns(table, t('dataTable.row')), [table, t])
  const [query, setQuery] = useState('')
  const shownQuery = useDeferredValue(query)
  const [sortColumns, setSortColumns] = useState<readonly SortColumn[]>([])
  const sort = sortColumns[0]
  const rows = useMemo(
    () =>
      tableRowOrder(
        table,
        shownQuery,
        sort ? { column: Number(sort.columnKey), descending: sort.direction === 'DESC' } : null
      ),
    [shownQuery, sort, table]
  )
  const shown = useRef({ rows, lines: table.rowLines })
  shown.current = { rows, lines: table.rowLines }

  const searchRef = useRef<HTMLInputElement>(null)
  useLocalSearchRequest('table', () => {
    searchRef.current?.focus()
    searchRef.current?.select()
    return searchRef.current !== null
  })

  // The caret's line is shared with the text, so search results and a switch
  // between the views land on the same row.
  const shownLine = useRef(1)
  useEffect(() => {
    if (cursorLine === shownLine.current) return
    shownLine.current = cursorLine
    const { rows, lines } = shown.current
    const rowIdx = rows.indexOf(rowAtLine(lines, cursorLine))
    if (rowIdx >= 0) gridRef.current?.setActivePosition({ idx: 0, rowIdx })
  }, [cursorLine])

  if (table.columnCount === 0) {
    return <p className="data-table__empty">{t('dataTable.empty')}</p>
  }
  const format = (value: number): string => value.toLocaleString(i18n.language)
  const total = format(table.rows.length) + (table.truncated ? '+' : '')
  const copyLatex = async (): Promise<void> => {
    const notify = useNotificationStore.getState().pushNotification
    try {
      const cells = rows.map((row) => table.rows[row])
      await navigator.clipboard.writeText(latexTabular(table.header, cells, table.columnCount))
      notify({ tone: 'success', message: t('dataTable.copied') })
    } catch {
      notify({ tone: 'error', message: t('dataTable.copyFailed') })
    }
  }
  const tooManyRows = rows.length > MAX_LATEX_ROWS
  return (
    <>
      <div className="data-table__tools">
        <label className="data-table__search">
          <Search size={ICON_SIZE.compact} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder={t('dataTable.find')}
            aria-label={t('dataTable.find')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
              event.stopPropagation()
              setQuery('')
            }}
          />
        </label>
        <button
          type="button"
          disabled={tooManyRows || rows.length === 0}
          title={tooManyRows ? t('dataTable.copyTooLong', { rows: MAX_LATEX_ROWS }) : undefined}
          onClick={() => void copyLatex()}
        >
          <Copy size={ICON_SIZE.compact} aria-hidden="true" />
          {t('dataTable.copyLatex')}
        </button>
      </div>
      <p className="data-table__summary" role="status">
        {t('dataTable.summary', {
          rows: shownQuery.trim() ? `${format(rows.length)} / ${total}` : total,
          columns: format(table.columnCount)
        })}
        {table.truncated && (
          <strong>{t('dataTable.truncated', { rows: format(table.rows.length) })}</strong>
        )}
      </p>
      <DataGrid
        ref={gridRef}
        className="data-table__grid"
        aria-label={filePath.split(/[\\/]/).at(-1)}
        columns={columns}
        rows={rows}
        sortColumns={sortColumns}
        // One column at a time; a modifier click would otherwise add more.
        onSortColumnsChange={(next) => setSortColumns(next.slice(-1))}
        rowHeight={ROW_HEIGHT}
        onActivePositionChange={({ rowIdx }) => {
          const line = shown.current.lines[shown.current.rows[rowIdx]]
          if (line === undefined || line === shownLine.current) return
          shownLine.current = line
          useEditorStore.getState().requestJumpToLine(line, 1, true)
        }}
      />
    </>
  )
}

/** Table view of a CSV or TSV file, with the switch back to its text. */
export function DataTablePane({ filePath }: { filePath: string }) {
  const { t } = useTranslation()
  const asTable = useUiStore((state) => dataTableModeFor(state, filePath))
  const setMode = useUiStore((state) => state.setDataTableMode)
  return (
    <section className={`data-table${asTable ? ' data-table--open' : ''}`}>
      <div className="data-table__switch" role="group" aria-label={t('dataTable.viewAs')}>
        <button type="button" aria-pressed={asTable} onClick={() => setMode(filePath, true)}>
          <Table2 size={ICON_SIZE.compact} />
          {t('dataTable.table')}
        </button>
        <button type="button" aria-pressed={!asTable} onClick={() => setMode(filePath, false)}>
          <Code size={ICON_SIZE.compact} />
          {t('dataTable.text')}
        </button>
      </div>
      {asTable && <DataTable filePath={filePath} />}
    </section>
  )
}
