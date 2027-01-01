import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSpelling } from '../../renderer/hooks/editor/useSpelling'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { useSettingsStore } from '../../renderer/store/useSettingsStore'

describe('useSpelling', () => {
  const spellCheck = vi.fn()
  const setModelMarkers = vi.fn()
  let text = ''
  let version = 1
  const model = { getValue: () => text, getVersionId: () => version }
  const editorRef = { current: { getModel: () => model } }
  const monacoRef = {
    current: {
      MarkerSeverity: { Info: 2 },
      editor: { setModelMarkers, getModelMarkers: () => [] }
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    version = 1
    spellCheck.mockImplementation(async (words: string[]) =>
      words.filter((word) => word.startsWith('zz'))
    )
    Object.assign(window.api, { spellCheck })
    useSettingsStore.setState((state) => ({
      settings: { ...state.settings, spellCheckEnabled: true }
    }))
  })

  afterEach(() => {
    useSettingsStore.setState((state) => ({
      settings: { ...state.settings, spellCheckEnabled: false }
    }))
  })

  function setup() {
    return renderHook(() =>
      // The mocks cover only the editor surface this hook touches.
      useSpelling({ enabled: false, editorRef, monacoRef } as never)
    ).result.current.runSpellCheck
  }
  const edit = (next: string): void => {
    text = next
    version += 1
  }
  const markedLines = (): number[] =>
    setModelMarkers.mock.lastCall![2].map(
      (marker: { startLineNumber: number }) => marker.startLineNumber
    )

  it('does not check code', async () => {
    useEditorStore.getState().openFileInTab('/project/train.py', '')
    text = 'zzvar = 1'
    await act(setup())
    expect(spellCheck).not.toHaveBeenCalled()
    useEditorStore.getState().resetEditor()
  })

  it('moves markers with their lines and checks only what was inserted', async () => {
    text = 'zzone here\nplain words\nzztwo there'
    const run = setup()
    await act(run)
    expect(markedLines()).toEqual([1, 3])

    spellCheck.mockClear()
    edit('fresh start\nzzone here\nplain words\nzztwo there')
    await act(run)
    expect(spellCheck).toHaveBeenCalledExactlyOnceWith(['fresh', 'start'])
    expect(markedLines()).toEqual([2, 4])

    edit('zztwo there')
    await act(run)
    expect(markedLines()).toEqual([1])
  })

  it('checks lines again when their result arrived too late', async () => {
    text = 'plain words'
    const run = setup()
    await act(run)

    edit('zzlate words')
    let release: (words: string[]) => void = () => undefined
    spellCheck.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    const stale = run()
    edit('zzlate words\nmore text')
    release(['zzlate'])
    await act(() => stale)

    await act(run)
    expect(markedLines()).toEqual([1])
  })
})
