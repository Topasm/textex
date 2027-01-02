import { useProjectStore } from '../store/useProjectStore'
import { logError } from '../utils/errorMessage'

/** Any project request reconnects first and reports the new status. */
export async function reconnectRemoteProject(): Promise<void> {
  const { projectRoot } = useProjectStore.getState()
  if (!projectRoot) return
  try {
    await window.api.readDirectory(projectRoot)
  } catch (error) {
    logError('reconnectRemoteProject', error)
  }
}
