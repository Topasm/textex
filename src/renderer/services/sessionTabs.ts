import { normalizeDocumentId } from '../models/documentRegistry'
import { useEditorStore, type RestoredFileData } from '../store/useEditorStore'
import { useProjectStore, type SavedSessionTabs } from '../store/useProjectStore'
import { findDefaultTexFile, isTexFilePath } from './defaultTexFile'

const SESSION_RESTORE_CONCURRENCY = 3

interface SessionCursor {
  cursorLine: number
  cursorColumn: number
}

interface RestoredSessionFile extends RestoredFileData {
  savedPath: string
}

function uniqueSessionPaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) return []
  const seen = new Set<string>()
  return paths.filter((path): path is string => {
    if (typeof path !== 'string' || path.length === 0) return false
    const id = normalizeDocumentId(path)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

function validCursorCoordinate(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : 1
}

function sessionCursorsByDocumentId(value: unknown): Map<string, SessionCursor> {
  const cursors = new Map<string, SessionCursor>()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return cursors
  for (const [filePath, cursor] of Object.entries(value)) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) continue
    const saved = cursor as Partial<SessionCursor>
    cursors.set(normalizeDocumentId(filePath), {
      cursorLine: validCursorCoordinate(saved.cursorLine),
      cursorColumn: validCursorCoordinate(saved.cursorColumn)
    })
  }
  return cursors
}

/**
 * Reopens the tabs of a saved session in the project that is now active.
 *
 * `isCurrent` covers the project transition; a tab change made meanwhile
 * always wins over the restore. `onActiveReady` runs as soon as the active
 * document is usable, before the remaining tabs touch disk.
 */
export async function restoreSessionTabs(
  session: Pick<SavedSessionTabs, 'openPaths' | 'activeFile' | 'cursors'>,
  isCurrent: () => boolean,
  onActiveReady: () => void = () => undefined
): Promise<void> {
  const orderedSessionPaths = uniqueSessionPaths(session.openPaths)
  const activeDocumentId =
    typeof session.activeFile === 'string' && session.activeFile.length > 0
      ? normalizeDocumentId(session.activeFile)
      : null
  const savedActivePath = activeDocumentId
    ? (orderedSessionPaths.find((path) => normalizeDocumentId(path) === activeDocumentId) ?? null)
    : null
  const sessionCursors = sessionCursorsByDocumentId(session.cursors)

  const expectedTabMutationEpoch = useEditorStore.getState().tabMutationEpoch
  const isRestoreContextCurrent = (): boolean =>
    isCurrent() && useEditorStore.getState().tabMutationEpoch === expectedTabMutationEpoch

  const readSessionFile = async (savedPath: string): Promise<RestoredSessionFile | null> => {
    try {
      const result = await window.api.readFile(savedPath)
      if (!result.filePath) return null
      const cursor = sessionCursors.get(normalizeDocumentId(savedPath)) ?? {
        cursorLine: 1,
        cursorColumn: 1
      }
      return { savedPath, filePath: result.filePath, content: result.content, ...cursor }
    } catch {
      return null
    }
  }

  const restoredPathBySessionId = new Map<string, string>()
  const orderedRestoredPaths = (): string[] =>
    orderedSessionPaths.flatMap((path) => {
      const restoredPath = restoredPathBySessionId.get(normalizeDocumentId(path))
      return restoredPath ? [restoredPath] : []
    })

  if (savedActivePath) {
    const restoredActiveFile = await readSessionFile(savedActivePath)
    if (!isRestoreContextCurrent()) return onActiveReady()
    if (restoredActiveFile) {
      restoredPathBySessionId.set(
        normalizeDocumentId(restoredActiveFile.savedPath),
        restoredActiveFile.filePath
      )
      const restored = useEditorStore.getState().restoreFilesInTabs([restoredActiveFile], {
        orderedFilePaths: orderedRestoredPaths(),
        activeFilePath: restoredActiveFile.filePath,
        expectedTabMutationEpoch
      })
      if (!restored) return onActiveReady()
    }
  }

  onActiveReady()
  if (!isRestoreContextCurrent()) return

  const backgroundPaths = orderedSessionPaths.filter(
    (path) => normalizeDocumentId(path) !== activeDocumentId
  )
  for (let offset = 0; offset < backgroundPaths.length; offset += SESSION_RESTORE_CONCURRENCY) {
    if (!isRestoreContextCurrent()) return
    const batch = backgroundPaths.slice(offset, offset + SESSION_RESTORE_CONCURRENCY)
    const restoredFiles = (await Promise.all(batch.map(readSessionFile))).filter(
      (file): file is RestoredSessionFile => file !== null
    )
    if (!isRestoreContextCurrent()) return
    if (restoredFiles.length === 0) continue

    for (const file of restoredFiles) {
      restoredPathBySessionId.set(normalizeDocumentId(file.savedPath), file.filePath)
    }
    const fallbackActiveFile = useEditorStore.getState().activeFilePath
      ? undefined
      : restoredFiles.find((file) => isTexFilePath(file.filePath))?.filePath
    const restored = useEditorStore.getState().restoreFilesInTabs(restoredFiles, {
      orderedFilePaths: orderedRestoredPaths(),
      ...(fallbackActiveFile ? { activeFilePath: fallbackActiveFile } : {}),
      expectedTabMutationEpoch
    })
    if (!restored) return
  }

  if (!isRestoreContextCurrent() || useEditorStore.getState().activeFilePath) return

  // A valid TeX tab from the saved session always wins. If every saved TeX
  // file disappeared (or there was no saved tab), fall back to the same
  // conventional project document selection used for a manual open.
  const restoredTexPath = orderedRestoredPaths().find(isTexFilePath)
  if (restoredTexPath) {
    useEditorStore.getState().restoreFilesInTabs([], {
      orderedFilePaths: orderedRestoredPaths(),
      activeFilePath: restoredTexPath,
      expectedTabMutationEpoch
    })
    return
  }

  const defaultTexFile = findDefaultTexFile(useProjectStore.getState().directoryTree ?? [])
  if (!defaultTexFile) return
  const restoredDefaultFile = await readSessionFile(defaultTexFile.path)
  if (!restoredDefaultFile || !isRestoreContextCurrent()) return
  useEditorStore.getState().restoreFilesInTabs([restoredDefaultFile], {
    orderedFilePaths: [...orderedRestoredPaths(), restoredDefaultFile.filePath],
    activeFilePath: restoredDefaultFile.filePath,
    expectedTabMutationEpoch
  })
}
