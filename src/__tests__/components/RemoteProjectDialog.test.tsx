import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RemoteProjectDialog from '../../renderer/components/RemoteProjectDialog'
import { useUiStore } from '../../renderer/store/useUiStore'
import { openProject } from '../../renderer/utils/openProject'
import { NativeError } from '../../shared/appError'

vi.mock('../../renderer/utils/openProject', () => ({ openProject: vi.fn() }))

const home = {
  path: '/home/me',
  parent: '/home',
  directories: ['paper', 'thesis'],
  truncated: false
}
const paper = { path: '/home/me/paper', parent: '/home/me', directories: [], truncated: false }

describe('RemoteProjectDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useUiStore.setState({ isRemoteProjectOpen: true })
    vi.mocked(window.api.remoteListHosts).mockResolvedValue(['lab', 'gpu'])
  })

  it('browses the chosen host and opens the folder by its SSH identity', async () => {
    vi.mocked(window.api.remoteListDirectories)
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(paper)
    vi.mocked(openProject).mockResolvedValue({ generation: 1, projectPath: '/home/me/paper' })
    render(<RemoteProjectDialog />)

    fireEvent.change(await screen.findByLabelText('Host'), { target: { value: 'gpu' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: 'paper' }))
    await screen.findByDisplayValue('/home/me/paper')
    fireEvent.click(screen.getByRole('button', { name: 'Open this folder' }))

    await waitFor(() => expect(useUiStore.getState().isRemoteProjectOpen).toBe(false))
    expect(window.api.remoteListDirectories).toHaveBeenNthCalledWith(1, 'gpu', null)
    expect(window.api.remoteListDirectories).toHaveBeenNthCalledWith(2, 'gpu', '/home/me/paper')
    expect(openProject).toHaveBeenCalledWith('ssh://gpu/home/me/paper')
  })

  it('starts at the last host and folder, or at home when the folder is gone', async () => {
    const settings = await window.api.loadSettings()
    vi.mocked(window.api.loadSettings).mockResolvedValueOnce({
      ...settings,
      recentProjects: [
        { path: 'ssh://lab/old/a', name: 'a', lastOpened: '2026-01-01T00:00:00Z' },
        { path: 'ssh://gpu/data/runs/b', name: 'b', lastOpened: '2026-02-01T00:00:00Z' }
      ]
    })
    vi.mocked(window.api.remoteListDirectories)
      .mockRejectedValueOnce(new NativeError({ code: 'notFound', message: 'gone', data: null }))
      .mockResolvedValueOnce(home)
    render(<RemoteProjectDialog />)
    await waitFor(() => expect(screen.getByLabelText('Host')).toHaveValue('gpu'))
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    await screen.findByDisplayValue('/home/me')
    expect(vi.mocked(window.api.remoteListDirectories).mock.calls).toEqual([
      ['gpu', '/data/runs'],
      ['gpu', null]
    ])
  })

  it('shows why a connection failed and lets the user retry', async () => {
    vi.mocked(window.api.remoteListDirectories).mockRejectedValue(
      new NativeError({
        code: 'remote',
        message: 'failed',
        data: { detail: 'Permission denied (publickey).' }
      })
    )
    render(<RemoteProjectDialog />)
    await screen.findByRole('option', { name: 'lab' })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied (publickey).')
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Open this folder' })).toBeDisabled()
  })

  it('keeps Tab inside the dialog', async () => {
    render(<RemoteProjectDialog />)
    await screen.findByRole('option', { name: 'lab' })
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(dialog).not.toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(screen.getAllByRole('button')[0]).toHaveFocus()
  })

  it('ignores a listing that arrives after the host was changed', async () => {
    let resolve!: (value: typeof home) => void
    vi.mocked(window.api.remoteListDirectories).mockReturnValue(
      new Promise((done) => {
        resolve = done
      })
    )
    render(<RemoteProjectDialog />)
    await screen.findByRole('option', { name: 'lab' })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'gpu' } })
    resolve(home)
    await Promise.resolve()

    expect(screen.queryByRole('button', { name: 'paper' })).toBeNull()
  })

  it('explains what to do when no host is configured', async () => {
    vi.mocked(window.api.remoteListHosts).mockResolvedValue([])
    render(<RemoteProjectDialog />)
    expect(await screen.findByText(/No hosts were found/)).toBeInTheDocument()
  })
})
