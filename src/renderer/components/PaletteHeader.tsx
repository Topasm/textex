import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../store/useProjectStore'
import { ICON_SIZE } from './ui/IconSystem'

export type PaletteMode = 'commands' | 'files' | 'content'

const MODE_LABELS: Record<PaletteMode, string> = {
  commands: 'commandPalette.title',
  files: 'localSearch.files',
  content: 'commandPalette.commands.project_search'
}

interface PaletteHeaderProps {
  titleId: string
  mode: PaletteMode
  onModeChange?: (mode: PaletteMode) => void
  onClose: () => void
}

export function PaletteHeader({ titleId, mode, onModeChange, onClose }: PaletteHeaderProps) {
  const { t } = useTranslation()
  const hasProject = useProjectStore((state) => state.projectRoot !== null)
  const otherModes = (Object.keys(MODE_LABELS) as PaletteMode[]).filter((other) => other !== mode)
  return (
    <div className="command-palette-header">
      <h2 id={titleId}>{t(MODE_LABELS[mode])}</h2>
      {onModeChange && (
        <div className="command-palette-modes">
          {otherModes.map((other) => (
            <button
              key={other}
              type="button"
              className="command-palette-mode"
              onClick={() => onModeChange(other)}
              disabled={other !== 'commands' && !hasProject}
            >
              {t(MODE_LABELS[other])}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className="command-palette-close"
        onClick={onClose}
        aria-label={t('commandPalette.close')}
      >
        <X size={ICON_SIZE.control} aria-hidden="true" />
      </button>
    </div>
  )
}
