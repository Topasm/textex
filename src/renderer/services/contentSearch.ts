import type { ProjectSearchMatch, ProjectSearchResult } from '../../shared/types'
import { documentRegistry, normalizeDocumentId } from '../models/documentRegistry'
import { useEditorStore } from '../store/useEditorStore'
import { usePdfStore } from '../store/usePdfStore'
import { useUiStore } from '../store/useUiStore'
import { flushAllPendingDocumentEdits } from './pendingDocumentEdits'
import { openProjectFile } from './quickOpen'

/** Larger unsaved files would be sent with every search, so their saved text is used. */
const MAX_UNSAVED_CHARS = 1_000_000

let lastRequestId = 0

/** Later than every request before it, also after the window reloads. */
function nextRequestId(): number {
  lastRequestId = Math.max(lastRequestId + 1, Date.now())
  return lastRequestId
}

/** One Korean or Chinese character already narrows a search, a single letter does not. */
export function isSearchable(query: string): boolean {
  const text = query.trim()
  return text.length > 1 || text > '\u024f'
}

export function searchProjectContent(
  query: string,
  matchCase: boolean
): Promise<ProjectSearchResult> {
  flushAllPendingDocumentEdits()
  const unsaved = Object.fromEntries(
    documentRegistry
      .dirtySnapshots()
      .filter(({ snapshot }) => snapshot.text.length <= MAX_UNSAVED_CHARS)
      .map(({ filePath, snapshot }) => [filePath, snapshot.text])
  )
  return window.api.searchProject({ requestId: nextRequestId(), query, matchCase, unsaved })
}

export function stopProjectSearch(): void {
  window.api
    .searchProject({ requestId: nextRequestId(), query: '', matchCase: false, unsaved: {} })
    .catch(() => undefined)
}

/** Opens the file as text, because a table or prose view has no lines to go to. */
export async function openSearchMatch(path: string, match: ProjectSearchMatch): Promise<void> {
  await openProjectFile(path)
  const { activeFilePath, requestJumpToLine } = useEditorStore.getState()
  if (!activeFilePath || normalizeDocumentId(activeFilePath) !== normalizeDocumentId(path)) return
  const ui = useUiStore.getState()
  ui.setDataTableMode(activeFilePath, false)
  ui.setProseMode(activeFilePath, false)
  usePdfStore.getState().setPdfOnly(false)
  requestJumpToLine(match.line, match.column)
}
