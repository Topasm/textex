import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { documentRegistry } from '../../models/documentRegistry'
import { useEditorStore } from '../../store/useEditorStore'
import { useProjectStore } from '../../store/useProjectStore'
import { trapTab } from '../ui/focusTrap'
import { useFeatureModal } from '../../hooks/useFeatureModal'

export function BibliographyRegistrationDialog() {
  const { t } = useTranslation()
  const request = useProjectStore((state) => state.bibliographyRegistrationRequest)
  const [error, setError] = useState('')
  useFeatureModal('bibliographyRegistration', Boolean(request))
  if (!request) return null

  const close = () => {
    setError('')
    useProjectStore.getState().setBibliographyRegistrationRequest(null)
  }
  const apply = () => {
    const editor = useEditorStore.getState()
    const current = documentRegistry.snapshot(request.filePath)?.text
    if (editor.activeFilePath !== request.filePath || current !== request.originalContent) {
      setError(t('researchPanel.bibliographyRegistration.stale'))
      return
    }
    editor.updateActiveDocument(request.proposedContent, 'programmatic')
    close()
  }

  // react-i18next's Trans would put its HTML parser into the startup code.
  const [beforeFile, , afterFile] = t('researchPanel.bibliographyRegistration.body', {
    file: '',
    format: request.mode === 'biblatex' ? 'BibLaTeX' : 'BibTeX'
  }).split(/<\/?file>/)

  return (
    <div className="modal-overlay bibliography-registration-overlay" role="presentation">
      <section
        className="bibliography-registration-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bibliography-registration-title"
        onKeyDown={(event) => {
          trapTab(event, event.currentTarget)
          if (event.key === 'Escape') close()
        }}
      >
        <h2 id="bibliography-registration-title">
          {t('researchPanel.bibliographyRegistration.title')}
        </h2>
        <p>
          {beforeFile}
          <strong>{request.bibliographyFile}</strong>
          {afterFile}
        </p>
        <pre>{request.command}</pre>
        {error && <div className="research-status">{error}</div>}
        <div className="bibliography-registration-actions">
          <button type="button" onClick={close}>
            {t('researchPanel.bibliographyRegistration.notNow')}
          </button>
          <button type="button" className="primary" autoFocus onClick={apply}>
            {t('researchPanel.bibliographyRegistration.apply')}
          </button>
        </div>
      </section>
    </div>
  )
}
