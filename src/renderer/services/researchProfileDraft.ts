import i18n from '../i18n'

let researchProfileDraftDirty = false

export function setResearchProfileDraftDirty(dirty: boolean): void {
  researchProfileDraftDirty = dirty
}

export function hasUnsavedResearchProfileDraft(): boolean {
  return researchProfileDraftDirty
}

export function confirmResearchProfileDraftDiscard(): boolean {
  if (!researchProfileDraftDirty) return true
  return window.confirm(
    `${i18n.t('confirm.unsavedProfile')}\n${i18n.t('confirm.discardAndContinue')}`
  )
}

export function clearResearchProfileDraft(): void {
  researchProfileDraftDirty = false
}
