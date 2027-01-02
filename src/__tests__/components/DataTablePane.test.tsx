import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DataTablePane } from '../../renderer/components/DataTablePane'
import i18n from '../../renderer/i18n'
import { closeEditorTab } from '../../renderer/services/documentClose'
import { requestLocalSearch } from '../../renderer/services/localSearch'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { dataTableModeFor, useUiStore } from '../../renderer/store/useUiStore'

const filePath = '/project/results.csv'
const isTable = (): boolean => dataTableModeFor(useUiStore.getState(), filePath)

describe('DataTablePane', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    useEditorStore.getState().resetEditor()
    useUiStore.setState({ dataTextDocumentIds: [], searchRequest: null })
    useEditorStore.getState().openFileInTab(filePath, 'epoch,loss\n1,0.5\n2,0.4\n')
  })

  it('shows the file as a table and follows rows added on disk', () => {
    render(<DataTablePane filePath={filePath} />)
    expect(screen.getByText('2 rows × 2 columns')).toBeInTheDocument()
    expect(screen.getByRole('grid', { name: 'results.csv' })).toBeInTheDocument()

    act(() =>
      useEditorStore.getState().reloadFileContent(filePath, 'epoch,loss\n1,0.5\n2,0.4\n3,0.3\n')
    )
    expect(screen.getByText('3 rows × 2 columns')).toBeInTheDocument()
  })

  it('switches to the text and back, and forgets the choice with the tab', () => {
    render(<DataTablePane filePath={filePath} />)
    fireEvent.click(screen.getByRole('button', { name: 'Text' }))
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('grid')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Text' }))
    act(() => void closeEditorTab(filePath))
    expect(isTable()).toBe(true)
  })

  it('filters the rows with its own find', async () => {
    render(<DataTablePane filePath={filePath} />)
    act(() => requestLocalSearch('document'))
    const search = screen.getByRole('searchbox', { name: 'Filter rows' })
    await waitFor(() => expect(search).toHaveFocus())
    expect(isTable()).toBe(true)

    fireEvent.change(search, { target: { value: '0.4' } })
    expect(await screen.findByText('1 / 2 rows × 2 columns')).toBeInTheDocument()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(await screen.findByText('2 rows × 2 columns')).toBeInTheDocument()
  })

  it('copies the rows as a LaTeX table', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), { clipboard: { writeText } })
    )
    render(<DataTablePane filePath={filePath} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy as LaTeX' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0][0]).toContain('  1 & 0.5 \\\\\n  2 & 0.4 \\\\')
    vi.unstubAllGlobals()
  })

  it('says so when the file has no data yet', () => {
    useEditorStore.getState().reloadFileContent(filePath, '')
    render(<DataTablePane filePath={filePath} />)
    expect(screen.getByText('This file has no data yet.')).toBeInTheDocument()
  })
})
