import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useIpcListeners } from '../../renderer/hooks/useIpcListeners'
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
})
