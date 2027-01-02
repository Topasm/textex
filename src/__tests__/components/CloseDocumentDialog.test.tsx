import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CloseDocumentDialog from '../../renderer/components/CloseDocumentDialog'
import i18n from '../../renderer/i18n'
import { closeEditorTab } from '../../renderer/services/documentClose'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { useProjectStore } from '../../renderer/store/useProjectStore'
import { useSettingsStore } from '../../renderer/store/useSettingsStore'
import { useUiStore } from '../../renderer/store/useUiStore'

const PATH = '/p/notes.py'
const isOpen = () => PATH in useEditorStore.getState().openFiles

describe('CloseDocumentDialog', () => {
  const saveFile = vi.fn()

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    vi.clearAllMocks()
    saveFile.mockResolvedValue({ success: true })
    window.api.saveFile = saveFile
    window.api.clearRecoverySnapshot = vi.fn().mockResolvedValue({ success: true })
    useSettingsStore.getState().updateSetting('formatOnSave', false)
    useProjectStore.setState({ projectRemoteHost: null })
    useEditorStore.getState().resetEditor()
    useEditorStore.getState().openFileInTab(PATH, 'old')
    useEditorStore.getState().updateActiveDocument('new', 'programmatic')
    expect(closeEditorTab(PATH)).toBe(false)
    render(<CloseDocumentDialog />)
  })

  it('saves and then closes the tab', async () => {
    const save = screen.getByRole('button', { name: 'Save and Close' })
    expect(save).toHaveFocus()
    fireEvent.click(save)
    await waitFor(() => expect(isOpen()).toBe(false))
    expect(saveFile).toHaveBeenCalledWith('new', PATH)
    expect(useUiStore.getState().closingFilePath).toBeNull()
  })

  it('keeps the tab when the save fails', async () => {
    saveFile.mockRejectedValue(new Error('disk full'))
    fireEvent.click(screen.getByRole('button', { name: 'Save and Close' }))
    await waitFor(() => expect(useUiStore.getState().closingFilePath).toBeNull())
    expect(isOpen()).toBe(true)
    expect(useEditorStore.getState().openFiles[PATH].isDirty).toBe(true)
  })

  it('closes without saving only when asked', () => {
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(isOpen()).toBe(true)
    act(() => void closeEditorTab(PATH))
    fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
    expect(isOpen()).toBe(false)
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('goes away when the project closes', async () => {
    act(() => useEditorStore.getState().resetEditor())
    await waitFor(() => expect(useUiStore.getState().closingFilePath).toBeNull())
  })
})
