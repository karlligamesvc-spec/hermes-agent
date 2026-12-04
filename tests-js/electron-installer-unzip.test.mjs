/**
 * ApexNodes hc-1317: APEX Desktop's locked Electron installer unpacks the whole binary on this Node.
 *
 * apps/desktop pins Electron 40, whose install.js unzips the downloaded binary with extract-zip 2.
 * Under the yauzl 2.10 that extract-zip asks for, the unzip stops after the first large entry on
 * Node 26 and the process exits 0 with the binary missing, so `just electron-runtime` (and every
 * Desktop build, e2e and dev run after it) fails: "Electron installer did not produce the prepared
 * host runtime". pnpm-workspace.yaml's `extract-zip>yauzl` override keeps the yauzl the npm lock ran
 * before hc-1317. This replays the installer's unzip in its own process, the way install.js runs,
 * with the extract-zip Electron itself resolves, on a zip shaped like Electron's (a large first
 * entry, then more). Electron 42+ unzips with @electron-internal/extract-zip instead; once
 * apps/desktop's Electron no longer depends on extract-zip, the override and this test can go.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

import { afterEach, expect, test } from 'vitest'

const repo = fileURLToPath(new URL('..', import.meta.url))
// The workspace entry links into pnpm's virtual store, where Electron's own dependencies resolve.
const manifest = realpathSync(join(repo, 'apps/desktop/node_modules/electron/package.json'))
const electron = JSON.parse(readFileSync(manifest, 'utf8'))

/** A zip of `[name, bytes]` entries, in order, each deflated the way Electron's release zips are. */
function deflatedZip(entries) {
  const records = []
  const central = []
  let offset = 0
  for (const [name, data] of entries) {
    const path = Buffer.from(name)
    const sum = crc32(data)
    const packed = deflateRawSync(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(sum, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(path.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(8, 10)
    header.writeUInt32LE(sum, 16)
    header.writeUInt32LE(packed.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(path.length, 28)
    header.writeUInt32LE(offset, 42)
    records.push(local, path, packed)
    central.push(header, path)
    offset += local.length + path.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...records, directory, end])
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)))
    .sort()
}

const scratch = []
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test.skipIf(!electron.dependencies?.['extract-zip'])(
  "the locked Electron's installer unzip extracts every entry after a large first one",
  () => {
    const work = mkdtempSync(join(tmpdir(), 'electron-installer-unzip-'))
    scratch.push(work)
    // A small first entry unzips fine either way; the fault needs a large deflated one.
    const large = Buffer.from(Array.from({ length: 300_000 }, (_, i) => `licence line ${i}\n`).join(''))
    const entries = [
      ['LICENSES.chromium.html', large],
      ...Array.from({ length: 6 }, (_, i) => [`resources/part${i % 2}/file${i}.txt`, Buffer.from(`entry ${i}\n`.repeat(500))]),
    ]
    const zip = join(work, 'electron.zip')
    const out = join(work, 'dist')
    writeFileSync(zip, deflatedZip(entries))

    // install.js resolves extract-zip next to Electron and exits when its event loop drains.
    const script = [
      "const { createRequire } = require('node:module')",
      'const [manifest, zip, dir] = process.argv.slice(1)',
      "createRequire(manifest)('extract-zip')(zip, { dir }).then(() => console.log('extracted'),",
      '  error => { console.error(error); process.exit(1) })',
    ].join('\n')
    const stdout = execFileSync(process.execPath, ['-e', script, manifest, zip, out], { encoding: 'utf8' })

    expect(stdout.trim()).toBe('extracted')
    expect(filesUnder(out)).toEqual(entries.map(([name]) => name).sort())
    expect(readFileSync(join(out, 'LICENSES.chromium.html')).equals(large)).toBe(true)
  },
)
