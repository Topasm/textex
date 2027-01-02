import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  executeAppCommand,
  revealPdfToolsWhenPanelsOpen,
  toggleLogPanel,
  toggleProseMode
} from '../../renderer/services/appCommands'
import { usePdfStore } from '../../renderer/store/usePdfStore'
import { useProjectStore } from '../../renderer/store/useProjectStore'
import { useSettingsStore } from '../../renderer/store/useSettingsStore'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { proseModeFor, useUiStore } from '../../renderer/store/useUiStore'
import {
  clearResearchProfileDraft,
  setResearchProfileDraftDirty
} from '../../renderer/services/researchProfileDraft'

const context = {
  checkForUpdates: vi.fn().mockResolvedValue(undefined),
  compile: vi.fn().mockResolvedValue(undefined),
  openFile: vi.fn().mockResolvedValue(undefined),
  openFolder: vi.fn().mockResolvedValue(undefined),
  openRemoteFolder: vi.fn(),
  openProjectTerminal: vi.fn().mockResolvedValue(undefined),
  openHelp: vi.fn(),
  openSettings: vi.fn(),
  openTemplateGallery: vi.fn(),
  runAiDraft: vi.fn(),
  searchProject: vi.fn(),
  save: vi.fn().mockResolvedValue(undefined),
  saveAs: vi.fn().mockResolvedValue(undefined),
  toggleLog: vi.fn(),
  closeWindow: vi.fn().mockResolvedValue(undefined),
  quitApp: vi.fn().mockResolvedValue(undefined),
  exportDocument: vi.fn().mockResolvedValue(undefined)
}

describe('executeAppCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useUiStore.setState({
      searchRequest: null,
      updateStatus: 'idle'
    })
    clearResearchProfileDraft()
    useProjectStore.setState({
      projectRoot: '/project',
      isSidebarOpen: false,
      isResearchPanelOpen: false,
      researchPanelTab: 'chat',
      researchReferenceSource: 'project'
    })
    usePdfStore.setState({
      zoomLevel: 100,
      fitRequest: null,
      pdfOnly: false,
      sourceEditorOpen: false,
      pdfToolsVisible: false
    })
    useSettingsStore.setState({
      settings: {
        ...useSettingsStore.getState().settings,
        autoHideSidebar: false,
        autoHideResearchPanel: false
      }
    })
    window.api.saveSettings = vi
      .fn()
      .mockImplementation(async () => useSettingsStore.getState().settings)
  })

  it('keeps PDF mode independent from prose and opens source search on demand', async () => {
    useEditorStore.getState().openFileInTab('/project/main.tex', 'Text.')
    useUiStore.getState().setProseMode('/project/main.tex', true)
    await executeAppCommand('view.togglePdfOnly', context)
    expect(usePdfStore.getState().pdfOnly).toBe(true)
    expect(proseModeFor(useUiStore.getState(), '/project/main.tex')).toBe(false)
    await executeAppCommand('edit.find', context)
    expect(usePdfStore.getState().sourceEditorOpen).toBe(true)
    await executeAppCommand('view.toggleProse', context)
    expect(usePdfStore.getState().pdfOnly).toBe(false)
    expect(proseModeFor(useUiStore.getState(), '/project/main.tex')).toBe(true)
  })

  it('routes file commands through the injected handlers', async () => {
    await executeAppCommand('file.open', context)
    await executeAppCommand('file.save', context)
    await executeAppCommand('file.saveAs', context)
    await executeAppCommand('file.newTemplate', context)
    await executeAppCommand('project.openTerminal', context)
    await executeAppCommand('file.export.docx', context)

    expect(context.openFile).toHaveBeenCalledOnce()
    expect(context.save).toHaveBeenCalledOnce()
    expect(context.saveAs).toHaveBeenCalledOnce()
    expect(context.openTemplateGallery).toHaveBeenCalledOnce()
    expect(context.openProjectTerminal).toHaveBeenCalledOnce()
    expect(context.exportDocument).toHaveBeenCalledWith('docx')
  })

  it('updates search focus and layout stores for view commands', async () => {
    await executeAppCommand('edit.find', context)
    expect(useUiStore.getState().searchRequest?.target).toBe('document')

    await executeAppCommand('view.search.citations', context)
    expect(useUiStore.getState().searchRequest?.target).toBe('references')

    await executeAppCommand('view.search.pdf', context)
    expect(useUiStore.getState().searchRequest?.target).toBe('pdf')

    const sidebarWasOpen = useProjectStore.getState().isSidebarOpen
    await executeAppCommand('view.toggleSidebar', context)
    expect(useProjectStore.getState().isSidebarOpen).toBe(!sidebarWasOpen)

    expect(useProjectStore.getState().sidebarView).toBe('references')
    await executeAppCommand('view.toggleResearchPanel', context)
    expect(useProjectStore.getState().isResearchPanelOpen).toBe(true)
  })

  it('updates the PDF store for zoom and fit commands', async () => {
    await executeAppCommand('pdf.zoomIn', context)
    expect(usePdfStore.getState().zoomLevel).toBe(125)

    await executeAppCommand('pdf.zoomOut', context)
    expect(usePdfStore.getState().zoomLevel).toBe(100)

    await executeAppCommand('pdf.fitWidth', context)
    expect(usePdfStore.getState().fitRequest).toBe('width')

    await executeAppCommand('pdf.fitHeight', context)
    expect(usePdfStore.getState().fitRequest).toBe('height')
  })

  it('pins an auto-hidden sidebar when the shared toggle is invoked', async () => {
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, autoHideSidebar: true }
    })

    await executeAppCommand('view.toggleSidebar', context)

    expect(useProjectStore.getState().isSidebarOpen).toBe(true)
    expect(useSettingsStore.getState().settings.autoHideSidebar).toBe(false)
  })

  it('pins an auto-hidden research panel when the shared toggle is invoked', async () => {
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, autoHideResearchPanel: true }
    })

    await executeAppCommand('view.toggleResearchPanel', context)

    expect(useProjectStore.getState().isResearchPanelOpen).toBe(true)
    expect(useSettingsStore.getState().settings.autoHideResearchPanel).toBe(false)
  })

  it('opens help and settings, then checks for updates through the injected handlers', async () => {
    await executeAppCommand('app.help', context)
    await executeAppCommand('app.settings', context)
    await executeAppCommand('app.checkUpdates', context)

    expect(context.openHelp).toHaveBeenCalledOnce()
    expect(context.openSettings).toHaveBeenCalledOnce()
    expect(context.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('routes native window close and application quit through lifecycle handlers', async () => {
    await executeAppCommand('window.close', context)
    await executeAppCommand('app.quit', context)

    expect(context.closeWindow).toHaveBeenCalledOnce()
    expect(context.quitApp).toHaveBeenCalledOnce()
  })

  it('uses the shared compile and log handlers', async () => {
    await executeAppCommand('compile.run', context)
    await executeAppCommand('view.toggleLog', context)

    expect(context.compile).toHaveBeenCalledOnce()
    expect(context.toggleLog).toHaveBeenCalledOnce()
  })

  it('opens Submission Check in the References workflow', async () => {
    await executeAppCommand('compile.submissionCheck', context)

    expect(useProjectStore.getState()).toMatchObject({
      isSidebarOpen: true,
      sidebarView: 'references',
      researchReferenceSource: 'submission'
    })
  })

  it('toggles the Problems tab in the right panel', () => {
    toggleLogPanel()

    expect(useProjectStore.getState()).toMatchObject({
      isResearchPanelOpen: true,
      researchPanelTab: 'problems'
    })

    toggleLogPanel()
    expect(useProjectStore.getState().isResearchPanelOpen).toBe(false)
  })

  it('does not leave a dirty research profile when Problems navigation is cancelled', () => {
    useProjectStore.setState({ isResearchPanelOpen: true, researchPanelTab: 'profile' })
    setResearchProfileDraftDirty(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)

    toggleLogPanel()

    expect(confirm).toHaveBeenCalledOnce()
    expect(useProjectStore.getState()).toMatchObject({
      isResearchPanelOpen: true,
      researchPanelTab: 'profile'
    })
    confirm.mockRestore()
    clearResearchProfileDraft()
  })

  it('routes available Tauri domains', async () => {
    await executeAppCommand('file.newTemplate', context)
    await executeAppCommand('file.export.docx', context)
    await executeAppCommand('ai.draft', context)

    expect(context.openTemplateGallery).toHaveBeenCalledOnce()
    expect(context.exportDocument).toHaveBeenCalledWith('docx')
    expect(context.runAiDraft).toHaveBeenCalledOnce()
  })
})

describe('toggleProseMode', () => {
  beforeEach(() => {
    useUiStore.setState({ proseModeDocumentIds: [], proseAnchors: {} })
    useEditorStore.getState().resetEditor()
  })

  it('switches the active .tex document and leaves the others alone', () => {
    useEditorStore.getState().openFileInTab('/p/a.tex', 'a')
    useEditorStore.getState().openFileInTab('/p/b.tex', 'b')

    toggleProseMode()
    expect(proseModeFor(useUiStore.getState(), '/p/b.tex')).toBe(true)

    useEditorStore.getState().setActiveTab('/p/a.tex')
    expect(proseModeFor(useUiStore.getState(), '/p/b.tex')).toBe(true)
    expect(proseModeFor(useUiStore.getState(), '/p/a.tex')).toBe(false)
  })

  it('puts the caret back in the source when leaving prose mode', () => {
    useEditorStore.getState().openFileInTab('/p/a.tex', 'a')
    useEditorStore.getState().setCursorPosition(42, 7)

    toggleProseMode()
    expect(useEditorStore.getState().pendingJump).toBeNull()

    toggleProseMode()
    expect(useEditorStore.getState().pendingJump).toEqual({
      line: 42,
      column: 1,
      skipFocus: undefined
    })
  })

  it('does nothing for a file that is not LaTeX', () => {
    useEditorStore.getState().openFileInTab('/p/notes.md', '# notes')

    toggleProseMode()
    expect(useUiStore.getState().proseModeDocumentIds).toEqual([])
  })

  it('keeps mode and anchors independent across documents and Windows path casing', () => {
    const ui = useUiStore.getState()
    ui.setProseMode('C:\\Paper\\Main.tex', true)
    ui.setProseAnchor('C:\\Paper\\Main.tex', 17, 'source')
    ui.setProseAnchor('C:\\Paper\\Other.tex', 4, 'preview')

    expect(proseModeFor(useUiStore.getState(), 'c:/paper/main.tex')).toBe(true)
    expect(useUiStore.getState().proseAnchors).toMatchObject({
      'c:/paper/main.tex': { line: 17, origin: 'source' },
      'c:/paper/other.tex': { line: 4, origin: 'preview' }
    })
  })
})

describe('revealPdfToolsWhenPanelsOpen', () => {
  beforeEach(() => {
    usePdfStore.getState().setPdfOnly(true)
    useProjectStore.setState({
      isSidebarOpen: false,
      isResearchPanelOpen: false,
      researchPanelTab: 'notes'
    })
  })

  it('reveals hidden PDF tools when any caller opens a panel', () => {
    const unsubscribe = revealPdfToolsWhenPanelsOpen()
    try {
      useProjectStore.getState().openResearchPanel('problems')
      expect(usePdfStore.getState().pdfToolsVisible).toBe(true)

      usePdfStore.getState().setPdfToolsVisible(false)
      useProjectStore.getState().openResearchPanel('notes')
      expect(usePdfStore.getState().pdfToolsVisible).toBe(true)

      usePdfStore.getState().setPdfToolsVisible(false)
      useProjectStore.getState().toggleSidebar()
      expect(usePdfStore.getState().pdfToolsVisible).toBe(true)
    } finally {
      unsubscribe()
    }
  })

  it('leaves the split view untouched', () => {
    usePdfStore.getState().setPdfOnly(false)
    const unsubscribe = revealPdfToolsWhenPanelsOpen()
    try {
      useProjectStore.getState().openResearchPanel('problems')
      expect(usePdfStore.getState().pdfToolsVisible).toBe(false)
    } finally {
      unsubscribe()
    }
  })
})
