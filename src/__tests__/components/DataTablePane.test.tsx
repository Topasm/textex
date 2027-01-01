import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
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

  it('reveals the text for a find in the document', () => {
    requestLocalSearch('document')
    expect(isTable()).toBe(false)
  })

  it('says so when the file has no data yet', () => {
    useEditorStore.getState().reloadFileContent(filePath, '')
    render(<DataTablePane filePath={filePath} />)
    expect(screen.getByText('This file has no data yet.')).toBeInTheDocument()
  })
})
