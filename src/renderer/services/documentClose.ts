import { documentRegistry } from '../models/documentRegistry'
import { useEditorStore } from '../store/useEditorStore'
import { useUiStore } from '../store/useUiStore'
import { clearRecoveryForFile } from './crashRecovery'
import { flushPendingDocumentEdits } from './pendingDocumentEdits'

/**
 * The only user-facing tab close path. Programmatic callers that have already
 * saved or explicitly rejected dirty files may continue to use the store action.
 * Returns false when the tab stays open until the author answers the dialog.
 */
export function closeEditorTab(filePath: string): boolean {
  flushPendingDocumentEdits(filePath)
  if (documentRegistry.getModel(filePath)?.isDirty) {
    useUiStore.getState().setClosingFilePath(filePath)
    return false
  }
  discardEditorTab(filePath)
  return true
}

/** Closes a tab whose unsaved changes, if any, the author chose to give up. */
export function discardEditorTab(filePath: string): void {
  void clearRecoveryForFile(filePath).catch(() => undefined)
  useEditorStore.getState().closeTab(filePath)
  useUiStore.getState().forgetProseMode(filePath)
  useUiStore.getState().setDataTableMode(filePath, true)
}
