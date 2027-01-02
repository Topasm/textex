import { expect, it, vi } from 'vitest'
import {
  getOrInsertComputed,
  installGetOrInsertComputed
} from '../../renderer/platform/mapGetOrInsertComputed'

it('computes a missing value once and keeps an existing one, even undefined', () => {
  const map = new Map<string, unknown>([['known', undefined]])
  const compute = vi.fn((key: unknown) => `${key}!`)
  expect(getOrInsertComputed.call(map, 'known', compute)).toBeUndefined()
  expect(getOrInsertComputed.call(map, 'new', compute)).toBe('new!')
  expect(getOrInsertComputed.call(map, 'new', compute)).toBe('new!')
  expect(compute).toHaveBeenCalledExactlyOnceWith('new')
})

it('leaves a native implementation in place', () => {
  const native = (): void => undefined
  const prototype = { getOrInsertComputed: native }
  installGetOrInsertComputed([prototype])
  expect(prototype.getOrInsertComputed).toBe(native)
})
