import i18n from '../i18n'
import { documentRegistry, normalizeDocumentId } from '../models/documentRegistry'
import { hasNativeErrorCode } from '../../shared/appError'
import { useEditorStore } from '../store/useEditorStore'
import { useNotificationStore } from '../store/useNotificationStore'
import { useProjectStore } from '../store/useProjectStore'
import { useUiStore } from '../store/useUiStore'
import { logError } from '../utils/errorMessage'
import { isPreviewableAsset, openAssetPreview } from './assetPreview'
import { describeNativeError } from './nativeErrors'

const OPEN_FAILED_NOTIFICATION_ID = 'project-file-open-failed'

let requestSequence = 0

/** Reuse open buffers and reject disk reads superseded by navigation or another request. */
export async function openIndexedFile(path: string): Promise<void> {
  const sequence = ++requestSequence
  useUiStore.getState().setOpeningFilePath(null)
  const root = useProjectStore.getState().projectRoot
  if (!root) return
  const openPath = documentRegistry.getFilePath(path)
  if (openPath) {
    useEditorStore.getState().setActiveTab(openPath)
    return
  }
  if (isPreviewableAsset(path)) {
    openAssetPreview(path)
    return
  }
  const epoch = useEditorStore.getState().tabMutationEpoch
  const current = () =>
    sequence === requestSequence &&
    root === useProjectStore.getState().projectRoot &&
    epoch === useEditorStore.getState().tabMutationEpoch
  let file
  useUiStore.getState().setOpeningFilePath(path)
  try {
    file = await window.api.readFile(path)
  } catch (error) {
    if (current()) throw error
    return
  } finally {
    if (sequence === requestSequence) useUiStore.getState().setOpeningFilePath(null)
  }
  if (
    !current() ||
    documentRegistry.has(path) ||
    normalizeDocumentId(file.filePath) !== normalizeDocumentId(path)
  )
    return
  useEditorStore.getState().openFileInTab(file.filePath, file.content)
}

/** Opens a file the user picked and tells them when that does not work. */
export async function openProjectFile(path: string): Promise<void> {
  const notifications = useNotificationStore.getState()
  notifications.dismissNotification(OPEN_FAILED_NOTIFICATION_ID)
  try {
    await openIndexedFile(path)
  } catch (error) {
    logError('openProjectFile', error)
    const permanent = hasNativeErrorCode(error, 'binaryFile', 'fileTooLarge')
    notifications.pushNotification({
      id: OPEN_FAILED_NOTIFICATION_ID,
      tone: 'error',
      message: i18n.t('localSearch.openFailed', { reason: describeNativeError(error) }),
      ...(permanent
        ? {}
        : {
            action: {
              label: i18n.t('localSearch.retry'),
              // The retry replaces or dismisses this notification itself.
              dismissOnRun: false,
              run: () => openProjectFile(path)
            }
          })
    })
  }
}
