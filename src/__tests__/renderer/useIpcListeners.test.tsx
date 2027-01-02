import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useIpcListeners } from '../../renderer/hooks/useIpcListeners'
import type { ProjectIndexEntry } from '../../shared/types'
import { useProjectStore } from '../../renderer/store/useProjectStore'

describe('useIpcListeners', () => {
  beforeEach(() => vi.clearAllMocks())

  it('listens again when a restored session reopens the same root', () => {
    useProjectStore.getState().setProjectRoot('/paper')
    Object.assign(window.api, {
      getProjectIndex: vi.fn(() => new Promise(() => undefined)),
      removeDirectoryChangedListener: vi.fn()
    })
    const { unmount } = renderHook(() => useIpcListeners('/paper'))
    expect(window.api.onDirectoryChanged).toHaveBeenCalledTimes(1)

    act(() => useProjectStore.getState().setProjectRoot('/paper'))
    expect(window.api.onDirectoryChanged).toHaveBeenCalledTimes(2)
    unmount()
    useProjectStore.getState().setProjectRoot(null)
  })

  it('shows many new files with one update and reloads after a gap', async () => {
    vi.useFakeTimers()
    useProjectStore.getState().setProjectRoot('/paper')
    const getProjectIndex = vi.fn(async () => ({
      root: '/paper',
      generation: 1,
      entries: [] as ProjectIndexEntry[]
    }))
    Object.assign(window.api, { getProjectIndex, removeDirectoryChangedListener: vi.fn() })
    const { unmount } = renderHook(() => useIpcListeners('/paper'))
    await act(() => vi.advanceTimersByTimeAsync(0))
    const send = vi.mocked(window.api.onDirectoryChanged).mock.calls[0][0]
    const create = (generation: number) =>
      send({
        type: 'rename',
        filename: `runs/${generation}.npy`,
        indexDelta: {
          generation,
          removedPaths: [],
          upserted: [
            {
              path: `/paper/runs/${generation}.npy`,
              relativePath: `runs/${generation}.npy`,
              parentRelativePath: 'runs',
              name: `${generation}.npy`,
              type: 'file'
            }
          ]
        }
      })
    const updates = vi.fn()
    const unsubscribe = useProjectStore.subscribe((state) => state.projectIndex, updates)
    for (let generation = 2; generation <= 40; generation += 1) create(generation)
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(updates).toHaveBeenCalledTimes(1)
    expect(useProjectStore.getState().projectIndex?.entries).toHaveLength(39)

    getProjectIndex.mockResolvedValue({ root: '/paper', generation: 50, entries: [] })
    create(50)
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(getProjectIndex).toHaveBeenCalledTimes(2)
    expect(useProjectStore.getState().projectIndex?.generation).toBe(50)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(getProjectIndex).toHaveBeenCalledTimes(2)

    unsubscribe()
    unmount()
    useProjectStore.getState().setProjectRoot(null)
    vi.useRealTimers()
  })
})
