import i18n from '../i18n'
import type { DocumentSnapshot } from '../models/documentModel'
import { documentRegistry } from '../models/documentRegistry'
import { useProjectStore } from '../store/useProjectStore'
import { useUiStore } from '../store/useUiStore'
import { hasNativeErrorCode } from '../../shared/appError'

/**
 * Nobody watched an SSH project while it was disconnected, so its files may
 * hold changes this editor never saw. Ask before replacing them.
 */
async function assertRemoteFilesUnchanged(
  documents: ReadonlyArray<{ filePath: string; snapshot: DocumentSnapshot }>
): Promise<void> {
  const conflicts = await Promise.all(
    documents.map(async ({ filePath, snapshot }) => {
      try {
        const { content } = await window.api.readFile(filePath)
        if (content === snapshot.text || documentRegistry.isKnownDiskContent(filePath, content))
          return null
        return filePath
      } catch (error) {
        if (hasNativeErrorCode(error, 'remote')) throw error
        // Deleted or unreadable on the host: the save itself decides.
        return null
      }
    })
  )
  const conflict = conflicts.filter((filePath) => filePath !== null)
  if (conflict.length === 0) return
  for (const filePath of conflict) useUiStore.getState().addExternalChangeConflict(filePath)
  throw new Error(i18n.t('externalChange.saveBlocked', { file: conflict[0].split(/[\\/]/).pop() }))
}

/** Recognizes our own watcher events, including while the native save is in flight. */
export async function documentDiskWrite<T extends { success: boolean }>(
  documents: ReadonlyArray<{ filePath: string; snapshot: DocumentSnapshot }>,
  write: () => Promise<T>
): Promise<T> {
  // Local saves must be registered before any watcher event can run.
  if (useProjectStore.getState().projectRemoteHost) await assertRemoteFilesUnchanged(documents)
  const finish = documents.map(({ filePath, snapshot }) =>
    documentRegistry.beginDiskWrite(filePath, snapshot)
  )
  let success = false
  try {
    const result = await write()
    success = result.success
    return result
  } finally {
    for (const complete of finish) complete(success)
  }
}
