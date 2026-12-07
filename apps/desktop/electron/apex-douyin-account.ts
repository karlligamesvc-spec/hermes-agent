/**
 * apex-douyin-account.ts — connecting the signed-in person's own 抖音 account on this computer (hc-1329).
 *
 * APEX Desktop reads the person's own Douyin account (their works with counts, their favorites,
 * the text of their own videos) through Douyin's official CLI, douyin-open-cli; the engine's
 * three read tools run it (apex_overlay/douyin_read.py). This is the main-process half:
 *
 * - Is Douyin open to this account here: `GET /api/v1/desktop/douyin` with the login JWT and
 *   this Desktop's version and platform (apex-nodes douyin_read_access.desktop_answer). Yes names
 *   the one CLI package this build may install, the checksums of the archive and of the
 *   executable in it, and the folder this APEX account's Douyin login is kept in. Kept a minute.
 * - Installing that CLI: the archive from Douyin's own release directory, refused unless its size
 *   and SHA-256 match (downloadWithResume checks both); only the executable is taken out of it,
 *   and it must match too before it is moved into place.
 * - Connecting: `auth login --begin` gives the page the Douyin app scans; the renderer draws it as
 *   a QR code and polls `auth login --complete` until the person has confirmed in the app. The
 *   login stays in the account's folder on this computer and never goes to APEX.
 * - Disconnecting: `auth logout`, then the login files are deleted.
 *
 * The folder layout is the engine's too (one per computer, under the Hermes root):
 *
 *     <root>/apex/douyin/cli/<version>/douyin-open-cli
 *     <root>/apex/douyin/accounts/<account>/{home,tmp,config,auth}, connected.json, run.lock
 *
 * Every run gets only its six variables (no key, proxy or token of APEX's), and one run at a
 * time per account: `run.lock` is created with `wx` here and with O_EXCL in the engine.
 *
 * Off means nothing: with the switch off, on anything but macOS, signed out, or while the
 * Scheduler says no, status is `available: false`, connect refuses, and Settings shows no Douyin.
 *
 * Electron-free: unit-tested with `vitest --project electron`.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { downloadWithResume } from './apex-bundle-download'
import { desktopClientHeaders } from './apex-desktop-client'
import { DOUYIN_ACTIVE_ENV } from './apex-douyin'

export const DOUYIN_ANSWER_PATH = '/api/v1/desktop/douyin'
/** Douyin's own release directory (the base address of its install.sh). */
export const CLI_RELEASE_BASE = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/'
export const CLI_EXECUTABLE = 'douyin-open-cli'
export const CONNECTED_FILE = 'connected.json'
export const LOCK_NAME = 'run.lock'

const ACCOUNT_SUBDIRS = ['home', 'tmp', 'config', 'auth'] as const
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const ANSWER_TTL_MS = 60_000
const RUN_TIMEOUT_MS = 60_000
const LOCK_STALE_MS = 120_000
const LOCK_WAIT_MS = 30_000
const MIN_POLL_MS = 2_000
const DEFAULT_EXPIRY_MS = 5 * 60_000
const MAX_EXPIRY_MS = 15 * 60_000
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
const MAX_EXECUTABLE_BYTES = 128 * 1024 * 1024
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
/** The scan page is Douyin's own: these hosts and their subdomains, over https. */
const LOGIN_HOSTS = ['douyin.com', 'amemv.com']

const HEX64 = /^[0-9a-f]{64}$/
const HEX32 = /^[0-9a-f]{32}$/
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/

export interface DouyinCli {
  version: string
  url: string
  sha256: string
  size: number
  executable: string
  executableSha256: string
  executableSize: number
}

export interface DouyinAnswer {
  enabled: boolean
  cli: DouyinCli | null
  account: string | null
}

export const DOUYIN_CLOSED: DouyinAnswer = Object.freeze({ enabled: false, cli: null, account: null })

export interface RunResult {
  code: null | number
  stdout: string
  timedOut: boolean
}

export type RunFile = (
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; timeoutMs: number }
) => Promise<RunResult>

export interface DouyinDeps {
  accessToken: () => string
  apiBase: () => string
  getJson: (url: string, opts: { bearer: string; headers?: Record<string, string> }) => Promise<unknown>
  log: (line: string) => void
  hermesHome: string
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  runFile: RunFile
  download: (o: { url: string; dest: string; sha256: string; size: number; log: (line: string) => void }) => Promise<unknown>
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** The Scheduler's answer for one login, kept a minute. */
  cache: { answer: DouyinAnswer; at: number; key: string }
}

export interface DouyinStatus {
  /** False: show nothing (switch off, not macOS, signed out, or not open to this account). */
  available: boolean
  connected: boolean
  /** Was connected here, and Douyin says the login is no longer valid. */
  expired: boolean
}

export interface DouyinConnectResult {
  ok: boolean
  message?: 'BUSY' | 'INSTALL_FAILED' | 'LOGIN_FAILED' | 'UNAVAILABLE'
  qrUrl?: string
  intervalMs?: number
  expiresInMs?: number
}

export interface DouyinPollResult {
  ok: boolean
  status?: 'denied' | 'expired' | 'pending' | 'success'
  message?: 'LOGIN_FAILED' | 'UNAVAILABLE'
}

type CliReply = Record<string, unknown>

interface OpenAnswer {
  account: string
  cli: DouyinCli
}

export interface DouyinPaths {
  root: string
  binary: string
  folder: string
  downloads: string
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown, pattern: RegExp): null | string {
  return typeof value === 'string' && pattern.test(value) ? value : null
}

function wholeUpTo(value: unknown, max: number): null | number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : null
}

/** A CLI package of exactly the shape the Scheduler pins, from Douyin's own release directory; else null. */
function parseCli(raw: unknown): DouyinCli | null {
  const cli = record(raw)
  const version = text(cli.version, VERSION)
  const url = typeof cli.url === 'string' ? cli.url : ''
  const archive = url.startsWith(CLI_RELEASE_BASE) ? url.slice(CLI_RELEASE_BASE.length) : ''
  const sha256 = text(cli.sha256, HEX64)
  const size = wholeUpTo(cli.size, MAX_ARCHIVE_BYTES)
  const executableSha256 = text(cli.executable_sha256, HEX64)
  const executableSize = wholeUpTo(cli.executable_size, MAX_EXECUTABLE_BYTES)
  const named = version !== null && /^[a-z0-9.-]+\.tar\.gz$/.test(archive) && archive.startsWith(`${CLI_EXECUTABLE}-${version}-`)

  if (!named || cli.executable !== CLI_EXECUTABLE || !sha256 || !size || !executableSha256 || !executableSize) {
    return null
  }

  return { version, url, sha256, size, executable: CLI_EXECUTABLE, executableSha256, executableSize }
}

/** The Scheduler's answer, or closed for anything not exactly of the shape it sends. Pure. */
export function parseDouyinAnswer(raw: unknown): DouyinAnswer {
  const block = record(raw)
  const cli = parseCli(block.cli)
  const account = text(block.account, HEX32)

  return block.enabled === true && cli && account ? { enabled: true, cli, account } : DOUYIN_CLOSED
}

export function douyinPaths(hermesHome: string, open: OpenAnswer): DouyinPaths {
  const root = path.join(hermesHome, 'apex', 'douyin')

  return {
    root,
    binary: path.join(root, 'cli', open.cli.version, CLI_EXECUTABLE),
    folder: path.join(root, 'accounts', open.account),
    downloads: path.join(root, 'downloads')
  }
}

/** The CLI's whole environment: nothing of APEX's (keys, proxies, tokens) reaches a third-party binary. */
export function douyinCliEnv(folder: string): Record<string, string> {
  return {
    PATH: SYSTEM_PATH,
    LANG: 'zh_CN.UTF-8',
    HOME: path.join(folder, 'home'),
    TMPDIR: path.join(folder, 'tmp'),
    DOUYIN_OPEN_CLI_CONFIG_DIR: path.join(folder, 'config'),
    DOUYIN_OPEN_CLI_AUTH_DIR: path.join(folder, 'auth')
  }
}

/** The page the Douyin app scans must be Douyin's own, over https. */
export function isDouyinLoginAddress(raw: unknown): boolean {
  try {
    const url = new URL(String(raw))

    return url.protocol === 'https:' && LOGIN_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
  } catch {
    return false
  }
}

export async function readDouyinAnswer(deps: DouyinDeps): Promise<DouyinAnswer> {
  const token = String(deps.accessToken() || '').trim()

  if (!token) {
    return DOUYIN_CLOSED
  }

  const key = createHash('sha256').update(token).digest('hex')

  if (deps.cache.key === key && deps.now() - deps.cache.at < ANSWER_TTL_MS) {
    return deps.cache.answer
  }

  const url = `${String(deps.apiBase() || '').replace(/\/+$/, '')}${DOUYIN_ANSWER_PATH}`

  try {
    const answer = parseDouyinAnswer(await deps.getJson(url, { bearer: token, headers: desktopClientHeaders(deps.env) }))
    Object.assign(deps.cache, { key, at: deps.now(), answer })

    return answer
  } catch (error) {
    // Not kept: the next look asks again.
    deps.log(`[douyin] could not read whether Douyin is open here: ${error instanceof Error ? error.message : String(error)}`)

    return DOUYIN_CLOSED
  }
}

async function openAnswer(deps: DouyinDeps): Promise<null | OpenAnswer> {
  if (deps.env[DOUYIN_ACTIVE_ENV] !== '1' || deps.platform !== 'darwin') {
    return null
  }

  const answer = await readDouyinAnswer(deps)

  return answer.enabled && answer.cli && answer.account ? { account: answer.account, cli: answer.cli } : null
}

export class DouyinBusy extends Error {}

function lockIsStale(lock: string): boolean {
  try {
    return Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS
  } catch {
    return false // released meanwhile
  }
}

/** One CLI run at a time per account, across processes: a token refresh rewrites the login files. */
export async function withAccountLock<T>(deps: Pick<DouyinDeps, 'now' | 'sleep'>, folder: string, run: () => Promise<T>): Promise<T> {
  const lock = path.join(folder, LOCK_NAME)
  const deadline = deps.now() + LOCK_WAIT_MS

  for (;;) {
    try {
      fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })

      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
    }

    if (lockIsStale(lock)) {
      fs.rmSync(lock, { force: true })

      continue
    }

    if (deps.now() >= deadline) {
      throw new DouyinBusy('another Douyin run holds this account')
    }

    await deps.sleep(200)
  }

  try {
    return await run()
  } finally {
    fs.rmSync(lock, { force: true })
  }
}

function failed(code: string): CliReply {
  return { ok: false, error: { code } }
}

function codeOf(reply: CliReply): string {
  return String(record(reply.error).code ?? '')
}

function succeeded(reply: CliReply): boolean {
  const errNo = record(reply.data).err_no

  return reply.ok === true && (errNo === undefined || errNo === null || errNo === 0)
}

/** The CLI's own object: `data.data` when nested, else `data`. */
function payloadOf(reply: CliReply): Record<string, unknown> {
  const data = record(reply.data)
  const inner = data.data

  return inner && typeof inner === 'object' && !Array.isArray(inner) ? record(inner) : data
}

function prepareFolders(folder: string): void {
  for (const dir of [folder, ...ACCOUNT_SUBDIRS.map(name => path.join(folder, name))]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
  }
}

/** Run one CLI command for the account: its JSON reply, or a reply shaped like a failure. */
export async function runDouyinCli(deps: DouyinDeps, paths: DouyinPaths, args: string[]): Promise<CliReply> {
  if (!fs.existsSync(paths.binary)) {
    return failed('AUTH_CLI_MISSING')
  }

  let done: RunResult

  try {
    prepareFolders(paths.folder)
    done = await withAccountLock(deps, paths.folder, () =>
      deps.runFile(paths.binary, args, {
        cwd: path.join(paths.folder, 'home'),
        env: douyinCliEnv(paths.folder),
        timeoutMs: RUN_TIMEOUT_MS
      })
    )
  } catch (error) {
    return failed(error instanceof DouyinBusy ? 'BUSY' : 'START_FAILED')
  }

  if (done.timedOut) {
    return failed('TIMEOUT')
  }

  try {
    const reply = JSON.parse(done.stdout || '{}')

    return reply && typeof reply === 'object' && !Array.isArray(reply) ? reply : failed('NOT_JSON')
  } catch {
    return failed('NOT_JSON')
  }
}

function executableMatches(file: string, cli: DouyinCli): boolean {
  try {
    const stat = fs.lstatSync(file)

    if (!stat.isFile() || stat.size !== cli.executableSize) {
      return false
    }

    return createHash('sha256').update(fs.readFileSync(file)).digest('hex') === cli.executableSha256
  } catch {
    return false
  }
}

/** The pinned CLI in place: kept when the one there matches, else downloaded, checked and moved in. */
export async function installDouyinCli(deps: DouyinDeps, paths: DouyinPaths, cli: DouyinCli): Promise<boolean> {
  if (executableMatches(paths.binary, cli)) {
    return true
  }

  const archive = path.join(paths.downloads, path.basename(new URL(cli.url).pathname))
  const staging = path.join(paths.downloads, `staging-${process.pid}-${deps.now()}`)

  try {
    await deps.download({ url: cli.url, dest: archive, sha256: cli.sha256, size: cli.size, log: deps.log })
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 })

    const untar = await deps.runFile('/usr/bin/tar', ['-xzf', archive, '-C', staging, cli.executable], {
      cwd: staging,
      env: { PATH: SYSTEM_PATH },
      timeoutMs: RUN_TIMEOUT_MS
    })

    const extracted = path.join(staging, cli.executable)

    if (untar.code !== 0 || !executableMatches(extracted, cli)) {
      deps.log('[douyin] the CLI in the archive does not match its pin; not installed')

      return false
    }

    fs.chmodSync(extracted, 0o755)
    fs.mkdirSync(path.dirname(paths.binary), { recursive: true })
    fs.renameSync(extracted, paths.binary)
    deps.log(`[douyin] installed ${CLI_EXECUTABLE} ${cli.version}`)

    return true
  } catch (error) {
    deps.log(`[douyin] install failed: ${error instanceof Error ? error.message : String(error)}`)

    return false
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
    fs.rmSync(archive, { force: true })
  }
}

export async function douyinStatus(deps: DouyinDeps): Promise<DouyinStatus> {
  const open = await openAnswer(deps)

  if (!open) {
    return { available: false, connected: false, expired: false }
  }

  const paths = douyinPaths(deps.hermesHome, open)

  if (!fs.existsSync(path.join(paths.folder, CONNECTED_FILE))) {
    return { available: true, connected: false, expired: false }
  }

  const reply = await runDouyinCli(deps, paths, ['auth', 'status'])

  if (!succeeded(reply)) {
    // Douyin did not say (busy, offline): the tools report a lapsed login when they meet one.
    return { available: true, connected: true, expired: false }
  }

  const loggedIn = payloadOf(reply).logged_in === true

  return { available: true, connected: loggedIn, expired: !loggedIn }
}

function pollInterval(seconds: unknown): number {
  return typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(MIN_POLL_MS, seconds * 1000) : MIN_POLL_MS
}

function expiresIn(deps: DouyinDeps, expiresAt: unknown): number {
  const at = typeof expiresAt === 'string' ? Date.parse(expiresAt) : Number.NaN

  return Number.isFinite(at) ? Math.min(Math.max(at - deps.now(), MIN_POLL_MS), MAX_EXPIRY_MS) : DEFAULT_EXPIRY_MS
}

export async function douyinConnect(deps: DouyinDeps): Promise<DouyinConnectResult> {
  const open = await openAnswer(deps)

  if (!open) {
    return { ok: false, message: 'UNAVAILABLE' }
  }

  const paths = douyinPaths(deps.hermesHome, open)

  if (!(await installDouyinCli(deps, paths, open.cli))) {
    return { ok: false, message: 'INSTALL_FAILED' }
  }

  const reply = await runDouyinCli(deps, paths, ['auth', 'login', '--begin'])
  const data = payloadOf(reply)

  if (!succeeded(reply) || !isDouyinLoginAddress(data.verification_url)) {
    return { ok: false, message: codeOf(reply) === 'BUSY' ? 'BUSY' : 'LOGIN_FAILED' }
  }

  return {
    ok: true,
    qrUrl: String(data.verification_url),
    intervalMs: pollInterval(data.interval_seconds),
    expiresInMs: expiresIn(deps, data.expires_at)
  }
}

export async function douyinPoll(deps: DouyinDeps): Promise<DouyinPollResult> {
  const open = await openAnswer(deps)

  if (!open) {
    return { ok: false, message: 'UNAVAILABLE' }
  }

  const paths = douyinPaths(deps.hermesHome, open)
  const reply = await runDouyinCli(deps, paths, ['auth', 'login', '--complete'])

  if (!succeeded(reply)) {
    // Another run held the account a moment: try again on the next tick.
    return codeOf(reply) === 'BUSY' ? { ok: true, status: 'pending' } : { ok: false, message: 'LOGIN_FAILED' }
  }

  const data = payloadOf(reply)

  if (data.status === 'success' && data.logged_in === true) {
    const marker = { connectedAt: deps.now(), version: open.cli.version }
    fs.writeFileSync(path.join(paths.folder, CONNECTED_FILE), `${JSON.stringify(marker)}\n`, { mode: 0o600 })

    return { ok: true, status: 'success' }
  }

  return { ok: true, status: data.status === 'expired' || data.status === 'denied' ? data.status : 'pending' }
}

export async function douyinDisconnect(deps: DouyinDeps): Promise<{ ok: boolean }> {
  const open = await openAnswer(deps)

  if (!open) {
    return { ok: false }
  }

  const paths = douyinPaths(deps.hermesHome, open)
  // Douyin ends the session too, when it can be reached; the files go either way.
  await runDouyinCli(deps, paths, ['auth', 'logout'])
  fs.rmSync(path.join(paths.folder, CONNECTED_FILE), { force: true })
  fs.rmSync(path.join(paths.folder, 'auth'), { recursive: true, force: true })

  return { ok: true }
}

/** Run a child with stdin closed, stdout kept (capped), stderr dropped, and a hard timeout. */
export const spawnFile: RunFile = (file, args, { cwd, env, timeoutMs }) =>
  new Promise(resolve => {
    const chunks: Buffer[] = []
    let bytes = 0
    let timedOut = false
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length

      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill('SIGKILL')
      } else {
        chunks.push(chunk)
      }
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ code: null, stdout: '', timedOut })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), timedOut })
    })
  })

/** Never throws: what the IPC handlers call. */
export async function safely<T>(deps: Pick<DouyinDeps, 'log'>, fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    deps.log(`[douyin] ${error instanceof Error ? error.message : String(error)}`)

    return fallback
  }
}

export function douyinDeps(
  reads: Pick<DouyinDeps, 'accessToken' | 'apiBase' | 'getJson' | 'log'>,
  hermesHome: string
): DouyinDeps {
  return {
    accessToken: reads.accessToken,
    apiBase: reads.apiBase,
    getJson: reads.getJson,
    log: reads.log,
    hermesHome,
    env: process.env,
    platform: process.platform,
    runFile: spawnFile,
    download: o => downloadWithResume(o),
    now: Date.now,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    cache: { answer: DOUYIN_CLOSED, at: 0, key: '' }
  }
}
