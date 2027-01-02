import { useCallback, useEffect, useRef } from 'react'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore } from '../store/useProjectStore'
import { useUiStore } from '../store/useUiStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { documentRegistry } from '../models/documentRegistry'
import { flushPendingDocumentEdits } from '../services/pendingDocumentEdits'
import { beginPendingDiskReload } from '../services/pendingDiskReloads'
import { projectPathKey } from '../services/projectIndex'
import { syncRecoveryForFile } from '../services/crashRecovery'
import type { DirectoryChangeEvent } from '../../shared/types'

const RELOAD_DEBOUNCE_MS = 100
/** A file that never stops changing is still read this long after its first change. */
const RELOAD_MAX_WAIT_MS = 1000

interface PendingReload {
  timer: ReturnType<typeof setTimeout>
  finish: () => void
  /** When the first change arrived. */
  changedAt: number
  /** The timer is the pause after a read instead of the debounce. */
  followsRead: boolean
  reading: boolean
  /** Another change arrived during the read, so its result may be outdated. */
  changedAgain: boolean
}

/**
 * Accepts changed disk content, including over unsaved edits, without writing it
 * back. SSH projects ask first: their files can change while disconnected.
 */
export function useExternalFileReload(
  projectRoot: string | null
): (change: DirectoryChangeEvent) => void {
  const pendingRef = useRef(new Map<string, PendingReload>())

  useEffect(() => {
    const pending = pendingRef.current
    const cancel = (path: string): void => {
      const request = pending.get(path)
      if (!request) return
      pending.delete(path)
      clearTimeout(request.timer)
      request.finish()
    }
    const unsubscribe = useEditorStore.subscribe(
      (state) => state.openFiles,
      (openFiles) => {
        for (const path of pending.keys()) if (!openFiles[path]) cancel(path)
        const { externalChangeConflicts, removeExternalChangeConflict } = useUiStore.getState()
        for (const path of externalChangeConflicts)
          if (!openFiles[path]) removeExternalChangeConflict(path)
      }
    )
    return () => {
      unsubscribe()
      for (const path of pending.keys()) cancel(path)
    }
  }, [projectRoot])

  const reload = useCallback(async (path: string): Promise<void> => {
    const pending = pendingRef.current
    const request = pending.get(path)
    const model = documentRegistry.getModel(path)
    if (!request) return
    const isCurrent = (): boolean =>
      model !== null &&
      pending.get(path) === request &&
      documentRegistry.getModel(path) === model &&
      !!useEditorStore.getState().openFiles[path] &&
      useSettingsStore.getState().settings.watchOpenFiles

    const startedAt = Date.now()
    request.reading = true
    request.changedAgain = false
    let retry = false
    try {
      if (!model || !isCurrent()) return
      const observed = model.revisionSnapshot()
      const writes = documentRegistry.diskWriteCount(path)
      const { content } = await window.api.readFile(path)
      if (!isCurrent()) return
      // A save echo must not erase typing that happened after that save.
      if (documentRegistry.isKnownDiskContent(path, content)) return
      if (documentRegistry.diskWriteCount(path) !== writes) {
        // The read may predate our own save. Look again instead of undoing it.
        retry = true
        return
      }
      if (useProjectStore.getState().projectRemoteHost) {
        flushPendingDocumentEdits(path)
        if (model.isDirty && model.snapshot().text !== content) {
          useUiStore.getState().addExternalChangeConflict(path)
          return
        }
      }
      const result = documentRegistry.reloadIfCurrent(path, content, observed)
      if (result?.status === 'stale') {
        // Re-read against the new revision instead of losing the event.
        retry = true
        return
      }
      if (result) {
        useEditorStore.getState().reloadFileContent(path, result.snapshot.text)
        useUiStore.getState().removeExternalChangeConflict(path)
        void syncRecoveryForFile(path).catch(() => undefined)
      }
    } catch {
      // Deletion or a temporarily inaccessible file leaves the buffer intact.
    } finally {
      request.reading = false
      const again = (retry || request.changedAgain) && isCurrent()
      // Saves and compiles wait for one read, not until the file stops changing.
      if (!retry || !again) request.finish()
      if (again && model) {
        if (!retry) request.finish = beginPendingDiskReload(model)
        // Pausing as long as the read took leaves the connection to other work.
        request.followsRead = true
        request.timer = setTimeout(
          () => void reload(path),
          Math.max(RELOAD_DEBOUNCE_MS, Date.now() - startedAt)
        )
      } else if (pending.get(path) === request) {
        pending.delete(path)
      }
    }
  }, [])

  return useCallback(
    (change: DirectoryChangeEvent) => {
      if (!projectRoot || !useSettingsStore.getState().settings.watchOpenFiles) return
      const rootKey = projectPathKey(projectRoot)
      const prefix = rootKey.endsWith('/') ? rootKey : `${rootKey}/`
      const changedKey = projectPathKey(`${prefix}${change.filename}`)
      const paths = Object.keys(useEditorStore.getState().openFiles).filter((path) => {
        const key = projectPathKey(path)
        if (!key.startsWith(prefix)) return false
        return change.indexInvalidated || key === changedKey || key.startsWith(`${changedKey}/`)
      })

      for (const path of paths) {
        const model = documentRegistry.getModel(path)
        if (!model) continue
        const pending = pendingRef.current
        const waiting = pending.get(path)
        if (waiting?.reading) {
          // Show this read before starting the next one. Discarding it would
          // never show a file that changes faster than it can be transferred.
          waiting.changedAgain = true
          continue
        }
        if (waiting) {
          // The next read already has its time and will cover this change too.
          if (waiting.followsRead) continue
          const waited = Date.now() - waiting.changedAt
          clearTimeout(waiting.timer)
          waiting.timer = setTimeout(
            () => void reload(path),
            Math.max(0, Math.min(RELOAD_DEBOUNCE_MS, RELOAD_MAX_WAIT_MS - waited))
          )
          continue
        }
        pending.set(path, {
          finish: beginPendingDiskReload(model),
          timer: setTimeout(() => void reload(path), RELOAD_DEBOUNCE_MS),
          changedAt: Date.now(),
          followsRead: false,
          reading: false,
          changedAgain: false
        })
      }
    },
    [projectRoot, reload]
  )
}
