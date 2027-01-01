const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const assert = require('node:assert/strict')
const { check, stagedPath, validateServer } = require('./build-remote-server')

function elf(machine) {
  const bytes = Buffer.alloc(128)
  bytes.writeUInt32BE(0x7f454c46, 0)
  bytes[4] = 2
  bytes.writeUInt16LE(machine, 18)
  return bytes
}

test('staged servers must be Linux executables for their own architecture', () => {
  validateServer(elf(0x3e), 'x86_64')
  validateServer(elf(0xb7), 'aarch64')
  assert.throws(() => validateServer(elf(0xb7), 'x86_64'), /not a 64-bit x86_64/)
  assert.throws(() => validateServer(Buffer.from('#!/bin/sh'), 'x86_64'), /not a 64-bit/)
})

test('packaging stops when a server is missing', (t) => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'textex-remote-server-'))
  t.after(() => fs.rmSync(output, { recursive: true }))
  fs.writeFileSync(stagedPath('x86_64', output), elf(0x3e))
  assert.throws(() => check(output), /aarch64-linux; run npm run build:remote-server/)
  fs.writeFileSync(stagedPath('aarch64', output), elf(0xb7))
  check(output)
})
