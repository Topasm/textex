import { usePdfStore } from '../store/usePdfStore'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore } from '../store/useProjectStore'
import { dataTableModeFor, useUiStore, type LocalSearchTarget } from '../store/useUiStore'

export function requestLocalSearch(target: LocalSearchTarget): void {
  if (target === 'document' && usePdfStore.getState().pdfOnly)
    usePdfStore.getState().setSourceEditorOpen(true)
  if (target === 'references') usePdfStore.getState().revealPdfTools()
  const filePath = useEditorStore.getState().filePath
  // The table covers the text, so it answers with its own find.
  const shownTarget =
    target === 'document' && dataTableModeFor(useUiStore.getState(), filePath) ? 'table' : target
  if (target === 'pdf') usePdfStore.getState().setPreviewCollapsed(false)
  if (target === 'pdf' && filePath) useUiStore.getState().setProseMode(filePath, false)
  useUiStore.getState().setSearchRequest({
    target: shownTarget,
    projectRoot: useProjectStore.getState().projectRoot,
    filePath: useEditorStore.getState().filePath
  })
}
