import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSearchResult } from '../../shared/types'
import { CommandPalette } from '../../renderer/components/CommandPalette'
import i18n from '../../renderer/i18n'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { useProjectStore } from '../../renderer/store/useProjectStore'
import { dataTableModeFor, useUiStore } from '../../renderer/store/useUiStore'

const result = (
  path: string,
  overrides: Partial<ProjectSearchResult> = {}
): ProjectSearchResult => ({
  files: [
    {
      path: `/p/${path}`,
      relativePath: path,
      matches: [{ line: 3, column: 5, before: 'the ', matched: 'loss', after: ' curve' }]
    }
  ],
  truncated: false,
  skippedLargeFiles: 0,
  ...overrides
})

describe('ContentSearch', () => {
  const searchProject = vi.fn()
  const onClose = vi.fn()

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    vi.clearAllMocks()
    useEditorStore.getState().resetEditor()
    useProjectStore.setState({ projectRoot: '/p' })
    window.api.searchProject = searchProject
    window.api.readFile = vi.fn(async (filePath: string) => ({ filePath, content: 'a\nb\nc' }))
  })

  const type = (value: string) =>
    fireEvent.change(screen.getByRole('combobox'), { target: { value } })
  const show = () =>
    render(<CommandPalette isOpen mode="content" onClose={onClose} onRunCommand={vi.fn()} />)

  it('opens the chosen match as text, even in a data file', async () => {
    searchProject.mockResolvedValue(result('run.csv', { truncated: true, skippedLargeFiles: 2 }))
    show()
    type('l')
    type('loss')
    await screen.findByRole('option', { name: 'run.csv:3 the loss curve' })
    expect(searchProject).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent(/2 files over 20 MB/)

    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    await waitFor(() =>
      expect(useEditorStore.getState().pendingJump).toMatchObject({ line: 3, column: 5 })
    )
    expect(onClose).toHaveBeenCalledOnce()
    expect(useEditorStore.getState().activeFilePath).toBe('/p/run.csv')
    expect(dataTableModeFor(useUiStore.getState(), '/p/run.csv')).toBe(false)
  })

  it('drops the answer to an older search and stops it', async () => {
    let answerFirst: (value: ProjectSearchResult) => void = () => undefined
    searchProject.mockImplementation(({ query }: { query: string }) =>
      query === 'first'
        ? new Promise((resolve) => (answerFirst = resolve))
        : Promise.resolve(result('second.tex'))
    )
    show()
    type('first')
    await waitFor(() => expect(searchProject).toHaveBeenCalled())
    type('second')
    await screen.findByText('second.tex')
    await act(async () => answerFirst(result('first.tex')))
    expect(screen.queryByText('first.tex')).not.toBeInTheDocument()

    const requests = searchProject.mock.calls.map(([request]) => request)
    expect(requests.map((request) => request.query)).toEqual(['first', '', 'second'])
    expect(requests[2].requestId).toBeGreaterThan(requests[0].requestId)
  })

  it('searches unsaved editor text', async () => {
    searchProject.mockResolvedValue(result('main.tex'))
    useEditorStore.getState().openFileInTab('/p/main.tex', 'saved')
    useEditorStore.getState().updateActiveDocument('not saved', 'programmatic')
    show()
    type('unsaved text')
    await waitFor(() =>
      expect(searchProject).toHaveBeenCalledWith(
        expect.objectContaining({ unsaved: { '/p/main.tex': 'not saved' } })
      )
    )
    await screen.findByText('main.tex')
  })

  it('says why a search failed', async () => {
    searchProject.mockRejectedValue(new Error('offline'))
    show()
    type('broken')
    expect(await screen.findByText(/The search failed/)).toBeInTheDocument()
  })
})
