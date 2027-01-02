import { usePdfStore } from '../store/usePdfStore'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore } from '../store/useProjectStore'
import { useUiStore, type LocalSearchTarget } from '../store/useUiStore'
import { isDataTablePath } from '../../shared/documentLanguage'

export function requestLocalSearch(target: LocalSearchTarget): void {
  if (target === 'document' && usePdfStore.getState().pdfOnly)
    usePdfStore.getState().setSourceEditorOpen(true)
  if (target === 'references') usePdfStore.getState().revealPdfTools()
  const filePath = useEditorStore.getState().filePath
  // Find works on the text, which the table view covers.
  if (target === 'document' && filePath && isDataTablePath(filePath))
    useUiStore.getState().setDataTableMode(filePath, false)
  if (target === 'pdf' && filePath) useUiStore.getState().setProseMode(filePath, false)
  useUiStore.getState().setSearchRequest({
    target,
    projectRoot: useProjectStore.getState().projectRoot,
    filePath: useEditorStore.getState().filePath
  })
}
