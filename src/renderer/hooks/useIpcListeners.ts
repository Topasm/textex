import { useEffect } from 'react'
import { useCompileStore } from '../store/useCompileStore'
import { useProjectStore } from '../store/useProjectStore'
import { toDisposable } from '../utils/disposable'
import { useDisposable } from './useDisposable'
import type { CompileDiagnosticsEvent, CompileLogEvent } from '../../shared/compileProtocol'
import { isCurrentCompileIdentity } from '../services/compileCoordinator'
import { ProjectIndexRefreshCoordinator, projectPathKey } from '../services/projectIndex'
import type { DirectoryChangeEvent, ProjectIndexDelta } from '../../shared/types'
import { logError } from '../utils/errorMessage'

/** The watcher sends the changes it collected as separate messages. */
const INDEX_DELTA_BATCH_MS = 50

/**
 * Registers IPC event listeners for:
 * - Compile log streaming
 * - Diagnostics
 * - Directory watcher refresh
 */
export function useIpcListeners(
  projectRoot: string | null,
  onFileChange?: (change: DirectoryChangeEvent) => void
): void {
  // Compile log listener
  useDisposable((store) => {
    window.api.onCompileLog((event: CompileLogEvent) => {
      if (isCurrentCompileIdentity(event)) {
        useCompileStore.getState().appendLog(event.text)
      }
    })
    store.add(toDisposable(() => window.api.removeCompileLogListener()))
  }, [])

  // Diagnostics listener
  useDisposable((store) => {
    window.api.onDiagnostics((event: CompileDiagnosticsEvent) => {
      if (isCurrentCompileIdentity(event)) {
        useCompileStore.getState().setDiagnostics(event.diagnostics)
      }
    })
    store.add(toDisposable(() => window.api.removeDiagnosticsListener()))
  }, [])

  // SSH connection of a remote project
  useEffect(
    () => window.api.onRemoteStatus((remoteStatus) => useProjectStore.setState({ remoteStatus })),
    []
  )

  // Opening a project removes the previous listener, even for the same root.
  const projectOpenCount = useProjectStore((state) => state.projectOpenCount)

  // Directory watcher refresh + external file reload
  useDisposable(
    (store) => {
      if (!projectRoot) return
      let disposed = false
      let indexLoad: Promise<void> | null = null
      let pendingIndexDeltas: ProjectIndexDelta[] = []
      let indexDeltaTimer: ReturnType<typeof setTimeout> | null = null
      let indexReloadGeneration = 0
      const projectIndex = new ProjectIndexRefreshCoordinator({
        projectRoot,
        readDirectory: (directoryPath) => window.api.readDirectory(directoryPath),
        publishRoot: (tree) => useProjectStore.getState().setDirectoryTree(tree),
        invalidateDirectory: (directoryPath) =>
          useProjectStore.getState().invalidateDirectory(directoryPath),
        onError: (error) => logError('ProjectIndex:refreshTree', error)
      })

      // Rebuilding the file tree once per batch keeps many new files cheap.
      const applyPendingIndexDeltas = (): boolean => {
        const applied = useProjectStore.getState().applyProjectIndexDeltas(pendingIndexDeltas)
        if (applied) pendingIndexDeltas = []
        return applied
      }

      const flushIndexDeltas = (): void => {
        indexDeltaTimer = null
        // A load in progress applies them to its newer snapshot.
        if (disposed || indexLoad || pendingIndexDeltas.length === 0) return
        if (!applyPendingIndexDeltas()) loadProjectIndex()
      }

      const loadProjectIndex = (): void => {
        if (indexLoad || disposed) return
        const requestedReloadGeneration = indexReloadGeneration
        indexLoad = window.api
          .getProjectIndex()
          .then((snapshot) => {
            if (
              disposed ||
              requestedReloadGeneration !== indexReloadGeneration ||
              projectPathKey(snapshot.root) !== projectPathKey(projectRoot)
            )
              return
            useProjectStore.getState().setProjectIndex(snapshot)
            applyPendingIndexDeltas()
          })
          .catch((error) => {
            pendingIndexDeltas = []
            if (!disposed) logError('ProjectIndex:load', error)
          })
          .finally(() => {
            indexLoad = null
            if (
              !disposed &&
              (requestedReloadGeneration !== indexReloadGeneration || pendingIndexDeltas.length > 0)
            )
              loadProjectIndex()
          })
      }

      window.api.onDirectoryChanged((change) => {
        projectIndex.enqueue(change)
        if (change.indexInvalidated) {
          indexReloadGeneration += 1
          pendingIndexDeltas = []
          useProjectStore.getState().setProjectIndex(null)
          loadProjectIndex()
        }
        if (change.indexDelta) {
          pendingIndexDeltas.push(change.indexDelta)
          indexDeltaTimer ??= setTimeout(flushIndexDeltas, INDEX_DELTA_BATCH_MS)
        }
        onFileChange?.(change)
      })
      loadProjectIndex()
      store.add(projectIndex)
      store.add(
        toDisposable(() => {
          disposed = true
          if (indexDeltaTimer !== null) clearTimeout(indexDeltaTimer)
          pendingIndexDeltas = []
        })
      )
      store.add(toDisposable(() => window.api.removeDirectoryChangedListener()))
    },
    [projectRoot, projectOpenCount, onFileChange]
  )
}
