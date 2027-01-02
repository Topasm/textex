import { create } from 'zustand'
import { subscribeWithSelector, persist } from 'zustand/middleware'
import { ZOOM_MIN, ZOOM_MAX, ZOOM_STEP, SPLIT_RATIO_MIN, SPLIT_RATIO_MAX } from '../constants'

export interface PdfSyncTarget {
  page: number
  x: number
  y: number
  sentence?: string
  pdfRevision?: number
}

interface PdfState {
  pdfOnly: boolean
  sourceEditorOpen: boolean
  /** The preview column is hidden so code and data get the whole width. */
  previewCollapsed: boolean
  setPreviewCollapsed: (collapsed: boolean) => void
  pdfToolsVisible: boolean
  setPdfOnly: (enabled: boolean) => void
  setSourceEditorOpen: (open: boolean) => void
  setPdfToolsVisible: (visible: boolean) => void
  /** Shows the PDF workspace's hidden panels; returns whether anything changed. */
  revealPdfTools: () => boolean
  zoomLevel: number
  splitRatio: number
  synctexHighlight: (PdfSyncTarget & { timestamp: number }) | null

  // PDF Search
  pdfSearchVisible: boolean
  pdfSearchQuery: string

  // Sync request from toolbar to PreviewPane
  syncToCodeRequest: number | null

  // Page navigation
  currentPage: number
  numPages: number
  scrollToPage: ((page: number) => void) | null

  // Fit mode request
  fitRequest: 'width' | 'height' | null

  // Per-project scroll persistence
  savedScrollPositions: Record<string, number>
  // Per-document page and scroll persistence. This keeps independent PDF
  // positions when different root documents are compiled in one project.
  savedViewPositions: Record<string, PdfViewPosition>

  // Actions
  setSplitRatio: (ratio: number) => void
  setZoomLevel: (level: number) => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  setSynctexHighlight: (highlight: PdfSyncTarget | null) => void
  setPdfSearchVisible: (visible: boolean) => void
  setPdfSearchQuery: (query: string) => void
  triggerSyncToCode: () => void
  setCurrentPage: (page: number) => void
  setNumPages: (n: number) => void
  setScrollToPage: (fn: ((page: number) => void) | null) => void
  requestFit: (mode: 'width' | 'height') => void
  clearFitRequest: () => void
  saveScrollPosition: (projectRoot: string, scrollTop: number) => void
  getScrollPosition: (projectRoot: string) => number
  saveViewPosition: (viewKey: string, currentPage: number, scrollTop: number) => void
  getViewPosition: (viewKey: string) => PdfViewPosition | null
}

export interface PdfViewPosition {
  currentPage: number
  scrollTop: number
}

interface PersistedPdfLayoutState {
  zoomLevel?: number
  splitRatio?: number
  previewCollapsed?: boolean
  savedScrollPositions?: Record<string, number>
  savedViewPositions?: Record<string, PdfViewPosition>
}

const PDF_LAYOUT_PERSIST_VERSION = 2

function normalizeViewPosition(currentPage: number, scrollTop: number): PdfViewPosition {
  return {
    currentPage: Number.isFinite(currentPage) && currentPage >= 1 ? Math.floor(currentPage) : 1,
    scrollTop: Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0
  }
}

function normalizeZoomLevel(level: number): number {
  const roundedLevel = Number.isFinite(level) ? Math.round(level) : 100
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, roundedLevel))
}

export const usePdfStore = create<PdfState>()(
  persist(
    subscribeWithSelector((set, get) => ({
      pdfOnly: false,
      sourceEditorOpen: false,
      previewCollapsed: false,
      setPreviewCollapsed: (previewCollapsed) => set({ previewCollapsed }),
      pdfToolsVisible: false,
      setPdfOnly: (pdfOnly) => set({ pdfOnly, sourceEditorOpen: false, pdfToolsVisible: false }),
      setSourceEditorOpen: (sourceEditorOpen) => set({ sourceEditorOpen }),
      setPdfToolsVisible: (pdfToolsVisible) => set({ pdfToolsVisible }),
      revealPdfTools: () => {
        if (!get().pdfOnly || get().pdfToolsVisible) return false
        set({ pdfToolsVisible: true })
        return true
      },
      zoomLevel: 100,
      splitRatio: 0.5,
      synctexHighlight: null,
      pdfSearchVisible: false,
      pdfSearchQuery: '',
      syncToCodeRequest: null,
      currentPage: 1,
      numPages: 0,
      scrollToPage: null,
      fitRequest: null,
      savedScrollPositions: {},
      savedViewPositions: {},

      setSplitRatio: (splitRatio) =>
        set({ splitRatio: Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, splitRatio)) }),
      setZoomLevel: (level) => set({ zoomLevel: normalizeZoomLevel(level) }),
      zoomIn: () =>
        set((state) => ({ zoomLevel: normalizeZoomLevel(state.zoomLevel + ZOOM_STEP) })),
      zoomOut: () =>
        set((state) => ({ zoomLevel: normalizeZoomLevel(state.zoomLevel - ZOOM_STEP) })),
      resetZoom: () => set({ zoomLevel: 100 }),
      setSynctexHighlight: (highlight) =>
        set({ synctexHighlight: highlight ? { ...highlight, timestamp: Date.now() } : null }),
      setPdfSearchVisible: (pdfSearchVisible) => set({ pdfSearchVisible }),
      setPdfSearchQuery: (pdfSearchQuery) => set({ pdfSearchQuery }),
      triggerSyncToCode: () => set({ syncToCodeRequest: Date.now() }),
      setCurrentPage: (page) => set({ currentPage: page }),
      setNumPages: (n) => set({ numPages: n }),
      setScrollToPage: (fn) => set({ scrollToPage: fn }),
      requestFit: (mode) => set({ fitRequest: mode }),
      clearFitRequest: () => set({ fitRequest: null }),
      saveScrollPosition: (projectRoot, scrollTop) =>
        set((state) => ({
          savedScrollPositions: { ...state.savedScrollPositions, [projectRoot]: scrollTop }
        })),
      getScrollPosition: (projectRoot) => get().savedScrollPositions[projectRoot] ?? 0,
      saveViewPosition: (viewKey, currentPage, scrollTop) =>
        set((state) => ({
          savedViewPositions: {
            ...state.savedViewPositions,
            [viewKey]: normalizeViewPosition(currentPage, scrollTop)
          }
        })),
      getViewPosition: (viewKey) => get().savedViewPositions[viewKey] ?? null
    })),
    {
      name: 'textex-pdf-layout',
      version: PDF_LAYOUT_PERSIST_VERSION,
      migrate: (persistedState: unknown) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return persistedState as PersistedPdfLayoutState
        }

        const state = persistedState as PersistedPdfLayoutState
        return {
          ...state,
          ...(typeof state.zoomLevel === 'number'
            ? { zoomLevel: normalizeZoomLevel(state.zoomLevel) }
            : {}),
          savedViewPositions: state.savedViewPositions ?? {}
        }
      },
      partialize: (state) => ({
        zoomLevel: state.zoomLevel,
        splitRatio: state.splitRatio,
        previewCollapsed: state.previewCollapsed,
        savedScrollPositions: state.savedScrollPositions,
        savedViewPositions: state.savedViewPositions
      })
    }
  )
)
