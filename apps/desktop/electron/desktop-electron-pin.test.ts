/**
 * Regression: the desktop Electron dependency must be an exact, consistent pin.
 *
 * The Windows desktop install failed at "Building desktop app" because Electron
 * changed its install mechanism mid patch-series:
 *
 *     electron 40.9.3 .. 40.10.2  -> @electron/get@^2 + extract-zip@^2  (pure JS)
 *     electron 40.10.3 / 40.10.4  -> @electron/get@^5 +
 *                                    @electron-internal/extract-zip@^1 (native napi)
 *
 * ``apps/desktop/package.json`` declared ``electronVersion: 40.9.3`` (the tested,
 * JS-extract build) but pinned the dependency loosely as ``electron: ^40.9.3``.
 * ``npm ci`` then resolved 40.10.3/40.10.4 — the new *native* extract-zip whose
 * win32-x64 binding fails to ``dlopen`` on some Windows hosts
 * (``ERR_DLOPEN_FAILED loading index.win32-x64-msvc.node``).
 *
 * These tests lock the contract that prevents that drift, without hard-coding the
 * specific version (which is allowed to move):
 *
 * 1. the Electron dependency is an *exact* version (Electron Builder needs the
 *    installed binary to match ``electronVersion`` / ``electronDist``), and
 * 2. the dependency, ``build.electronVersion``, and the resolved lockfile entry
 *    all agree — so the root ``pnpm install --frozen-lockfile`` (``npm ci`` before hc-1317)
 *    installs exactly what the build packages.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { test } from 'vitest'

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const DESKTOP_PKG = path.join(REPO_ROOT, 'apps', 'desktop', 'package.json')
const ROOT_LOCK = path.join(REPO_ROOT, 'pnpm-lock.yaml')

// An exact semver: digits.digits.digits with an optional prerelease/build tag,
// but NO range operators (^ ~ > < = * x || spaces || -range).
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

function desktopPkg(): Record<string, unknown> {
  assert.ok(fs.existsSync(DESKTOP_PKG), `missing ${DESKTOP_PKG}`)

  return JSON.parse(fs.readFileSync(DESKTOP_PKG, 'utf-8'))
}

function electronSpec(pkg: Record<string, unknown>): string {
  for (const section of ['dependencies', 'devDependencies'] as const) {
    const deps = (pkg[section] ?? {}) as Record<string, string>
    const spec = deps['electron']

    if (spec) {
      return spec
    }
  }

  assert.fail('electron is not listed in apps/desktop dependencies')
}

test('electron dependency is exactly pinned', () => {
  const spec = electronSpec(desktopPkg())
  assert.match(
    spec,
    EXACT_SEMVER,
    `electron must be pinned to an exact version, got "${spec}". ` +
      'A range (^/~) lets npm ci resolve a newer Electron whose postinstall ' +
      'may differ from the one the build was validated against.'
  )
})

test('electron dependency matches build.electronVersion', () => {
  const pkg = desktopPkg()
  const spec = electronSpec(pkg)
  const build = (pkg.build ?? {}) as Record<string, unknown>
  const builderVersion = build.electronVersion as string | undefined
  assert.ok(builderVersion, 'build.electronVersion is missing')
  assert.equal(
    spec,
    builderVersion,
    `electron dependency ("${spec}") must equal build.electronVersion ` +
      `("${builderVersion}"); otherwise electron-builder packages a different ` +
      'version than npm installs into electronDist.'
  )
})

// hc-1317: the root lock is pnpm's since upstream v0.23.5. The apps/desktop importer records the version pnpm
// installs (`importers > apps/desktop > devDependencies > electron > version`); every electron@ package entry
// the lock holds must be that same pin, or some workspace would install another Electron than the build packs.
function desktopImporterBlock(lock: string): string {
  const start = lock.indexOf('\n  apps/desktop:\n')
  assert.ok(start >= 0, 'pnpm-lock.yaml has no apps/desktop importer')
  const next = lock.slice(start + 1).search(/\n {2}\S[^\n]*:\n/)

  return next < 0 ? lock.slice(start) : lock.slice(start, start + 1 + next)
}

test('lockfile resolves the pinned electron', () => {
  const spec = electronSpec(desktopPkg())
  const lock = fs.readFileSync(ROOT_LOCK, 'utf-8')
  const importer = desktopImporterBlock(lock).match(/\n {6}electron:\n {8}specifier: ([^\n]+)\n {8}version: ([^\n(]+)/)

  assert.ok(importer, 'no electron entry in the apps/desktop importer of pnpm-lock.yaml')
  assert.equal(importer[1].trim(), spec, `pnpm-lock.yaml records the electron specifier ${importer[1]}, the pin is "${spec}"`)
  assert.equal(
    importer[2].trim(),
    spec,
    `pnpm-lock.yaml resolves electron to ${importer[2]}, but the pin is "${spec}"; ` +
      'run `pnpm install --lockfile-only` at the repository root so `pnpm install --frozen-lockfile` stays consistent.'
  )

  const entries = [...lock.matchAll(/\n {2}electron@([0-9][^:(\s]*)[:(]/g)].map(m => m[1])
  assert.ok(entries.length > 0, 'pnpm-lock.yaml holds no electron package entry')
  assert.deepEqual([...new Set(entries)], [spec], `pnpm-lock.yaml holds electron ${[...new Set(entries)].join(', ')}`)
})
