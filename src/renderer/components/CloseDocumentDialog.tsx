import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFeatureModal } from '../hooks/useFeatureModal'
import { documentRegistry } from '../models/documentRegistry'
import { closeEditorTab, discardEditorTab } from '../services/documentClose'
import { saveDocument } from '../services/documentSave'
import { useEditorStore } from '../store/useEditorStore'
import { useUiStore } from '../store/useUiStore'
import { trapTab } from './ui/focusTrap'
import './CloseDocumentDialog.css'

const dismiss = () => useUiStore.getState().setClosingFilePath(null)

/** Asks what to do with unsaved changes before a tab closes. */
export default function CloseDocumentDialog() {
  const { t } = useTranslation()
  const filePath = useUiStore((state) => state.closingFilePath)
  const isOpen = useEditorStore((state) => filePath !== null && filePath in state.openFiles)
  const [isSaving, setIsSaving] = useState(false)
  useFeatureModal('closeDocument', isOpen)

  // The project can close or change underneath the question.
  useEffect(() => {
    if (!isOpen) dismiss()
  }, [isOpen])

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  if (!filePath || !isOpen) return null

  const save = async (): Promise<void> => {
    const model = documentRegistry.getModel(filePath)
    setIsSaving(true)
    await saveDocument(filePath)
    setIsSaving(false)
    // Only the document this question was about may close.
    if (useUiStore.getState().closingFilePath !== filePath) return
    dismiss()
    if (!model || documentRegistry.getModel(filePath) !== model) return
    if (!model.isDirty) closeEditorTab(filePath)
    // The save reported why it failed. Show the text that is still unsaved.
    else useEditorStore.getState().setActiveTab(filePath)
  }

  return (
    <div className="modal-overlay" role="presentation">
      <section
        className="modal-content close-document-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="close-document-title"
        aria-describedby="close-document-body"
        onKeyDown={(event) => {
          trapTab(event, event.currentTarget)
          if (event.key !== 'Escape' || isSaving) return
          event.stopPropagation()
          dismiss()
        }}
      >
        <h2 id="close-document-title">
          {t('confirm.closeDocument', { name: filePath.split(/[\\/]/).pop() || filePath })}
        </h2>
        <p id="close-document-body">{t('closeDocument.body')}</p>
        <div className="close-document-actions">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => {
              dismiss()
              discardEditorTab(filePath)
            }}
          >
            {t('closeDocument.discard')}
          </button>
          <button type="button" disabled={isSaving} onClick={dismiss}>
            {t('closeDocument.cancel')}
          </button>
          <button
            type="button"
            className="primary-button"
            autoFocus
            aria-disabled={isSaving}
            onClick={() => {
              if (!isSaving) void save()
            }}
          >
            {t(isSaving ? 'closeDocument.saving' : 'closeDocument.save')}
          </button>
        </div>
      </section>
    </div>
  )
}
