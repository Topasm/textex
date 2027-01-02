import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import FileTree from '../../renderer/components/FileTree'
import TabBar from '../../renderer/components/TabBar'
import { AssetPreviewPane } from '../../renderer/components/AssetPreviewPane'
import { deleteFileTreeEntry } from '../../renderer/services/fileTreeActions'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { useNotificationStore } from '../../renderer/store/useNotificationStore'
import { useProjectStore } from '../../renderer/store/useProjectStore'
import { useUiStore } from '../../renderer/store/useUiStore'
import { normalizeNativeError } from '../../shared/appError'

vi.mock('react-pdf', () => ({
  Document: () => <div>pdf document</div>,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: {} }
}))

const root = '/project'

function renderTree(...names: string[]): void {
  useProjectStore
    .getState()
    .setDirectoryTree(
      names.map((name) => ({ name, path: `${root}/${name}`, type: 'file' as const }))
    )
  render(
    <>
      <TabBar />
      <FileTree />
    </>
  )
}

describe('opening project files from the tree', () => {
  beforeEach(() => {
    useProjectStore.getState().setProjectRoot(root)
    useProjectStore.getState().setProjectIndex(null)
    useEditorStore.getState().resetEditor()
    useUiStore.setState({ previewAssetPath: null, openingFilePath: null })
    useNotificationStore.getState().clearNotifications()
    vi.mocked(window.api.readFile).mockReset()
    window.api.readFileBase64 = vi
      .fn()
      .mockResolvedValue({ data: 'data:image/png;base64,AA==', mimeType: 'image/png' })
  })

  it.each(['plot.png', 'plot.pdf'])('previews %s without touching the open file', (name) => {
    useEditorStore.getState().openFileInTab(`${root}/train.py`, 'print(1)')
    renderTree(name)

    fireEvent.click(screen.getByText(name))

    expect(useUiStore.getState().previewAssetPath).toBe(`${root}/${name}`)
    expect(useEditorStore.getState().pendingInsertText).toBeNull()
    expect(window.api.readFile).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('tab', { name: 'train.py' }))
    expect(useUiStore.getState().previewAssetPath).toBeNull()
  })

  it('inserts a figure on request, and only into a LaTeX file', () => {
    renderTree('plot.png')
    const insert = (): void => {
      fireEvent.contextMenu(screen.getByText('plot.png'))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Insert as figure' }))
    }

    act(() => useEditorStore.getState().openFileInTab(`${root}/train.py`, ''))
    insert()
    expect(useEditorStore.getState().pendingInsertText).toBeNull()
    expect(useNotificationStore.getState().notifications).toHaveLength(1)

    act(() => useEditorStore.getState().openFileInTab(`${root}/main.tex`, ''))
    insert()
    expect(useEditorStore.getState().pendingInsertText).toContain('{plot.png}')
  })

  it('shows a slow file as opening and offers a retry when it fails', async () => {
    let fail!: (reason: unknown) => void
    vi.mocked(window.api.readFile).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      })
    )
    renderTree('train.py')
    fireEvent.click(screen.getByText('train.py'))
    expect(screen.getByText('Opening train.py…')).toBeInTheDocument()

    await act(async () => fail(new Error('connection lost')))
    expect(screen.queryByText('Opening train.py…')).not.toBeInTheDocument()
    const [notification] = useNotificationStore.getState().notifications
    expect(notification.message).toContain('connection lost')

    vi.mocked(window.api.readFile).mockResolvedValueOnce({
      filePath: `${root}/train.py`,
      content: 'print(1)'
    })
    await act(async () => notification.action?.run())
    expect(useEditorStore.getState().activeFilePath).toBe(`${root}/train.py`)
    expect(useNotificationStore.getState().notifications).toEqual([])
  })

  it('explains that a binary file cannot be edited, without a retry', async () => {
    vi.mocked(window.api.readFile).mockRejectedValueOnce(
      normalizeNativeError({
        code: 'binaryFile',
        message: 'not text',
        data: { path: `${root}/model.npz` }
      })
    )
    renderTree('model.npz')
    fireEvent.click(screen.getByText('model.npz'))

    await waitFor(() => expect(useNotificationStore.getState().notifications).toHaveLength(1))
    const [notification] = useNotificationStore.getState().notifications
    expect(notification.message).toContain('not text')
    expect(notification.action).toBeUndefined()
    expect(useEditorStore.getState().openFiles).toEqual({})
  })

  it('reloads when the folder changes and closes when the file is deleted', async () => {
    const filePath = `${root}/figures/plot.png`
    act(() => useUiStore.getState().setPreviewAssetPath(filePath))
    render(<AssetPreviewPane filePath={filePath} />)
    expect(await screen.findByRole('img', { name: 'plot.png' })).toBeInTheDocument()

    act(() => useProjectStore.getState().invalidateDirectory(`${root}/figures`))
    await waitFor(() => expect(window.api.readFileBase64).toHaveBeenCalledTimes(2))

    window.api.deletePath = vi.fn().mockResolvedValue({ success: true })
    await act(async () => {
      await deleteFileTreeEntry({ name: 'figures', path: `${root}/figures` }, () => true)
    })
    expect(useUiStore.getState().previewAssetPath).toBeNull()
  })
})
