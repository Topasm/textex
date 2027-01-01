import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import Toolbar from '../../renderer/components/Toolbar'
import { PdfToolbar } from '../../renderer/components/PdfToolbar'
import { useEditorStore } from '../../renderer/store/useEditorStore'
import { useCompileStore } from '../../renderer/store/useCompileStore'
import { useProjectStore } from '../../renderer/store/useProjectStore'
import { usePdfStore } from '../../renderer/store/usePdfStore'
import { useSettingsStore } from '../../renderer/store/useSettingsStore'
import { useUiStore } from '../../renderer/store/useUiStore'
import { documentRegistry } from '../../renderer/models/documentRegistry'
import {
  beginCompileTicket,
  resetCompileTicketsForTests
} from '../../renderer/services/compileCoordinator'

const defaultProps = {
  onSave: vi.fn(),
  onCompile: vi.fn(),
  onOpenFolder: vi.fn(),
  onReturnHome: vi.fn(),
  onNewFromTemplate: vi.fn(),
  onAiDraft: vi.fn(),
  onRunCommand: vi.fn(),
  onOpenCommandPalette: vi.fn(),
  onOpenSettings: vi.fn()
}

beforeEach(() => {
  document.documentElement.dataset.platform = 'linux'
  useEditorStore.setState({
    filePath: null,
    isDirty: false
  })
  useCompileStore.setState({
    compileStatus: 'idle'
  })
  useProjectStore.setState({
    projectRoot: null
  })
  usePdfStore.setState({
    pdfOnly: false,
    sourceEditorOpen: false,
    pdfToolsVisible: false,
    zoomLevel: 100,
    currentPage: 1,
    numPages: 0,
    fitRequest: null
  })
  useSettingsStore.setState({
    settings: {
      ...useSettingsStore.getState().settings,
      aiEnabled: false,
      aiProvider: '',
      showPdfToolbarControls: true
    }
  })
  useUiStore.setState({ proseModeDocumentIds: [], proseAnchors: {} })
  documentRegistry.clear()
  resetCompileTicketsForTests()
  vi.clearAllMocks()
})

afterEach(() => {
  delete document.documentElement.dataset.platform
})

describe('Workspace toolbars', () => {
  it('renders the slim document toolbar actions', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.getByTitle(/Quick Save/)).toBeInTheDocument()
    expect(screen.getByTitle(/Compile LaTeX/)).toBeInTheDocument()
    expect(screen.queryByTitle(/Toggle log/)).not.toBeInTheDocument()
    expect(screen.getByTitle(/Sync PDF to Code/)).toBeInTheDocument()
    expect(screen.getByTitle(/Sync Code to PDF/)).toBeInTheDocument()
    expect(screen.getByTitle(/Zoom level/)).toBeInTheDocument()
    expect(container.querySelector('.toolbar-center')).toHaveAttribute(
      'data-responsive-priority',
      'secondary'
    )
    expect(container.querySelector('.toolbar-pdf-controls')).toHaveAttribute(
      'data-responsive-priority',
      'compact'
    )
    expect(container.querySelector('.file-name')).toHaveAttribute(
      'data-responsive-priority',
      'tertiary'
    )

    const pdfToCode = screen.getByRole('button', { name: /Sync PDF to Code/ })
    const codeToPdf = screen.getByRole('button', { name: /Sync Code to PDF/ })
    expect(pdfToCode.querySelector('.lucide-arrow-left')).toHaveAttribute('aria-hidden', 'true')
    expect(codeToPdf.querySelector('.lucide-arrow-right')).toHaveAttribute('aria-hidden', 'true')
    expect(pdfToCode).not.toHaveTextContent('\u2190')
    expect(codeToPdf).not.toHaveTextContent('\u2192')
  })

  it('does not render the old file operations dropdown', () => {
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.queryByTitle(/File operations/)).not.toBeInTheDocument()
  })

  it('leaves document controls off the home screen', () => {
    render(<Toolbar {...defaultProps} />)
    expect(screen.queryByRole('button', { name: /Quick Save/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Compile LaTeX/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Untitled')).not.toBeInTheDocument()
  })

  it('shows Untitled when no file is open', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.getByText('Untitled')).toBeInTheDocument()
  })

  it('calls onSave when Quick Save button is clicked', () => {
    useEditorStore.setState({ filePath: '/project/main.tex' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    fireEvent.click(screen.getByTitle(/Quick Save/))
    expect(defaultProps.onSave).toHaveBeenCalledOnce()
  })

  it('turns the compile button into a cancel button while a build runs', async () => {
    useEditorStore.getState().openFileInTab('/project/main.tex', '\\documentclass{article}')
    const ticket = beginCompileTicket(
      '/project/main.tex',
      documentRegistry.snapshot('/project/main.tex')!
    )
    useCompileStore.setState({ compileStatus: 'compiling' })
    render(<Toolbar {...defaultProps} />)

    expect(screen.queryByRole('button', { name: 'Compile LaTeX' })).not.toBeInTheDocument()
    const cancel = screen.getByRole('button', { name: 'Cancel compile' })
    expect(cancel).toBeEnabled()

    fireEvent.click(cancel)

    expect(window.api.cancelCompile).toHaveBeenCalledWith(ticket.requestId)
    expect(useCompileStore.getState().compileStatus).toBe('idle')
    expect(defaultProps.onCompile).not.toHaveBeenCalled()
    await screen.findByRole('button', { name: 'Compile LaTeX' })
  })

  it('calls onCompile when Compile button is clicked', () => {
    useEditorStore.setState({ filePath: '/project/main.tex' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    fireEvent.click(screen.getByTitle(/Compile LaTeX/))
    expect(defaultProps.onCompile).toHaveBeenCalledOnce()
  })

  it('opens the command palette from the custom app-menu affordance', () => {
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open app menu' }))

    expect(defaultProps.onOpenCommandPalette).toHaveBeenCalledOnce()
  })

  it('routes custom window controls through the typed desktop boundary', () => {
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximize or restore window' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }))

    expect(window.api.minimizeWindow).toHaveBeenCalledOnce()
    expect(window.api.toggleMaximizeWindow).toHaveBeenCalledOnce()
    expect(window.api.requestWindowClose).toHaveBeenCalledOnce()
  })

  it('uses one typed drag path for structural space without hijacking interactive controls', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    const toolbarSpace = container.querySelector('.toolbar-left')
    const save = screen.getByRole('button', { name: /Quick Save/ })

    expect(container.querySelector('[data-tauri-drag-region]')).not.toBeInTheDocument()

    fireEvent.mouseDown(toolbarSpace!, { button: 0, detail: 1 })
    expect(window.api.startWindowDragging).toHaveBeenCalledOnce()

    fireEvent.mouseDown(save, { button: 0, detail: 1 })
    expect(window.api.startWindowDragging).toHaveBeenCalledOnce()

    fireEvent.mouseDown(toolbarSpace!, { button: 0, detail: 2 })
    expect(window.api.toggleMaximizeWindow).toHaveBeenCalledOnce()
  })

  it('maximizes on a toolbar double-click on macOS, where the title bar is hidden', () => {
    document.documentElement.dataset.platform = 'darwin'
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    const toolbarSpace = container.querySelector('.toolbar-left')

    fireEvent.mouseDown(toolbarSpace!, { button: 0, detail: 1 })
    expect(window.api.startWindowDragging).toHaveBeenCalledOnce()

    fireEvent.mouseDown(toolbarSpace!, { button: 0, detail: 2 })

    expect(window.api.toggleMaximizeWindow).toHaveBeenCalledOnce()
    expect(window.api.startWindowDragging).toHaveBeenCalledOnce()
  })

  it('maximizes from the double-click event when a drag session swallowed the mousedown', () => {
    document.documentElement.dataset.platform = 'darwin'
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    const toolbarSpace = container.querySelector('.toolbar-left')

    fireEvent.doubleClick(toolbarSpace!, { button: 0 })

    expect(window.api.toggleMaximizeWindow).toHaveBeenCalledOnce()
  })

  it('toggles once when one double-click arrives on both event paths', () => {
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    const toolbarSpace = container.querySelector('.toolbar-left')

    fireEvent.mouseDown(toolbarSpace!, { button: 0, detail: 2 })
    fireEvent.doubleClick(toolbarSpace!, { button: 0 })

    expect(window.api.toggleMaximizeWindow).toHaveBeenCalledOnce()
  })

  it('never claims a double-click that lands on an interactive control', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    const save = screen.getByRole('button', { name: /Quick Save/ })

    fireEvent.mouseDown(save, { button: 0, detail: 2 })
    fireEvent.doubleClick(save, { button: 0 })

    expect(window.api.toggleMaximizeWindow).not.toHaveBeenCalled()
  })

  it('exposes all eight frameless resize directions', () => {
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(container.querySelectorAll('.window-resize-handle')).toHaveLength(8)
    fireEvent.mouseDown(container.querySelector('.window-resize-handle-south-east')!, {
      button: 0
    })

    expect(window.api.startWindowResize).toHaveBeenCalledWith('SouthEast')
  })

  it('keeps native macOS traffic lights and omits custom window chrome', () => {
    document.documentElement.dataset.platform = 'darwin'

    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(container.querySelector('.toolbar')).toHaveAttribute(
      'data-custom-window-chrome',
      'false'
    )
    expect(screen.getByRole('button', { name: 'Open app menu' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Minimize window' })).not.toBeInTheDocument()
    expect(container.querySelector('.window-resize-handles')).not.toBeInTheDocument()
  })

  it('keeps AI and workspace tools out of the document toolbar', () => {
    useSettingsStore.setState({
      settings: {
        ...useSettingsStore.getState().settings,
        aiEnabled: true,
        aiProvider: 'openai'
      }
    })

    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(screen.queryByTitle(/AI Assistant/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Terminal pane/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Toggle log/)).not.toBeInTheDocument()
  })

  it('opens file search without a permanent search input', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Quick Open' }))
    expect(defaultProps.onOpenCommandPalette).toHaveBeenCalledWith('files')
  })

  it('shows the return home button only when a project is open', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.getByTitle('Return to home screen')).toBeInTheDocument()
  })

  it('offers an accessible left-sidebar toggle for an open project', () => {
    useProjectStore.setState({ projectRoot: '/test', isSidebarOpen: false })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    const toggle = screen.getByRole('button', { name: 'Toggle Sidebar' })
    expect(toggle).toHaveAttribute('aria-controls', 'project-sidebar')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(toggle)

    expect(useProjectStore.getState().isSidebarOpen).toBe(true)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveClass('active')
  })

  it('places PDF controls inside the PDF toolbar, outside the app toolbar', () => {
    const { container } = render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(container.querySelector('.toolbar .toolbar-pdf-controls')).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'PDF' })).toContainElement(
      screen.getByTitle(/Zoom level/)
    )
  })

  it('disables document actions until their required document output exists', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(screen.getByRole('button', { name: /Quick Save/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Compile LaTeX/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Sync PDF to Code/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Sync Code to PDF/ })).toBeDisabled()
  })

  it('keeps quick open independent of the Zotero setting', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, zoteroEnabled: false }
    })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Quick Open' }))
    expect(defaultProps.onOpenCommandPalette).toHaveBeenCalledWith('files')
  })

  it('hides PDF toolbar controls when showPdfToolbarControls is false', () => {
    useSettingsStore.setState({
      settings: { ...useSettingsStore.getState().settings, showPdfToolbarControls: false }
    })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    expect(screen.queryByTitle(/Sync PDF to Code/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Sync Code to PDF/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Zoom level/)).not.toBeInTheDocument()
  })

  it('hides PDF-only controls while the paired prose view is active', () => {
    const filePath = '/project/main.tex'
    useEditorStore.setState({ filePath })
    useUiStore.getState().setProseMode(filePath, true)

    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(screen.queryByTitle(/Sync PDF to Code/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Sync Code to PDF/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/Zoom level/)).not.toBeInTheDocument()
  })

  it('shows prose as inactive in the PDF workspace and reveals it when toggled', () => {
    const filePath = '/project/main.tex'
    useEditorStore.setState({ filePath })
    useUiStore.getState().setProseMode(filePath, true)
    usePdfStore.getState().setPdfOnly(true)

    render(<Toolbar {...defaultProps} />)
    const toggle = screen.getByRole('button', { name: 'Show prose view' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)

    expect(usePdfStore.getState().pdfOnly).toBe(false)
    expect(useUiStore.getState().proseModeDocumentIds).toContain(filePath)
  })

  it('renders fractional zoom values as integer percentages', () => {
    usePdfStore.setState({ zoomLevel: 92.00965826511386 })

    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    expect(screen.getByTitle(/Zoom level/)).toHaveTextContent('92%')
  })

  it('highlights the rounded preset when opening the zoom dropdown', () => {
    usePdfStore.setState({ zoomLevel: 99.6 })

    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )
    fireEvent.click(screen.getByTitle(/Zoom level/))

    const presetButtons = screen.getAllByRole('button', { name: '100%' })
    expect(presetButtons.some((button) => button.classList.contains('zoom-preset-active'))).toBe(
      true
    )
  })

  it('teaches each accelerator in the control tooltip', () => {
    useProjectStore.setState({ projectRoot: '/test' })
    render(
      <>
        <Toolbar {...defaultProps} />
        <PdfToolbar />
      </>
    )

    // The label stays free of key names so it reads correctly on every
    // platform; the tooltip adds the binding the manifest actually holds.
    const save = screen.getByRole('button', { name: 'Quick Save (.tex source)' })
    expect(save).toHaveAttribute('title', 'Quick Save (.tex source) (Ctrl+S)')
    expect(screen.getByRole('button', { name: 'Compile LaTeX' })).toHaveAttribute(
      'title',
      'Compile LaTeX (Ctrl+Enter)'
    )
    expect(screen.getByRole('button', { name: 'Open app menu' })).toHaveAttribute(
      'title',
      'Open app menu (Ctrl+Shift+P)'
    )
    expect(screen.getByRole('button', { name: 'Show prose view' })).toHaveAttribute(
      'title',
      'Show prose view (Ctrl+Shift+M)\nSwipe horizontally on the source pane to switch views.'
    )
  })
})

it('opens PDF-only editing and reveals hidden research tools without closing their state', () => {
  useEditorStore.setState({ filePath: '/project/main.tex' })
  useProjectStore.setState({ projectRoot: '/project', isResearchPanelOpen: true })
  render(
    <>
      <Toolbar {...defaultProps} />
      <PdfToolbar />
    </>
  )
  fireEvent.click(screen.getByRole('button', { name: 'PDF workspace' }))
  expect(usePdfStore.getState().pdfOnly).toBe(true)
  expect(useProjectStore.getState().isResearchPanelOpen).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Edit source' }))
  expect(usePdfStore.getState().sourceEditorOpen).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /Open research panel/i }))
  expect(usePdfStore.getState().pdfToolsVisible).toBe(true)
  expect(useProjectStore.getState().isResearchPanelOpen).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Show TeX and PDF' }))
  expect(usePdfStore.getState().pdfOnly).toBe(false)
})

describe('Toolbar behind an app page', () => {
  it('makes the workspace controls inert while keeping window chrome live', () => {
    const { container } = render(<Toolbar {...defaultProps} workspaceInert />)

    expect(container.querySelector('.toolbar-left')).toHaveAttribute('inert')
    expect(container.querySelector('.toolbar-center')).toHaveAttribute('inert')
    expect(container.querySelector('.toolbar-workspace-status')).toHaveAttribute('inert')
    const windowControls = container.querySelector('.toolbar-window-controls')
    if (windowControls) expect(windowControls).not.toHaveAttribute('inert')
  })

  it('leaves the workspace controls live by default', () => {
    const { container } = render(<Toolbar {...defaultProps} />)

    expect(container.querySelector('.toolbar-left')).not.toHaveAttribute('inert')
    expect(container.querySelector('.toolbar-workspace-status')).not.toHaveAttribute('inert')
  })
})
