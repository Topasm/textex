import { describe, expect, it } from 'vitest'
import {
  parseRemoteProject,
  projectIdentity,
  remoteProjectIdentity
} from '../../shared/remoteProject'

describe('remote project identity', () => {
  it('round-trips hosts and paths verbatim', () => {
    const identity = remoteProjectIdentity('lab', '/home/me/내 논문 100%')
    expect(parseRemoteProject(identity)).toEqual({ host: 'lab', path: '/home/me/내 논문 100%' })
  })

  it('rejects local paths and incomplete identities', () => {
    for (const value of ['/home/me', 'C:\\paper', 'ssh://lab', 'ssh:///home/me']) {
      expect(parseRemoteProject(value)).toBeNull()
    }
  })

  it('keeps local projects as plain paths', () => {
    expect(projectIdentity('/paper', null)).toBe('/paper')
    expect(projectIdentity('/paper', 'lab')).toBe('ssh://lab/paper')
  })
})
