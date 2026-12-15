#!/usr/bin/env node
// ============================================================================
// build-runtime-bundle.mjs — ApexNodes prebuilt runtime bundle tool (hc-472 P1)
// ============================================================================
// Design: hermes-cloud docs/work-notes/DESIGN-hc472-runtime-bundle.md
// Root-cause: docs/work-notes/AUDIT-desktop-rootcause-2026-07-10.md F1/F5/F8 —
// installing = assembling a dev environment on the user's machine from 13
// network sources. This tool moves the assembly to CI: it prebuilds ONE
// self-contained, relocatable bundle per (os, arch) so a user install becomes
// "download 1 object + extract + atomic link switch".
//
// ApexNodes overlay file (upstream never creates it — zero merge surface).
// New install/update logic lives in Node, not PowerShell (design §7 / F8).
//
// Subcommands
//   build   — assemble a bundle for THIS machine's platform (native only:
//             venvs are platform-bound, design §3) and emit
//             runtime-bundle-<key>-<os>-<arch>.tar.gz + .sha256 + manifest.json
//   fixup   — stamp an extracted bundle for its current absolute location
//             (pyvenv.cfg home, editable-install finder paths, mac python
//             symlink). Idempotent; safe to re-run after every move.
//   verify  — re-hash an extracted bundle against its embedded files index
//             (skips the fixup-mutated files listed in the manifest).
//   smoke   — extract → fixup → verify → run interpreter/CLI/tool probes →
//             move the tree and re-run fixup + probes (proves relocatability).
//
// The bundle root IS the runtime source tree (matches today's
// HERMES_HOME/hermes-agent contract: pyproject.toml at root, venv/ inside),
// so this script ships inside every bundle at scripts/build-runtime-bundle.mjs
// and the manifest's fixup command invokes the bundled copy with the bundled
// node — no separate fixup binary to keep in sync.
//
// Layout produced (bundle root = versions/<key>/ once installed):
//   ./                      runtime source tree (git archive of the pinned ref)
//   ./venv/                 relocatable venv (uv venv --relocatable + uv sync)
//   ./hermes_cli/tui_dist/  compiled TUI (`hermes --tui`), runs on .runtime/node
//   ./.runtime/py/<name>/   python-build-standalone CPython (uv-managed)
//   ./.runtime/node/        portable Node 22 = npm -g prefix (agent-browser…)
//   ./.runtime/git/         PortableGit, including Bash (windows only)
//   ./.runtime/bin/         uv(.exe), uvx, rg(.exe)
//   ./.runtime/files.tsv    per-file sha256 index (verify)
//   ./.bundle-manifest.json embedded manifest (sibling manifest.json on COS
//                           adds the archive name/size/sha)
// ============================================================================

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { notarizeMacRuntimePayload, signMacRuntimePayload, verifyNotarizedMacExecutable } from './mac-runtime-payload.mjs'
import { writeRuntimeArchive } from './runtime-bundle-archive.mjs'
import { DESKTOP_BUNDLE_SYNC, desktopBundleSyncArgs } from './runtime-bundle-extras.mjs'
import { probeBundledBackend, probeBundledTui, removeOwnedRuntimeTree, runtimeSmokeEnvironment } from './runtime-bundle-offline-smoke.mjs'
import { runtimeNodeShims } from './runtime-node-shims.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const MANIFEST_SCHEMA = 1
const MANIFEST_NAME = '.bundle-manifest.json'
const FILES_INDEX_REL = '.runtime/files.tsv'
const FIXUP_STATE_REL = '.runtime/fixup-state.json'
const FRAMEWORK = 'hermes-agent'
// hc-911: from v0.22 the runtime's uv.lock resolves only for the interpreter pm pins
// (pm/lock.json), so a bundle is built on exactly that CPython and uv. Older runtime refs
// carry no pm/lock.json and were locked for 3.11 (the pre-v0.22 installers' PYTHON_VERSION).
const LEGACY_PYTHON_VERSION = '3.11'
// hc-1233: a bundle ships the Node its runtime pins (pm/lock.json packages.node; Node 26 since v0.23.0, whose
// root engines and TUI build need >=26). Older runtime refs carry no pm/lock.json and keep the newest Node 22.
const LEGACY_NODE_SERIES = 'v22.'
const MINGIT_VERSION = '2.54.0' // lockstep: install.ps1 $gitVer + publish-runtime-tarball.sh GIT_VERSION
const RIPGREP_VERSION = '14.1.1'
// Lockstep with scripts/install.{ps1,sh} agent-browser install (npm -g --prefix
// <node dir> --ignore-scripts). Keep the specs identical to the installers'.
const AGENT_BROWSER_SPECS = ['agent-browser@^0.26.0', '@askjo/camofox-browser@^1.5.2']

// hc-951: paths an installed engine never reads. Each was checked against every runtime consumer
// (Desktop shell, engine CLI/gateway/serve, platform skills, Hypit, the offline fresh install, legacy
// upgrade and rollback, the release consumer smoke). Kept on purpose: apps/docs/public/api and
// website/static/api (the model catalog seeds), apps/docs and website/docs (skills cite them; upstream
// v1.0.4 moved the docs site to apps/docs, hc-1400), apps/shared and every workspace package.json (frontend
// builds reach their installed-engine refusal through the manifests: without web/package.json,
// `hermes dashboard` would skip its build as if it were done), .runtime/media/ffmpeg (the bundled
// FFmpeg's corresponding source).
/** hc-1170: sync the bundle's venv with `[all]` plus the extras APEX features install on first use
 *  (runtime-bundle-extras.mjs); a Desktop engine can never adopt a first-use install. */
export function syncBundleVenv(runCommand, uvHost, { cwd, env, devUnlocked = false }) {
  runCommand(uvHost, desktopBundleSyncArgs(!devUnlocked), { cwd, env })
}

/** The manifest's record of that venv; bundled-runtime-package.mjs refuses any other `sync`. */
export function bundleVenvComponent(uvVersion) {
  return { path: 'venv', relocatable: true, sync: DESKTOP_BUNDLE_SYNC, uv_version: uvVersion }
}

export const BUNDLE_EXCLUDED_PATHS = Object.freeze([
  'tests', // pytest suite: outside pyproject's packages, imported only by tests/ and evals/
  'contributors', // upstream CI attribution map (scripts/audit_pr_attribution.py)
  'apps/desktop/docs', // Desktop QA evidence
  'apps/desktop/pr-assets', // PR screenshots
  '.runtime/node/include', // C headers: official Node sends node-gyp to its headersUrl, never here
])

// ---------------------------------------------------------------------------
// small utils
// ---------------------------------------------------------------------------

// The CPython and uv versions a runtime source tree pins in pm/lock.json, or nulls.
function pmLockPins(sourceRoot) {
  let lock
  try {
    lock = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'pm', 'lock.json'), 'utf8'))
  } catch {
    return { python: null, uv: null, node: null }
  }
  const packages = lock.packages || {}
  return {
    python: String(packages.python?.version || '').split('+')[0] || null,
    uv: String(packages.uv?.version || '') || null,
    node: String(packages.node?.version || '') || null,
  }
}

// hc-1233: the portable Node a bundle stages, as a dist version ("v26.12.1"): exactly the runtime's pm/lock.json
// pin, else (a runtime ref without pm/lock.json) the newest LEGACY_NODE_SERIES release in the dist index.
export function bundleNodeVersion(pinnedNode, distIndex = []) {
  if (pinnedNode) return `v${String(pinnedNode).replace(/^v/, '')}`
  const entry = distIndex.find((e) => String(e.version).startsWith(LEGACY_NODE_SERIES))
  if (!entry) throw new Error(`no ${LEGACY_NODE_SERIES}x release in the Node dist index`)
  return entry.version
}

// "3.14" from a bundled interpreter dir name such as "cpython-3.14.7-macos-aarch64-none".
function pythonSeriesOf(pyDirName) {
  const m = /^cpython-(\d+)\.(\d+)\./.exec(pyDirName)
  if (!m) die(`cannot read the python version from ${pyDirName}`)
  return `${m[1]}.${m[2]}`
}

function log(msg) { process.stdout.write(`→ ${msg}\n`) }
function warn(msg) { process.stdout.write(`⚠ ${msg}\n`) }
function die(msg) { process.stderr.write(`✗ ${msg}\n`); process.exit(1) }

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) { args[key] = true } else { args[key] = next; i++ }
    } else {
      args._.push(a)
    }
  }
  return args
}

function run(cmd, argv, opts = {}) {
  const pretty = `${cmd} ${argv.join(' ')}`
  log(`$ ${pretty}`)
  const res = spawnSync(cmd, argv, {
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    cwd: opts.cwd,
    env: opts.env || process.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
  })
  if (res.error) die(`${pretty} failed to launch: ${res.error.message}`)
  if (res.status !== 0 && !opts.allowFail) {
    if (opts.capture) process.stderr.write(String(res.stderr || ''))
    die(`${pretty} exited with ${res.status}`)
  }
  return res
}

export function probeRuntimeImports(python, { env = process.env, cwd = os.tmpdir(), root = null } = {}) {
  const code = [
    // hc-911: v0.22 runtimes carry hermes_yaml (ruamel), earlier ones PyYAML; same expression as
    // RUNTIME_YAML_IMPORT in apps/desktop/electron/bootstrap-platform.ts.
    'import importlib.util; __import__("hermes_yaml" if importlib.util.find_spec("hermes_yaml") else "yaml")',
    'import dotenv, hermes_cli.config, run_agent, toolsets',
    ...(root ? [
      'import importlib, pathlib, socket',
      'assert getattr(socket, "_hermes_offline_guard", False), "offline guard missing"',
      'try: socket.create_connection(("203.0.113.1", 443), timeout=0.1)',
      'except PermissionError as error: assert "runtime smoke disallows external network" in str(error)',
      'else: raise AssertionError("external network was not blocked")',
      `root = pathlib.Path(${JSON.stringify(root)}).resolve()`,
      'modules = ["run_agent", "toolsets", "hermes_cli.config", "agent.chat_completion_helpers", "fastapi", "uvicorn", "openai", "pydantic_core._pydantic_core", "PIL._imaging", "psutil", "docx", "xlsxwriter", "pptx"]',
      'for name in modules:',
      '    module = importlib.import_module(name)',
      '    origin = pathlib.Path(module.__file__).resolve()',
      '    assert origin.is_relative_to(root), (name, str(origin), str(root))',
    ] : [])
  ].join('\n')
  const result = spawnSync(python, ['-c', code], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd,
    env,
    encoding: 'utf8',
    shell: false,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`runtime imports failed (${result.status}): ${String(result.stderr || '').trim()}`)
  }
}

function sha256File(file) {
  const h = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(4 * 1024 * 1024)
  try {
    let n
    while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) h.update(buf.subarray(0, n))
  } finally { fs.closeSync(fd) }
  return h.digest('hex')
}

function sha256Text(text) { return createHash('sha256').update(text).digest('hex') }

// curl, not node fetch: curl exists on every GH runner (and Win10+ System32),
// streams to disk, retries, and honors https_proxy/no_proxy env — node's
// undici fetch ignores proxy env entirely, which hard-fails on proxied
// networks (observed on a mainland-CN build host).
function curlHeaderArgs(headers) {
  const args = []
  for (const [k, v] of Object.entries(headers)) if (v) args.push('-H', `${k}: ${v}`)
  return args
}

export async function download(url, dest, { headers = {}, attempts = 3, timeoutSec = 900, env = process.env } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  // Idempotent: a pre-seeded / previously fetched artifact is reused. CI
  // runners start empty so this never masks staleness there; locally it lets
  // a slow-network seat seed .tools/ from the COS re-hosts.
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    log(`cached ${human(fs.statSync(dest).size)} ${path.basename(dest)} (skipping fetch)`)
    return dest
  }
  const tmp = `${dest}.part`
  log(`fetch ${url}`)
  const receipt = []
  let res
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const offset = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0
    const headerFile = `${tmp}.response-headers`
    res = spawnSync('curl', [
      '-fL', '--silent', '--show-error', '--retry', '0',
      '--connect-timeout', '30', '--max-time', String(timeoutSec),
      '--continue-at', String(offset), '--dump-header', headerFile,
      ...curlHeaderArgs(headers), '-o', tmp, url,
    ], { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8', env })
    const responseHeaders = fs.existsSync(headerFile) ? fs.readFileSync(headerFile, 'utf8') : ''
    fs.rmSync(headerFile, { force: true })
    const blocks = responseHeaders.trim().split(/\r?\n\r?\n/)
    const finalHeaders = [...blocks].reverse().find(block => /^HTTP\/\S+ \d{3}/.test(block)) || ''
    const status = Number(finalHeaders.match(/^HTTP\/\S+ (\d{3})/)?.[1] || 0)
    const range = finalHeaders.match(/^content-range:\s*([^\r\n]+)/im)?.[1] || null
    const received = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0
    const resumed = offset === 0 || (status === 206 && range?.startsWith(`bytes ${offset}-`))
    receipt.push({ attempt, offset, status, content_range: range, received, curl_exit: res.status, resumed })
    fs.writeFileSync(`${dest}.download-proof.json`, JSON.stringify(receipt, null, 2) + '\n')
    log(`download attempt ${attempt}: HTTP ${status}, offset ${offset}, received ${received}, Range ${range || '<none>'}`)
    if (offset > 0 && status >= 200 && status < 300 && !resumed) throw new Error(`server did not honor the requested Range for ${path.basename(dest)}; partial preserved`)
    if (res.status === 0) break
    if (attempt === attempts) throw new Error(`curl failed (${res.status}) for ${url}: ${(res.stderr || '').trim()}; partial preserved`)
  }
  fs.renameSync(tmp, dest)
  log(`fetched ${human(fs.statSync(dest).size)} -> ${path.basename(dest)}`)
  return dest
}

async function fetchJson(url, { headers = {} } = {}) {
  const res = spawnSync('curl', [
    '-fsSL', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '20', '--max-time', '120',
    ...curlHeaderArgs(headers),
    url,
  ], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (res.status !== 0) throw new Error(`curl failed (${res.status}) for ${url}: ${(res.stderr || '').trim()}`)
  return JSON.parse(res.stdout)
}

function githubHeaders() {
  const h = { 'user-agent': 'apexnodes-runtime-bundle', accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) h.authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  return h
}

// Host bsdtar. Windows: ALWAYS System32\tar.exe (bsdtar, Win10 1803+) — the
// same binary user machines extract with (contract test) and immune to the
// GNU-tar "C: looks like a remote host" trap (see Install-RuntimeFromCos).
function tarBin() {
  if (process.platform === 'win32') {
    const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    if (!fs.existsSync(sys)) die(`System32 tar.exe not found at ${sys}`)
    return sys
  }
  return 'tar'
}

const rmrf = removeOwnedRuntimeTree

function* walk(dir, rel = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  // Sort for a deterministic files.tsv ordering.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isSymbolicLink()) { yield { rel: r, abs, type: 'link' } } else if (e.isDirectory()) { yield* walk(abs, r) } else if (e.isFile()) { yield { rel: r, abs, type: 'file' } }
  }
}

// ---------------------------------------------------------------------------
// platform targets (native builds only — design §3)
// ---------------------------------------------------------------------------

function detectTarget() {
  if (process.platform === 'win32') {
    if (process.arch !== 'x64') die(`unsupported windows arch for P1: ${process.arch}`)
    return {
      os: 'win', arch: 'x64',
      uvTriple: 'x86_64-pc-windows-msvc', uvExt: 'zip',
      nodePlat: 'win-x64', nodeExt: 'zip',
      rgTriple: 'x86_64-pc-windows-msvc', rgExt: 'zip',
      exe: '.exe',
      venvBin: ['venv', 'Scripts'],
      sitePackages: ['venv', 'Lib', 'site-packages'],
    }
  }
  if (process.platform === 'darwin') {
    const arm = process.arch === 'arm64'
    return {
      os: 'mac', arch: arm ? 'arm64' : 'x64',
      uvTriple: arm ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin', uvExt: 'tar.gz',
      nodePlat: arm ? 'darwin-arm64' : 'darwin-x64', nodeExt: 'tar.gz',
      rgTriple: arm ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin', rgExt: 'tar.gz',
      exe: '',
      venvBin: ['venv', 'bin'],
      sitePackages: null, // resolved after venv exists (needs python3.X dir name)
    }
  }
  die(`unsupported build platform: ${process.platform} (P1 targets win-x64 / mac-arm64 / mac-x64)`)
}

function resolveSitePackages(root, target) {
  if (target.os === 'win') return path.join(root, 'venv', 'Lib', 'site-packages')
  const libDir = path.join(root, 'venv', 'lib')
  const py = fs.readdirSync(libDir).find((n) => n.startsWith('python'))
  if (!py) die(`no python* dir under ${libDir}`)
  return path.join(libDir, py, 'site-packages')
}

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------

async function cmdBuild(args) {
  const target = detectTarget()
  const repoRoot = path.resolve(__dirname, '..')
  const outDir = path.resolve(args.out || path.join(repoRoot, 'dist', 'runtime-bundle'))
  const ref = args.ref || 'HEAD'
  const minDesktopVersion = args['min-desktop-version'] || '0.17.0'

  const sha = run('git', ['-C', repoRoot, 'rev-parse', `${ref}^{commit}`], { capture: true }).stdout.trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) die(`could not resolve ref '${ref}' to a commit sha`)
  const key = sha.slice(0, 12)
  const bundleBase = `runtime-bundle-${key}-${target.os}-${target.arch}`

  const stage = path.join(outDir, 'stage')
  const tools = path.join(outDir, '.tools')
  rmrf(stage)
  fs.mkdirSync(stage, { recursive: true })
  fs.mkdirSync(tools, { recursive: true })
  log(`building ${bundleBase} (ref ${ref} = ${sha})`)
  log(`stage: ${stage}`)

  // ── 1. runtime source (git archive: clean tree, no .git — same semantics as
  //       publish-runtime-tarball.sh, but extracted at bundle ROOT). ──────────
  const srcTar = path.join(tools, 'src.tar')
  run('git', ['-C', repoRoot, 'archive', '--format=tar', '-o', srcTar, sha])
  run(tarBin(), ['-xf', srcTar, '-C', stage])
  fs.rmSync(srcTar)
  fs.writeFileSync(path.join(stage, '.hermes-source-commit'), `${sha}\n`)
  // dist/cos-runtime held an accidentally-committed 52MB source tarball (a
  // coscli-era publish artifact) — git-rm'd out of HEAD + gitignored
  // (hc-472 followup), but never ship it inside a bundle built from an
  // older ref that still carries it in its tree (history wasn't rewritten).
  rmrf(path.join(stage, 'dist', 'cos-runtime'))

  const pins = pmLockPins(stage)
  if (pins.python) log(`runtime pins (pm/lock.json): python ${pins.python}, uv ${pins.uv}, node ${pins.node}`)

  // ── 2. uv (host tool + bundled binary; native build ⇒ same triple) ────────
  let uvVersion = args['uv-version'] || pins.uv || ''
  if (pins.uv && uvVersion !== pins.uv) die(`--uv-version ${uvVersion} differs from the runtime's pinned uv ${pins.uv}`)
  if (!uvVersion) {
    const rel = await fetchJson('https://api.github.com/repos/astral-sh/uv/releases/latest', { headers: githubHeaders() })
    uvVersion = rel.tag_name
  }
  const uvArchive = path.join(tools, `uv.${target.uvExt}`)
  await download(
    `https://github.com/astral-sh/uv/releases/download/${uvVersion}/uv-${target.uvTriple}.${target.uvExt}`,
    uvArchive, { headers: githubHeaders() }
  )
  const uvUnpack = path.join(tools, 'uv')
  rmrf(uvUnpack); fs.mkdirSync(uvUnpack, { recursive: true })
  run(tarBin(), ['-xf', uvArchive, '-C', uvUnpack])
  const findBin = (dir, name) => {
    for (const f of walk(dir)) if (f.type === 'file' && path.basename(f.rel) === name) return f.abs
    return null
  }
  const uvHost = findBin(uvUnpack, `uv${target.exe}`)
  if (!uvHost) die(`uv${target.exe} not found inside ${uvArchive}`)
  fs.chmodSync(uvHost, 0o755)
  // Truth from the artifact, not the tag lookup (a pre-seeded binary may
  // differ from the 'latest' the API reported).
  const uvVersionActual = run(uvHost, ['--version'], { capture: true }).stdout.trim().split(/\s+/)[1] || uvVersion
  uvVersion = uvVersionActual

  // ── 3. CPython (python-build-standalone via uv, into the bundle) ──────────
  const pyRoot = path.join(stage, '.runtime', 'py')
  fs.mkdirSync(pyRoot, { recursive: true })
  run(uvHost, ['python', 'install', pins.python || LEGACY_PYTHON_VERSION], {
    env: { ...process.env, UV_PYTHON_INSTALL_DIR: pyRoot },
  })
  // Canonicalize the managed-python dir. uv leaves (a) an ABSOLUTE-symlink
  // minor-version alias (cpython-3.11 -> /abs/.../cpython-3.11.15) that would
  // dangle on every relocation, and (b) .lock/.temp/.gitignore bookkeeping.
  // Keep exactly one REAL fully-versioned dir; drop everything else so the
  // bundle carries zero absolute references here.
  let pyName = null
  for (const name of fs.readdirSync(pyRoot)) {
    const p = path.join(pyRoot, name)
    const isRealVersionedDir = /^cpython-\d+\.\d+\.\d+/.test(name) && !fs.lstatSync(p).isSymbolicLink() && fs.lstatSync(p).isDirectory()
    if (isRealVersionedDir) {
      if (pyName) die(`multiple managed pythons under ${pyRoot}: ${pyName}, ${name}`)
      pyName = name
    } else {
      rmrf(p)
      log(`pruned managed-python artifact: .runtime/py/${name}`)
    }
  }
  if (!pyName) die(`no cpython-* dir under ${pyRoot} after uv python install`)
  if (pins.python && !pyName.startsWith(`cpython-${pins.python}-`)) die(`uv installed ${pyName}, not the pinned python ${pins.python}`)
  const pyDirRel = `.runtime/py/${pyName}`
  const pythonExe = target.os === 'win'
    ? path.join(pyRoot, pyName, 'python.exe')
    : path.join(pyRoot, pyName, 'bin', `python${pythonSeriesOf(pyName)}`)
  if (!fs.existsSync(pythonExe)) die(`bundled python not found at ${pythonExe}`)
  const pyVersion = run(pythonExe, ['-c', 'import platform;print(platform.python_version())'], { capture: true }).stdout.trim()

  // ── 4. relocatable venv on the bundled interpreter ─────────────────────────
  const venvDir = path.join(stage, 'venv')
  const buildEnv = {
    ...process.env,
    UV_PYTHON_DOWNLOADS: 'never',
    UV_PYTHON_INSTALL_DIR: pyRoot,
  }
  delete buildEnv.VIRTUAL_ENV
  delete buildEnv.PYTHONPATH
  delete buildEnv.PYTHONHOME
  run(uvHost, ['venv', venvDir, '--relocatable', '--python', pythonExe], { env: buildEnv })
  const pyvenvCfg = fs.readFileSync(path.join(venvDir, 'pyvenv.cfg'), 'utf8')
  if (!/^relocatable\s*=\s*true$/m.test(pyvenvCfg)) die('uv venv did not record relocatable = true in pyvenv.cfg')

  // mac: uv links venv/bin/python -> ABSOLUTE bundled-python path. Re-link
  // relative at pack time so tar carries a location-independent symlink.
  if (target.os === 'mac') relinkMacPython(stage, pyDirRel)

  // ── 5. python deps — the installer's hash-verified premium tier plus the
  //       extras APEX features need (runtime-bundle-extras.mjs, hc-1170):
  //       `uv sync --extra all --extra … --locked` (NOT --all-extras; see install.sh).
  //       Index env is SANITIZED: a mirror index (UV_DEFAULT_INDEX=TUNA etc.)
  //       re-keys package sources and makes --locked fail "lockfile needs to
  //       be updated" (verified with uv 0.11.28) — a bundle must always be
  //       resolved against the lock's recorded registry, host env be damned.
  //       UV_NO_CONFIG is sanitized too: it hides project [tool.uv]
  //       exclude-newer, which makes uv 0.12+ reject the current lock.
  //       --dev-unlocked (local validation ONLY): keeps host index env, drops
  //       --locked, and stamps dev_unlocked into the manifest so such a
  //       bundle is tamper-evident and can never ship silently. ──────────────
  const devUnlocked = Boolean(args['dev-unlocked'])
  const venvPython = target.os === 'win'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python')
  const syncEnv = { ...buildEnv, UV_PROJECT_ENVIRONMENT: venvDir, UV_PYTHON: venvPython }
  if (devUnlocked) {
    warn('--dev-unlocked: NOT hash-verified against uv.lock; manifest will carry dev_unlocked=true')
  } else {
    for (const k of ['UV_DEFAULT_INDEX', 'UV_INDEX_URL', 'UV_EXTRA_INDEX_URL', 'UV_INDEX', 'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'UV_NO_CONFIG']) delete syncEnv[k]
  }
  syncBundleVenv(run, uvHost, { cwd: stage, env: syncEnv, devUnlocked })

  // ── 6. portable Node, the runtime's pin (dist layout == today's HERMES_HOME/node).
  //       HERMES_NODE_DIST_BASE: same override env install.ps1's Install-Node
  //       honors (CN mirror = npmmirror binary mirror). ──────────────────────
  const nodeDistBase = (process.env.HERMES_NODE_DIST_BASE || 'https://nodejs.org/dist').replace(/\/+$/, '')
  let nodeVersion
  try {
    nodeVersion = bundleNodeVersion(pins.node, pins.node ? [] : await fetchJson(`${nodeDistBase}/index.json`))
  } catch (err) {
    die(`${err.message} (${nodeDistBase}/index.json)`)
  }
  log(`portable node ${nodeVersion}${pins.node ? ' (pm/lock.json pin)' : ` (newest ${LEGACY_NODE_SERIES}x: no pm/lock.json)`}`)
  const nodeBase = `node-${nodeVersion}-${target.nodePlat}`
  const nodeArchive = path.join(tools, `${nodeBase}.${target.nodeExt}`)
  await download(`${nodeDistBase}/${nodeVersion}/${nodeBase}.${target.nodeExt}`, nodeArchive)
  const nodeUnpack = path.join(tools, 'node')
  rmrf(nodeUnpack); fs.mkdirSync(nodeUnpack, { recursive: true })
  run(tarBin(), ['-xf', nodeArchive, '-C', nodeUnpack])
  const nodeStage = path.join(stage, '.runtime', 'node')
  fs.renameSync(path.join(nodeUnpack, nodeBase), nodeStage)
  const nodeExe = target.os === 'win' ? path.join(nodeStage, 'node.exe') : path.join(nodeStage, 'bin', 'node')
  const npmCli = path.join(nodeStage, target.os === 'win' ? 'node_modules' : 'lib/node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!fs.existsSync(nodeExe) || !fs.existsSync(npmCli)) die(`staged node incomplete under ${nodeStage}`)

  // npm invocations use the STAGED node (bundle-faithful; ABI == bundle).
  const npmEnv = {
    ...buildEnv,
    npm_config_cache: path.join(tools, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', // Chromium is a lazy COS attachment, never in-bundle (design §2)
    PATH: `${path.dirname(nodeExe)}${path.delimiter}${process.env.PATH}`,
  }
  const npm = (argv, opts = {}) => run(nodeExe, [npmCli, ...argv], { ...opts, env: { ...npmEnv, ...(opts.env || {}) } })

  // ── 7. agent-browser + camofox: npm -g --prefix <node dir> --ignore-scripts
  //       (byte-for-byte the installers' invocation, prefix = bundled node). ──
  npm(['install', '-g', '--prefix', nodeStage, '--ignore-scripts', ...AGENT_BROWSER_SPECS])

  // Hypit is already available on PATH at first boot. Its complete dependency
  // closure is served by our immutable COS registry; no customer npm install.
  const mediaLock = JSON.parse(fs.readFileSync(path.join(stage, 'scripts/media-tools/desktop-lock.json'), 'utf8'))
  npm(['install', '--prefix', path.join(stage, '.runtime/hypit'), '--ignore-scripts',
    '--registry', mediaLock.npm.registry, `@hypit/hypit@${mediaLock.hypit.version}`])
  // `hypit`, and (hc-1177) `openfilm`: off unless Desktop's editor is on, its toolkit installed on first use, never
  // in the bundle. Both are entries into apex_overlay (runtime-node-shims.mjs).
  const nodeBin = target.os === 'win' ? nodeStage : path.join(nodeStage, 'bin')
  for (const shim of runtimeNodeShims(target.os)) {
    fs.writeFileSync(path.join(nodeBin, shim.file), shim.content, shim.mode ? { mode: shim.mode } : undefined)
  }

  // ── 8. no repo npm trees (hc-951). The root and ui-tui installs held only
  //       build tooling. The TUI ships compiled (step 9b, hc-954) and runs on
  //       the bundled Node; every other frontend build refuses inside an
  //       installed engine (apex_overlay/packaged_engine.py), so nothing
  //       here runs `npm ci`. `serve` never builds a frontend. ─────────────

  // ── 9. PortableGit (windows only). Runtime tools need Bash, which MinGit
  //       omits even though its git --version probe succeeds. ──────────────
  let gitComponent = null
  if (target.os === 'win') {
    const gitDir = path.join(stage, '.runtime', 'git')
    const relTag = `v${MINGIT_VERSION}.windows.1`
    const asset = `PortableGit-${MINGIT_VERSION}-64-bit.7z.exe`
    const gitArchive = path.join(tools, asset)
    await download(`https://github.com/git-for-windows/git/releases/download/${relTag}/${asset}`, gitArchive, { headers: githubHeaders() })
    fs.mkdirSync(gitDir, { recursive: true })
    run(gitArchive, [`-o${gitDir}`, '-y'])
    const gitExe = path.join(gitDir, 'cmd', 'git.exe')
    const bashExe = path.join(gitDir, 'bin', 'bash.exe')
    if (!fs.existsSync(gitExe) || !fs.existsSync(bashExe)) die(`PortableGit missing git.exe or bash.exe under ${gitDir}`)
    gitComponent = { path: '.runtime/git', version: MINGIT_VERSION, flavor: 'PortableGit', shell: 'bin/bash.exe' }
  }

  // ── 9b. compiled TUI (hc-954). An installed engine never builds a frontend. ─
  buildPackagedTui({ repoRoot, sha, stage, tools, nodeExe, env: npmEnv })

  // ── 10. small tools: uv + rg into .runtime/bin ─────────────────────────────
  const binDir = path.join(stage, '.runtime', 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  fs.copyFileSync(uvHost, path.join(binDir, `uv${target.exe}`))
  fs.chmodSync(path.join(binDir, `uv${target.exe}`), 0o755)
  const uvxHost = findBin(uvUnpack, `uvx${target.exe}`)
  if (uvxHost) { fs.copyFileSync(uvxHost, path.join(binDir, `uvx${target.exe}`)); fs.chmodSync(path.join(binDir, `uvx${target.exe}`), 0o755) }
  const rgArchiveName = `ripgrep-${RIPGREP_VERSION}-${target.rgTriple}.${target.rgExt}`
  const rgArchive = path.join(tools, rgArchiveName)
  await download(`https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/${rgArchiveName}`, rgArchive, { headers: githubHeaders() })
  const rgUnpack = path.join(tools, 'rg')
  rmrf(rgUnpack); fs.mkdirSync(rgUnpack, { recursive: true })
  run(tarBin(), ['-xf', rgArchive, '-C', rgUnpack])
  const rgBin = findBin(rgUnpack, `rg${target.exe}`)
  if (!rgBin) die(`rg${target.exe} not found inside ${rgArchiveName}`)
  fs.copyFileSync(rgBin, path.join(binDir, `rg${target.exe}`))
  fs.chmodSync(path.join(binDir, `rg${target.exe}`), 0o755)

  const { stageCosFfmpeg } = await import('./media-tools/bundle.mjs')
  const ffmpegComponent = await stageCosFfmpeg({
    stage, tools, target, download,
    extract: (archive, destination) => run(tarBin(), ['-xf', archive, '-C', destination]),
  })

  // ── 11. prune build detritus + neutralize location-bound links ────────────
  for (const rel of pruneUnusedRuntimePaths(stage, target.os)) log(`pruned unused runtime path: ${rel}`)
  prunePycache(stage)
  normalizeStageLinks(stage)

  const macSigning = args['mac-sign-identity']
    ? signMacRuntimePayload(stage, args['mac-sign-identity']) : null
  if (args['mac-notarize'] && !macSigning) die('--mac-notarize requires --mac-sign-identity')
  const macNotarization = args['mac-notarize']
    ? notarizeMacRuntimePayload(stage, outDir) : null

  // ── 12. chromium lazy hook metadata (env reservation, design §2/A2) ───────
  const playwrightVersion = detectPlaywrightVersion(stage, target)

  // ── 13-14. files index + embedded manifest ─────────────────────────────────
  const mutates = fixupMutatedFiles(stage, target)
  const filesIndex = writeFilesIndex(stage)
  const manifest = {
    schema: MANIFEST_SCHEMA,
    kind: 'apexnodes-runtime-bundle',
    framework: FRAMEWORK,
    key,
    runtime_commit: sha,
    os: target.os,
    arch: target.arch,
    format: 'tar.gz',
    created_at: new Date().toISOString(),
    min_desktop_version: minDesktopVersion,
    ...(devUnlocked ? { dev_unlocked: true } : {}),
    build_root: stage,
    ...(macSigning ? { mac_signing: macSigning } : {}),
    ...(macNotarization ? { mac_notarization: macNotarization } : {}),
    components: {
      src: { path: '.', note: 'runtime source tree at bundle root (git archive, no .git)' },
      python: { path: pyDirRel, version: pyVersion, source: 'python-build-standalone (uv-managed)' },
      venv: bundleVenvComponent(uvVersion),
      node: { path: '.runtime/node', version: nodeVersion, npm_prefix: true, globals: AGENT_BROWSER_SPECS },
      ...(gitComponent ? { git: gitComponent } : {}),
      uv: { path: `.runtime/bin/uv${target.exe}`, version: uvVersion },
      ripgrep: { path: `.runtime/bin/rg${target.exe}`, version: RIPGREP_VERSION },
      ffmpeg: ffmpegComponent,
      tui: { path: PACKAGED_TUI_DIR, node: '.runtime/node' },
    },
    chromium: {
      included: false,
      mode: 'lazy-cos',
      playwright_version: playwrightVersion,
      env: { PLAYWRIGHT_BROWSERS_PATH: '{bundle_root}/.runtime/chromium' },
      cos_key_hint: `bundle/${FRAMEWORK}/${key}/${target.os}-${target.arch}/chromium-${playwrightVersion || '<pwver>'}.tar.gz`,
    },
    fixup: {
      script: 'scripts/build-runtime-bundle.mjs',
      command: `{bundle_root}/.runtime/node/${target.os === 'win' ? 'node.exe' : 'bin/node'} {bundle_root}/scripts/build-runtime-bundle.mjs fixup --root {bundle_root}`,
      mutates,
    },
    files_index: filesIndex,
  }
  fs.writeFileSync(path.join(stage, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n')

  // ── 15-16. archive + sha + sibling manifest ────────────────────────────────
  fs.mkdirSync(outDir, { recursive: true })
  const archivePath = path.join(outDir, `${bundleBase}.tar.gz`)
  rmrf(archivePath)
  log('creating archive (this can take a few minutes)...')
  // hc-1058: deterministic, block-diffable archive (see runtime-bundle-archive.mjs);
  // `tar -czf` made every release re-download the whole engine.
  const written = writeRuntimeArchive(stage, archivePath)
  log(`archived ${written.entries} entries in ${written.segments} gzip segments`)
  const archiveSha = sha256File(archivePath)
  const archiveSize = fs.statSync(archivePath).size
  fs.writeFileSync(path.join(outDir, `${bundleBase}.tar.gz.sha256`), `${archiveSha}  ${bundleBase}.tar.gz\n`)
  const sibling = { ...manifest, archive: { name: `${bundleBase}.tar.gz`, sha256: archiveSha, size: archiveSize } }
  fs.writeFileSync(path.join(outDir, `${bundleBase}.manifest.json`), JSON.stringify(sibling, null, 2) + '\n')

  const stageBytes = duBytes(stage)
  const summary = {
    bundle: `${bundleBase}.tar.gz`,
    key,
    runtime_commit: sha,
    os: target.os,
    arch: target.arch,
    python: pyVersion,
    node: nodeVersion,
    uv: uvVersion,
    archive_bytes: archiveSize,
    archive_human: human(archiveSize),
    unpacked_bytes: stageBytes,
    unpacked_human: human(stageBytes),
    files: manifest.files_index.count,
    sha256: archiveSha,
    ...(devUnlocked ? { dev_unlocked: true } : {}),
  }
  log(`BUNDLE_SUMMARY ${JSON.stringify(summary)}`)
  // machine-readable for the workflow
  fs.writeFileSync(path.join(outDir, `${bundleBase}.summary.json`), JSON.stringify(summary, null, 2) + '\n')
  const downloadProofs = {}
  for (const name of fs.readdirSync(tools)) {
    if (name.endsWith('.download-proof.json')) downloadProofs[name] = JSON.parse(fs.readFileSync(path.join(tools, name), 'utf8'))
  }
  fs.writeFileSync(path.join(outDir, 'component-download-proof.json'), JSON.stringify(downloadProofs, null, 2) + '\n')
  if (!args['keep-stage']) rmrf(stage)
  rmrf(tools)
  log(`done: ${archivePath} (${human(archiveSize)})`)
}

function relinkMacPython(root, pyDirRel) {
  const bin = path.join(root, 'venv', 'bin')
  const relTarget = path.join('..', '..', ...pyDirRel.split('/'), 'bin', `python${pythonSeriesOf(path.basename(pyDirRel))}`)
  for (const name of fs.readdirSync(bin)) {
    if (!/^python(\d(\.\d+)?)?$/.test(name)) continue
    const p = path.join(bin, name)
    const st = fs.lstatSync(p)
    if (!st.isSymbolicLink()) continue
    const cur = fs.readlinkSync(p)
    if (path.isAbsolute(cur)) {
      // `python` carries the absolute base-interpreter target; python3/python3.11
      // chain to `python` relatively and stay as-is.
      fs.rmSync(p)
      fs.symlinkSync(relTarget, p)
      log(`re-linked venv/bin/${name} -> ${relTarget}`)
    }
  }
}

// Absolute link targets are location-bound and dangle after relocation — the
// exact failure the win-x64 CI verify caught on npm's workspace links
// (node_modules/@hermes/ink, node_modules/hermes-tui): npm materializes
// workspaces as JUNCTIONS on Windows, and junctions cannot be relative.
//   windows: replace every in-stage-targeted link with a real copy of its
//            target (bundle is immutable, so the copy can never drift).
//   posix:   rewrite absolute in-stage symlinks as equivalent relative links.
// Links pointing OUTSIDE the stage would be a build bug — fail loudly.
// Fixpoint loop: a copied target may itself contain links.
// Remove a symlink/junction WITHOUT following it: unlink for file symlinks,
// rmdir for directory junctions / dir-symlinks (both delete only the reparse
// point, never the target's contents).
function removeLinkOnly(p) {
  try { fs.unlinkSync(p) } catch { fs.rmdirSync(p) }
}

function normalizeStageLinks(root) {
  for (let pass = 0; pass < 4; pass++) {
    let changed = 0
    for (const f of [...walk(root)]) {
      if (f.type !== 'link') continue
      const target = fs.readlinkSync(f.abs)
      if (!path.isAbsolute(target)) continue
      const resolved = path.resolve(path.dirname(f.abs), target)
      if (!(resolved === root || resolved.startsWith(root + path.sep))) {
        die(`link ${f.rel} points outside the stage (${target}) — refusing to ship a machine-bound bundle`)
      }
      if (process.platform === 'win32') {
        removeLinkOnly(f.abs) // NEVER recursive: rm -r through a junction deletes the TARGET's contents
        fs.cpSync(resolved, f.abs, { recursive: true })
        log(`dereferenced windows junction: ${f.rel} -> copy of ${path.relative(root, resolved)}`)
      } else {
        const rel = path.relative(path.dirname(f.abs), resolved)
        removeLinkOnly(f.abs)
        fs.symlinkSync(rel, f.abs)
        log(`re-linked ${f.rel} -> ${rel}`)
      }
      changed++
    }
    if (changed === 0) return
  }
  die('normalizeStageLinks did not reach a fixpoint in 4 passes')
}

// agent-browser.js runs bin/agent-browser-<os.platform()>-<os.arch()> of whichever node starts it, and
// the npm package carries seven. Linux builds are never selectable here. A Mac keeps both Darwin builds:
// a login shell's path_helper can put an x64 (Rosetta Homebrew) node ahead of the bundled one.
export function excludedAgentBrowserBinaries(names, os) {
  const own = os === 'win' ? /^agent-browser-win32-/ : /^agent-browser-darwin-/
  return names.filter(name => /^agent-browser-(?:darwin|linux|linux-musl|win32)-/.test(name) && !own.test(name))
}

export function pruneUnusedRuntimePaths(root, os) {
  const agentBrowserBin = `.runtime/node/${os === 'win' ? '' : 'lib/'}node_modules/agent-browser/bin`
  const binDir = path.join(root, ...agentBrowserBin.split('/'))
  const binaries = fs.existsSync(binDir) ? excludedAgentBrowserBinaries(fs.readdirSync(binDir), os) : []
  const removed = []
  for (const rel of [...BUNDLE_EXCLUDED_PATHS, ...binaries.map(name => `${agentBrowserBin}/${name}`)]) {
    const abs = path.join(root, ...rel.split('/'))
    if (!fs.existsSync(abs)) continue
    rmrf(abs)
    removed.push(rel)
  }
  // A link into a pruned tree would ship dangling and fail only on the user's machine.
  const dangling = [...walk(root)].filter(f => f.type === 'link' && !fs.existsSync(f.abs)).map(f => f.rel)
  if (dangling.length) throw new Error(`pruning left dangling links: ${dangling.join(', ')}`)
  return removed
}

function prunePycache(root) {
  let n = 0
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue
      const p = path.join(dir, e.name)
      if (e.name === '__pycache__') { rmrf(p); n++ } else { stack.push(p) }
    }
  }
  log(`pruned ${n} __pycache__ dirs`)
}

function detectPlaywrightVersion(stage, target) {
  const gmods = path.join(stage, '.runtime', 'node', ...(target.os === 'win' ? ['node_modules'] : ['lib', 'node_modules']))
  const candidates = [
    // observed layout: playwright-core nests under the camofox global
    path.join(gmods, '@askjo', 'camofox-browser', 'node_modules', 'playwright-core', 'package.json'),
    path.join(gmods, 'agent-browser', 'node_modules', 'playwright-core', 'package.json'),
    path.join(gmods, 'playwright-core', 'package.json'),
    path.join(stage, 'node_modules', 'playwright-core', 'package.json'),
    path.join(stage, 'node_modules', 'playwright', 'package.json'),
  ]
  for (const c of candidates) {
    try { return JSON.parse(fs.readFileSync(c, 'utf8')).version } catch { /* next */ }
  }
  return null
}

// hc-954: Desktop verifies an installed engine against files.tsv at every launch and keeps the
// previous one for rollback, so the engine never builds a frontend in place
// (apex_overlay/packaged_engine.py refuses). It ships the TUI compiled the way upstream's sealed
// payloads ship it (scripts/build/agent.py plant_surfaces), and `hermes --tui` runs it on the bundled
// Node. The npm tree that compiles it lives in a scratch copy of the source, never in the stage.
export const PACKAGED_TUI_DIR = 'hermes_cli/tui_dist'

export function buildPackagedTui({ repoRoot, sha, stage, tools, nodeExe, env }) {
  const work = path.join(tools, 'tui-build')
  rmrf(work)
  const source = path.join(work, 'source')
  fs.mkdirSync(source, { recursive: true })
  const srcTar = path.join(work, 'src.tar')
  run('git', ['-C', repoRoot, 'archive', '--format=tar', '-o', srcTar, sha])
  run(tarBin(), ['-xf', srcTar, '-C', source])
  const product = path.join(work, 'product')
  run(nodeExe, [path.join(source, 'scripts/build/node-deps.mjs'), '--source', source, '--workspace', 'ui-tui'], { env })
  run(nodeExe, [path.join(source, 'scripts/build/tui.mjs'), '--source', source, '--out', product], { env })
  plantPackagedTui(product, stage)
  rmrf(work)
}

// The product's dist/ plus its package.json ({"type":"module"}: entry.js is ESM), as plant_surfaces does.
export function plantPackagedTui(product, stage) {
  const destination = path.join(stage, ...PACKAGED_TUI_DIR.split('/'))
  if (fs.existsSync(destination)) throw new Error(`${PACKAGED_TUI_DIR} already exists in the stage; the source tree must not carry a build`)
  fs.cpSync(path.join(product, 'dist'), destination, { recursive: true })
  fs.copyFileSync(path.join(product, 'package.json'), path.join(destination, 'package.json'))
  const entry = path.join(destination, 'entry.js')
  const type = JSON.parse(fs.readFileSync(path.join(destination, 'package.json'), 'utf8')).type
  if (!fs.existsSync(entry) || !fs.statSync(entry).size || type !== 'module') throw new Error(`incomplete compiled TUI in ${destination}`)
  log(`compiled TUI: ${PACKAGED_TUI_DIR}/entry.js`)
}

// The exact files fixup rewrites — verify must skip them (their content is
// location-dependent by design).
function fixupMutatedFiles(root, target) {
  const sp = resolveSitePackages(root, target)
  const spRel = path.relative(root, sp).split(path.sep).join('/')
  const out = ['venv/pyvenv.cfg', FIXUP_STATE_REL]
  for (const name of fs.readdirSync(sp)) {
    if (name.startsWith('__editable__') && (name.endsWith('.py') || name.endsWith('.pth'))) out.push(`${spRel}/${name}`)
    if (name.endsWith('.dist-info')) {
      const du = path.join(sp, name, 'direct_url.json')
      if (fs.existsSync(du)) out.push(`${spRel}/${name}/direct_url.json`)
    }
  }
  return out.sort()
}

function writeFilesIndex(root) {
  log('hashing bundle contents for files.tsv ...')
  const lines = []
  let count = 0
  let total = 0
  for (const f of walk(root)) {
    if (f.rel === FILES_INDEX_REL || f.rel === MANIFEST_NAME) continue
    if (f.type === 'link') {
      lines.push(`${f.rel}\tlink\t0\t${fs.readlinkSync(f.abs)}`)
    } else {
      const st = fs.statSync(f.abs)
      lines.push(`${f.rel}\tfile\t${st.size}\t${sha256File(f.abs)}`)
      total += st.size
    }
    count++
  }
  const text = lines.join('\n') + '\n'
  const dest = path.join(root, FILES_INDEX_REL)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, text)
  return { path: FILES_INDEX_REL, sha256: sha256Text(text), count, total_size: total }
}

function duBytes(root) {
  let total = 0
  for (const f of walk(root)) if (f.type === 'file') total += fs.statSync(f.abs).size
  return total
}

function human(bytes) {
  if (bytes > 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
  if (bytes > 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${bytes} B`
}

// ---------------------------------------------------------------------------
// fixup — stamp an extracted bundle for its current location. Idempotent.
// ---------------------------------------------------------------------------

function loadManifest(root) {
  const p = path.join(root, MANIFEST_NAME)
  if (!fs.existsSync(p)) die(`${MANIFEST_NAME} not found under ${root} — not an extracted bundle?`)
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

function pathForms(p) {
  // A path can be embedded raw, backslash-escaped (py/json source) or
  // forward-slashed. Rewrite all three spellings.
  return [p, p.split('\\').join('\\\\'), p.split('\\').join('/')]
}

function cmdFixup(args) {
  const root = path.resolve(args.root || '.')
  const manifest = loadManifest(root)
  const target = manifest.os === 'win'
    ? { os: 'win' }
    : { os: 'mac' }

  // Previous location: fixup-state (already stamped once) else build_root.
  const statePath = path.join(root, FIXUP_STATE_REL)
  let previousRoot = manifest.build_root
  if (fs.existsSync(statePath)) {
    try { previousRoot = JSON.parse(fs.readFileSync(statePath, 'utf8')).current_root || previousRoot } catch { /* keep build_root */ }
  }

  // 1) pyvenv.cfg home -> the bundled interpreter's directory at THIS location.
  const pyRel = manifest.components.python.path
  const homeDir = manifest.os === 'win'
    ? path.join(root, ...pyRel.split('/'))
    : path.join(root, ...pyRel.split('/'), 'bin')
  const cfgPath = path.join(root, 'venv', 'pyvenv.cfg')
  const cfg = fs.readFileSync(cfgPath, 'utf8')
  const newCfg = cfg.replace(/^home\s*=.*$/m, `home = ${homeDir}`)
  if (newCfg !== cfg) fs.writeFileSync(cfgPath, newCfg)
  log(`pyvenv.cfg home = ${homeDir}`)

  // 2) editable-install artifacts: literal path replace previousRoot -> root.
  let rewrites = 0
  if (previousRoot && previousRoot !== root) {
    const oldForms = pathForms(previousRoot)
    const newForms = pathForms(root)
    for (const rel of manifest.fixup.mutates) {
      if (rel === 'venv/pyvenv.cfg' || rel === FIXUP_STATE_REL) continue
      const p = path.join(root, ...rel.split('/'))
      if (!fs.existsSync(p)) continue
      let text = fs.readFileSync(p, 'utf8')
      let changed = false
      for (let i = 0; i < oldForms.length; i++) {
        if (text.includes(oldForms[i])) { text = text.split(oldForms[i]).join(newForms[i]); changed = true }
      }
      if (changed) { fs.writeFileSync(p, text); rewrites++ }
    }
  }
  log(`rewrote ${rewrites} editable-install file(s) (${previousRoot === root ? 'already at this root' : `from ${previousRoot}`})`)

  // 3) mac: venv/bin/python must be a RELATIVE symlink into the bundle.
  // lstat (not existsSync): on a user machine an absolute build-host target is
  // a BROKEN symlink — existsSync follows it and reports false, which would
  // skip exactly the repair this exists for.
  if (target.os === 'mac') {
    const p = path.join(root, 'venv', 'bin', 'python')
    let st = null
    try { st = fs.lstatSync(p) } catch { st = null }
    if (st && st.isSymbolicLink() && path.isAbsolute(fs.readlinkSync(p))) {
      const relTarget = path.join('..', '..', ...pyRel.split('/'), 'bin', `python${pythonSeriesOf(path.basename(pyRel))}`)
      fs.rmSync(p)
      fs.symlinkSync(relTarget, p)
      log(`re-linked venv/bin/python -> ${relTarget}`)
    }
  }

  fs.writeFileSync(statePath, JSON.stringify({ current_root: root, stamped_at: new Date().toISOString() }, null, 2) + '\n')
  log(`fixup complete: ${root}`)
}

// ---------------------------------------------------------------------------
// verify — re-hash against files.tsv (skips fixup-mutated files).
// ---------------------------------------------------------------------------

// Reads kept in flight. fs.promises work runs on libuv's threadpool, which is
// sized from UV_THREADPOOL_SIZE once at process start (default 4; setting it
// from this script is too late), so only min(this, pool) reads overlap. On
// Windows the first open of each freshly extracted file waits on the antivirus
// scan, so that overlap sets the first-boot verify time: hc-923 measured 67,596
// files on win-5090 at 87 s with 4 in flight and 26 s with 16. Callers spawn
// this tool with UV_THREADPOOL_SIZE set to this value.
export const VERIFY_READS_IN_FLIGHT = 16

export async function verifyBundle(root, onProgress = () => {}) {
  const manifest = loadManifest(root)
  const skip = new Set([...manifest.fixup.mutates, FILES_INDEX_REL, MANIFEST_NAME])
  const text = fs.readFileSync(path.join(root, FILES_INDEX_REL), 'utf8')
  if (sha256Text(text) !== manifest.files_index.sha256) throw new Error('files.tsv does not match the sha recorded in the manifest')
  const entries = text.split('\n').filter(Boolean).map(line => line.split('\t')).filter(([rel]) => !skip.has(rel))
  let cursor = 0
  let checked = 0
  const bad = []
  // Bound memory and open files. Reusing buffers avoids allocating/zeroing 4 MiB
  // for each of ~60,000 entries; overlapping reads avoids serial Windows I/O.
  const worker = async () => {
    const buffer = Buffer.allocUnsafe(256 * 1024)
    while (cursor < entries.length) {
      const [rel, type, sizeStr, digest] = entries[cursor++]
      const p = path.join(root, ...rel.split('/'))
      let ok = false
      try {
        if (type === 'link') {
          ok = await fs.promises.readlink(p) === digest || /^venv\/bin\/python/.test(rel)
        } else {
          const file = await fs.promises.open(p, 'r')
          try {
            if ((await file.stat()).size === Number(sizeStr)) {
              const hash = createHash('sha256')
              let bytesRead
              do {
                ({ bytesRead } = await file.read(buffer, 0, buffer.length, null))
                if (bytesRead) hash.update(buffer.subarray(0, bytesRead))
              } while (bytesRead)
              ok = hash.digest('hex') === digest
            }
          } finally { await file.close() }
        }
      } catch { ok = false }
      if (!ok) bad.push(rel)
      checked++
      if (checked % 5000 === 0) onProgress(checked, entries.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(VERIFY_READS_IN_FLIGHT, entries.length) }, worker))
  if (bad.length) throw new Error(`verify FAILED: ${bad.length} of ${checked} entries mismatched: ${bad.sort().slice(0, 40).join(', ')}`)
  return { checked, skipped: skip.size }
}

async function cmdVerify(args) {
  const started = Date.now()
  const { checked, skipped } = await verifyBundle(path.resolve(args.root || '.'),
    (done, total) => log(`verified ${done}/${total} entries...`))
  log(`verify OK: ${checked} entries match (skipped ${skipped} fixup-mutable files; ${((Date.now() - started) / 1000).toFixed(1)}s)`)
}

// ---------------------------------------------------------------------------
// smoke — extract → fixup → verify → probes → move → re-fixup → probes.
// ---------------------------------------------------------------------------

async function cmdSmoke(args) {
  if (!args.archive) die('smoke requires --archive <runtime-bundle-*.tar.gz>')
  const archive = path.resolve(args.archive)
  const work = path.resolve(args.workdir || path.join(os.tmpdir(), `hb-smoke-${process.pid}`))
  rmrf(work)
  const rootA = path.join(work, 'a')
  fs.mkdirSync(rootA, { recursive: true })

  // .sha256 sidecar gate first — the same check the installer will run.
  const shaFile = `${archive}.sha256`
  if (fs.existsSync(shaFile)) {
    const expected = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0]
    const actual = sha256File(archive)
    if (expected !== actual) die(`archive sha mismatch: ${actual} != ${expected}`)
    log('archive sha256 OK')
  } else {
    warn('no .sha256 sidecar next to archive; skipping archive hash gate')
  }

  log(`extracting to ${rootA} ...`)
  run(tarBin(), ['-xzf', archive, '-C', rootA])

  const manifest = loadManifest(rootA)
  const nodeRel = manifest.os === 'win' ? ['.runtime', 'node', 'node.exe'] : ['.runtime', 'node', 'bin', 'node']
  const bundledNode = (root) => path.join(root, ...nodeRel)
  const bundledTool = (root) => path.join(root, 'scripts', 'build-runtime-bundle.mjs')

  // Hermetic probe environment: `hermes --version` walks the full CLI import
  // chain on mac/win (the ultrafast pre-import path is Termux-only) and may
  // touch $HOME/.hermes state — never let probes poke the build host's real
  // hermes home (CI determinism + local-seat safety).
  const proofs = []
  const notarizationChecks = []
  const recordNotarizationCheck = check => {
    notarizationChecks.push(check)
    fs.writeFileSync(`${archive}.notarization-checks.json`, JSON.stringify({ runtime_commit: manifest.runtime_commit, checks: notarizationChecks }, null, 2) + '\n')
  }
  const runProbes = async (root, label) => {
    const probeEnv = runtimeSmokeEnvironment(root, path.join(work, `home-${path.basename(root)}`), manifest)
    log(`── probes @ ${label} (${root})`)
    // fixup + verify with the BUNDLED node running the BUNDLED tool copy.
    run(bundledNode(root), [bundledTool(root), 'fixup', '--root', root], { env: probeEnv })
    run(bundledNode(root), [bundledTool(root), 'verify', '--root', root], { env: { ...probeEnv, UV_THREADPOOL_SIZE: String(VERIFY_READS_IN_FLIGHT) } })

    const venvBin = manifest.os === 'win' ? path.join(root, 'venv', 'Scripts') : path.join(root, 'venv', 'bin')
    const py = path.join(venvBin, manifest.os === 'win' ? 'python.exe' : 'python')

    // interpreter identity + venv/base wiring
    const idn = run(py, ['-c', [
      'import sys',
      `assert sys.version_info[:2] == (${pythonSeriesOf(path.basename(manifest.components.python.path)).split('.').join(',')}), sys.version`,
      'assert sys.prefix != sys.base_prefix, "not a venv"',
      'assert ".runtime" in sys.base_prefix, sys.base_prefix',
      'print("python-ok", sys.version.split()[0], sys.base_prefix)',
    ].join('\n')], { capture: true, env: probeEnv })
    log(idn.stdout.trim())

    // Editable finder covers packages AND py-modules. Import the same config
    // boundary Desktop probes at startup; top-level hermes_cli alone does not
    // prove that PyYAML or the configuration path is intact.
    probeRuntimeImports(py, { env: probeEnv, cwd: os.tmpdir(), root })
    log('imports-ok (core, providers, native extensions, document dependencies; origins inside bundle)')

    // entry-point trampoline end to end (the real relocation assertion)
    const hermes = path.join(venvBin, manifest.os === 'win' ? 'hermes.exe' : 'hermes')
    const v = run(hermes, ['--version'], { capture: true, env: probeEnv, cwd: os.tmpdir() })
    log(`hermes --version: ${(v.stdout || v.stderr).trim().split('\n')[0]}`)

    // bundled tool binaries
    const nv = run(bundledNode(root), ['--version'], { capture: true, env: probeEnv }).stdout.trim()
    const wantNode = manifest.components?.node?.version
    if (!wantNode || nv !== wantNode) die(`bundled node is ${nv}, the manifest records ${wantNode || 'none'}`)
    log(`node-ok ${nv}`)
    const exe = manifest.os === 'win' ? '.exe' : ''
    run(path.join(root, '.runtime', 'bin', `rg${exe}`), ['--version'], { capture: true, env: probeEnv })
    run(path.join(root, '.runtime', 'bin', `uv${exe}`), ['--version'], { capture: true, env: probeEnv })
    log('rg-ok uv-ok')
    if (manifest.os === 'win') {
      const gv = run(path.join(root, '.runtime', 'git', 'cmd', 'git.exe'), ['--version'], { capture: true, env: probeEnv }).stdout.trim()
      log(`git-ok ${gv}`)
      const bash = path.join(root, '.runtime', 'git', 'bin', 'bash.exe')
      const shellEnv = {
        ...probeEnv,
        PATH: [path.join(root, '.runtime', 'git', 'bin'), path.join(root, '.runtime', 'git', 'usr', 'bin')].join(path.delimiter),
      }
      const shell = run(bash, ['--noprofile', '--norc', '-c', 'test -n "$BASH_VERSION" && test "$(printf portable | sed s/portable/bundle/)" = bundle && git --version'], { capture: true, env: shellEnv })
      log(`bash-ok ${shell.stdout.trim()}`)
    }
    if (manifest.os === 'mac' && manifest.mac_signing) {
      const executables = [py, bundledNode(root), path.join(root, '.runtime', 'bin', 'rg'), path.join(root, '.runtime', 'bin', 'uv')]
      for (const executable of executables) {
        if (manifest.mac_notarization) {
          await verifyNotarizedMacExecutable(executable, manifest.mac_notarization, { env: probeEnv, onDiagnostic: recordNotarizationCheck })
        } else {
          run('codesign', ['--verify', '--strict', executable], { env: probeEnv })
        }
      }
      log('native-signatures-ok (Python, Node, rg, uv)')
    }
    // agent-browser global shim landed in the npm prefix
    const shim = manifest.os === 'win'
      ? path.join(root, '.runtime', 'node', 'node_modules', 'agent-browser')
      : path.join(root, '.runtime', 'node', 'lib', 'node_modules', 'agent-browser')
    if (!fs.existsSync(shim)) die(`agent-browser not found under the bundled npm prefix (${shim})`)
    log('agent-browser-ok (npm -g prefix)')
    proofs.push({ location: label, root, native_target: `${manifest.os}-${manifest.arch}`, imports: 'core/providers/native/extensions/document-dependencies',
      tui: await probeBundledTui(root, manifest, probeEnv, log),
      backend: await probeBundledBackend(root, manifest, probeEnv, log) })
  }

  await runProbes(rootA, 'extract location')

  // The core hc-472 claim: the SAME tree keeps working after a move.
  const rootB = path.join(work, 'b')
  fs.renameSync(rootA, rootB)
  await runProbes(rootB, 'moved location')

  if (!args.keep) rmrf(work)
  fs.writeFileSync(`${archive}.smoke-proof.json`, JSON.stringify({ runtime_commit: manifest.runtime_commit, locations: proofs, privateWorkspaceRemoved: !args.keep }, null, 2) + '\n')
  log('SMOKE OK')
}

// ---------------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = parseArgs(process.argv.slice(2))
  const sub = args._[0]
  switch (sub) {
    case 'build': await cmdBuild(args); break
    case 'fixup': cmdFixup(args); break
    case 'verify': await cmdVerify(args); break
    case 'smoke': await cmdSmoke(args); break
    default:
      die('usage: build-runtime-bundle.mjs <build|fixup|verify|smoke> [--out DIR] [--ref REF] [--root DIR] [--archive FILE] [--workdir DIR] [--min-desktop-version X] [--uv-version X] [--keep-stage] [--keep]')
  }
}
