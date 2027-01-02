import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import type { AppUpdateMetadata, DocumentSymbolNode } from '../../shared/types'
import type { LearnSectionId } from '../../shared/learningIds'
import { normalizeDocumentId } from '../models/documentRegistry'
import { isDataTablePath } from '../../shared/documentLanguage'

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'restarting'
  | 'error'
export type UpdateErrorAction = 'check' | 'download' | 'restart'
export type ExportStatus = 'idle' | 'exporting' | 'success' | 'error'
export type ProseAnchorOrigin = 'source' | 'preview' | 'tex'
export type ProseAnchorIntent = 'navigate' | 'scroll'
export interface ProseAnchor {
  line: number
  origin: ProseAnchorOrigin
  /** Scroll-following never steals focus; omitted anchors are direct navigation. */
  intent?: ProseAnchorIntent
}

export type LocalSearchTarget = 'document' | 'table' | 'pdf' | 'references'
export interface LocalSearchRequest {
  target: LocalSearchTarget
  projectRoot: string | null
  filePath: string | null
}

interface UiState {
  // AI Draft modal
  isDraftModalOpen: boolean

  // Template gallery
  isTemplateGalleryOpen: boolean
  isRemoteProjectOpen: boolean

  // Auto-update
  updateStatus: UpdateStatus
  updateMetadata: AppUpdateMetadata | null
  updateProgress: number | null
  updateError: string
  updateErrorAction: UpdateErrorAction | null

  // Export
  exportStatus: ExportStatus

  // Document symbols
  documentSymbols: DocumentSymbolNode[]

  searchRequest: LocalSearchRequest | null

  /** Image or PDF shown in place of the editor. Transient, so never saved. */
  previewAssetPath: string | null

  /** File whose contents are still on their way, for example over SSH. */
  openingFilePath: string | null

  /** Tab with unsaved changes that waits for the author to save or discard them. */
  closingFilePath: string | null

  // External file change conflicts
  externalChangeConflicts: string[]

  /** Set by background services that need App to open the settings page. */
  settingsRequested: boolean

  /** Requested in-app guide section; App owns the exclusive full-workspace page. */
  helpRequestedSection: LearnSectionId | null

  /**
   * Ids of modal surfaces owned by features rather than by App.
   *
   * App suppresses its own overlays while any of these is on screen. Features
   * register explicitly so the policy never has to infer modal state by
   * scanning the DOM.
   */
  openFeatureModals: readonly string[]

  /**
   * Documents currently shown as prose rather than TeX source.
   *
   * Per document, not global: an author drafting one chapter in prose often
   * wants the TeX of another in front of them at the same time.
   */
  proseModeDocumentIds: readonly string[]

  /** Data files shown as text. They open as a table, so only exceptions are kept. */
  dataTextDocumentIds: readonly string[]

  /**
   * Where the author is in the prose view, as a `.tex` source line.
   *
   * The Markdown source and its rendering are two projections of the same
   * blocks, so a source line is the one anchor both halves understand.
   * `origin` records which side moved, so the other follows without echoing
   * the move straight back.
   */
  proseAnchors: Readonly<Record<string, ProseAnchor>>

  // Actions
  setDraftModalOpen: (open: boolean) => void
  toggleDraftModal: () => void
  toggleTemplateGallery: () => void
  setTemplateGalleryOpen: (open: boolean) => void
  setRemoteProjectOpen: (open: boolean) => void
  setUpdateStatus: (status: UpdateStatus) => void
  setUpdateMetadata: (metadata: AppUpdateMetadata | null) => void
  setUpdateProgress: (progress: number | null) => void
  setUpdateError: (error: string, action?: UpdateErrorAction | null) => void
  setExportStatus: (status: ExportStatus) => void
  setDocumentSymbols: (symbols: DocumentSymbolNode[]) => void
  setSearchRequest: (request: LocalSearchRequest | null) => void
  setPreviewAssetPath: (filePath: string | null) => void
  setOpeningFilePath: (filePath: string | null) => void
  setClosingFilePath: (filePath: string | null) => void
  addExternalChangeConflict: (filePath: string) => void
  removeExternalChangeConflict: (filePath: string) => void
  requestSettings: () => void
  clearSettingsRequest: () => void
  requestHelp: (section?: LearnSectionId) => void
  clearHelpRequest: () => void
  registerFeatureModal: (id: string) => void
  unregisterFeatureModal: (id: string) => void
  setProseAnchor: (
    filePath: string,
    line: number,
    origin: ProseAnchorOrigin,
    intent?: ProseAnchorIntent
  ) => void
  setProseMode: (filePath: string, enabled: boolean) => void
  forgetProseMode: (filePath: string) => void
  setDataTableMode: (filePath: string, enabled: boolean) => void
  moveProseMode: (oldPath: string, newPath: string) => void
}

export function proseModeFor(
  state: Pick<UiState, 'proseModeDocumentIds'>,
  filePath: string | null
): boolean {
  return Boolean(filePath && state.proseModeDocumentIds.includes(normalizeDocumentId(filePath)))
}

/** CSV and TSV files show as a table until the person asks for the text. */
export function dataTableModeFor(
  state: Pick<UiState, 'dataTextDocumentIds'>,
  filePath: string | null
): boolean {
  return Boolean(
    filePath &&
    isDataTablePath(filePath) &&
    !state.dataTextDocumentIds.includes(normalizeDocumentId(filePath))
  )
}

export function proseAnchorFor(
  state: Pick<UiState, 'proseAnchors'>,
  filePath: string | null
): ProseAnchor | null {
  return filePath ? (state.proseAnchors[normalizeDocumentId(filePath)] ?? null) : null
}

function withoutRecordKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  if (!(key in record)) return record
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key))
}

export const useUiStore = create<UiState>()(
  subscribeWithSelector((set) => ({
    isDraftModalOpen: false,
    isTemplateGalleryOpen: false,
    isRemoteProjectOpen: false,
    updateStatus: 'idle',
    updateMetadata: null,
    updateProgress: null,
    updateError: '',
    updateErrorAction: null,
    exportStatus: 'idle',
    documentSymbols: [],
    searchRequest: null,
    previewAssetPath: null,
    openingFilePath: null,
    closingFilePath: null,
    externalChangeConflicts: [],
    settingsRequested: false,
    helpRequestedSection: null,
    openFeatureModals: [],
    proseModeDocumentIds: [],
    dataTextDocumentIds: [],
    proseAnchors: {},

    setDraftModalOpen: (isDraftModalOpen) => set({ isDraftModalOpen }),
    toggleDraftModal: () => set((state) => ({ isDraftModalOpen: !state.isDraftModalOpen })),
    toggleTemplateGallery: () =>
      set((state) => ({ isTemplateGalleryOpen: !state.isTemplateGalleryOpen })),
    setTemplateGalleryOpen: (isTemplateGalleryOpen) => set({ isTemplateGalleryOpen }),
    setRemoteProjectOpen: (isRemoteProjectOpen) => set({ isRemoteProjectOpen }),
    setUpdateStatus: (updateStatus) => set({ updateStatus }),
    setUpdateMetadata: (updateMetadata) => set({ updateMetadata }),
    setUpdateProgress: (updateProgress) => set({ updateProgress }),
    setUpdateError: (updateError, updateErrorAction = null) =>
      set({ updateError, updateErrorAction }),
    setExportStatus: (exportStatus) => set({ exportStatus }),
    setDocumentSymbols: (documentSymbols) => set({ documentSymbols }),
    setSearchRequest: (searchRequest) => set({ searchRequest }),
    setPreviewAssetPath: (previewAssetPath) => set({ previewAssetPath }),
    setOpeningFilePath: (openingFilePath) => set({ openingFilePath }),
    setClosingFilePath: (closingFilePath) => set({ closingFilePath }),
    addExternalChangeConflict: (filePath) =>
      set((state) => ({
        externalChangeConflicts: state.externalChangeConflicts.includes(filePath)
          ? state.externalChangeConflicts
          : [...state.externalChangeConflicts, filePath]
      })),
    removeExternalChangeConflict: (filePath) =>
      set((state) => ({
        externalChangeConflicts: state.externalChangeConflicts.filter((p) => p !== filePath)
      })),
    requestSettings: () => set({ settingsRequested: true }),
    clearSettingsRequest: () => set({ settingsRequested: false }),
    requestHelp: (section = 'quick-start') => set({ helpRequestedSection: section }),
    clearHelpRequest: () => set({ helpRequestedSection: null }),
    registerFeatureModal: (id) =>
      set((state) =>
        state.openFeatureModals.includes(id)
          ? state
          : { openFeatureModals: [...state.openFeatureModals, id] }
      ),
    setProseAnchor: (filePath, line, origin, intent = 'navigate') =>
      set((state) => {
        const documentId = normalizeDocumentId(filePath)
        const current = state.proseAnchors[documentId]
        if (
          current?.line === line &&
          (current.intent ?? 'navigate') === intent &&
          (intent === 'scroll' || current.origin === origin)
        ) {
          return state
        }
        const anchor: ProseAnchor =
          intent === 'scroll' ? { line, origin, intent } : { line, origin }
        return { proseAnchors: { ...state.proseAnchors, [documentId]: anchor } }
      }),
    setProseMode: (filePath, enabled) =>
      set((state) => {
        const documentId = normalizeDocumentId(filePath)
        const active = state.proseModeDocumentIds.includes(documentId)
        if (active === enabled) return state
        return {
          proseModeDocumentIds: enabled
            ? [...state.proseModeDocumentIds, documentId]
            : state.proseModeDocumentIds.filter((id) => id !== documentId)
        }
      }),
    setDataTableMode: (filePath, enabled) =>
      set((state) => {
        const documentId = normalizeDocumentId(filePath)
        const asText = state.dataTextDocumentIds.includes(documentId)
        if (asText !== enabled) return state
        return {
          dataTextDocumentIds: enabled
            ? state.dataTextDocumentIds.filter((id) => id !== documentId)
            : [...state.dataTextDocumentIds, documentId]
        }
      }),
    forgetProseMode: (filePath) =>
      set((state) => {
        const documentId = normalizeDocumentId(filePath)
        const hasMode = state.proseModeDocumentIds.includes(documentId)
        const hasAnchor = documentId in state.proseAnchors
        if (!hasMode && !hasAnchor) return state
        return {
          proseModeDocumentIds: hasMode
            ? state.proseModeDocumentIds.filter((id) => id !== documentId)
            : state.proseModeDocumentIds,
          proseAnchors: hasAnchor
            ? withoutRecordKey(state.proseAnchors, documentId)
            : state.proseAnchors
        }
      }),
    moveProseMode: (oldPath, newPath) =>
      set((state) => {
        const oldId = normalizeDocumentId(oldPath)
        const newId = normalizeDocumentId(newPath)
        if (oldId === newId) return state
        const hadMode = state.proseModeDocumentIds.includes(oldId)
        const anchor = state.proseAnchors[oldId]
        if (!hadMode && !anchor) return state

        const withoutOldMode = state.proseModeDocumentIds.filter((id) => id !== oldId)
        return {
          proseModeDocumentIds:
            hadMode && !withoutOldMode.includes(newId)
              ? [...withoutOldMode, newId]
              : withoutOldMode,
          proseAnchors: anchor
            ? { ...withoutRecordKey(state.proseAnchors, oldId), [newId]: anchor }
            : withoutRecordKey(state.proseAnchors, oldId)
        }
      }),
    unregisterFeatureModal: (id) =>
      set((state) =>
        state.openFeatureModals.includes(id)
          ? { openFeatureModals: state.openFeatureModals.filter((item) => item !== id) }
          : state
      )
  }))
)
