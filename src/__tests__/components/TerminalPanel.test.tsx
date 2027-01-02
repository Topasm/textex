import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TerminalPanel from '../../renderer/components/TerminalPanel'
import { useProjectStore } from '../../renderer/store/useProjectStore'

const view = vi.hoisted(() => ({
  type: (_data: string): void => {},
  write: vi.fn((_data: unknown, done?: () => void) => done?.())
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit(): void {}
  }
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options = {}
    write = view.write
    loadAddon(): void {}
    open(): void {}
    focus(): void {}
    dispose(): void {}
    attachCustomKeyEventHandler(): void {}
    onResize(): void {}
    onData(listener: (data: string) => void): void {
      view.type = listener
    }
  }
}))

describe('TerminalPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    )
    useProjectStore.getState().setProjectRoot('/paper', 'lab')
    useProjectStore.setState({ terminal: 'open' })
    vi.mocked(window.api.terminalOpen).mockResolvedValue(3)
    vi.mocked(window.api.terminalWrite).mockResolvedValue(undefined)
  })

  it('keeps typed text in order, including text typed before the shell starts', async () => {
    let started = (_id: number): void => {}
    vi.mocked(window.api.terminalOpen).mockReturnValue(
      new Promise((resolve) => {
        started = resolve
      })
    )
    let written = (): void => {}
    vi.mocked(window.api.terminalWrite).mockReturnValueOnce(
      new Promise((resolve) => {
        written = () => resolve(undefined)
      })
    )
    render(<TerminalPanel />)
    view.type('l')
    await act(async () => started(3))
    view.type('s')
    view.type('\r')
    expect(vi.mocked(window.api.terminalWrite).mock.calls).toEqual([[3, 'l']])
    await act(async () => written())
    expect(vi.mocked(window.api.terminalWrite).mock.calls).toEqual([
      [3, 'l'],
      [3, 's\r']
    ])
  })

  it('reports drawn output in batches', async () => {
    render(<TerminalPanel />)
    await waitFor(() => expect(window.api.terminalResize).toHaveBeenCalled())
    const output = vi.mocked(window.api.terminalOpen).mock.calls[0][2]
    output(new Uint8Array(100_000))
    expect(window.api.terminalAcknowledge).not.toHaveBeenCalled()
    output(new Uint8Array(100_000))
    expect(window.api.terminalAcknowledge).toHaveBeenCalledExactlyOnceWith(3, 200_000)
  })

  it('keeps the shell while hidden, and replaces it on restart', async () => {
    const { unmount } = render(<TerminalPanel />)
    await waitFor(() => expect(window.api.terminalResize).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /^Hide terminal/ }))
    expect(useProjectStore.getState().terminal).toBe('hidden')
    expect(window.api.terminalClose).not.toHaveBeenCalled()

    act(() => useProjectStore.getState().toggleTerminal())
    act(() => vi.mocked(window.api.terminalOpen).mock.calls[0][3](0))
    expect(screen.getByRole('status')).toHaveTextContent('Ended')
    vi.mocked(window.api.terminalOpen).mockResolvedValue(4)
    fireEvent.click(screen.getByRole('button', { name: 'Start a new shell' }))
    expect(window.api.terminalClose).toHaveBeenCalledWith(3)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    await waitFor(() => expect(window.api.terminalOpen).toHaveBeenCalledTimes(2))
    await act(async () => {})
    unmount()
    expect(window.api.terminalClose).toHaveBeenCalledWith(4)
  })

  it('survives a reconnect to the same project but not another project', () => {
    useProjectStore.getState().setProjectRoot('/paper', 'lab')
    expect(useProjectStore.getState().terminal).toBe('open')
    useProjectStore.getState().setProjectRoot('/paper', 'other')
    expect(useProjectStore.getState().terminal).toBe('closed')
  })
})
