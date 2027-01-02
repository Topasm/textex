import { requestLocalSearch } from './localSearch'
import type { AppCommandId } from '../../shared/types'
import type { LearnSectionId } from '../../shared/learningIds'
import { useEditorStore } from '../store/useEditorStore'
import { usePdfStore } from '../store/usePdfStore'
import { useProjectStore, type ResearchPanelTab } from '../store/useProjectStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { proseAnchorFor, proseModeFor, useUiStore } from '../store/useUiStore'
import {
  clearResearchProfileDraft,
  confirmResearchProfileDraftDiscard
} from './researchProfileDraft'

export interface AppCommandContext {
  checkForUpdates: () => Promise<void>
  compile: () => Promise<void>
  openFile: () => Promise<void>
  openFolder: () => Promise<void>
  openRemoteFolder: () => void
  openProjectTerminal: () => Promise<void>
  openHelp: (section?: LearnSectionId) => void
  openSettings: () => void
  openTemplateGallery: () => void
  runAiDraft: () => void
  searchProject: () => void
  save: () => Promise<void>
  saveAs: () => Promise<void>
  toggleLog: () => void
  closeWindow: () => Promise<void>
  quitApp: () => Promise<void>
  exportDocument: (format: 'html' | 'docx' | 'odt' | 'epub') => Promise<void>
}

function isExportCommand(
  command: AppCommandId
): command is Extract<AppCommandId, `file.export.${string}`> {
  return command.startsWith('file.export.')
}

function getExportFormat(command: Extract<AppCommandId, `file.export.${string}`>) {
  return command.replace('file.export.', '') as 'html' | 'docx' | 'odt' | 'epub'
}

const revealPdfTools = () => usePdfStore.getState().revealPdfTools()

/** Panels opened from anywhere while the PDF workspace hides its tools bring the tools back. */
export function revealPdfToolsWhenPanelsOpen(): () => void {
  return useProjectStore.subscribe((state, previous) => {
    const researchOpened =
      state.isResearchPanelOpen &&
      (!previous.isResearchPanelOpen || state.researchPanelTab !== previous.researchPanelTab)
    if (researchOpened || (state.isSidebarOpen && !previous.isSidebarOpen)) revealPdfTools()
  })
}

export function togglePdfOnly(): void {
  const pdf = usePdfStore.getState()
  const path = useEditorStore.getState().filePath
  if (!pdf.pdfOnly && !path?.toLowerCase().endsWith('.tex')) return
  if (path) useUiStore.getState().setProseMode(path, false)
  pdf.setPdfOnly(!pdf.pdfOnly)
}

export function toggleProjectSidebar(): void {
  if (revealPdfTools()) {
    if (!useProjectStore.getState().isSidebarOpen) useProjectStore.getState().toggleSidebar()
    if (useSettingsStore.getState().settings.autoHideSidebar)
      useSettingsStore.getState().updateSetting('autoHideSidebar', false)
    return
  }
  const projectStore = useProjectStore.getState()
  const settingsStore = useSettingsStore.getState()

  if (settingsStore.settings.autoHideSidebar) {
    settingsStore.updateSetting('autoHideSidebar', false)
    if (!projectStore.isSidebarOpen) projectStore.toggleSidebar()
    return
  }

  projectStore.toggleSidebar()
}

export function toggleResearchPanel(tab?: ResearchPanelTab): void {
  if (revealPdfTools()) {
    const project = useProjectStore.getState()
    project.openResearchPanel(project.isResearchPanelOpen ? undefined : tab)
    if (useSettingsStore.getState().settings.autoHideResearchPanel)
      useSettingsStore.getState().updateSetting('autoHideResearchPanel', false)
    return
  }
  const projectStore = useProjectStore.getState()
  const settingsStore = useSettingsStore.getState()

  if (settingsStore.settings.autoHideResearchPanel) {
    settingsStore.updateSetting('autoHideResearchPanel', false)
    projectStore.openResearchPanel(tab)
    return
  }

  if (!projectStore.isResearchPanelOpen && tab) {
    projectStore.openResearchPanel(tab)
    return
  }

  projectStore.toggleResearchPanel()
}

export async function executeAppCommand(
  command: AppCommandId,
  context: AppCommandContext
): Promise<void> {
  switch (command) {
    case 'file.open':
      await context.openFile()
      return
    case 'file.openFolder':
      await context.openFolder()
      return
    case 'file.openRemoteFolder':
      context.openRemoteFolder()
      return
    case 'project.openTerminal':
      await context.openProjectTerminal()
      return
    case 'file.save':
      await context.save()
      return
    case 'file.saveAs':
      await context.saveAs()
      return
    case 'file.newTemplate':
      context.openTemplateGallery()
      return
    case 'compile.run':
      await context.compile()
      return
    case 'compile.submissionCheck': {
      useProjectStore.getState().openReferences('submission')
      return
    }
    case 'ai.draft':
      context.runAiDraft()
      return
    case 'edit.find':
      requestLocalSearch('document')
      return
    case 'project.search':
      context.searchProject()
      return
    case 'view.toggleSidebar':
      toggleProjectSidebar()
      return
    case 'view.toggleResearchPanel':
      toggleResearchPanel()
      return
    case 'view.togglePdfOnly':
      togglePdfOnly()
      return
    case 'view.toggleProse':
      toggleProseMode()
      return
    case 'view.toggleLog':
      context.toggleLog()
      return
    case 'view.search.citations':
      if (openReferenceSearch()) requestLocalSearch('references')
      return
    case 'view.search.pdf':
      requestLocalSearch('pdf')
      return
    case 'pdf.zoomIn':
      usePdfStore.getState().zoomIn()
      return
    case 'pdf.zoomOut':
      usePdfStore.getState().zoomOut()
      return
    case 'pdf.zoomReset':
      usePdfStore.getState().resetZoom()
      return
    case 'pdf.fitWidth':
      usePdfStore.getState().requestFit('width')
      return
    case 'pdf.fitHeight':
      usePdfStore.getState().requestFit('height')
      return
    case 'app.settings':
      context.openSettings()
      return
    case 'app.help':
      context.openHelp()
      return
    case 'app.checkUpdates': {
      await context.checkForUpdates()
      return
    }
    case 'window.close':
      await context.closeWindow()
      return
    case 'app.quit':
      await context.quitApp()
      return
    default:
      if (isExportCommand(command)) {
        await context.exportDocument(getExportFormat(command))
      }
  }
}

/**
 * Brings the Problems view forward without toggling it shut.
 *
 * Returns false when an unsaved research profile draft blocks the switch, so
 * callers reacting to a compile failure can fall back to a notification
 * instead of silently doing nothing.
 */
/**
 * Switches the active document between TeX and prose, and puts the caret on
 * the matching place so the author does not lose their spot across the swap.
 */
export function toggleProseMode(): void {
  const { filePath, cursorLine } = useEditorStore.getState()
  if (!filePath || !filePath.toLowerCase().endsWith('.tex')) return

  const pdf = usePdfStore.getState()
  // The PDF workspace hides prose, so toggling from it always reveals the prose view.
  const ui = useUiStore.getState()
  const enabling = pdf.pdfOnly || !proseModeFor(ui, filePath)
  pdf.setPdfOnly(false)
  ui.setProseMode(filePath, enabling)

  // Switching views keeps the author's place. Entering prose, the caret's line
  // becomes the anchor the Markdown scrolls to; leaving it, the anchor is
  // where Monaco lands, so the passage stays put across the swap.
  if (enabling) {
    ui.setProseAnchor(filePath, cursorLine, 'tex')
    return
  }
  useEditorStore.getState().requestJumpToLine(proseAnchorFor(ui, filePath)?.line ?? cursorLine, 1)
}

export function openProblemsPanel(): boolean {
  revealPdfTools()
  const projectStore = useProjectStore.getState()
  if (projectStore.isResearchPanelOpen && projectStore.researchPanelTab === 'problems') {
    return true
  }

  if (
    projectStore.isResearchPanelOpen &&
    projectStore.researchPanelTab === 'profile' &&
    !confirmResearchProfileDraftDiscard()
  ) {
    return false
  }

  if (projectStore.isResearchPanelOpen && projectStore.researchPanelTab === 'profile') {
    clearResearchProfileDraft()
  }
  projectStore.openResearchPanel('problems')
  return true
}

export function toggleLogPanel(): void {
  const projectStore = useProjectStore.getState()
  if (projectStore.isResearchPanelOpen && projectStore.researchPanelTab === 'problems') {
    projectStore.closeResearchPanel()
    return
  }
  openProblemsPanel()
}

function openReferenceSearch(): boolean {
  const project = useProjectStore.getState()
  if (!project.projectRoot) return false
  const settings = useSettingsStore.getState()
  if (settings.settings.autoHideSidebar) settings.updateSetting('autoHideSidebar', false)
  project.openReferences('project')
  return true
}
