import i18n from '../i18n'
import { useNotificationStore } from '../store/useNotificationStore'
import { useProjectStore } from '../store/useProjectStore'
import { describeNativeError } from './nativeErrors'

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Logs in to the host with a shell in the project folder. */
export function sshTerminalCommand(host: string, projectRoot: string): string {
  return `ssh -t ${shellQuote(host)} ${shellQuote(`cd ${shellQuote(projectRoot)} && exec "$SHELL" -l`)}`
}

/** Opens the system terminal in the project, or for SSH copies the command that gets there. */
export async function openExternalTerminal(): Promise<void> {
  const { projectRoot, projectRemoteHost } = useProjectStore.getState()
  if (!projectRoot) return
  const notify = useNotificationStore.getState().pushNotification
  try {
    if (projectRemoteHost) {
      await navigator.clipboard.writeText(sshTerminalCommand(projectRemoteHost, projectRoot))
      notify({ tone: 'success', message: i18n.t('fileTree.sshCommandCopied') })
    } else {
      await window.api.openProjectTerminal()
    }
  } catch (error) {
    notify({ tone: 'error', message: describeNativeError(error) })
  }
}
