import React, { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleX, GitBranch, Server, TriangleAlert } from 'lucide-react'
import { selectActiveSupportFileDownload, useCompileStore } from '../store/useCompileStore'
import { useEditorStore } from '../store/useEditorStore'
import { useProjectStore } from '../store/useProjectStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { isFeatureEnabled } from '../utils/featureFlags'
import { toggleLogPanel } from '../services/appCommands'
import { ICON_SIZE } from './ui/IconSystem'
import { logError } from '../utils/errorMessage'
import { withShortcutHint } from '../services/commandSearch'

const StatusBar = React.memo(function StatusBar() {
  const { t } = useTranslation()
  const compileStatus = useCompileStore((s) => s.compileStatus)
  const activeDownload = useCompileStore(selectActiveSupportFileDownload)
  const hasDocument = useEditorStore((s) => Boolean(s.filePath))
  const cursorLine = useEditorStore((s) => s.cursorLine)
  const cursorColumn = useEditorStore((s) => s.cursorColumn)
  const diagnostics = useCompileStore((s) => s.diagnostics)
  const isGitRepo = useProjectStore((s) => s.isGitRepo)
  const gitBranch = useProjectStore((s) => s.gitBranch)
  const remoteHost = useProjectStore((s) => s.projectRemoteHost)
  const remoteStatus = useProjectStore((s) => s.remoteStatus)
  const settings = useSettingsStore((s) => s.settings)
  const spellCheckEnabled = isFeatureEnabled(settings, 'spellcheck')
  const sectionHighlightEnabled = useSettingsStore((s) => s.settings.sectionHighlightEnabled)

  const STATUS_CONFIG = {
    idle: { dotClass: 'green', label: t('statusBar.ready') },
    compiling: { dotClass: 'yellow', label: t('statusBar.compiling') },
    success: { dotClass: 'green', label: t('statusBar.success') },
    error: { dotClass: 'red', label: t('statusBar.error') }
  } as const

  const { dotClass } = STATUS_CONFIG[compileStatus]
  // A first compile on a fresh machine spends minutes fetching support files;
  // name the phase so it does not read as a hung "Compiling...".
  const label = activeDownload
    ? t('statusBar.downloadingSupportFiles', {
        downloaded: activeDownload.count,
        file: activeDownload.currentFile
      })
    : STATUS_CONFIG[compileStatus].label

  const errorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error').length,
    [diagnostics]
  )
  const warnCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'warning').length,
    [diagnostics]
  )

  return (
    <div className="status-bar">
      <div className="status-left">
        <button
          type="button"
          className="status-action status-compile-indicator"
          data-responsive-priority="primary"
          onClick={toggleLogPanel}
          title={withShortcutHint(t('statusBar.toggleLog'), 'view.toggleLog')}
        >
          <span className={`status-dot ${dotClass}`} />
          <span>{label}</span>
          {(errorCount > 0 || warnCount > 0) && (
            <span className="status-diagnostics">
              {errorCount > 0 && (
                <span className="status-errors">
                  <CircleX size={ICON_SIZE.micro} />
                  {errorCount}
                </span>
              )}
              {warnCount > 0 && (
                <span className="status-warnings">
                  <TriangleAlert size={ICON_SIZE.micro} />
                  {warnCount}
                </span>
              )}
            </span>
          )}
        </button>
        {remoteHost && (
          <button
            type="button"
            className="status-action status-remote"
            data-responsive-priority="primary"
            disabled={remoteStatus === 'connected'}
            title={t(`statusBar.remote.${remoteStatus}Hint`, { host: remoteHost })}
            onClick={() => {
              // Any project request reconnects first and reports the new status.
              const { projectRoot } = useProjectStore.getState()
              if (projectRoot)
                void window.api
                  .readDirectory(projectRoot)
                  .catch((error) => logError('StatusBar:reconnect', error))
            }}
          >
            <Server size={ICON_SIZE.micro} />
            <span>{t(`statusBar.remote.${remoteStatus}`, { host: remoteHost })}</span>
          </button>
        )}
        {isGitRepo && gitBranch && (
          <span
            className="status-git-branch"
            data-responsive-priority="tertiary"
            title={t('statusBar.gitBranch', { branch: gitBranch })}
          >
            <GitBranch size={ICON_SIZE.micro} />
            {gitBranch}
          </span>
        )}
      </div>
      {/* Editor state means nothing until a document is open. */}
      {hasDocument && (
        <div className="status-right">
          <button
            type="button"
            className="status-action status-spellcheck"
            data-responsive-priority="secondary"
            onClick={() =>
              useSettingsStore
                .getState()
                .updateSetting('sectionHighlightEnabled', !sectionHighlightEnabled)
            }
            title={t('statusBar.toggleSectionHighlight')}
          >
            {t('statusBar.sections')}:{' '}
            {sectionHighlightEnabled ? t('statusBar.on') : t('statusBar.off')}
          </button>
          <button
            type="button"
            className="status-action status-spellcheck"
            data-responsive-priority="secondary"
            onClick={() =>
              useSettingsStore.getState().updateSetting('spellCheckEnabled', !spellCheckEnabled)
            }
            title={t('statusBar.toggleSpellCheck')}
          >
            {t('statusBar.spell')}: {spellCheckEnabled ? t('statusBar.on') : t('statusBar.off')}
          </button>
          <span className="status-cursor" data-responsive-priority="primary">
            {t('statusBar.ln')} {cursorLine}, {t('statusBar.col')} {cursorColumn}
          </span>
        </div>
      )}
    </div>
  )
})

export default StatusBar
