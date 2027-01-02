import { useState, type FocusEvent, type KeyboardEvent } from 'react'

const ROW = '[role="treeitem"]'

/**
 * Arrow keys for a file tree. The tree is one Tab stop: focus goes to the open
 * file, or else the first row, and the arrows move from there.
 *
 * `reveal` scrolls a virtualized tree to a row that is not rendered: the first,
 * the last, or a folder by its path from the project root.
 */
export function useFileTreeKeys(label: string, reveal?: (target: string) => void) {
  const [focused, setFocused] = useState(false)

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const tree = event.currentTarget
    const row = event.target as HTMLElement
    if (!row.matches(ROW) || event.altKey || event.ctrlKey || event.metaKey) return
    const rows = [...tree.querySelectorAll<HTMLElement>(ROW)]
    const index = rows.indexOf(row)
    const expanded = row.getAttribute('aria-expanded')
    const toggle = (): void => row.querySelector<HTMLElement>('.file-tree-disclosure')?.click()
    // Rows that scroll into view appear in the next frame or the one after.
    const afterReveal = (target: string, find: () => HTMLElement | null | undefined): void => {
      reveal?.(target)
      requestAnimationFrame(() => requestAnimationFrame(() => find()?.focus()))
    }

    switch (event.key) {
      case 'ArrowDown':
        rows[index + 1]?.focus()
        break
      case 'ArrowUp':
        rows[index - 1]?.focus()
        break
      case 'Home':
        afterReveal('first', () => tree.querySelector<HTMLElement>(ROW))
        break
      case 'End':
        afterReveal('last', () => [...tree.querySelectorAll<HTMLElement>(ROW)].at(-1))
        break
      case 'ArrowRight':
        if (expanded === 'false') toggle()
        else if (expanded === 'true' && level(rows[index + 1]) > level(row)) rows[index + 1].focus()
        break
      case 'ArrowLeft': {
        if (expanded === 'true') {
          toggle()
          break
        }
        const parent = rows.slice(0, index).findLast((item) => level(item) < level(row))
        const path = row.dataset.fileTreePath
        if (parent) parent.focus()
        else if (path?.includes('/')) {
          const folder = path.slice(0, path.lastIndexOf('/'))
          afterReveal(folder, () =>
            [...tree.querySelectorAll<HTMLElement>(ROW)].find(
              (item) => item.dataset.fileTreePath === folder
            )
          )
        }
        break
      }
      default:
        return
    }
    event.preventDefault()
  }

  return {
    role: 'tree',
    'aria-label': label,
    // While a row has focus, Shift+Tab must leave the tree instead of landing here.
    tabIndex: focused ? -1 : 0,
    onKeyDown,
    onFocus: (event: FocusEvent<HTMLElement>): void => {
      setFocused(true)
      if (event.target !== event.currentTarget) return
      const rows = event.currentTarget
      const row = rows.querySelector<HTMLElement>(`${ROW}[aria-selected="true"]`)
      ;(row ?? rows.querySelector<HTMLElement>(ROW))?.focus()
    },
    onBlur: (event: FocusEvent<HTMLElement>): void => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
    }
  }
}

function level(row: HTMLElement | undefined): number {
  return Number(row?.getAttribute('aria-level') ?? 0)
}
