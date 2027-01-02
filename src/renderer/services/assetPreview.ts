import i18n from '../i18n'
import { useEditorStore } from '../store/useEditorStore'
import { useNotificationStore } from '../store/useNotificationStore'
import { usePdfStore } from '../store/usePdfStore'
import { useProjectStore } from '../store/useProjectStore'
import { useUiStore } from '../store/useUiStore'
import { generateFigureSnippet } from '../utils/figureSnippet'
import { isImageFile } from '../utils/imageExtensions'
import { isTexFilePath } from './defaultTexFile'

/** Figures the app can show but not edit. They must never open as text. */
export function isPreviewableAsset(filePath: string): boolean {
  return isImageFile(filePath) || isPdfAsset(filePath)
}

export function isPdfAsset(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.pdf')
}

export function openAssetPreview(filePath: string): void {
  // The PDF workspace hides the pane the preview is shown in.
  usePdfStore.getState().setPdfOnly(false)
  useUiStore.getState().setPreviewAssetPath(filePath)
}

export function closeAssetPreview(): void {
  useUiStore.getState().setPreviewAssetPath(null)
}

function projectRelativePath(filePath: string): string {
  const root = useProjectStore.getState().projectRoot?.replace(/[\\/]+$/, '')
  const isInside = root && /^[\\/]/.test(filePath.slice(root.length)) && filePath.startsWith(root)
  const relative = isInside
    ? filePath.slice(root.length + 1)
    : filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1)
  return relative.replace(/\\/g, '/')
}

/** Inserts a figure at the cursor, but only where LaTeX source belongs. */
export function insertFigure(filePath: string): boolean {
  const editor = useEditorStore.getState()
  if (!editor.activeFilePath || !isTexFilePath(editor.activeFilePath)) {
    useNotificationStore.getState().pushNotification({
      id: 'insert-figure-needs-tex',
      message: i18n.t('fileTree.insertFigureNeedsTex'),
      tone: 'warning'
    })
    return false
  }
  const relativePath = projectRelativePath(filePath)
  closeAssetPreview()
  editor.requestInsertAtCursor(
    generateFigureSnippet(relativePath, relativePath.slice(relativePath.lastIndexOf('/') + 1))
  )
  return true
}

// A preview is transient: it gives way as soon as the editor shows a document
// or is asked to move to a place in one. Closing some other tab leaves it open.
useEditorStore.subscribe((state, previous) => {
  const { previewAssetPath, openingFilePath } = useUiStore.getState()
  const navigated =
    state.tabMutationEpoch !== previous.tabMutationEpoch &&
    Object.keys(state.openFiles).length >= Object.keys(previous.openFiles).length
  const jumped =
    (state.pendingJump !== null && state.pendingJump !== previous.pendingJump) ||
    (state.pendingInsertText !== null && state.pendingInsertText !== previous.pendingInsertText)
  if (previewAssetPath && (navigated || jumped)) closeAssetPreview()
  // The pending read is discarded by the same change, so it is no longer opening.
  if (openingFilePath && state.tabMutationEpoch !== previous.tabMutationEpoch) {
    useUiStore.getState().setOpeningFilePath(null)
  }
})
