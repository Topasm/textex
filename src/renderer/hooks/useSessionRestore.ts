import { useEffect, useState } from 'react'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore, type SavedSessionTabs } from '../store/useProjectStore'
import { useSettingsStore } from '../store/useSettingsStore'
import {
  isCurrentProjectTransitionSnapshot,
  openProject,
  type ProjectTransitionSnapshot
} from '../utils/openProject'
import { useNotificationStore } from '../store/useNotificationStore'
import i18n from '../i18n'
import { logError } from '../utils/errorMessage'
import { parseRemoteProject, projectIdentity } from '../../shared/remoteProject'
import { describeNativeError } from '../services/nativeErrors'
import { restoreSessionTabs } from '../services/sessionTabs'

const SESSION_RESTORE_NOTIFICATION_ID = 'session-restore-failed'

let currentSessionRestoreEpoch = 0

/** A server that was out of reach usually comes back, so the offer is to reconnect. */
function publishRemoteRestoreFailure(savedRoot: string, reason: string): void {
  useNotificationStore.getState().pushNotification({
    id: SESSION_RESTORE_NOTIFICATION_ID,
    tone: 'error',
    message: i18n.t('notifications.sessionRestoreFailed', { path: savedRoot, reason }),
    action: {
      label: i18n.t('notifications.reconnect'),
      dismissOnRun: false,
      run: async () => {
        useNotificationStore.getState().pushNotification({
          id: SESSION_RESTORE_NOTIFICATION_ID,
          tone: 'progress',
          message: i18n.t('notifications.reconnecting', { path: savedRoot })
        })
        try {
          // Opening the project also brings back the tabs kept from the failure.
          await openProject(savedRoot)
          useNotificationStore.getState().dismissNotification(SESSION_RESTORE_NOTIFICATION_ID)
        } catch (error) {
          logError('SessionRestore:reconnect', error)
          publishRemoteRestoreFailure(savedRoot, describeNativeError(error))
        }
      }
    }
  })
}

function publishSessionRestoreFailure(savedRoot: string, error: unknown): void {
  const reason = describeNativeError(error)
  if (parseRemoteProject(savedRoot)) {
    publishRemoteRestoreFailure(savedRoot, reason)
    return
  }
  useNotificationStore.getState().pushNotification({
    id: SESSION_RESTORE_NOTIFICATION_ID,
    tone: 'error',
    message: i18n.t('notifications.sessionRestoreFailed', {
      path: savedRoot,
      reason
    }),
    action: {
      label: i18n.t('notifications.chooseReplacement'),
      dismissOnRun: false,
      run: async () => {
        const replacementPath = await window.api.openDirectory()
        if (!replacementPath) return

        try {
          const snapshot = await openProject(replacementPath)
          if (snapshot) {
            useNotificationStore.getState().dismissNotification(SESSION_RESTORE_NOTIFICATION_ID)
          }
        } catch (replacementError) {
          logError('SessionRestore:replacement', replacementError)
          useNotificationStore.getState().updateNotification(SESSION_RESTORE_NOTIFICATION_ID, {
            tone: 'error',
            message: i18n.t('notifications.replacementOpenFailed', {
              path: replacementPath,
              reason: describeNativeError(replacementError)
            })
          })
          throw replacementError
        }
      }
    }
  })
}

/**
 * Restores the previous editing session on mount:
 * - Re-enters the serialized project-open lifecycle
 * - Re-opens files from disk
 * - Restores active tab
 *
 * Returns `sessionRestored` flag — false while async work is in progress.
 */
export function useSessionRestore(): boolean {
  const [sessionRestored, setSessionRestored] = useState(false)

  useEffect(() => {
    let active = true
    const restoreEpoch = ++currentSessionRestoreEpoch
    const isMountedRestore = (): boolean => active && restoreEpoch === currentSessionRestoreEpoch
    const publishWorkspace = (): void => {
      if (isMountedRestore()) setSessionRestored(true)
    }

    const restoreSession = async (): Promise<void> => {
      const projectState = useProjectStore.getState()
      const editorState = useEditorStore.getState()
      const savedRoot =
        projectState.projectRoot &&
        projectIdentity(projectState.projectRoot, projectState.projectRemoteHost)
      if (!savedRoot) {
        publishWorkspace()
        return
      }

      // Opening clears the editor, and with it the persisted tab list. Keep a
      // copy until the tabs are back, so an unreachable server or an app that
      // quits while connecting does not lose them.
      const kept = projectState.unrestoredSession
      const session: SavedSessionTabs =
        editorState._sessionOpenPaths.length === 0 && kept?.project === savedRoot
          ? kept
          : {
              project: savedRoot,
              openPaths: editorState._sessionOpenPaths,
              activeFile: editorState._sessionActiveFile,
              cursors: editorState._sessionCursors
            }
      projectState.setUnrestoredSession(session)

      let snapshot: ProjectTransitionSnapshot | null
      try {
        snapshot = await openProject(savedRoot, {
          autoOpenFirstTex: false,
          deferProjectEnrichment: true
        })
      } catch (error) {
        if (!isMountedRestore()) return
        logError('SessionRestore:project', error)
        if (useProjectStore.getState().projectRoot === projectState.projectRoot) {
          useProjectStore.getState().setProjectRoot(null)
        }
        publishSessionRestoreFailure(savedRoot, error)
        publishWorkspace()
        return
      }
      if (!isMountedRestore()) return
      if (!snapshot) {
        publishWorkspace()
        return
      }
      useNotificationStore.getState().dismissNotification(SESSION_RESTORE_NOTIFICATION_ID)

      await restoreSessionTabs(
        session,
        () =>
          isMountedRestore() &&
          useProjectStore.getState().projectRoot === snapshot.projectPath &&
          isCurrentProjectTransitionSnapshot(snapshot),
        publishWorkspace
      )
      if (useProjectStore.getState().unrestoredSession === session) {
        useProjectStore.getState().setUnrestoredSession(null)
      }
    }

    void restoreSession()
    return () => {
      active = false
      if (currentSessionRestoreEpoch === restoreEpoch) currentSessionRestoreEpoch += 1
    }
  }, [])

  // Also init spell check and check for updates on mount
  useEffect(() => {
    const settings = useSettingsStore.getState().settings
    if (settings.spellCheckEnabled) {
      void window.api.spellInit(settings.spellCheckLanguage || 'en-US').catch(() => {})
    }
    const updateTimer = window.setTimeout(() => {
      if (useSettingsStore.getState().settings.autoUpdateEnabled !== false) {
        void import('../services/updateLifecycle')
          .then(({ checkForAppUpdate }) => checkForAppUpdate({ interactive: false }))
          .catch((error) => logError('useSessionRestore:checkForUpdate', error))
      }
    }, 3000)
    return () => window.clearTimeout(updateTimer)
  }, [])

  return sessionRestored
}
