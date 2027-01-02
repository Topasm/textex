import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CornerLeftUp, Folder } from 'lucide-react'
import type { RemoteDirectoryListing } from '../../shared/types'
import { parseRemoteProject, remoteProjectIdentity } from '../../shared/remoteProject'
import { hasNativeErrorCode } from '../../shared/appError'
import { trapTab } from './ui/focusTrap'
import { describeNativeError } from '../services/nativeErrors'
import { useUiStore } from '../store/useUiStore'
import { openProject } from '../utils/openProject'
import { logError } from '../utils/errorMessage'
import { ICON_SIZE } from './ui/IconSystem'
import { ModalCloseButton } from './ui/ModalChrome'
import './RemoteProjectDialog.css'

/** Connects to a host from the SSH configuration and picks a project folder. */
function RemoteProjectDialog() {
  const { t } = useTranslation()
  const [hosts, setHosts] = useState<string[] | null>(null)
  const [host, setHost] = useState('')
  /** Folder holding the last project on each host, most recent host first. */
  const [recentFolders, setRecentFolders] = useState<ReadonlyMap<string, string>>(new Map())
  const [pathInput, setPathInput] = useState('')
  const [listing, setListing] = useState<RemoteDirectoryListing | null>(null)
  const [busy, setBusy] = useState<'connecting' | 'opening' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A slow answer must not replace the listing of a later request.
  const requestRef = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)

  const close = useCallback(() => {
    requestRef.current += 1
    useUiStore.getState().setRemoteProjectOpen(false)
  }, [])

  useEffect(() => {
    let active = true
    dialogRef.current?.focus()
    Promise.all([
      window.api.remoteListHosts(),
      // The last places used are a convenience, so a failure leaves none.
      window.api.loadSettings().catch(() => null)
    ])
      .then(([found, settings]) => {
        if (!active) return
        const recent = new Map<string, string>()
        for (const project of [...(settings?.recentProjects ?? [])].sort((a, b) =>
          b.lastOpened.localeCompare(a.lastOpened)
        )) {
          const remote = parseRemoteProject(project.path)
          if (remote && found.includes(remote.host) && !recent.has(remote.host))
            recent.set(remote.host, remote.path.replace(/\/[^/]*\/?$/, '') || '/')
        }
        setRecentFolders(recent)
        setHosts(found)
        setHost((current) => current || ([...recent.keys()][0] ?? found[0] ?? ''))
      })
      .catch((err: unknown) => {
        logError('RemoteProject:hosts', err)
        if (!active) return
        setHosts([])
        setError(describeNativeError(err))
      })
    return () => {
      active = false
    }
  }, [])

  const browse = async (path: string | null): Promise<void> => {
    const request = ++requestRef.current
    setBusy('connecting')
    setError(null)
    try {
      const start = path ?? recentFolders.get(host) ?? null
      const next = await window.api.remoteListDirectories(host, start).catch((err: unknown) => {
        // The remembered folder may be gone; the home folder always works.
        if (path !== null || start === null || hasNativeErrorCode(err, 'remote')) throw err
        return window.api.remoteListDirectories(host, null)
      })
      if (request !== requestRef.current) return
      setListing(next)
      setPathInput(next.path)
    } catch (err) {
      logError('RemoteProject:browse', err)
      if (request === requestRef.current) setError(describeNativeError(err))
    } finally {
      if (request === requestRef.current) setBusy(null)
    }
  }

  const open = async (): Promise<void> => {
    if (!listing) return
    const request = ++requestRef.current
    setBusy('opening')
    setError(null)
    try {
      const snapshot = await openProject(remoteProjectIdentity(host, listing.path))
      if (snapshot && request === requestRef.current) close()
    } catch (err) {
      logError('RemoteProject:open', err)
      if (request === requestRef.current) setError(describeNativeError(err))
    } finally {
      if (request === requestRef.current) setBusy(null)
    }
  }

  const changeHost = (next: string): void => {
    requestRef.current += 1
    setHost(next)
    setListing(null)
    setPathInput('')
    setBusy(null)
    setError(null)
  }

  const submitPath = (event: FormEvent): void => {
    event.preventDefault()
    if (host && !busy) void browse(listing ? pathInput : null)
  }

  const child = (name: string): string =>
    listing?.path === '/' ? `/${name}` : `${listing?.path}/${name}`

  return (
    <div
      className="modal-overlay"
      role="presentation"
      onKeyDown={(event) => {
        trapTab(event, dialogRef.current)
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-content remote-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-project-title"
        aria-busy={busy !== null}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="remote-project-title">{t('remoteProject.title')}</h2>
          <ModalCloseButton onClick={close} />
        </div>
        <div className="modal-body">
          {hosts?.length === 0 ? (
            <p>{t('remoteProject.noHosts')}</p>
          ) : (
            <form className="remote-project-form" onSubmit={submitPath}>
              <label>
                <span>{t('remoteProject.host')}</span>
                <select
                  value={host}
                  disabled={!hosts || busy === 'opening'}
                  onChange={(event) => changeHost(event.target.value)}
                >
                  {hosts?.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {listing && (
                <label className="remote-project-path">
                  <span>{t('remoteProject.folder')}</span>
                  <input
                    type="text"
                    value={pathInput}
                    spellCheck={false}
                    onChange={(event) => setPathInput(event.target.value)}
                  />
                </label>
              )}
              <button type="submit" disabled={!host || busy !== null}>
                {listing ? t('remoteProject.go') : t('remoteProject.connect')}
              </button>
            </form>
          )}
          {!listing && hosts && hosts.length > 0 && (
            <p className="remote-project-note">{t('remoteProject.installNote')}</p>
          )}
          {error && (
            <p className="remote-project-error" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p role="status">
              {busy === 'opening' ? t('remoteProject.opening') : t('remoteProject.connecting')}
            </p>
          )}
          {listing && (
            <ul className="remote-project-folders" aria-label={t('remoteProject.folders')}>
              {listing.parent && (
                <li>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void browse(listing.parent)}
                  >
                    <CornerLeftUp size={ICON_SIZE.compact} aria-hidden="true" />
                    {t('remoteProject.parent')}
                  </button>
                </li>
              )}
              {listing.directories.map((name) => (
                <li key={name}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void browse(child(name))}
                  >
                    <Folder size={ICON_SIZE.compact} aria-hidden="true" />
                    {name}
                  </button>
                </li>
              ))}
              {listing.truncated && <li>{t('remoteProject.truncated')}</li>}
            </ul>
          )}
        </div>
        <div className="modal-footer">
          <span className="remote-project-selection">{listing?.path}</span>
          <button
            type="button"
            className="primary-button"
            disabled={!listing || busy !== null}
            onClick={() => void open()}
          >
            {t('remoteProject.open')}
          </button>
        </div>
      </div>
    </div>
  )
}

export default RemoteProjectDialog
