import { useCallback } from 'react'
import { useEditorStore } from '../store/useEditorStore'
import { isCurrentProjectTransitionSnapshot, openProject } from '../utils/openProject'
import { documentRegistry } from '../models/documentRegistry'
import { flushPendingDocumentEdits } from '../services/pendingDocumentEdits'
import { saveDocument } from '../services/documentSave'
import { clearRecoveryForFile, syncRecoveryForFile } from '../services/crashRecovery'

interface FileOps {
  handleOpen: () => Promise<void>
  handleSave: () => Promise<void>
  handleSaveAs: () => Promise<void>
}

export function useFileOps(): FileOps {
  const handleOpen = useCallback(async () => {
    const result = await window.api.openFile()
    if (result) {
      // Derive parent directory and open it as the project so the workspace renders
      const parentDir = result.filePath.replace(/[/\\][^/\\]+$/, '')
      const project = await openProject(parentDir, { autoOpenFirstTex: false })
      if (!project || !isCurrentProjectTransitionSnapshot(project)) return

      // Open the specific file the user selected (overrides openProject's auto-open)
      useEditorStore.getState().openFileInTab(result.filePath, result.content)
    }
  }, [])

  const handleSave = useCallback(async () => {
    const { filePath } = useEditorStore.getState()
    if (filePath) await saveDocument(filePath)
  }, [])

  const handleSaveAs = useCallback(async () => {
    const state = useEditorStore.getState()
    const filePath = state.filePath
    if (!filePath) return
    flushPendingDocumentEdits(filePath)
    const snapshot = documentRegistry.snapshot(filePath)
    if (!snapshot) return

    const result = await window.api.saveFileAs(snapshot.text)
    if (result) {
      state.openFileInTab(result.filePath, snapshot.text)
      if (result.filePath !== filePath) {
        await clearRecoveryForFile(filePath).catch(() => undefined)
        state.closeTab(filePath)
      }
      state.markDocumentSaved(result.filePath)
      await syncRecoveryForFile(result.filePath).catch(() => undefined)
    }
  }, [])

  return { handleOpen, handleSave, handleSaveAs }
}
