import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import FileTree from '../../renderer/components/FileTree'
import { useProjectStore } from '../../renderer/store/useProjectStore'

const entry = (relativePath: string, type: 'file' | 'directory') => ({
  name: relativePath.split('/').at(-1)!,
  path: `/project/${relativePath}`,
  relativePath,
  parentRelativePath: relativePath.split('/').slice(0, -1).join('/'),
  type
})

beforeEach(() => {
  vi.mocked(window.api.readDirectory).mockResolvedValue([])
  const entries = [
    entry('logs', 'directory'),
    entry('logs/train.txt', 'file'),
    entry('main.tex', 'file')
  ]
  useProjectStore.setState({
    projectRoot: '/project',
    directoryTree: [],
    directoryRefreshVersions: {},
    projectIndex: { root: '/project', generation: 1, entries },
    gitStatus: null
  })
})

it('is one Tab stop and moves, opens and closes folders with the arrow keys', () => {
  render(<FileTree />)
  const tree = screen.getByRole('tree', { name: 'Project files' })
  const row = (name: string): HTMLElement => screen.getByRole('treeitem', { name })
  const press = (key: string): void => void fireEvent.keyDown(document.activeElement!, { key })

  expect(tree).toHaveAttribute('tabindex', '0')
  act(() => tree.focus())
  expect(row('logs')).toHaveFocus()
  expect(row('logs')).toHaveAttribute('aria-expanded', 'true')
  expect(tree).toHaveAttribute('tabindex', '-1')

  press('ArrowRight')
  expect(row('train.txt')).toHaveFocus()
  expect(row('train.txt')).toHaveAttribute('aria-level', '2')
  press('ArrowDown')
  expect(row('main.tex')).toHaveFocus()
  press('ArrowUp')
  press('ArrowLeft')
  expect(row('logs')).toHaveFocus()
  press('ArrowLeft')
  expect(screen.queryByRole('treeitem', { name: 'train.txt' })).toBeNull()
  press('ArrowRight')
  expect(row('train.txt')).toBeInTheDocument()
})
