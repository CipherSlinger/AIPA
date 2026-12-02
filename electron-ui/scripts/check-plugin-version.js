#!/usr/bin/env node
/*
 * Refuse a plugin build whose version is not newer than the copy the app
 * already installed.
 *
 * Bundled plugins are copied into `~/.aipa/plugins` only when their
 * `plugin.json` version is strictly greater than the installed one
 * (`src/main/plugins/default-plugins.ts` → `ensureBundledPlugins`). A change
 * whose version stays the same never reaches a running app, and nothing warns:
 * the code is right, the build is right, the user just keeps seeing the old
 * behaviour. That has burned three rounds in this project.
 *
 *   node scripts/check-plugin-version.js            # every bundled plugin
 *   node scripts/check-plugin-version.js work-calendar
 *
 * Exits non-zero when a bundled plugin's source version is not greater than the
 * installed one *and* the source files changed relative to git HEAD — a build
 * with no source change has nothing to ship and is left alone.
 */
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const BUILTIN = path.join(ROOT, 'src', 'main', 'plugins', 'builtin')
const INSTALLED = path.join(os.homedir(), '.aipa', 'plugins')

function readVersion(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).version || null
  } catch {
    return null
  }
}

function compare(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

// Anything under the plugin folder that git reports as modified or untracked.
function pluginChanged(dir) {
  try {
    const out = execFileSync('git', ['status', '--porcelain', '--', dir], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    return out.trim().length > 0
  } catch {
    return false
  }
}

// A digest of the plugin's shipped files, so "the installed copy already has
// this change" can be told apart from "the same version is installed but the
// files differ". Only the files that carry behaviour and markup are hashed;
// plugin.json is excluded because its version is the thing under comparison.
function digest(dir) {
  const hash = require('crypto').createHash('sha1')
  const walk = (d, prefix) => {
    let entries
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === 'plugin.json') continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p, `${prefix}${e.name}/`); continue }
      if (!/\.(js|css|html|json)$/.test(e.name)) continue
      hash.update(`${prefix}${e.name}:`)
      hash.update(fs.readFileSync(p))
      hash.update('\n')
    }
  }
  walk(dir, '')
  return hash.digest('hex')
}

const wanted = process.argv[2]
const problems = []
let checked = 0

for (const name of fs.readdirSync(BUILTIN)) {
  if (wanted && name !== wanted) continue
  const dir = path.join(BUILTIN, name)
  if (!fs.statSync(dir).isDirectory()) continue
  const srcVersion = readVersion(path.join(dir, 'plugin.json'))
  if (!srcVersion) continue
  checked++
  const installedVersion = readVersion(path.join(INSTALLED, name, 'plugin.json'))
  if (!installedVersion) continue            // fresh install: nothing to shadow
  if (compare(srcVersion, installedVersion) > 0) continue
  // Same version: only a problem when the installed copy's files differ from
  // the source — i.e. the change is sitting in the repo, not in the app. A
  // version that was already installed *with* these files is fine.
  const installedDir = path.join(INSTALLED, name)
  if (digest(dir) === digest(installedDir)) continue
  if (!pluginChanged(dir)) continue          // no source change: nothing to ship
  problems.push(
    `${name}: source ${srcVersion} is not newer than installed ${installedVersion}, ` +
    `but the plugin's files changed — bump plugin.json or the change will never reach the app`
  )
}

if (problems.length) {
  for (const p of problems) console.error('PLUGIN VERSION: ' + p)
  process.exit(1)
}
console.log(`plugin versions OK (${checked} bundled plugin${checked === 1 ? '' : 's'} checked)`)
