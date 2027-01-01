'use strict'

/**
 * Builds the headless servers that TextEx uploads to SSH hosts.
 *
 *   node scripts/build-remote-server.js            build every architecture
 *   node scripts/build-remote-server.js --check    verify the staged servers
 *
 * The servers are static musl executables without C dependencies, so Rust's
 * bundled linker cross-compiles them on any development platform.
 */

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const OUTPUT = path.join(ROOT, 'resources', 'remote-server')
const ELF_MACHINE = { x86_64: 0x3e, aarch64: 0xb7 }
const ARCHITECTURES = Object.keys(ELF_MACHINE)

function stagedPath(arch, output = OUTPUT) {
  return path.join(output, `textex-remote-server-${arch}-linux`)
}

function validateServer(bytes, arch) {
  const isElf64 = bytes.length > 64 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2
  if (!isElf64 || bytes.readUInt16LE(18) !== ELF_MACHINE[arch]) {
    throw new Error(`The remote server for ${arch} is not a 64-bit ${arch} Linux executable`)
  }
}

function check(output = OUTPUT) {
  for (const arch of ARCHITECTURES) {
    const file = stagedPath(arch, output)
    if (!fs.existsSync(file)) {
      throw new Error(`Missing ${path.relative(ROOT, file)}; run npm run build:remote-server`)
    }
    validateServer(fs.readFileSync(file), arch)
  }
}

function build() {
  const targetDirectory = path.join(ROOT, 'src-tauri', 'target', 'remote-server')
  for (const arch of ARCHITECTURES) {
    const target = `${arch}-unknown-linux-musl`
    execFileSync('rustup', ['target', 'add', target], { cwd: ROOT, stdio: 'inherit' })
    execFileSync(
      'cargo',
      [
        'build',
        '--locked',
        '--release',
        '--manifest-path',
        'src-tauri/Cargo.toml',
        '--no-default-features',
        '--features',
        'remote-server',
        '--bin',
        'textex-remote-server',
        '--target',
        target,
        '--target-dir',
        targetDirectory
      ],
      {
        cwd: ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          [`CARGO_TARGET_${target.toUpperCase().replaceAll('-', '_')}_LINKER`]: 'rust-lld'
        }
      }
    )
    const file = stagedPath(arch)
    fs.copyFileSync(path.join(targetDirectory, target, 'release', 'textex-remote-server'), file)
    fs.chmodSync(file, 0o755)
  }
  check()
}

module.exports = { ARCHITECTURES, check, stagedPath, validateServer }

if (require.main === module) {
  try {
    if (process.argv.includes('--check')) check()
    else build()
    console.log('Remote servers are ready.')
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
