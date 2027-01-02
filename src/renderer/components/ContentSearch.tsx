import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { CaseSensitive, CornerDownLeft, LoaderCircle, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectSearchResult } from '../../shared/types'
import {
  isSearchable,
  openSearchMatch,
  searchProjectContent,
  stopProjectSearch
} from '../services/contentSearch'
import { describeNativeError } from '../services/nativeErrors'
import { useProjectStore } from '../store/useProjectStore'
import { PaletteHeader, type PaletteMode } from './PaletteHeader'
import { ICON_SIZE } from './ui/IconSystem'
import { usePaletteDialog } from './ui/usePaletteDialog'

const SEARCH_DELAY_MS = 250

/** Kept after closing, so the next match is one shortcut away. */
let remembered = { root: '', query: '', matchCase: false }

interface ContentSearchProps {
  onModeChange?: (mode: PaletteMode) => void
  onClose: () => void
}

export function ContentSearch({ onModeChange, onClose }: ContentSearchProps) {
  const { t } = useTranslation()
  const projectRoot = useProjectStore((state) => state.projectRoot) ?? ''
  const [query, setQuery] = useState(remembered.root === projectRoot ? remembered.query : '')
  const [matchCase, setMatchCase] = useState(remembered.matchCase)
  const [result, setResult] = useState<ProjectSearchResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [isSearching, setIsSearching] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const id = useId()
  const titleId = `${id}-title`
  const statusId = `${id}-status`
  const listboxId = `${id}-results`
  usePaletteDialog(true, dialogRef, inputRef, onClose)

  useEffect(() => {
    remembered = { root: projectRoot, query, matchCase }
    setError(null)
    setActiveIndex(0)
    if (!projectRoot || !isSearchable(query)) {
      setResult(null)
      setIsSearching(false)
      return
    }
    setIsSearching(true)
    let current = true
    let started = false
    const timer = setTimeout(() => {
      started = true
      searchProjectContent(query, matchCase)
        .then((found) => {
          if (!current) return
          setResult(found)
          setActiveIndex(0)
        })
        .catch((reason: unknown) => {
          if (!current) return
          setResult(null)
          setError(reason)
        })
        .finally(() => {
          started = false
          if (current) setIsSearching(false)
        })
    }, SEARCH_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
      if (started) stopProjectSearch()
    }
  }, [matchCase, projectRoot, query])

  const matches = useMemo(
    () => (result?.files ?? []).flatMap((file) => file.matches.map((match) => ({ file, match }))),
    [result]
  )

  useEffect(() => {
    const option = document.getElementById(`${listboxId}-${activeIndex}`)
    if (typeof option?.scrollIntoView === 'function') option.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, listboxId, matches])

  const open = (index: number): void => {
    const selected = matches[index]
    // Results of the previous text stay visible while a new search runs.
    if (!selected || isSearching) return
    onClose()
    void openSearchMatch(selected.file.path, selected.match)
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    // Enter that finishes a Korean or Chinese syllable is not a choice.
    if (event.nativeEvent.isComposing || matches.length === 0) return
    if (event.key === 'ArrowDown') setActiveIndex((index) => (index + 1) % matches.length)
    else if (event.key === 'ArrowUp')
      setActiveIndex((index) => (index - 1 + matches.length) % matches.length)
    else if (event.key === 'Enter') open(activeIndex)
    else return
    event.preventDefault()
  }

  const status = error
    ? t('contentSearch.failed', { reason: describeNativeError(error) })
    : isSearching
      ? t('contentSearch.searching')
      : !result
        ? t('contentSearch.prompt')
        : matches.length === 0
          ? t('commandPalette.noResults')
          : t('contentSearch.summary', { count: matches.length, files: result.files.length })
  const notes =
    result && !isSearching
      ? [
          result.truncated && t('contentSearch.truncated'),
          result.skippedLargeFiles > 0 &&
            t('contentSearch.skippedLarge', { count: result.skippedLargeFiles })
        ].filter(Boolean)
      : []

  return (
    <div
      className="command-palette-overlay"
      role="presentation"
      data-app-overlay-owner="commandPalette"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="command-palette content-search"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <PaletteHeader
          titleId={titleId}
          mode="content"
          onModeChange={onModeChange}
          onClose={onClose}
        />
        <div className="command-palette-search">
          {isSearching ? (
            <LoaderCircle className="spin" size={ICON_SIZE.control} aria-hidden="true" />
          ) : (
            <Search size={ICON_SIZE.control} aria-hidden="true" />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={matches[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
            aria-describedby={statusId}
            aria-label={t('commandPalette.commands.project_search')}
            placeholder={t('contentSearch.placeholder')}
            value={query}
            maxLength={256}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            autoComplete="off"
            spellCheck="false"
          />
          <button
            type="button"
            className="content-search-case"
            aria-pressed={matchCase}
            aria-label={t('contentSearch.matchCase')}
            title={t('contentSearch.matchCase')}
            onClick={() => setMatchCase(!matchCase)}
          >
            <CaseSensitive size={ICON_SIZE.control} aria-hidden="true" />
          </button>
        </div>

        <div className="command-palette-results">
          <ul
            id={listboxId}
            className="command-palette-list"
            role="listbox"
            aria-label={t('commandPalette.resultsLabel')}
          >
            {matches.map(({ file, match }, index) => (
              <Fragment key={`${file.path}:${match.line}`}>
                {matches[index - 1]?.file !== file && (
                  <li className="content-search-file" role="presentation" title={file.path}>
                    {file.relativePath}
                  </li>
                )}
                <li
                  id={`${listboxId}-${index}`}
                  className={`command-palette-option content-search-match${activeIndex === index ? ' active' : ''}`}
                  role="option"
                  aria-selected={activeIndex === index}
                  aria-label={`${file.relativePath}:${match.line} ${match.before}${match.matched}${match.after}`}
                  onMouseMove={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => open(index)}
                >
                  <span className="content-search-line">{match.line}</span>
                  <code>
                    {match.before}
                    <mark>{match.matched}</mark>
                    {match.after}
                  </code>
                </li>
              </Fragment>
            ))}
          </ul>
          {matches.length === 0 && <p className="command-palette-empty">{status}</p>}
        </div>

        <p className="command-palette-hint content-search-hint">
          <span id={statusId} role="status" aria-live="polite">
            {[matches.length > 0 ? status : '', ...notes].filter(Boolean).join(' · ')}
          </span>
          <CornerDownLeft size={ICON_SIZE.micro} aria-hidden="true" />
          {t('commandPalette.hint')}
        </p>
      </div>
    </div>
  )
}
