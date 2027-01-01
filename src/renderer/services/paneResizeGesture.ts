/**
 * Whether a pane divider is being dragged right now.
 *
 * Expensive layouts that follow pane width (the PDF re-rasterizes every visible
 * page) wait for the gesture to end. A quiet-gap timer alone is not enough: on
 * a slow machine the gap between two drag frames exceeds the timer, so the PDF
 * re-renders mid-drag and makes the next frame slower still.
 */
let activeGestures = 0
const endListeners = new Set<() => void>()

export function isPaneResizeActive(): boolean {
  return activeGestures > 0
}

/** Marks a gesture as started. The returned function ends it, once. */
export function beginPaneResize(): () => void {
  activeGestures += 1
  let ended = false
  return () => {
    if (ended) return
    ended = true
    activeGestures -= 1
    if (activeGestures === 0) for (const listener of [...endListeners]) listener()
  }
}

/** Runs `listener` whenever the last active gesture ends. */
export function onPaneResizeEnd(listener: () => void): () => void {
  endListeners.add(listener)
  return () => endListeners.delete(listener)
}
