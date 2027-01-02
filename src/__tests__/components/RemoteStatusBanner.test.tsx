import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RemoteStatusBanner } from '../../renderer/components/RemoteStatusBanner'
import { useProjectStore } from '../../renderer/store/useProjectStore'

it('appears while an SSH project is offline and reconnects on request', async () => {
  useProjectStore.setState({
    projectRoot: '/home/me/exp',
    projectRemoteHost: 'gpu',
    remoteStatus: 'connected'
  })
  const { rerender } = render(<RemoteStatusBanner />)
  expect(screen.queryByRole('status')).toBeNull()

  useProjectStore.setState({ remoteStatus: 'reconnecting' })
  rerender(<RemoteStatusBanner />)
  vi.mocked(window.api.readDirectory).mockClear().mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect now' }))
  expect(window.api.readDirectory).toHaveBeenCalledWith('/home/me/exp')
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled())
})
