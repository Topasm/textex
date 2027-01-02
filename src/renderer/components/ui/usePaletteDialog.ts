import { useEffect, useRef, type RefObject } from 'react'
import { trapTab } from './focusTrap'

/** Focuses the search field, keeps Tab inside, closes on Escape and gives the focus back. */
export function usePaletteDialog(
  isOpen: boolean,
  dialogRef: RefObject<HTMLElement | null>,
  inputRef: RefObject<HTMLInputElement | null>,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!isOpen) return
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    inputRef.current?.focus()
    inputRef.current?.select()

    const handleDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      trapTab(event, dialogRef.current)
    }

    document.addEventListener('keydown', handleDocumentKeyDown)
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown)
      if (previouslyFocused?.isConnected) previouslyFocused.focus()
    }
  }, [dialogRef, inputRef, isOpen])
}
