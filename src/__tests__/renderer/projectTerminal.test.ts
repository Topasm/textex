import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { sshTerminalCommand } from '../../renderer/services/projectTerminal'

it('quotes the folder for both the local and the remote shell', () => {
  const folder = "/data/it's $(touch x) here"
  const command = sshTerminalCommand('gpu', folder)
  // `ssh` hands its last argument to the remote shell as one string.
  const remote = execFileSync('sh', ['-c', command.replace(/^ssh -t 'gpu' /, 'printf %s ')], {
    encoding: 'utf8'
  })
  const shown = execFileSync('sh', ['-c', remote.replace(/^cd (.*) && exec .*$/, 'printf %s $1')], {
    encoding: 'utf8'
  })
  expect(shown).toBe(folder)
})
