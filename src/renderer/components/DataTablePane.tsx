import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import '../platform/mapGetOrInsertComputed'
import { DataGrid, type Column, type DataGridHandle } from 'react-data-grid'
import { Code, Table2 } from 'lucide-react'
import 'react-data-grid/lib/styles.css'
import {
  isNumericCell,
  parseDelimitedTable,
  type DelimitedTable
} from '../../shared/delimitedTable'
import { documentRegistry } from '../models/documentRegistry'
import { useEditorStore } from '../store/useEditorStore'
import { dataTableModeFor, useUiStore } from '../store/useUiStore'
import { ICON_SIZE } from './ui/IconSystem'
import './DataTablePane.css'

type Row = readonly string[]

const ROW_HEIGHT = 26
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
      renderCell: ({ rowIdx }) => rowIdx + 1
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
      width: Math.min(Math.max(width + CELL_PADDING, MIN_COLUMN_WIDTH), MAX_COLUMN_WIDTH),
      cellClass: numeric ? 'data-table__number' : undefined,
      headerCellClass: numeric ? 'data-table__number' : undefined,
      renderHeaderCell: () => <span title={name}>{name}</span>,
      renderCell: ({ row }) => <span title={row[index]}>{row[index]}</span>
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
  const rowLines = useRef(table.rowLines)
  rowLines.current = table.rowLines

  // The caret's line is shared with the text, so search results and a switch
  // between the views land on the same row.
  const shownLine = useRef(1)
  useEffect(() => {
    if (cursorLine === shownLine.current) return
    shownLine.current = cursorLine
    const rowIdx = rowAtLine(rowLines.current, cursorLine)
    if (rowIdx >= 0) gridRef.current?.setActivePosition({ idx: 0, rowIdx })
  }, [cursorLine])

  if (table.columnCount === 0) {
    return <p className="data-table__empty">{t('dataTable.empty')}</p>
  }
  const format = (value: number): string => value.toLocaleString(i18n.language)
  return (
    <>
      <p className="data-table__summary">
        {t('dataTable.summary', {
          rows: format(table.rows.length) + (table.truncated ? '+' : ''),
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
        rows={table.rows}
        rowHeight={ROW_HEIGHT}
        onActivePositionChange={({ rowIdx }) => {
          const line = rowLines.current[rowIdx]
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
