import { useProjectStore } from '../store/useProjectStore'
import { searchProjectFiles } from '../services/projectIndex'
import { openProjectFile } from '../services/quickOpen'
import type { ShortcutBinding } from '../../shared/appCommandManifest'
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ContentSearch } from './ContentSearch'
import { PaletteHeader, type PaletteMode } from './PaletteHeader'
import { usePaletteDialog } from './ui/usePaletteDialog'
import { ICON_SIZE } from './ui/IconSystem'
import { CornerDownLeft, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppCommandId } from '../../shared/types'
import {
  createCommandSearchEntries,
  formatCommandShortcut,
  searchCommandEntries,
  type CommandAvailabilityContext
} from '../services/commandSearch'
import './CommandPalette.css'

export { formatCommandShortcut } from '../services/commandSearch'

interface PaletteEntry {
  command: { id: string; group: string; shortcut?: ShortcutBinding }
  label: string
  groupLabel: string
  enabled: boolean
  unavailableLabel?: string
  commandId?: AppCommandId
  filePath?: string
}

interface CommandPaletteProps {
  mode?: PaletteMode
  onModeChange?: (mode: PaletteMode) => void
  isOpen: boolean
  onClose: () => void
  onRunCommand: (command: AppCommandId) => void
  context?: CommandPaletteContext
}

export type CommandPaletteContext = CommandAvailabilityContext

const DEFAULT_CONTEXT: CommandPaletteContext = Object.freeze({
  document: true,
  pdf: true,
  project: true
})

export function CommandPalette(props: CommandPaletteProps) {
  if (props.mode !== 'content') return <ListPalette {...props} />
  return props.isOpen ? (
    <ContentSearch onModeChange={props.onModeChange} onClose={props.onClose} />
  ) : null
}

function ListPalette({
  isOpen,
  mode = 'commands',
  onModeChange,
  onClose,
  onRunCommand,
  context = DEFAULT_CONTEXT
}: CommandPaletteProps) {
  const { t } = useTranslation()
  const projectRoot = useProjectStore((state) => state.projectRoot)
  const projectIndex = useProjectStore((state) => state.projectIndex)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const hintId = useId()
  const statusId = useId()
  const listboxId = useId()

  const commands = useMemo(() => createCommandSearchEntries(t, context), [context, t])

  const filteredCommands: PaletteEntry[] = useMemo(() => {
    if (mode === 'commands')
      return searchCommandEntries(commands, query).map((entry) => ({
        ...entry,
        commandId: entry.command.id
      }))
    const entries = projectIndex?.root === projectRoot ? projectIndex.entries : []
    const files = query.trim()
      ? searchProjectFiles(entries, query)
      : entries.filter((entry) => entry.type === 'file').slice(0, 50)
    return files.map((file) => ({
      command: { id: file.path, group: 'file' },
      filePath: file.path,
      label: file.relativePath,
      groupLabel: t('localSearch.files'),
      enabled: true
    }))
  }, [commands, query, mode, projectIndex, projectRoot, t])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, mode, projectRoot])

  usePaletteDialog(isOpen, dialogRef, inputRef, onClose)

  useEffect(() => {
    if (!isOpen) return
    setQuery('')
    setActiveIndex(0)
    inputRef.current?.focus()
  }, [isOpen, mode, projectRoot])

  useEffect(() => {
    if (activeIndex < filteredCommands.length) return
    setActiveIndex(Math.max(0, filteredCommands.length - 1))
  }, [activeIndex, filteredCommands.length])

  useEffect(() => {
    if (!isOpen || !filteredCommands[activeIndex]) return
    const option = document.getElementById(`${listboxId}-option-${activeIndex}`)
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, filteredCommands, isOpen, listboxId])

  if (!isOpen) return null

  const activeOptionId = filteredCommands[activeIndex]
    ? `${listboxId}-option-${activeIndex}`
    : undefined

  const execute = (entry: PaletteEntry): void => {
    if (!entry.enabled) return
    onClose()
    if (entry.commandId) onRunCommand(entry.commandId)
    else if (entry.filePath) void openProjectFile(entry.filePath)
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (filteredCommands.length === 0) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (index + 1) % filteredCommands.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (index - 1 + filteredCommands.length) % filteredCommands.length)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(filteredCommands.length - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const selected = filteredCommands[activeIndex]
      if (selected) execute(selected)
    }
  }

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
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hintId}
        tabIndex={-1}
      >
        <PaletteHeader
          titleId={titleId}
          mode={mode}
          onModeChange={onModeChange}
          onClose={onClose}
        />
        <div className="command-palette-search">
          <Search size={ICON_SIZE.control} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-describedby={statusId}
            aria-label={t(mode === 'files' ? 'localSearch.files' : 'commandPalette.searchLabel')}
            placeholder={t(
              mode === 'files' ? 'localSearch.filePlaceholder' : 'commandPalette.placeholder'
            )}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            autoComplete="off"
            spellCheck="false"
          />
          <span
            id={statusId}
            className="command-palette-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {filteredCommands.length > 0
              ? t('localSearch.resultCount', { count: filteredCommands.length })
              : t('commandPalette.noResults')}
          </span>
        </div>

        <div className="command-palette-results">
          <ul
            id={listboxId}
            className="command-palette-list"
            role="listbox"
            aria-label={t('commandPalette.resultsLabel')}
          >
            {filteredCommands.map((entry, index) => {
              const previous = filteredCommands[index - 1]
              const showGroup = !previous || previous.command.group !== entry.command.group
              const shortcut =
                entry.command.shortcut !== undefined
                  ? formatCommandShortcut(entry.command.shortcut)
                  : undefined
              const optionId = `${listboxId}-option-${index}`
              const unavailableId = `${optionId}-unavailable`

              return (
                <Fragment key={entry.command.id}>
                  {showGroup && (
                    <li className="command-palette-group" role="presentation">
                      {entry.groupLabel}
                    </li>
                  )}
                  <li
                    id={optionId}
                    className={`command-palette-option${activeIndex === index ? ' active' : ''}${entry.enabled ? '' : ' disabled'}`}
                    role="option"
                    aria-label={entry.label}
                    aria-selected={activeIndex === index}
                    aria-disabled={!entry.enabled}
                    aria-describedby={entry.enabled ? undefined : unavailableId}
                    onMouseMove={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => execute(entry)}
                  >
                    <span className="command-palette-option-label">{entry.label}</span>
                    <span className="command-palette-option-meta">
                      {!entry.enabled && entry.unavailableLabel && (
                        <span id={unavailableId} className="command-palette-unavailable">
                          {entry.unavailableLabel}
                        </span>
                      )}
                      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
                    </span>
                  </li>
                </Fragment>
              )
            })}
          </ul>
          {filteredCommands.length === 0 && (
            <p className="command-palette-empty">{t('commandPalette.noResults')}</p>
          )}
        </div>

        <p id={hintId} className="command-palette-hint">
          <CornerDownLeft size={ICON_SIZE.micro} aria-hidden="true" />
          {t('commandPalette.hint')}
        </p>
      </div>
    </div>
  )
}
