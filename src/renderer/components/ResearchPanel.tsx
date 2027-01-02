import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ICON_SIZE } from './ui/IconSystem'
import {
  MessageSquare,
  PanelRightClose,
  Pin,
  PinOff,
  ScrollText,
  Settings2,
  StickyNote
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCompileStore } from '../store/useCompileStore'
import { useProjectStore, type ResearchPanelTab } from '../store/useProjectStore'
import { useNotificationStore } from '../store/useNotificationStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { useResearchPanelResize } from '../hooks/useResearchPanelResize'
import { usePanelTabSwipe } from '../hooks/usePanelTabSwipe'
import type { AnimatedPresencePhase } from '../hooks/useAnimatedPresence'
import { RESEARCH_PANEL_WIDTH_MAX, RESEARCH_PANEL_WIDTH_MIN } from '../constants'
import { getKeyboardResizeValue } from '../utils/keyboardResize'
import { describeNativeError } from '../services/nativeErrors'
import {
  clearResearchProfileDraft,
  confirmResearchProfileDraftDiscard
} from '../services/researchProfileDraft'
import { ResearchChatPanel } from './research/ResearchChatPanel'
import { NotesPanel } from './research/NotesPanel'
import { ResearchProfilePanel } from './research/ResearchProfilePanel'
import LogPanel from './LogPanel'
import { parseReferenceDragData, TEXTEX_REFERENCE_MIME } from './research/referenceActions'
import type { ReferenceDragPayload } from '../services/referencePayload'

/** Swipe order, matching the tab strip left to right. */
const RESEARCH_TAB_ORDER: ResearchPanelTab[] = ['chat', 'notes', 'profile', 'problems']

/**
 * Where the panel sits in the workspace row.
 * - `side`: a third column next to the editor and the PDF.
 * - `stacked`: in the PDF column, behind the PDF ↔ Research tab strip.
 * - `overlay`: the auto-hide rail that slides over the PDF on hover.
 */
export type ResearchPanelLayout = 'side' | 'stacked' | 'overlay'

interface ResearchPanelProps {
  onAiDraft: () => void
  onCompile?: () => Promise<void>
  presencePhase?: AnimatedPresencePhase
  layout?: ResearchPanelLayout
  /** Widest the panel may be in the current row; the layout owns this number. */
  maxWidth?: number
  /** Stacked and showing the PDF: keep the panel mounted but out of reach. */
  inactive?: boolean
}

export function ResearchPanel({
  onAiDraft,
  onCompile,
  presencePhase = 'entered',
  layout = 'overlay',
  maxWidth = RESEARCH_PANEL_WIDTH_MAX,
  inactive = false
}: ResearchPanelProps) {
  const { t } = useTranslation()
  const open = useProjectStore((state) => state.isResearchPanelOpen)
  const tab = useProjectStore((state) => state.researchPanelTab)
  const width = useProjectStore((state) => state.researchPanelWidth)
  const projectRoot = useProjectStore((state) => state.projectRoot)
  const isRemote = useProjectStore((state) => state.projectRemoteHost !== null)
  const pendingResearchSelection = useProjectStore((state) => state.pendingResearchSelection)
  // References moved to the left sidebar and Problems (LogPanel) queues its
  // own "fix with chat" handoffs, so these are queued in the store — the
  // sidebar and this panel are siblings, not parent/child.
  const pendingChatReference = useProjectStore((state) => state.pendingChatReference)
  const pendingChatPrompt = useProjectStore((state) => state.pendingChatPrompt)
  const diagnostics = useCompileStore((state) => state.diagnostics)
  const aiProvider = useSettingsStore((state) => state.settings.aiProvider)
  const autoHide = useSettingsStore((state) => state.settings.autoHideResearchPanel)
  const visible = open || Boolean(autoHide)
  const resizable = layout !== 'stacked'
  const effectiveWidth = Math.min(width, maxWidth)
  // Match the status bar: errors and warnings count as problems, info does not.
  const problemCount = useMemo(
    () => diagnostics.filter((item) => item.severity !== 'info').length,
    [diagnostics]
  )
  const problemsLabel =
    problemCount === 0
      ? t('logPanel.problems')
      : t('logPanel.problemsCount', { count: problemCount })
  const panelRef = useRef<HTMLDivElement>(null)
  const [isCompact, setIsCompact] = useState(() => window.innerWidth < 1200)
  const [chatDropActive, setChatDropActive] = useState(false)
  const [mountedTabs, setMountedTabs] = useState<Set<ResearchPanelTab>>(() =>
    visible ? new Set([tab]) : new Set()
  )
  const startResize = useResearchPanelResize(panelRef, visible && resizable, maxWidth)
  const repairCli = aiProvider === 'claude-cli' ? 'claude' : 'codex'
  const repairCliName = repairCli === 'claude' ? 'Claude Code' : 'Codex CLI'

  const resizePanelByKeyboard = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const current = Math.min(useProjectStore.getState().researchPanelWidth, maxWidth)
      const next = getKeyboardResizeValue(event, current, {
        min: RESEARCH_PANEL_WIDTH_MIN,
        max: maxWidth,
        step: 10,
        largeStep: 40,
        invertArrows: true
      })
      if (next === null) return
      event.preventDefault()
      useProjectStore.getState().setResearchPanelWidth(next)
    },
    [maxWidth]
  )

  useEffect(() => {
    setChatDropActive(false)
  }, [projectRoot])

  useEffect(() => {
    if (!visible) return
    setMountedTabs((current) => {
      if (current.has(tab)) return current
      return new Set(current).add(tab)
    })
  }, [tab, visible])

  const leaveProfile = useCallback(() => {
    if (tab !== 'profile') return true
    if (!confirmResearchProfileDraftDiscard()) return false
    clearResearchProfileDraft()
    return true
  }, [tab])

  const queueChatReference = useCallback(
    (payload: ReferenceDragPayload) => {
      if (!projectRoot) {
        useNotificationStore.getState().pushNotification({
          tone: 'warning',
          message: t('researchPanel.openProjectForChatReference')
        })
        return
      }
      useProjectStore.getState().queueChatReference(payload)
    },
    [projectRoot, t]
  )

  const openRepairCli = useCallback(
    async (prompt: string) => {
      if (!projectRoot) return
      try {
        const cliStatus =
          repairCli === 'claude'
            ? await window.api.aiCheckCli()
            : await window.api.aiCheckCodexCli()
        if (!cliStatus.available) {
          throw new Error(cliStatus.error || `${repairCliName} was not found.`)
        }
        if (repairCli === 'claude') {
          await window.api.aiOpenClaudeTerminal({ workDir: projectRoot, prompt })
        } else {
          await window.api.aiOpenCodexTerminal({ workDir: projectRoot, prompt })
        }
        useNotificationStore.getState().pushNotification({
          tone: 'success',
          message: `Opened ${repairCliName} with the current compilation problems.`
        })
      } catch (error) {
        useNotificationStore.getState().pushNotification({
          tone: 'error',
          message: describeNativeError(error)
        })
      }
    },
    [projectRoot, repairCli, repairCliName]
  )

  const dropReferenceOnChat = useCallback(
    (event: React.DragEvent<HTMLButtonElement>) => {
      event.preventDefault()
      setChatDropActive(false)
      const payload = parseReferenceDragData(event.dataTransfer.getData(TEXTEX_REFERENCE_MIME))
      if (!payload) {
        useNotificationStore.getState().pushNotification({
          tone: 'error',
          message: t('researchPanel.invalidReferenceDrop')
        })
        return
      }
      queueChatReference(payload)
    },
    [queueChatReference, t]
  )

  const closePanel = useCallback(() => {
    if (!leaveProfile()) return
    useProjectStore.getState().closeResearchPanel()
    window.requestAnimationFrame(() => document.getElementById('research-panel-toggle')?.focus())
  }, [leaveProfile])

  const selectTab = useCallback(
    (nextTab: ResearchPanelTab) => {
      if (nextTab === tab || !leaveProfile()) return
      setMountedTabs((current) => new Set(current).add(nextTab))
      useProjectStore.getState().setResearchPanelTab(nextTab)
    },
    [leaveProfile, tab]
  )

  const { handleWheel, slideAnim } = usePanelTabSwipe<ResearchPanelTab>({
    tabs: RESEARCH_TAB_ORDER,
    activeTab: tab,
    onSelect: selectTab
  })

  useEffect(() => {
    if (!open) return
    const onResize = () => setIsCompact(window.innerWidth < 1200)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  // Escape dismisses the panel only where it covers the PDF: stacked in the
  // PDF column, or the overlay on a window too narrow to keep both in view.
  const coversPdf = layout === 'stacked' || (layout === 'overlay' && isCompact)
  useEffect(() => {
    if (!open || !coversPdf || inactive) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePanel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closePanel, coversPdf, inactive, open])

  if (!visible && presencePhase !== 'exiting') return null

  const hidden = !visible || inactive
  const remoteNote = <p className="panel-empty">{t('errors.remoteUnsupported')}</p>

  return (
    <aside
      ref={panelRef}
      id="research-panel"
      className={`research-panel research-panel--${layout}${layout === 'overlay' ? ' overlay' : ''} research-panel-${presencePhase}${autoHide ? ' research-panel-auto-hide' : ''}`}
      style={resizable ? { width: effectiveWidth } : undefined}
      onWheel={handleWheel}
      aria-label={t('researchPanel.label')}
      aria-hidden={hidden}
      inert={hidden ? true : undefined}
    >
      {resizable && (
        <div
          className="research-resize-handle panel-resize-handle"
          onMouseDown={startResize}
          onKeyDown={resizePanelByKeyboard}
          role="separator"
          tabIndex={0}
          aria-label={t('researchPanel.resize')}
          aria-orientation="vertical"
          aria-valuemin={RESEARCH_PANEL_WIDTH_MIN}
          aria-valuemax={Math.round(maxWidth)}
          aria-valuenow={Math.round(effectiveWidth)}
        />
      )}
      <div
        className="research-panel-tabs panel-tabs"
        role="tablist"
        aria-label={t('researchPanel.label')}
      >
        <button
          type="button"
          role="tab"
          id="research-tab-chat"
          aria-controls="research-tabpanel-chat"
          aria-label={t('researchPanel.tabs.chat')}
          aria-selected={tab === 'chat'}
          title={t('researchPanel.tabs.chat')}
          className={`${tab === 'chat' ? 'active' : ''}${chatDropActive ? ' drop-active' : ''}`}
          onClick={() => selectTab('chat')}
          onDragEnter={(event) => {
            if (event.dataTransfer.types.includes(TEXTEX_REFERENCE_MIME)) {
              event.preventDefault()
              setChatDropActive(true)
            }
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes(TEXTEX_REFERENCE_MIME)) {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setChatDropActive(false)
            }
          }}
          onDrop={dropReferenceOnChat}
        >
          <MessageSquare size={ICON_SIZE.compact} />
          <span className="research-panel-tab-label">{t('researchPanel.tabs.chat')}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="research-tab-notes"
          aria-controls="research-tabpanel-notes"
          aria-label={t('researchPanel.tabs.notes')}
          aria-selected={tab === 'notes'}
          title={t('researchPanel.tabs.notes')}
          className={tab === 'notes' ? 'active' : ''}
          onClick={() => selectTab('notes')}
        >
          <StickyNote size={ICON_SIZE.compact} />
          <span className="research-panel-tab-label">{t('researchPanel.tabs.notes')}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="research-tab-profile"
          aria-controls="research-tabpanel-profile"
          aria-label={t('researchPanel.tabs.profile')}
          aria-selected={tab === 'profile'}
          title={t('researchPanel.tabs.projectProfile')}
          className={tab === 'profile' ? 'active' : ''}
          onClick={() => selectTab('profile')}
        >
          <Settings2 size={ICON_SIZE.compact} />
          <span className="research-panel-tab-label">{t('researchPanel.tabs.profile')}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="research-tab-problems"
          aria-controls="research-tabpanel-problems"
          aria-label={problemsLabel}
          aria-selected={tab === 'problems'}
          className={`research-panel-problems-tab${tab === 'problems' ? ' active' : ''}`}
          onClick={() => selectTab('problems')}
          title={problemsLabel}
        >
          <ScrollText size={ICON_SIZE.compact} />
          <span className="research-panel-tab-label">{t('logPanel.problems')}</span>
          {problemCount > 0 && (
            <span className="research-panel-tab-badge" aria-hidden="true">
              {problemCount > 99 ? '99+' : problemCount}
            </span>
          )}
        </button>
        <span className="panel-tool-separator" aria-hidden="true" />
        <button
          type="button"
          className="research-panel-pin panel-tool-btn"
          title={autoHide ? t('researchPanel.pin') : t('researchPanel.unpin')}
          aria-label={autoHide ? t('researchPanel.pin') : t('researchPanel.unpin')}
          onClick={() => {
            useSettingsStore.getState().updateSetting('autoHideResearchPanel', !autoHide)
            if (autoHide && !open) useProjectStore.getState().openResearchPanel()
          }}
        >
          {autoHide ? <Pin size={ICON_SIZE.compact} /> : <PinOff size={ICON_SIZE.compact} />}
        </button>
        {!autoHide && (
          <button
            type="button"
            className="research-panel-close panel-tool-btn"
            onClick={closePanel}
            title={t('researchPanel.close')}
            aria-label={t('researchPanel.close')}
          >
            <PanelRightClose size={ICON_SIZE.compact} />
          </button>
        )}
      </div>
      <div className={`research-panel-content${slideAnim ? ` panel-slide-${slideAnim}` : ''}`}>
        {mountedTabs.has('chat') && (
          <div
            id="research-tabpanel-chat"
            className="research-panel-view"
            role="tabpanel"
            aria-labelledby="research-tab-chat"
            hidden={tab !== 'chat'}
          >
            {isRemote ? (
              remoteNote
            ) : (
              <ResearchChatPanel
                onAiDraft={onAiDraft}
                onCompile={onCompile}
                incomingSelection={
                  pendingResearchSelection?.projectRoot === projectRoot
                    ? pendingResearchSelection
                    : null
                }
                onIncomingSelectionConsumed={(token) =>
                  useProjectStore.getState().consumeResearchSelection(token)
                }
                incomingReference={
                  pendingChatReference?.projectRoot === projectRoot
                    ? {
                        token: pendingChatReference.token,
                        projectRoot: pendingChatReference.projectRoot,
                        payload: pendingChatReference.payload
                      }
                    : null
                }
                onIncomingReferenceConsumed={(token) =>
                  useProjectStore.getState().consumeChatReference(token)
                }
                incomingPrompt={
                  pendingChatPrompt?.projectRoot === projectRoot ? pendingChatPrompt : null
                }
                onIncomingPromptConsumed={(token) =>
                  useProjectStore.getState().consumeChatPrompt(token)
                }
              />
            )}
          </div>
        )}
        {mountedTabs.has('notes') && (
          <div
            id="research-tabpanel-notes"
            className="research-panel-view"
            role="tabpanel"
            aria-labelledby="research-tab-notes"
            hidden={tab !== 'notes'}
          >
            <NotesPanel />
          </div>
        )}
        {mountedTabs.has('profile') && (
          <div
            id="research-tabpanel-profile"
            className="research-panel-view"
            role="tabpanel"
            aria-labelledby="research-tab-profile"
            hidden={tab !== 'profile'}
          >
            {isRemote ? remoteNote : <ResearchProfilePanel />}
          </div>
        )}
        {mountedTabs.has('problems') && (
          <div
            id="research-tabpanel-problems"
            className="research-panel-view"
            role="tabpanel"
            aria-labelledby="research-tab-problems"
            hidden={tab !== 'problems'}
          >
            <LogPanel
              onCompile={onCompile}
              onFixWithChat={(prompt) => useProjectStore.getState().queueChatPrompt(prompt)}
              onFixWithCli={openRepairCli}
              cliName={repairCliName}
            />
          </div>
        )}
      </div>
    </aside>
  )
}
