import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { reconnectRemoteProject } from '../services/remoteConnection'
import { useProjectStore } from '../store/useProjectStore'

/** Says above the workspace that the SSH connection is down and edits are not reaching the host. */
export function RemoteStatusBanner() {
  const { t } = useTranslation()
  const host = useProjectStore((state) => state.projectRemoteHost)
  const status = useProjectStore((state) => state.remoteStatus)
  const [trying, setTrying] = useState(false)
  if (!host || status === 'connected') return null

  const reconnect = async (): Promise<void> => {
    setTrying(true)
    await reconnectRemoteProject()
    setTrying(false)
  }

  return (
    <div className="update-banner remote-status-banner" role="status">
      <span className="update-banner-message">
        {t(`remoteBanner.${status === 'disconnected' ? 'disconnected' : 'reconnecting'}`, { host })}
      </span>
      <button type="button" disabled={trying} onClick={() => void reconnect()}>
        {t('remoteBanner.retry')}
      </button>
    </div>
  )
}
