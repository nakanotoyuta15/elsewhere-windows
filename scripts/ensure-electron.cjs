'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const installScript = path.join(electronDir, 'install.js')

if (!fs.existsSync(installScript)) {
  console.error('Electron is not installed yet. Run pnpm install first.')
  process.exit(1)
}

// install.js is idempotent and validates dist/version + path.txt itself, so
// running it on every desktop launch also repairs partially extracted installs.
const result = spawnSync(process.execPath, [installScript], {
  cwd: electronDir,
  env: process.env,
  stdio: 'inherit',
})
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
