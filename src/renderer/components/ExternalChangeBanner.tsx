import { useTranslation } from 'react-i18next'
import { useUiStore } from '../store/useUiStore'
import { useEditorStore } from '../store/useEditorStore'
import { documentRegistry } from '../models/documentRegistry'
import { logError } from '../utils/errorMessage'

function ExternalChangeBanner() {
  const { t } = useTranslation()
  const conflicts = useUiStore((s) => s.externalChangeConflicts)
  const activeFilePath = useEditorStore((s) => s.activeFilePath)

  // Only show banner for the currently active file if it has a conflict
  if (!activeFilePath || !conflicts.includes(activeFilePath)) return null

  const fileName = activeFilePath.split(/[\\/]/).pop() || activeFilePath

  const resolve = async (accept: (content: string) => void) => {
    try {
      const { content } = await window.api.readFile(activeFilePath)
      accept(content)
      useUiStore.getState().removeExternalChangeConflict(activeFilePath)
    } catch (error) {
      // Unresolved until the file can be read, as after a dropped connection.
      logError('ExternalChangeBanner', error)
    }
  }

  const handleReload = () =>
    resolve((content) => useEditorStore.getState().reloadFileContent(activeFilePath, content))

  const handleKeep = () =>
    resolve((content) => documentRegistry.acknowledgeDiskText(activeFilePath, content))

  return (
    <div className="update-banner external-change-banner">
      <span className="update-banner-message">
        {t('externalChange.message', { file: fileName })}
      </span>
      <button onClick={handleReload}>{t('externalChange.reload')}</button>
      <button className="update-dismiss" onClick={handleKeep}>
        {t('externalChange.keep')}
      </button>
    </div>
  )
}

export default ExternalChangeBanner
