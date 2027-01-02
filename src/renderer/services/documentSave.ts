import { isLatexDocument } from '../../shared/documentLanguage'
import { documentRegistry } from '../models/documentRegistry'
import { useCompileStore } from '../store/useCompileStore'
import { useEditorStore } from '../store/useEditorStore'
import { useNotificationStore } from '../store/useNotificationStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { errorMessage } from '../utils/errorMessage'
import { formatLatex } from '../utils/formatter'
import { syncRecoveryForFile } from './crashRecovery'
import { documentDiskWrite } from './documentDiskWrite'
import { flushPendingDocumentEdits } from './pendingDocumentEdits'
import { pendingDiskReload } from './pendingDiskReloads'

let latestSaveRequest = 0

/** Saves one open document. Reports its own failures; a newer save replaces this one. */
export async function saveDocument(filePath: string): Promise<void> {
  const saveRequestId = ++latestSaveRequest
  const { appendLog } = useCompileStore.getState()
  const { settings } = useSettingsStore.getState()

  const requestedModel = documentRegistry.getModel(filePath)
  const pendingReload = pendingDiskReload(filePath)
  if (pendingReload) await pendingReload
  if (documentRegistry.getModel(filePath) !== requestedModel) return
  if (pendingReload && !requestedModel?.isDirty) return
  flushPendingDocumentEdits(filePath)
  const initialModel = documentRegistry.getModel(filePath)
  const initialSnapshot = initialModel?.snapshot()
  if (!initialSnapshot) return
  let snapshotToSave = initialSnapshot

  // The LaTeX formatter reflows lines, which would destroy code and data.
  if (settings.formatOnSave && isLatexDocument(filePath)) {
    try {
      const formatted = await formatLatex(snapshotToSave.text)
      if (saveRequestId !== latestSaveRequest) return

      const currentModel = documentRegistry.getModel(filePath)
      if (!currentModel || currentModel !== initialModel) return

      const currentEditorState = useEditorStore.getState()
      if (
        currentEditorState.activeFilePath === filePath &&
        initialModel.isCurrent(initialSnapshot)
      ) {
        snapshotToSave =
          currentEditorState.updateActiveDocument(formatted, 'format') ?? initialSnapshot
      } else {
        // Formatting raced with an edit or tab switch. Save the current text,
        // but never apply the stale formatted result to a document buffer.
        snapshotToSave = currentModel.snapshot()
      }
    } catch (e) {
      console.warn('Format on save failed:', e)
    }
  }

  if (saveRequestId !== latestSaveRequest) return

  try {
    const pendingReload = pendingDiskReload(filePath)
    if (pendingReload) await pendingReload
    const currentModel = documentRegistry.getModel(filePath)
    if (saveRequestId !== latestSaveRequest || currentModel !== initialModel) return
    if (!currentModel?.isCurrent(initialSnapshot) && !currentModel?.isDirty) return
    snapshotToSave = currentModel.snapshot()
    const result = await documentDiskWrite([{ filePath, snapshot: snapshotToSave }], () =>
      window.api.saveFile(snapshotToSave.text, filePath)
    )
    if (!result.success) throw new Error('Could not save the document.')
    if (documentRegistry.getModel(filePath)?.isCurrent(snapshotToSave)) {
      useEditorStore.getState().markDocumentSaved(filePath, snapshotToSave.revision)
    }
    await syncRecoveryForFile(filePath).catch(() => undefined)
  } catch (err: unknown) {
    const message = `Save failed: ${errorMessage(err)}`
    appendLog(message)
    useNotificationStore.getState().pushNotification({ tone: 'error', message })
  }
}
