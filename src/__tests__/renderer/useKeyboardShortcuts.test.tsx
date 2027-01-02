import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COMMAND_MANIFEST, RENDERER_SHORTCUT_MANIFEST } from '../../shared/appCommandManifest'
import { useKeyboardShortcuts } from '../../renderer/hooks/useKeyboardShortcuts'
import { commandRegistry } from '../../renderer/services/commandRegistry'
import { useUiStore } from '../../renderer/store/useUiStore'
import { useEditorStore } from '../../renderer/store/useEditorStore'

afterEach(() => {
  cleanup()
  commandRegistry.clear()
  vi.restoreAllMocks()
})

describe('useKeyboardShortcuts', () => {
  it('registers the manifest shortcuts supported by the Tauri runtime', () => {
    const register = vi.spyOn(commandRegistry, 'register')
    const runCommand = vi.fn()
    const openCommandPalette = vi.fn()
    const expectedIds: string[] = []

    for (const command of APP_COMMAND_MANIFEST) {
      if (!('shortcut' in command)) continue
      expectedIds.push(command.id)
    }
    expectedIds.push(...RENDERER_SHORTCUT_MANIFEST.map((command) => command.id))

    renderHook(() => useKeyboardShortcuts({ runCommand, openCommandPalette }))

    const registeredIds = register.mock.calls.map(([id]) => id)
    expect(registeredIds).toEqual(expectedIds)
    expect(registeredIds).toContain('ai.draft')
    expect(registeredIds).not.toContain('project.openTerminal')
    expect(registeredIds).toContain('file.newTemplate')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true }))
    expect(runCommand).toHaveBeenCalledWith('file.open')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'O', ctrlKey: true, shiftKey: true }))
    expect(runCommand).toHaveBeenCalledWith('file.openFolder')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1' }))
    expect(runCommand).toHaveBeenCalledWith('app.help')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', metaKey: true, shiftKey: true }))
    expect(openCommandPalette).toHaveBeenCalledOnce()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))
    expect(openCommandPalette).toHaveBeenLastCalledWith('files')
  })

  it('does not close a dirty tab with Ctrl/Cmd+W before the author answers', () => {
    const filePath = '/project/draft.tex'
    useEditorStore.getState().resetEditor()
    useEditorStore.getState().openFileInTab(filePath, 'saved')
    useEditorStore.getState().updateActiveDocument('unsaved', 'editor')
    renderHook(() => useKeyboardShortcuts({ runCommand: vi.fn(), openCommandPalette: vi.fn() }))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', metaKey: true }))

    expect(useUiStore.getState().closingFilePath).toBe(filePath)
    expect(useEditorStore.getState().openFiles[filePath]?.isDirty).toBe(true)
  })
})
