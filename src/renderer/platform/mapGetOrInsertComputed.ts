/**
 * `getOrInsertComputed()` for `Map` and `WeakMap` where the engine lacks it.
 *
 * react-data-grid calls it when a grid mounts, and the system WebView can be
 * older than the method. Without it every grid throws instead of rendering.
 */

interface MapLike {
  has(key: unknown): boolean
  get(key: unknown): unknown
  set(key: unknown, value: unknown): unknown
}

export function getOrInsertComputed(
  this: MapLike,
  key: unknown,
  compute: (key: unknown) => unknown
): unknown {
  if (this.has(key)) return this.get(key)
  const value = compute(key)
  this.set(key, value)
  return value
}

export function installGetOrInsertComputed(
  prototypes: readonly object[] = [Map.prototype, WeakMap.prototype]
): void {
  for (const prototype of prototypes) {
    if ('getOrInsertComputed' in prototype) continue
    Object.defineProperty(prototype, 'getOrInsertComputed', {
      value: getOrInsertComputed,
      writable: true,
      configurable: true
    })
  }
}

installGetOrInsertComputed()
