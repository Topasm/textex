import { useCallback, useEffect, useRef } from 'react'
import type { MutableRefObject } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { useSettingsStore } from '../../store/useSettingsStore'
import { isFeatureEnabled } from '../../utils/featureFlags'
import { useEditorStore } from '../../store/useEditorStore'
import { isProseDocument } from '../../../shared/documentLanguage'

type MonacoInstance = typeof import('monaco-editor')

interface UseSpellingParams {
  enabled: boolean
  editorRef: MutableRefObject<monacoEditor.IStandaloneCodeEditor | null>
  monacoRef: MutableRefObject<MonacoInstance | null>
}

interface WordInfo {
  word: string
  line: number
  col: number
}

/**
 * Extract words from a single line of LaTeX text, stripping commands and math.
 */
function extractWordsFromLine(line: string, lineNumber: number): WordInfo[] {
  const words: WordInfo[] = []
  // Strip comments
  const commentIdx = line.indexOf('%')
  let cleaned = commentIdx >= 0 ? line.substring(0, commentIdx) : line
  // Strip LaTeX commands
  cleaned = cleaned.replace(/\\[a-zA-Z]+(\[[^\]]*\])?(\{[^}]*\})?/g, (m) => ' '.repeat(m.length))
  // Strip inline math
  cleaned = cleaned.replace(/\$[^$]*\$/g, (m) => ' '.repeat(m.length))

  const wordRegex = /[a-zA-Z']+/g
  let match: RegExpExecArray | null
  while ((match = wordRegex.exec(cleaned)) !== null) {
    if (match[0].length >= 2) {
      words.push({ word: match[0], line: lineNumber, col: match.index + 1 })
    }
  }
  return words
}

/**
 * Compares two versions of a document line by line.
 *
 * Lines are matched from both ends, so inserting or deleting lines leaves
 * everything below the edit untouched. `carried` maps a previous 1-based line
 * number to its current one, or null when that line has to be checked again.
 */
function diffLines(
  previous: string[],
  current: string[]
): { changed: number[]; carried: (lineNumber: number) => number | null } {
  const shared = Math.min(previous.length, current.length)
  let prefix = 0
  while (prefix < shared && previous[prefix] === current[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < shared - prefix &&
    previous[previous.length - 1 - suffix] === current[current.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const shift = current.length - previous.length
  const changed = new Set<number>()
  for (let index = prefix; index < current.length - suffix; index += 1) {
    // With no lines added or removed, separate edits are still told apart.
    if (shift !== 0 || previous[index] !== current[index]) changed.add(index)
  }
  return {
    changed: [...changed],
    carried: (lineNumber) => {
      const index = lineNumber - 1
      if (index >= previous.length - suffix) return lineNumber + shift
      if (index < prefix) return lineNumber
      return shift === 0 && !changed.has(index) ? lineNumber : null
    }
  }
}

/** Lazy initialization: skip spell check until first content edit after mount. */
let spellCheckInitialized = false

export function useSpelling({ enabled, editorRef, monacoRef }: UseSpellingParams): {
  runSpellCheck: () => Promise<void>
} {
  const spellTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Cache of previous spell check results per line for incremental checking
  const prevLinesRef = useRef<string[]>([])
  const prevMarkersRef = useRef<Map<number, monacoEditor.IMarkerData[]>>(new Map())
  // Track if this is the initial mount to defer first spell check
  const mountedRef = useRef(false)

  const runSpellCheck = useCallback(async (): Promise<void> => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco) return

    const model = editor.getModel()
    if (!model) return

    if (
      !isFeatureEnabled(useSettingsStore.getState().settings, 'spellcheck') ||
      !isProseDocument(useEditorStore.getState().filePath)
    ) {
      const existing = monaco.editor.getModelMarkers({ owner: 'spellcheck' })
      if (existing.length > 0) {
        monaco.editor.setModelMarkers(model, 'spellcheck', [])
      }
      prevLinesRef.current = []
      prevMarkersRef.current.clear()
      return
    }

    const text = model.getValue()
    const modelVersion = model.getVersionId()
    const lines = text.split('\n')
    const prevLines = prevLinesRef.current

    const { changed, carried } = diffLines(prevLines, lines)
    if (changed.length === 0 && lines.length === prevLines.length) return

    // Markers of untouched lines move with their line instead of being rechecked.
    const nextMarkers = new Map<number, monacoEditor.IMarkerData[]>()
    for (const [lineNumber, markers] of prevMarkersRef.current) {
      const nextLineNumber = carried(lineNumber)
      if (nextLineNumber === null) continue
      nextMarkers.set(
        nextLineNumber,
        nextLineNumber === lineNumber
          ? markers
          : markers.map((marker) => ({
              ...marker,
              startLineNumber: nextLineNumber,
              endLineNumber: nextLineNumber
            }))
      )
    }

    // The cache is committed only with the markers that match it, so a result
    // dropped as stale or failed leaves its lines to be checked again.
    const publish = (): void => {
      prevLinesRef.current = lines
      prevMarkersRef.current = nextMarkers
      monaco.editor.setModelMarkers(model, 'spellcheck', Array.from(nextMarkers.values()).flat())
    }

    const wordsByLine = changed
      .map((index) => extractWordsFromLine(lines[index], index + 1))
      .filter((words) => words.length > 0)
    if (wordsByLine.length === 0) {
      publish()
      return
    }

    try {
      // Deduplicate words before sending to the spell checker
      const uniqueWordTexts = [...new Set(wordsByLine.flatMap((words) => words.map((w) => w.word)))]
      const misspelled = await window.api.spellCheck(uniqueWordTexts)
      if (editor.getModel() !== model || model.getVersionId() !== modelVersion) return
      const misspelledSet = new Set(misspelled.map((w) => w.toLowerCase()))

      for (const words of wordsByLine) {
        const lineMarkers: monacoEditor.IMarkerData[] = words
          .filter((w) => misspelledSet.has(w.word.toLowerCase()))
          .map((w) => ({
            severity: monaco.MarkerSeverity.Info,
            startLineNumber: w.line,
            startColumn: w.col,
            endLineNumber: w.line,
            endColumn: w.col + w.word.length,
            message: `"${w.word}" may be misspelled`,
            source: 'spellcheck'
          }))
        if (lineMarkers.length > 0) nextMarkers.set(words[0].line, lineMarkers)
      }
      publish()
    } catch {
      // ignore spell check errors
    }
  }, [editorRef, monacoRef])

  // Handle enabled toggle and initial mount only.
  // Content-change scheduling is handled by useContentChangeCoordinator in EditorPane.
  useEffect(() => {
    if (!enabled) {
      void runSpellCheck()
      return
    }

    // Defer initial spell check until after first render using requestIdleCallback
    if (!mountedRef.current) {
      mountedRef.current = true
      if (!spellCheckInitialized) {
        spellCheckInitialized = true
        const idleId =
          typeof requestIdleCallback !== 'undefined'
            ? requestIdleCallback(() => {
                void runSpellCheck()
              })
            : (setTimeout(() => {
                void runSpellCheck()
              }, 1000) as unknown as number)
        return () => {
          if (typeof cancelIdleCallback !== 'undefined') {
            cancelIdleCallback(idleId)
          } else {
            clearTimeout(idleId)
          }
        }
      }
    }
  }, [enabled, runSpellCheck])

  // Cleanup markers on unmount
  useEffect(() => {
    const monacoInstance = monacoRef.current
    const editorInstance = editorRef.current
    const timerId = spellTimerRef.current
    return () => {
      clearTimeout(timerId)
      if (monacoInstance && editorInstance) {
        const model = editorInstance.getModel()
        if (model) {
          monacoInstance.editor.setModelMarkers(model, 'spellcheck', [])
        }
      }
      prevLinesRef.current = []
      prevMarkersRef.current = new Map()
    }
  }, [editorRef, monacoRef])

  return { runSpellCheck }
}
