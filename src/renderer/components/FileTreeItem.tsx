import { useFileTreeMenu } from './ui/useFileTreeMenu'
import { useState, useCallback, useRef, useEffect } from 'react'
import type { ReactNode } from 'react'
import {
  BookOpenText,
  ChevronRight,
  File,
  FileCode2,
  FileCog,
  FileImage,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  PencilLine,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n'
import { useEditorStore } from '../store/useEditorStore'
import { logError } from '../utils/errorMessage'
import { isImageFile } from '../utils/imageExtensions'
import { ImagePreviewTooltip } from './ImagePreviewTooltip'
import type { DirectoryEntry, GitFileStatus } from '../../shared/types'
import { ICON_SIZE } from './ui/IconSystem'
import { useNotificationStore } from '../store/useNotificationStore'
import { deleteFileTreeEntry, renameFileTreeEntry } from '../services/fileTreeActions'
import { insertFigure, isPreviewableAsset } from '../services/assetPreview'
import { describeNativeError } from '../services/nativeErrors'
import { openProjectFile } from '../services/quickOpen'
import { getGitFileDecoration } from '../utils/gitStatus'
import { useUiStore } from '../store/useUiStore'

function iconWrapper(kind: string, Icon: LucideIcon): ReactNode {
  return (
    <span className={`file-tree-icon file-tree-icon-${kind}`} aria-hidden="true">
      <Icon size={ICON_SIZE.compact} />
    </span>
  )
}

function DisclosureIcon({ expanded }: { expanded: boolean }) {
  return (
    <ChevronRight
      className={`file-tree-disclosure-icon${expanded ? ' expanded' : ''}`}
      size={ICON_SIZE.micro}
    />
  )
}

export function getFileIcon(
  name: string,
  type: 'file' | 'directory',
  expanded?: boolean
): ReactNode {
  if (type === 'directory') {
    return expanded ? iconWrapper('folder-open', FolderOpen) : iconWrapper('folder', Folder)
  }
  const ext = name.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'tex':
      return iconWrapper('tex', FileCode2)
    case 'bib':
      return iconWrapper('bib', BookOpenText)
    case 'sty':
    case 'cls':
      return iconWrapper('style', FileCog)
    case 'pdf':
      return iconWrapper('pdf', FileText)
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'svg':
      return iconWrapper('image', FileImage)
    default:
      return iconWrapper('file', File)
  }
}

interface InlineInputProps {
  depth: number
  icon: ReactNode
  initialValue?: string
  onSubmit: (name: string) => void
  onCancel: () => void
}

export function InlineInput({
  depth,
  icon,
  initialValue = '',
  onSubmit,
  onCancel
}: InlineInputProps) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(initialValue)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const trimmed = value.trim()
      if (trimmed) onSubmit(trimmed)
      else onCancel()
    } else if (e.key === 'Escape') {
      onCancel()
    }
  }

  return (
    <div
      className="file-tree-item file-tree-inline-input"
      style={{ paddingLeft: `${8 + depth * 16}px` }}
    >
      {icon}
      <input
        ref={inputRef}
        className="file-tree-name-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={onCancel}
        placeholder={t('fileTree.namePlaceholder')}
      />
    </div>
  )
}

function notifyFileTreeWarning(message: string): void {
  useNotificationStore.getState().pushNotification({ message, tone: 'warning' })
}

export function notifyFileTreeError(
  action: 'createFailed' | 'renameFailed' | 'deleteFailed',
  name: string,
  error: unknown
): void {
  logError(`FileTree:${action}`, error)
  useNotificationStore.getState().pushNotification({
    message: i18n.t(`fileTree.${action}`, { name, reason: describeNativeError(error) }),
    tone: 'error'
  })
}

/** The row for what the editor area shows, which can be a preview. */
function useIsShownFile(filePath: string): boolean {
  const previewed = useUiStore((state) => state.previewAssetPath)
  const isActive = useEditorStore((state) => state.activeFilePath === filePath)
  return previewed === null ? isActive : previewed === filePath
}

interface FileTreeItemProps {
  entry: DirectoryEntry
  /** Path from the project root when the tree is built from the index. */
  treePath?: string
  depth: number
  /** Fixed height for virtualized rows. */
  height?: number
  expanded: boolean
  gitFiles?: GitFileStatus[]
  onToggle: () => void | Promise<void>
  onCreate: (kind: 'file' | 'folder') => void
  onRenamed: (destination: string) => void | Promise<void>
  onDeleted: () => void | Promise<void>
}

/** One file or folder: its name, menu, actions, and inline rename. */
export function FileTreeItem({
  entry,
  treePath,
  depth,
  height,
  expanded,
  gitFiles,
  onToggle,
  onCreate,
  onRenamed,
  onDeleted
}: FileTreeItemProps) {
  const { t } = useTranslation()
  const [renaming, setRenaming] = useState(false)
  const [hoverPreview, setHoverPreview] = useState<DOMRect | null>(null)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const itemRef = useRef<HTMLDivElement>(null)
  const isShown = useIsShownFile(entry.path)
  const isImage = entry.type === 'file' && isImageFile(entry.name)

  const handleClick = useCallback(async () => {
    if (entry.type === 'directory') {
      onToggle()
      return
    }
    await openProjectFile(entry.path)
  }, [entry, onToggle])

  const handleRename = useCallback(
    async (name: string) => {
      setRenaming(false)
      try {
        const result = await renameFileTreeEntry(entry, name)
        if (result.status === 'invalid-name') notifyFileTreeWarning(t('fileTree.invalidName'))
        else if (result.status === 'dirty-documents')
          notifyFileTreeWarning(t('fileTree.saveBeforeRename'))
        else if (result.status === 'renamed') await onRenamed(result.destination)
      } catch (error) {
        notifyFileTreeError('renameFailed', entry.name, error)
      }
    },
    [entry, onRenamed, t]
  )

  const handleDelete = useCallback(
    async (event?: React.MouseEvent) => {
      event?.stopPropagation()
      try {
        const result = await deleteFileTreeEntry(entry, () =>
          window.confirm(t('fileTree.confirmDelete', { name: entry.name }))
        )
        if (result.status === 'dirty-documents')
          notifyFileTreeWarning(t('fileTree.saveBeforeDelete'))
        else if (result.status === 'deleted') await onDeleted()
      } catch (error) {
        notifyFileTreeError('deleteFailed', entry.name, error)
      }
    },
    [entry, onDeleted, t]
  )

  const handleMouseEnter = useCallback(() => {
    if (!isImage) return
    hoverTimerRef.current = setTimeout(() => {
      if (itemRef.current) setHoverPreview(itemRef.current.getBoundingClientRect())
    }, 300)
  }, [isImage])

  const handleMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = null
    setHoverPreview(null)
  }, [])

  useEffect(
    () => () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    },
    []
  )

  const fileMenu = useFileTreeMenu(entry, {
    create: (kind) => onCreate(kind),
    rename: () => setRenaming(true),
    delete: () => handleDelete(),
    activate: handleClick,
    ...(entry.type === 'file' && isPreviewableAsset(entry.name)
      ? { insertFigure: () => void insertFigure(entry.path) }
      : {})
  })

  if (renaming) {
    return (
      <InlineInput
        depth={depth}
        icon={getFileIcon(entry.name, entry.type, expanded)}
        initialValue={entry.name}
        onSubmit={handleRename}
        onCancel={() => setRenaming(false)}
      />
    )
  }

  const gitDeco = entry.type === 'file' ? getGitFileDecoration(entry.path, gitFiles) : null
  return (
    <>
      <div
        ref={itemRef}
        data-file-tree-path={treePath}
        className={`file-tree-item${isShown ? ' selected' : ''}${isImage ? ' draggable-image' : ''}${entry.type === 'directory' ? ' is-directory' : ''}`}
        style={{ paddingLeft: `${8 + depth * 16}px`, height }}
        onClick={() => void handleClick()}
        onContextMenu={fileMenu.onContextMenu}
        onKeyDown={fileMenu.onKeyDown}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={isShown}
        aria-expanded={entry.type === 'directory' ? expanded : undefined}
        aria-label={gitDeco ? `${entry.name}, ${gitDeco.label}` : entry.name}
        tabIndex={-1}
        aria-haspopup="menu"
        draggable={isImage}
        onDragStart={(event) => {
          if (!isImage) return
          event.dataTransfer.setData('application/x-textex-image-path', entry.path)
          event.dataTransfer.effectAllowed = 'copy'
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {entry.type === 'directory' ? (
          <button
            className={`file-tree-disclosure${expanded ? ' expanded' : ''}`}
            onClick={(event) => {
              event.stopPropagation()
              onToggle()
            }}
            aria-label={expanded ? t('fileTree.collapseFolder') : t('fileTree.expandFolder')}
            tabIndex={-1}
          >
            <DisclosureIcon expanded={expanded} />
          </button>
        ) : (
          <span className="file-tree-disclosure-spacer" aria-hidden="true" />
        )}
        {getFileIcon(entry.name, entry.type, expanded)}
        <span className="file-tree-name" title={entry.name}>
          {entry.name}
        </span>
        <span className="file-tree-actions">
          {entry.type === 'directory' && (
            <>
              <button
                className="file-tree-action-btn"
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation()
                  onCreate('file')
                }}
                title={t('fileTree.newFile')}
                aria-label={t('fileTree.newFile')}
              >
                <FilePlus2 size={ICON_SIZE.micro} />
              </button>
              <button
                className="file-tree-action-btn"
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation()
                  onCreate('folder')
                }}
                title={t('fileTree.newFolder')}
                aria-label={t('fileTree.newFolder')}
              >
                <FolderPlus size={ICON_SIZE.micro} />
              </button>
            </>
          )}
          <button
            className="file-tree-action-btn"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation()
              setRenaming(true)
            }}
            title={t('fileTree.rename')}
            aria-label={t('fileTree.rename')}
          >
            <PencilLine size={ICON_SIZE.micro} />
          </button>
          <button
            className="file-tree-action-btn file-tree-delete-btn"
            tabIndex={-1}
            onClick={(event) => void handleDelete(event)}
            title={t('fileTree.delete')}
            aria-label={t('fileTree.delete')}
          >
            <Trash2 size={ICON_SIZE.micro} />
          </button>
        </span>
        {gitDeco && <span className={`file-tree-git ${gitDeco.className}`}>{gitDeco.label}</span>}
      </div>
      {fileMenu.menu}
      {hoverPreview && (
        <ImagePreviewTooltip
          filePath={entry.path}
          fileName={entry.name}
          anchorRect={hoverPreview}
        />
      )}
    </>
  )
}
