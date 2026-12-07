/**
 * apex-douyin-account.ts — connecting the signed-in person's own 抖音 account on this computer (hc-1329).
 *
 * APEX Desktop reads the person's own Douyin account (their works with counts, their favorites,
 * the text of their own videos) through Douyin's official CLI, douyin-open-cli; the engine's
 * three read tools run it (apex_overlay/douyin_read.py). This is the main-process half:
 *
 * - Is Douyin open to this account here: `GET /api/v1/desktop/douyin` with the login JWT and
 *   this Desktop's version and platform (apex-nodes douyin_read_access.desktop_answer). Yes names
 *   the CLI version this build may install, the size and SHA-256 of its archive and of the
 *   executable in it, and the folder this APEX account's Douyin login is kept in. Kept a minute.
 *   The Scheduler never names an address.
 * - Installing that CLI, only when the person clicks 连接: the archive comes from Douyin's own
 *   release host, fixed here (CLI_ORIGIN), and a redirect is followed only within that host. Its
 *   size and SHA-256 are checked before anything in it is read; then every entry in it must be a
 *   regular file or a folder with a plain relative name (no link, device, absolute name or `..`),
 *   the executable alone is taken out and checked, and it is written for this user only (0700).
 *   Anything that does not match reads CLI_CHANGED: nothing is installed or run, no other CLI is
 *   used in its place, and nothing here loosens a check. A new pin is a reviewed Scheduler change.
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
 * Scheduler says no, status is `available: false`, connect refuses, nothing is downloaded, and
 * Settings shows no Douyin.
 *
 * Electron-free: unit-tested with `vitest --project electron`.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

import { desktopClientHeaders } from './apex-desktop-client'
import { DOUYIN_ACTIVE_ENV } from './apex-douyin'

export const DOUYIN_ANSWER_PATH = '/api/v1/desktop/douyin'
/** Douyin's own release host (its install.sh downloads from here): the only place a CLI comes from. */
export const CLI_ORIGIN = 'https://lf-aihub.douyinpic.com'
const CLI_RELEASE_DIR = '/obj/developer/douyin-open-cli/'
/** Douyin's name for the Apple-silicon Mac build, the one platform the Scheduler pins so far. */
const CLI_TARGET = 'darwin-arm64'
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
const DOWNLOAD_TIMEOUT_MS = 60_000
const MAX_REDIRECTS = 3
/** Room beside the executable, unpacked, for the archive's other entries (Douyin's own docs). */
const TAR_ROOM_BYTES = 4 * 1024 * 1024
const TAR_BLOCK = 512
/** The scan page is Douyin's own: these hosts and their subdomains, over https. */
const LOGIN_HOSTS = ['douyin.com', 'amemv.com']

const HEX64 = /^[0-9a-f]{64}$/
const HEX32 = /^[0-9a-f]{32}$/
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
/** One part of an entry's name in the archive: letters, digits, `.`, `_` and `-`. */
const NAME_PART = /^[A-Za-z0-9._-]+$/

/** What the Scheduler pins: a version, and the size and SHA-256 of its archive and of the executable in it. */
export interface DouyinCli {
  version: string
  sha256: string
  size: number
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
  /** GET an archive, at most `maxBytes` of it (fetchFromReleaseHost). */
  fetchArchive: (url: string, maxBytes: number) => Promise<Buffer>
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
  message?: 'BUSY' | 'CLI_CHANGED' | 'INSTALL_FAILED' | 'LOGIN_FAILED' | 'UNAVAILABLE'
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

/** A pin of exactly the shape the Scheduler sends, else null. Only these five are read: never an address. */
function parseCli(raw: unknown): DouyinCli | null {
  const cli = record(raw)
  const version = text(cli.version, VERSION)
  const sha256 = text(cli.sha256, HEX64)
  const size = wholeUpTo(cli.size, MAX_ARCHIVE_BYTES)
  const executableSha256 = text(cli.executable_sha256, HEX64)
  const executableSize = wholeUpTo(cli.executable_size, MAX_EXECUTABLE_BYTES)

  return version && sha256 && size && executableSha256 && executableSize
    ? { version, sha256, size, executableSha256, executableSize }
    : null
}

/** Where a pinned version's archive is: Douyin's release directory on its own host, the Apple-silicon build. */
export function cliArchiveUrl(version: string): string {
  return `${CLI_ORIGIN}${CLI_RELEASE_DIR}${CLI_EXECUTABLE}-${version}-${CLI_TARGET}.tar.gz`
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
    folder: path.join(root, 'accounts', open.account)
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

const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

function executableMatches(file: string, cli: DouyinCli): boolean {
  try {
    const stat = fs.lstatSync(file)

    return stat.isFile() && stat.size === cli.executableSize && sha256Of(fs.readFileSync(file)) === cli.executableSha256
  } catch {
    return false
  }
}

/** Why an install stopped: not the bytes a person checked (or not from Douyin's release host), or no download. */
export class CliRefused extends Error {
  constructor(
    readonly reason: 'CLI_CHANGED' | 'INSTALL_FAILED',
    message: string
  ) {
    super(message)
  }
}

export type HttpsGet = (url: string, options: https.RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest

function addressOf(url: string, base?: URL): null | URL {
  try {
    return new URL(url, base)
  } catch {
    return null
  }
}

/**
 * GET from Douyin's release host and nowhere else: another host is never asked, a redirect is followed
 * only within that host (checked again on every hop), and an answer longer than `maxBytes` is cut off.
 * A missing archive (404, 410) reads as changed: Douyin no longer serves the pinned version.
 */
export function fetchFromReleaseHost(url: string, maxBytes: number, get: HttpsGet = https.get, hops = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const target = addressOf(url)

    if (target?.origin !== CLI_ORIGIN) {
      reject(new CliRefused('CLI_CHANGED', `not Douyin's release host: ${target?.origin ?? 'no address'}`))

      return
    }

    const fail = (error: unknown) =>
      reject(error instanceof CliRefused ? error : new CliRefused('INSTALL_FAILED', messageOf(error)))

    const req = get(target.href, { timeout: DOWNLOAD_TIMEOUT_MS }, res => {
      const status = res.statusCode ?? 0
      const next = status >= 300 && status < 400 ? addressOf(String(res.headers.location ?? ''), target) : null

      if (status !== 200) {
        res.resume()

        if (next && hops < MAX_REDIRECTS) {
          fetchFromReleaseHost(next.href, maxBytes, get, hops + 1).then(resolve, fail)
        } else {
          fail(new CliRefused(status === 404 || status === 410 ? 'CLI_CHANGED' : 'INSTALL_FAILED', `status ${status}`))
        }

        return
      }

      const chunks: Buffer[] = []
      let bytes = 0
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length

        if (bytes > maxBytes) {
          req.destroy(new CliRefused('CLI_CHANGED', `longer than its pin of ${maxBytes} bytes`))
        } else {
          chunks.push(chunk)
        }
      })
      res.on('error', fail)
      res.on('end', () => bytes <= maxBytes && resolve(Buffer.concat(chunks)))
    })

    req.on('timeout', () => req.destroy(new CliRefused('INSTALL_FAILED', `no answer in ${DOWNLOAD_TIMEOUT_MS} ms`)))
    req.on('error', fail)
  })
}

interface TarEntry {
  name: string
  type: 'dir' | 'file'
  size: number
}

function field(block: Buffer, from: number, to: number): string {
  const bytes = block.subarray(from, to)
  const end = bytes.indexOf(0)

  return bytes.subarray(0, end === -1 ? bytes.length : end).toString('latin1')
}

function octal(block: Buffer, from: number, to: number): number {
  const digits = field(block, from, to).trim()

  return /^[0-7]{1,12}$/.test(digits) ? Number.parseInt(digits, 8) : Number.NaN
}

/** The header's own checksum: every byte summed, its checksum field counted as spaces. */
function checksumHolds(block: Buffer): boolean {
  let sum = 0

  for (let at = 0; at < TAR_BLOCK; at += 1) {
    sum += at >= 148 && at < 156 ? 0x20 : block[at]
  }

  return sum === octal(block, 148, 156)
}

/** A relative name without `.`, `..` or empty parts (a leading `./` and a folder's closing `/` allowed); else null. */
function plainName(raw: string, type: TarEntry['type']): null | string {
  const relative = raw.startsWith('./') ? raw.slice(2) : raw
  const name = type === 'dir' && relative.endsWith('/') ? relative.slice(0, -1) : relative

  if (type === 'dir' && name === '') {
    return name // the archive's own folder, `./`
  }

  return name.split('/').every(part => NAME_PART.test(part) && part !== '.' && part !== '..') ? name : null
}

/** One header of the shape Douyin's archive has (POSIX or GNU ustar, a regular file or a folder); else null. */
function tarEntry(block: Buffer): null | TarEntry {
  const magic = block.toString('latin1', 257, 265)
  const posix = magic === 'ustar\u000000'

  if ((!posix && magic !== 'ustar  \u0000') || !checksumHolds(block)) {
    return null
  }

  const flag = block.toString('latin1', 156, 157)
  const type = flag === '0' || flag === '\u0000' ? 'file' : flag === '5' ? 'dir' : null
  const size = octal(block, 124, 136)
  const prefix = posix ? field(block, 345, 500) : ''
  const raw = prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100)
  const name = type ? plainName(raw, type) : null

  if (!type || name === null || !Number.isSafeInteger(size) || field(block, 157, 257) !== '' || (type === 'dir' && size !== 0)) {
    return null
  }

  return { name, type, size }
}

/**
 * The executable in a gzip'd tar of the shape Douyin's release has, or null: one link, device, other special entry,
 * absolute name or `..` anywhere refuses the whole archive, as does the executable twice, missing, or a tar cut short.
 * Nothing is written here: only the executable's bytes come back, to be checked against their pin.
 */
export function executableFromArchive(archive: Buffer, executableSize: number): Buffer | null {
  let tar: Buffer

  try {
    tar = gunzipSync(archive, { maxOutputLength: executableSize + TAR_ROOM_BYTES })
  } catch {
    return null
  }

  let found: Buffer | null = null
  let at = 0

  while (at + TAR_BLOCK <= tar.length) {
    const block = tar.subarray(at, at + TAR_BLOCK)

    if (block.every(byte => byte === 0)) {
      return found // the end of the archive
    }

    const entry = tarEntry(block)
    const body = at + TAR_BLOCK
    const next = body + Math.ceil((entry?.size ?? 0) / TAR_BLOCK) * TAR_BLOCK
    const isExecutable = entry?.type === 'file' && entry.name === CLI_EXECUTABLE

    if (!entry || next > tar.length || (isExecutable && found)) {
      return null
    }

    found = isExecutable ? tar.subarray(body, body + entry.size) : found
    at = next
  }

  return null // no end block: cut short
}

/** Written beside its place under a new name (`wx`), for this user only (0700, its folders too), then moved in. */
function placeExecutable(deps: Pick<DouyinDeps, 'now'>, paths: DouyinPaths, executable: Buffer): void {
  const versionDir = path.dirname(paths.binary)

  for (const dir of [paths.root, path.dirname(versionDir), versionDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
  }

  const part = `${paths.binary}.${process.pid}-${deps.now()}.part`

  try {
    fs.writeFileSync(part, executable, { flag: 'wx', mode: 0o700 })
    fs.chmodSync(part, 0o700)
    fs.renameSync(part, paths.binary)
  } finally {
    fs.rmSync(part, { force: true })
  }
}

export type InstallOutcome = 'CLI_CHANGED' | 'INSTALL_FAILED' | 'installed'

/**
 * The pinned CLI in place: kept when the one there matches its pin; else fetched from Douyin's release
 * host, checked whole, opened, and its executable checked and moved in. Only connect calls this, after
 * the switch and the Scheduler said yes: nothing else here downloads.
 */
export async function installDouyinCli(deps: DouyinDeps, paths: DouyinPaths, cli: DouyinCli): Promise<InstallOutcome> {
  if (executableMatches(paths.binary, cli)) {
    return 'installed'
  }

  let archive: Buffer

  try {
    archive = await deps.fetchArchive(cliArchiveUrl(cli.version), cli.size)
  } catch (error) {
    const reason = error instanceof CliRefused ? error.reason : 'INSTALL_FAILED'
    deps.log(`[douyin] download stopped (${reason}): ${messageOf(error)}`)

    return reason
  }

  // The whole archive first: past this check the bytes are the ones a person checked, or nothing in them is read.
  if (archive.length !== cli.size || sha256Of(archive) !== cli.sha256) {
    deps.log(`[douyin] the archive (${archive.length} bytes) does not match its pin; not opened`)

    return 'CLI_CHANGED'
  }

  const executable = executableFromArchive(archive, cli.executableSize)

  if (!executable || executable.length !== cli.executableSize || sha256Of(executable) !== cli.executableSha256) {
    deps.log('[douyin] the CLI in the archive does not match its pin; not installed')

    return 'CLI_CHANGED'
  }

  try {
    placeExecutable(deps, paths, executable)
  } catch (error) {
    deps.log(`[douyin] install failed: ${messageOf(error)}`)

    return 'INSTALL_FAILED'
  }

  deps.log(`[douyin] installed ${CLI_EXECUTABLE} ${cli.version}`)

  return 'installed'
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

  if (!fs.existsSync(paths.binary)) {
    // Connected with another CLI version, and the Scheduler pins a new one: connecting again installs it.
    return { available: true, connected: false, expired: true }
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

  const installed = await installDouyinCli(deps, paths, open.cli)

  if (installed !== 'installed') {
    return { ok: false, message: installed }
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
    fetchArchive: fetchFromReleaseHost,
    now: Date.now,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    cache: { answer: DOUYIN_CLOSED, at: 0, key: '' }
  }
}
