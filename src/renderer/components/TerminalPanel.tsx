import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, ExternalLink, RotateCcw, X } from 'lucide-react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import '../styles/terminal.css'
import { describeNativeError } from '../services/nativeErrors'
import { beginPaneResize } from '../services/paneResizeGesture'
import { openExternalTerminal } from '../services/projectTerminal'
import { useProjectStore } from '../store/useProjectStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { ICON_SIZE } from './ui/IconSystem'

const DEFAULT_HEIGHT = 260
const MIN_HEIGHT = 96
const KEYBOARD_STEP = 24
/** Output is reported in batches this large. The shell waits at about 1 MB. */
const ACKNOWLEDGE_BYTES = 128 * 1024

function readTheme(): ITheme {
  const styles = getComputedStyle(document.documentElement)
  const color = (name: string): string => styles.getPropertyValue(name).trim()
  return {
    background: color('--bg-primary'),
    foreground: color('--text-primary'),
    cursor: color('--text-primary'),
    cursorAccent: color('--bg-primary'),
    selectionBackground: color('--synctex-bg')
  }
}

/** Ctrl+C belongs to the shell, so copying takes Shift, as in other terminals. */
function handleClipboardKey(terminal: Terminal, event: globalThis.KeyboardEvent): boolean {
  if (!event.ctrlKey || event.altKey || event.metaKey) return true
  if (event.shiftKey && event.code === 'KeyC') {
    event.preventDefault()
    if (event.type === 'keydown' && terminal.hasSelection()) {
      void navigator.clipboard.writeText(terminal.getSelection()).catch(() => {})
    }
    return false
  }
  // Left to the browser, which pastes.
  return !(event.code === 'KeyV' && (event.shiftKey || navigator.platform.startsWith('Win')))
}

/** Connects a terminal view to a new shell. Returns the function that ends both. */
function startShell(
  container: HTMLElement,
  onEnd: (error?: unknown) => void
): { terminal: Terminal; dispose: () => void } {
  const terminal = new Terminal({
    fontFamily: getComputedStyle(container).fontFamily,
    fontSize: useSettingsStore.getState().settings.fontSize,
    // The palette is made for dark backgrounds; this keeps it legible on light ones.
    minimumContrastRatio: 4.5,
    scrollback: 5000,
    theme: readTheme(),
    linkHandler: { activate: (_event, uri) => void window.api.openExternal(uri) }
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  terminal.open(container)
  terminal.attachCustomKeyEventHandler((event) => handleClipboardKey(terminal, event))
  fit.fit()

  let disposed = false
  let shell: number | null = null
  let input = ''
  let sending = false
  let drawn = 0

  // One write at a time keeps the typed order.
  const send = async (): Promise<void> => {
    if (sending || shell === null) return
    sending = true
    try {
      while (input && !disposed) {
        const data = input
        input = ''
        await window.api.terminalWrite(shell, data)
      }
    } catch (error) {
      if (!disposed) terminal.write(`\r\n${describeNativeError(error)}\r\n`)
    } finally {
      sending = false
    }
  }
  const resize = (): void => {
    if (shell !== null) {
      void window.api.terminalResize(shell, terminal.cols, terminal.rows).catch(() => {})
    }
  }

  terminal.onData((data) => {
    input += data
    void send()
  })
  terminal.onResize(resize)

  void window.api
    .terminalOpen(
      terminal.cols,
      terminal.rows,
      (bytes) => {
        if (disposed) return
        terminal.write(bytes, () => {
          drawn += bytes.length
          if (shell === null || drawn < ACKNOWLEDGE_BYTES) return
          void window.api.terminalAcknowledge(shell, drawn).catch(() => {})
          drawn = 0
        })
      },
      () => {
        if (!disposed) onEnd()
      }
    )
    .then((id) => {
      if (disposed) {
        void window.api.terminalClose(id).catch(() => {})
        return
      }
      shell = id
      resize()
      void send()
    })
    .catch((error: unknown) => {
      if (!disposed) onEnd(error)
    })

  const observer = new ResizeObserver(() => {
    // A hidden panel has no size, and the shell keeps its last one.
    if (container.clientHeight > 0) fit.fit()
  })
  observer.observe(container)
  const themeObserver = new MutationObserver(() => {
    terminal.options.theme = readTheme()
  })
  themeObserver.observe(document.documentElement, { attributeFilter: ['data-theme'] })

  return {
    terminal,
    dispose: () => {
      disposed = true
      observer.disconnect()
      themeObserver.disconnect()
      terminal.dispose()
      if (shell !== null) void window.api.terminalClose(shell).catch(() => {})
    }
  }
}

/** A shell in the project folder. Hiding the panel leaves its programs running. */
export default function TerminalPanel() {
  const { t } = useTranslation()
  const visible = useProjectStore((state) => state.terminal === 'open')
  const host = useProjectStore((state) => state.projectRemoteHost)
  const fontSize = useSettingsStore((state) => state.settings.fontSize)
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const [run, setRun] = useState(0)
  const [ended, setEnded] = useState(false)
  const [height, setHeight] = useState(DEFAULT_HEIGHT)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    setEnded(false)
    const shell = startShell(container, (error) => {
      if (error) shell.terminal.write(describeNativeError(error))
      setEnded(true)
    })
    terminalRef.current = shell.terminal
    shell.terminal.focus()
    return () => {
      terminalRef.current = null
      shell.dispose()
    }
  }, [run])

  useEffect(() => {
    if (visible) terminalRef.current?.focus()
  }, [visible])

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.fontSize = fontSize
  }, [fontSize])

  const startResize = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const handle = event.currentTarget
      const startY = event.clientY
      const endGesture = beginPaneResize()
      handle.setPointerCapture(event.pointerId)
      handle.onpointermove = (move) =>
        setHeight(Math.max(MIN_HEIGHT, height + startY - move.clientY))
      handle.onlostpointercapture = () => {
        handle.onpointermove = null
        handle.onlostpointercapture = null
        endGesture()
      }
    },
    [height]
  )

  const resizeWithKeyboard = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const change = event.key === 'ArrowUp' ? KEYBOARD_STEP : -KEYBOARD_STEP
    setHeight((current) => Math.max(MIN_HEIGHT, current + change))
  }

  const externalLabel = t(host ? 'fileTree.copySshCommand' : 'terminal.openExternal')
  const ExternalIcon = host ? Copy : ExternalLink

  return (
    <section
      className="terminal-panel"
      aria-label={t('terminal.title')}
      hidden={!visible}
      style={{ height }}
    >
      <div
        className="terminal-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label={t('terminal.resize')}
        aria-orientation="horizontal"
        aria-valuemin={MIN_HEIGHT}
        aria-valuenow={height}
        onPointerDown={startResize}
        onKeyDown={resizeWithKeyboard}
      />
      <div className="terminal-header">
        <span className="terminal-title">
          {t('terminal.title')}
          {host && ` · ${host}`}
        </span>
        <span role="status">{ended && t('terminal.ended')}</span>
        <button
          type="button"
          className="file-tree-header-btn"
          onClick={() => void openExternalTerminal()}
          title={externalLabel}
          aria-label={externalLabel}
        >
          <ExternalIcon size={ICON_SIZE.compact} />
        </button>
        <button
          type="button"
          className="file-tree-header-btn"
          onClick={() => setRun((current) => current + 1)}
          title={t('terminal.restart')}
          aria-label={t('terminal.restart')}
        >
          <RotateCcw size={ICON_SIZE.compact} />
        </button>
        <button
          type="button"
          className="file-tree-header-btn"
          onClick={() => useProjectStore.getState().toggleTerminal()}
          title={t('terminal.hide')}
          aria-label={t('terminal.hide')}
        >
          <X size={ICON_SIZE.compact} />
        </button>
      </div>
      <div className="terminal-screen" ref={containerRef} />
    </section>
  )
}
