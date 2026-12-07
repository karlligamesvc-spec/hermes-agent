/**
 * hc-1329: connecting the person's own 抖音 account on this computer (apex-douyin-account.ts).
 *
 * Douyin's CLI never runs here. `runFile` is a fake that answers each command in the shape CLI 1.0.12
 * answered it when measured (2026-12-06/07; shapes only, no real data); the install tests use archives
 * written here byte by byte around a stand-in executable, downloads go to a stand-in for https.get, and
 * spawnFile runs node itself.
 * Every test works in its own temporary Hermes home.
 *
 * Run with: npx vitest run electron/apex-douyin-account.test.ts --project electron
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { gunzipSync, gzipSync } from 'node:zlib'

import { afterEach, describe, test } from 'vitest'

import { DOUYIN_ACTIVE_ENV } from './apex-douyin'
import {
  CLI_EXECUTABLE,
  cliArchiveUrl,
  CliRefused,
  CONNECTED_FILE,
  DOUYIN_ANSWER_PATH,
  DOUYIN_CLOSED,
  douyinCliEnv,
  douyinConnect,
  type DouyinDeps,
  douyinDeps,
  douyinDisconnect,
  douyinPoll,
  douyinStatus,
  executableFromArchive,
  fetchFromReleaseHost,
  type HttpsGet,
  installDouyinCli,
  isDouyinLoginAddress,
  LOCK_NAME,
  parseDouyinAnswer,
  readDouyinAnswer,
  runDouyinCli,
  type RunResult,
  safely,
  spawnFile
} from './apex-douyin-account'

const ACCOUNT = '0123456789abcdef0123456789abcdef'
/** Where 1.0.12 is, written out: the address is Desktop's own, never the Scheduler's. */
const RELEASE_URL = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-1.0.12-darwin-arm64.tar.gz'
const STAND_IN = Buffer.from("#!/bin/sh\n# a stand-in for douyin-open-cli: never Douyin's own\nexit 0\n")
const NOW = 1_800_000_000_000

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** The block the Scheduler sends (apex-nodes douyin_read_access.desktop_answer), pinned to the stand-in. */
function pinned(overrides: Record<string, unknown> = {}) {
  return {
    version: '1.0.12',
    sha256: 'f'.repeat(64),
    size: 9_579_530,
    executable_sha256: sha(STAND_IN),
    executable_size: STAND_IN.length,
    ...overrides
  }
}

const OPEN = { enabled: true, cli: pinned(), account: ACCOUNT }

const ok = (data: Record<string, unknown>): RunResult => ({
  code: 0,
  stdout: JSON.stringify({ ok: true, data }),
  timedOut: false
})

const refused = (code: string): RunResult => ({
  code: 1,
  stdout: JSON.stringify({ ok: false, error: { code, message: 'x' } }),
  timedOut: false
})

interface Run {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

interface World {
  deps: DouyinDeps
  runs: Run[]
  asked: { url: string; bearer: string; headers?: Record<string, string> }[]
  replies: Map<string, RunResult>
  clock: { now: number }
  lines: string[]
  root: string
  binary: string
  folder: string
}

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  homes.push(dir)

  return dir
}

function world(overrides: Partial<DouyinDeps> = {}, answer: unknown = OPEN): World {
  const home = tempDir('apex-douyin-')
  const root = path.join(home, 'apex', 'douyin')
  const runs: Run[] = []
  const asked: World['asked'] = []
  const replies = new Map<string, RunResult>()
  const clock = { now: NOW }
  const lines: string[] = []

  const deps: DouyinDeps = {
    accessToken: () => 'login-jwt',
    apiBase: () => 'https://apex.example/',
    getJson: async (url, opts) => {
      asked.push({ url, ...opts })

      return answer
    },
    log: line => lines.push(line),
    hermesHome: home,
    env: { [DOUYIN_ACTIVE_ENV]: '1', APEX_DESKTOP_VERSION: '0.18.5', APEX_DESKTOP_PLATFORM: 'mac-arm64' },
    platform: 'darwin',
    runFile: async (file, args, opts) => {
      runs.push({ file, args, ...opts })
      const reply = replies.get(args.join(' '))

      if (!reply) {
        throw new Error(`unexpected run: ${args.join(' ')}`)
      }

      return reply
    },
    fetchArchive: async () => {
      throw new Error('no download expected')
    },
    now: () => clock.now,
    sleep: async ms => {
      clock.now += ms
    },
    cache: { answer: DOUYIN_CLOSED, at: 0, key: '' },
    ...overrides
  }

  return {
    deps,
    runs,
    asked,
    replies,
    clock,
    lines,
    root,
    binary: path.join(root, 'cli', '1.0.12', CLI_EXECUTABLE),
    folder: path.join(root, 'accounts', ACCOUNT)
  }
}

function placeCli(w: World, bytes: Buffer = STAND_IN): void {
  fs.mkdirSync(path.dirname(w.binary), { recursive: true })
  fs.writeFileSync(w.binary, bytes, { mode: 0o755 })
}

function markConnected(w: World): void {
  fs.mkdirSync(path.join(w.folder, 'auth'), { recursive: true })
  fs.writeFileSync(path.join(w.folder, CONNECTED_FILE), '{}\n')
  fs.writeFileSync(path.join(w.folder, 'auth', 'session'), 'opaque')
}

const mode = (file: string) => fs.statSync(file).mode & 0o777
const posix = process.platform !== 'win32'

describe("the Scheduler's answer", () => {
  test('the exact shape it sends opens Douyin, with the pin it names', () => {
    assert.deepEqual(parseDouyinAnswer(OPEN), {
      enabled: true,
      account: ACCOUNT,
      cli: {
        version: '1.0.12',
        sha256: 'f'.repeat(64),
        size: 9_579_530,
        executableSha256: sha(STAND_IN),
        executableSize: STAND_IN.length
      }
    })
  })

  test('an address or another executable in it is never read: the archive’s address is Desktop’s own', () => {
    const named = { ...OPEN, cli: pinned({ url: 'https://cdn.example/douyin-open-cli.tar.gz', executable: 'sh' }) }

    assert.deepEqual(parseDouyinAnswer(named), parseDouyinAnswer(OPEN))
    assert.equal(cliArchiveUrl('1.0.12'), RELEASE_URL)
  })

  test.each([
    ['nothing', null],
    ['a list', [OPEN]],
    ['enabled as a string', { ...OPEN, enabled: 'true' }],
    ['enabled as 1', { ...OPEN, enabled: 1 }],
    ['no account', { ...OPEN, account: null }],
    ['an account in capitals', { ...OPEN, account: ACCOUNT.toUpperCase() }],
    ['an account of another length', { ...OPEN, account: `${ACCOUNT}00` }],
    ['no CLI', { ...OPEN, cli: null }],
    ['a version that is not three numbers', { ...OPEN, cli: pinned({ version: '1.0' }) }],
    ['a version with a way out of the directory', { ...OPEN, cli: pinned({ version: '../1.0.12' }) }],
    ['no archive checksum', { ...OPEN, cli: pinned({ sha256: undefined }) }],
    ['an archive checksum that is not hex', { ...OPEN, cli: pinned({ sha256: 'z'.repeat(64) }) }],
    ['an executable checksum of another length', { ...OPEN, cli: pinned({ executable_sha256: 'a'.repeat(63) }) }],
    ['a size of zero', { ...OPEN, cli: pinned({ size: 0 }) }],
    ['a size that is not whole', { ...OPEN, cli: pinned({ size: 1.5 }) }],
    ['an archive over 64 MB', { ...OPEN, cli: pinned({ size: 64 * 1024 * 1024 + 1 }) }],
    ['an executable size as a string', { ...OPEN, cli: pinned({ executable_size: '18680914' }) }]
  ])('%s keeps it closed', (_label, raw) => {
    assert.deepEqual(parseDouyinAnswer(raw), DOUYIN_CLOSED)
  })
})

describe('the page the Douyin app scans', () => {
  test.each([
    'https://api.amemv.com/passport/open/device_code/?code=x',
    'https://open.douyin.com/platform/oauth/connect',
    'https://douyin.com/x'
  ])('%s is Douyin’s own', url => {
    assert.equal(isDouyinLoginAddress(url), true)
  })

  test.each([
    ['http', 'http://api.amemv.com/x'],
    ['a look-alike host', 'https://amemv.com.example/x'],
    ['a host that only ends the same', 'https://evilamemv.com/x'],
    ['a script', 'javascript:alert(1)'],
    ['not an address', 'scan me'],
    ['not a string', 42],
    ['nothing', undefined]
  ])('%s is refused', (_label, url) => {
    assert.equal(isDouyinLoginAddress(url), false)
  })
})

describe('whether Douyin is open here', () => {
  test('asks with the login and this Desktop’s version and platform', async () => {
    const w = world()

    assert.equal((await readDouyinAnswer(w.deps)).enabled, true)
    assert.deepEqual(w.asked, [
      {
        url: `https://apex.example${DOUYIN_ANSWER_PATH}`,
        bearer: 'login-jwt',
        headers: { 'X-Apex-Desktop-Version': '0.18.5', 'X-Apex-Desktop-Platform': 'mac-arm64' }
      }
    ])
  })

  test('the answer is kept a minute for one login, and asked again after it or for another login', async () => {
    let token = 'login-jwt'
    const w = world({ accessToken: () => token })

    await readDouyinAnswer(w.deps)
    w.clock.now += 59_000
    await readDouyinAnswer(w.deps)
    assert.equal(w.asked.length, 1)

    w.clock.now += 2_000
    await readDouyinAnswer(w.deps)
    assert.equal(w.asked.length, 2)

    token = 'another-login'
    await readDouyinAnswer(w.deps)
    assert.equal(w.asked.length, 3)
    assert.notEqual(w.deps.cache.key, token, 'only a hash of the login is kept')
  })

  test('signed out, nothing is asked', async () => {
    const w = world({ accessToken: () => '  ' })

    assert.deepEqual(await readDouyinAnswer(w.deps), DOUYIN_CLOSED)
    assert.deepEqual(w.asked, [])
  })

  test('a failed question reads as closed, is logged, and is not kept', async () => {
    const w = world({
      getJson: async () => {
        throw new Error('HTTP 503')
      }
    })

    assert.deepEqual(await readDouyinAnswer(w.deps), DOUYIN_CLOSED)
    assert.match(w.lines.join('\n'), /could not read whether Douyin is open here: HTTP 503/)
    assert.equal(w.deps.cache.key, '')
  })
})

describe('off means nothing', () => {
  test.each([
    ['the switch off', { env: {} }],
    ['the switch at another value', { env: { [DOUYIN_ACTIVE_ENV]: 'true' } }],
    ['Windows', { platform: 'win32' as const }],
    ['Linux', { platform: 'linux' as const }],
    ['signed out', { accessToken: () => '' }]
  ])('%s: nothing is shown, nothing runs, and the Scheduler is not asked', async (_label, overrides) => {
    const w = world(overrides)

    assert.deepEqual(await douyinStatus(w.deps), { available: false, connected: false, expired: false })
    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'UNAVAILABLE' })
    assert.deepEqual(await douyinPoll(w.deps), { ok: false, message: 'UNAVAILABLE' })
    assert.deepEqual(await douyinDisconnect(w.deps), { ok: false })
    assert.deepEqual(w.asked, [])
    assert.deepEqual(w.runs, [])
    assert.equal(fs.existsSync(w.root), false)
  })

  test('closed by the Scheduler: the same, after one question', async () => {
    const w = world({}, { enabled: false, cli: null, account: null })

    assert.deepEqual(await douyinStatus(w.deps), { available: false, connected: false, expired: false })
    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'UNAVAILABLE' })
    assert.equal(w.asked.length, 1)
    assert.deepEqual(w.runs, [])
    assert.equal(fs.existsSync(w.root), false)
  })
})

describe('one CLI run', () => {
  test('runs the pinned executable with its six variables only, in the account’s own home', async () => {
    const w = world({ env: { [DOUYIN_ACTIVE_ENV]: '1', OPENAI_API_KEY: 'sk-never', HTTPS_PROXY: 'http://proxy' } })
    placeCli(w)
    w.replies.set('auth status', ok({ logged_in: true }))

    const reply = await runDouyinCli(w.deps, { root: w.root, binary: w.binary, folder: w.folder }, ['auth', 'status'])

    assert.deepEqual(reply, { ok: true, data: { logged_in: true } })
    assert.equal(w.runs.length, 1)
    assert.equal(w.runs[0].file, w.binary)
    assert.equal(w.runs[0].cwd, path.join(w.folder, 'home'))
    assert.deepEqual(w.runs[0].env, {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'zh_CN.UTF-8',
      HOME: path.join(w.folder, 'home'),
      TMPDIR: path.join(w.folder, 'tmp'),
      DOUYIN_OPEN_CLI_CONFIG_DIR: path.join(w.folder, 'config'),
      DOUYIN_OPEN_CLI_AUTH_DIR: path.join(w.folder, 'auth')
    })
    assert.deepEqual(douyinCliEnv(w.folder), w.runs[0].env)
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), false, 'the lock is released')

    if (posix) {
      for (const dir of [w.folder, ...['home', 'tmp', 'config', 'auth'].map(name => path.join(w.folder, name))]) {
        assert.equal(mode(dir), 0o700, dir)
      }
    }
  })

  test('without the executable nothing runs', async () => {
    const w = world()
    const paths = { root: w.root, binary: w.binary, folder: w.folder }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code: 'AUTH_CLI_MISSING' } })
    assert.deepEqual(w.runs, [])
  })

  test.each([
    ['a run past its time', 'TIMEOUT', { code: null, stdout: '', timedOut: true }],
    ['a reply that is not JSON', 'NOT_JSON', { code: 0, stdout: 'Login required', timedOut: false }],
    ['a JSON list', 'NOT_JSON', { code: 0, stdout: '[1]', timedOut: false }]
  ])('%s reads as %s, and the lock is released', async (_label, code, result) => {
    const w = world()
    placeCli(w)
    w.replies.set('auth status', result)
    const paths = { root: w.root, binary: w.binary, folder: w.folder }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code } })
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), false)
  })

  test('a run that cannot start reads as START_FAILED, and the lock is released', async () => {
    const w = world()
    placeCli(w)
    const paths = { root: w.root, binary: w.binary, folder: w.folder }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code: 'START_FAILED' } })
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), false)
  })

  test('while another run holds the account, this one waits 30 s and gives up as BUSY', async () => {
    const w = world()
    placeCli(w)
    w.replies.set('auth status', ok({ logged_in: true }))
    fs.mkdirSync(w.folder, { recursive: true })
    fs.writeFileSync(path.join(w.folder, LOCK_NAME), '999\n')
    const paths = { root: w.root, binary: w.binary, folder: w.folder }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code: 'BUSY' } })
    assert.deepEqual(w.runs, [])
    assert.equal(w.clock.now - NOW >= 30_000, true)
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), true, 'another run’s lock is not taken')
  })

  test('a lock left more than two minutes ago is taken over', async () => {
    const w = world()
    placeCli(w)
    w.replies.set('auth status', ok({ logged_in: true }))
    const lock = path.join(w.folder, LOCK_NAME)
    fs.mkdirSync(w.folder, { recursive: true })
    fs.writeFileSync(lock, '999\n')
    const old = new Date(Date.now() - 180_000)
    fs.utimesSync(lock, old, old)
    const paths = { root: w.root, binary: w.binary, folder: w.folder }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: true, data: { logged_in: true } })
    assert.equal(w.runs.length, 1)
    assert.equal(fs.existsSync(lock), false)
  })
})

interface Entry {
  name: string
  body?: Buffer
  /** The header's type: '0' a file (the default), '5' a folder, '1' a hard link, '2' a symlink, … */
  type?: string
  link?: string
  /** POSIX headers only: the name's leading folders. */
  prefix?: string
}

/** One 512-byte tar header with its checksum. GNU's magic by default, as Douyin's 1.0.12 archive has. */
function tarHeader(entry: Entry, size: number, magic: 'gnu' | 'posix'): Buffer {
  const block = Buffer.alloc(512)
  block.write(entry.name, 0, 100, 'latin1')
  block.write('0000755\0', 100, 'latin1')
  block.write('0000765\0', 108, 'latin1')
  block.write('0000024\0', 116, 'latin1')
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'latin1')
  block.write('15100000000\0', 136, 'latin1')
  block.write(entry.type ?? '0', 156, 'latin1')
  block.write(entry.link ?? '', 157, 100, 'latin1')
  block.write(magic === 'gnu' ? 'ustar  \0' : 'ustar\u000000', 257, 'latin1')
  block.write(magic === 'posix' ? (entry.prefix ?? '') : '', 345, 155, 'latin1')
  block.fill(0x20, 148, 156)
  const sum = block.reduce((total, byte) => total + byte, 0)
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')

  return block
}

/** A tar written here byte by byte, so no tool's own habits (extended attributes, `./`) end up in it. */
function tarOf(entries: Entry[], magic: 'gnu' | 'posix' = 'gnu'): Buffer {
  const parts = entries.flatMap(entry => {
    const body = entry.body ?? Buffer.alloc(0)

    return [tarHeader(entry, body.length, magic), body, Buffer.alloc((512 - (body.length % 512)) % 512)]
  })

  return Buffer.concat([...parts, Buffer.alloc(1024)])
}

const tarGz = (entries: Entry[], magic: 'gnu' | 'posix' = 'gnu') => gzipSync(tarOf(entries, magic))

/** The shape of Douyin's 1.0.12 archive: the executable, then its own docs in folders. */
function release(executable: Buffer = STAND_IN, extra: Entry[] = []): Buffer {
  return tarGz([
    { name: CLI_EXECUTABLE, body: executable },
    { name: 'skills/douyin-open-cli/SKILL.md', body: Buffer.from('# not the executable\n') },
    { name: 'skills/douyin-open-cli/references/', type: '5' },
    { name: 'skills/douyin-open-cli/references/cli.md', body: Buffer.from('docs\n') },
    ...extra
  ])
}

/** The pin the Scheduler would send for this archive, its executable the stand-in. */
function pinTo(archive: Buffer, overrides: Record<string, unknown> = {}) {
  return parseDouyinAnswer({ ...OPEN, cli: pinned({ sha256: sha(archive), size: archive.length, ...overrides }) }).cli!
}

interface Asked {
  url: string
  maxBytes: number
}

function serving(archive: Buffer, asked: Asked[] = []): DouyinDeps['fetchArchive'] {
  return async (url, maxBytes) => {
    asked.push({ url, maxBytes })

    return archive
  }
}

const pathsOf = (w: World) => ({ root: w.root, binary: w.binary, folder: w.folder })

/** The first header's time changed after its checksum was written: only the checksum can tell. */
function withTimeChanged(tar: Buffer): Buffer {
  const changed = Buffer.from(tar)
  changed[137] = changed[137] === 0x37 ? 0x36 : changed[137] + 1

  return changed
}

/** One character of a checksum changed. */
const offByOne = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`

describe('what comes out of the archive', () => {
  test('from an archive of the release’s shape, only the executable’s bytes', () => {
    assert.deepEqual(executableFromArchive(release(), STAND_IN.length), STAND_IN)
  })

  test('POSIX headers, a leading ./ and the archive’s own folder read the same', () => {
    const archive = tarGz(
      [
        { name: './', type: '5' },
        { name: `./${CLI_EXECUTABLE}`, body: STAND_IN },
        { name: 'SKILL.md', prefix: 'skills/douyin-open-cli', body: Buffer.from('docs\n') }
      ],
      'posix'
    )

    assert.deepEqual(executableFromArchive(archive, STAND_IN.length), STAND_IN)
  })

  test.each([
    ['a way out with ../', { name: '../escape', body: Buffer.from('x') }],
    ['a way out further in', { name: 'skills/../../escape', body: Buffer.from('x') }],
    ['an absolute name', { name: '/tmp/escape', body: Buffer.from('x') }],
    ['a symlink', { name: 'skills/link', type: '2', link: '/etc/passwd' }],
    ['a hard link', { name: 'skills/hard', type: '1', link: CLI_EXECUTABLE }],
    ['a device', { name: 'skills/device', type: '3' }],
    ['a pipe', { name: 'skills/pipe', type: '6' }],
    ['an extended header', { name: 'PaxHeader/x', type: 'x', body: Buffer.from('30 path=../../escape\n') }],
    ['a GNU long name', { name: '././@LongLink', type: 'L', body: Buffer.from('../escape\0') }],
    ['a name with backslashes', { name: 'skills\\..\\..\\escape', body: Buffer.from('x') }],
    ['the executable a second time', { name: CLI_EXECUTABLE, body: STAND_IN }],
    ['a folder with a body', { name: 'skills/folder/', type: '5', body: Buffer.from('x') }]
  ])('%s anywhere refuses the whole archive', (_label, entry) => {
    assert.equal(executableFromArchive(release(STAND_IN, [entry]), STAND_IN.length), null)
  })

  test.each([
    ['no executable', () => tarGz([{ name: 'other-cli', body: STAND_IN }])],
    ['the executable as a folder', () => tarGz([{ name: `${CLI_EXECUTABLE}/`, type: '5' }])],
    ['a header that does not add up', () => gzipSync(withTimeChanged(tarOf([{ name: CLI_EXECUTABLE, body: STAND_IN }])))],
    ['a tar cut short', () => gzipSync(gunzipSync(release()).subarray(0, 1024))],
    ['not gzip', () => Buffer.from('not an archive')],
    ['more unpacked than the pin leaves room for', () => tarGz([{ name: CLI_EXECUTABLE, body: Buffer.alloc(STAND_IN.length + 5 * 1024 * 1024) }])]
  ])('%s: nothing comes out', (_label, make) => {
    // Its length, not its bytes: megabytes that got through fail in one line instead of in a diff.
    assert.equal(executableFromArchive(make(), STAND_IN.length)?.length, undefined)
  })
})

describe('installing the CLI', () => {
  test('one already in place that matches its pin is kept, and nothing is downloaded', async () => {
    const w = world()
    placeCli(w)

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(release())), 'installed')
    assert.deepEqual(w.runs, [])
  })

  test.skipIf(!posix)('the archive comes from Douyin’s release directory, and only its executable is written, for this user only', async () => {
    const archive = release()
    const asked: Asked[] = []
    const w = world({ fetchArchive: serving(archive, asked) })
    placeCli(w, Buffer.from('changed since it was installed'))

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(archive)), 'installed')
    assert.deepEqual(asked, [{ url: RELEASE_URL, maxBytes: archive.length }])
    assert.deepEqual(fs.readFileSync(w.binary), STAND_IN)
    assert.deepEqual(fs.readdirSync(path.dirname(w.binary)), [CLI_EXECUTABLE], 'no part file, docs or archive left')
    assert.deepEqual(fs.readdirSync(w.root), ['cli'])

    for (const file of [w.binary, path.dirname(w.binary), path.join(w.root, 'cli'), w.root]) {
      assert.equal(mode(file), 0o700, file)
    }
  })

  test.each([
    ['its checksum one character off', (archive: Buffer) => ({ sha256: offByOne(sha(archive)) })],
    ['one byte fewer than its pin', (archive: Buffer) => ({ size: archive.length + 1 })],
    ['one byte more than its pin', (archive: Buffer) => ({ size: archive.length - 1 })]
  ])('an archive with %s is refused before anything in it is read', async (_label, off) => {
    const archive = release()
    const w = world({ fetchArchive: serving(archive) })

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(archive, off(archive))), 'CLI_CHANGED')
    assert.equal(fs.existsSync(w.root), false, 'nothing written, not even a folder')
    assert.match(w.lines.join('\n'), /does not match its pin; not opened/)
  })

  test.each([
    ['a way out with ../', { name: '../escape', body: Buffer.from('x') }],
    ['an absolute name', { name: '/tmp/escape', body: Buffer.from('x') }],
    ['a symlink', { name: 'skills/link', type: '2', link: '/bin/sh' }],
    ['a hard link', { name: 'skills/hard', type: '1', link: CLI_EXECUTABLE }]
  ])('an archive pinned as it is but holding %s is refused whole, and nothing is written', async (_label, entry) => {
    const archive = release(STAND_IN, [entry])
    const w = world({ fetchArchive: serving(archive) })

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(archive)), 'CLI_CHANGED')
    assert.equal(fs.existsSync(w.root), false)
    assert.match(w.lines.join('\n'), /the CLI in the archive does not match its pin/)
  })

  test('an executable that does not match its pin is not installed', async () => {
    const archive = release(Buffer.from('#!/bin/sh\necho other\n'))
    const w = world({ fetchArchive: serving(archive) })

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(archive)), 'CLI_CHANGED')
    assert.equal(fs.existsSync(w.binary), false)
  })

  test.each([
    ['a refusal by the release host', new CliRefused('CLI_CHANGED', 'status 404'), 'CLI_CHANGED'],
    ['a failed download', new CliRefused('INSTALL_FAILED', 'offline'), 'INSTALL_FAILED'],
    ['anything else thrown', new Error('boom'), 'INSTALL_FAILED']
  ])('%s installs nothing and reads as %s', async (_label, error, outcome) => {
    const w = world({
      fetchArchive: async () => {
        throw error
      }
    })

    assert.equal(await installDouyinCli(w.deps, pathsOf(w), pinTo(release())), outcome)
    assert.equal(fs.existsSync(w.root), false)
    assert.deepEqual(w.runs, [])
    assert.match(w.lines.join('\n'), /download stopped/)
  })
})

interface Reply {
  status: number
  location?: string
  body?: string
}

/** A stand-in for https.get: answers each address from `replies` (none: a network error) and keeps what was asked. */
function fakeGet(replies: Record<string, Reply>, asked: string[]): HttpsGet {
  return (url, _options, onResponse) => {
    asked.push(url)
    const req = new EventEmitter() as unknown as ClientRequest

    req.destroy = (error?: Error) => {
      setImmediate(() => req.emit('error', error ?? new Error('destroyed')))

      return req
    }

    setImmediate(() => {
      const reply = replies[url]

      if (!reply) {
        req.emit('error', new Error('connect ECONNREFUSED'))

        return
      }

      const stream = new PassThrough()
      const headers = reply.location ? { location: reply.location } : {}
      onResponse(Object.assign(stream, { statusCode: reply.status, headers }) as unknown as IncomingMessage)
      stream.end(Buffer.from(reply.body ?? ''))
    })

    return req
  }
}

const refusedFor = (reason: string) => (error: unknown) => error instanceof CliRefused && error.reason === reason

describe('fetching from Douyin’s release host', () => {
  test('the archive’s own address is asked and answered', async () => {
    const asked: string[] = []
    const body = await fetchFromReleaseHost(RELEASE_URL, 5, fakeGet({ [RELEASE_URL]: { status: 200, body: 'bytes' } }, asked))

    assert.equal(body.toString(), 'bytes')
    assert.deepEqual(asked, [RELEASE_URL])
  })

  test.each([
    ['another host', 'https://cdn.example/douyin-open-cli-1.0.12-darwin-arm64.tar.gz'],
    ['plain http on Douyin’s host', RELEASE_URL.replace('https:', 'http:')],
    ['another port on Douyin’s host', RELEASE_URL.replace('.com/', '.com:8443/')],
    ['a host that only begins the same', RELEASE_URL.replace('.com/', '.com.example/')],
    ['not an address', 'lf-aihub.douyinpic.com/obj/x.tar.gz']
  ])('%s is never asked', async (_label, url) => {
    const asked: string[] = []

    await assert.rejects(fetchFromReleaseHost(url, 5, fakeGet({}, asked)), refusedFor('CLI_CHANGED'))
    assert.deepEqual(asked, [])
  })

  test('a redirect to another host stops the download, and that host is never asked', async () => {
    const elsewhere = 'https://cdn.example/douyin-open-cli-1.0.12-darwin-arm64.tar.gz'
    const asked: string[] = []

    const get = fakeGet(
      { [RELEASE_URL]: { status: 302, location: elsewhere }, [elsewhere]: { status: 200, body: 'other bytes' } },
      asked
    )

    await assert.rejects(fetchFromReleaseHost(RELEASE_URL, 100, get), refusedFor('CLI_CHANGED'))
    assert.deepEqual(asked, [RELEASE_URL])
  })

  test('a redirect within Douyin’s host is followed, three at most', async () => {
    const moved = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/moved.tar.gz'
    const asked: string[] = []

    const get = fakeGet(
      { [RELEASE_URL]: { status: 302, location: '/obj/developer/douyin-open-cli/moved.tar.gz' }, [moved]: { status: 200, body: 'bytes' } },
      asked
    )

    assert.equal((await fetchFromReleaseHost(RELEASE_URL, 5, get)).toString(), 'bytes')
    assert.deepEqual(asked, [RELEASE_URL, moved])

    const loop: string[] = []

    await assert.rejects(
      fetchFromReleaseHost(RELEASE_URL, 5, fakeGet({ [RELEASE_URL]: { status: 302, location: RELEASE_URL } }, loop)),
      refusedFor('INSTALL_FAILED')
    )
    assert.equal(loop.length, 4)
  })

  test.each([
    [404, 'CLI_CHANGED'],
    [410, 'CLI_CHANGED'],
    [403, 'INSTALL_FAILED'],
    [500, 'INSTALL_FAILED']
  ])('an answer of %s reads as %s', async (status, reason) => {
    await assert.rejects(fetchFromReleaseHost(RELEASE_URL, 5, fakeGet({ [RELEASE_URL]: { status } }, [])), refusedFor(reason))
  })

  test('an answer longer than its pin is cut off, as changed', async () => {
    const get = fakeGet({ [RELEASE_URL]: { status: 200, body: 'too long' } }, [])

    await assert.rejects(fetchFromReleaseHost(RELEASE_URL, 4, get), refusedFor('CLI_CHANGED'))
  })

  test('a network failure reads as failed', async () => {
    await assert.rejects(fetchFromReleaseHost(RELEASE_URL, 4, fakeGet({}, [])), refusedFor('INSTALL_FAILED'))
  })
})

describe('only connecting downloads', () => {
  test('status, waiting and disconnecting never do, even with Douyin open and no CLI here', async () => {
    const asked: Asked[] = []
    const w = world({ fetchArchive: serving(release(), asked) })
    markConnected(w)

    await douyinStatus(w.deps)
    await douyinPoll(w.deps)
    await douyinDisconnect(w.deps)

    assert.deepEqual(asked, [])
    assert.deepEqual(w.runs, [])
  })
})

describe('connecting', () => {
  const BEGIN = 'auth login --begin'

  function begun(data: Record<string, unknown>): World {
    const w = world()
    placeCli(w)
    w.replies.set(BEGIN, ok({ status: 'pending', interval_seconds: 1, qr_image_path: '/x.png', ...data }))

    return w
  }

  test('gives the page to draw as a QR code, polled no faster than every 2 s', async () => {
    const w = begun({
      verification_url: 'https://api.amemv.com/passport/open/device_code/?code=x',
      expires_at: new Date(NOW + 180_000).toISOString()
    })

    assert.deepEqual(await douyinConnect(w.deps), {
      ok: true,
      qrUrl: 'https://api.amemv.com/passport/open/device_code/?code=x',
      intervalMs: 2_000,
      expiresInMs: 180_000
    })
    assert.deepEqual(
      w.runs.map(run => run.args),
      [['auth', 'login', '--begin']]
    )
  })

  test.each([
    ['no expiry', 300_000, undefined],
    ['an hour', 900_000, new Date(NOW + 3_600_000).toISOString()],
    ['one already past', 2_000, new Date(NOW - 1_000).toISOString()],
    ['an expiry that is not a time', 300_000, 'soon']
  ])('%s: the code is shown for %s ms at most', async (_label, expected, expiresAt) => {
    const w = begun({ verification_url: 'https://api.amemv.com/x', expires_at: expiresAt, interval_seconds: 5 })
    const result = await douyinConnect(w.deps)

    assert.equal(result.expiresInMs, expected)
    assert.equal(result.intervalMs, 5_000)
  })

  test('a page that is not Douyin’s own is never shown', async () => {
    const w = begun({ verification_url: 'https://login.example/scan' })

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'LOGIN_FAILED' })
  })

  test.each([
    ['refused', 'LOGIN_FAILED', refused('LOGIN_BEGIN_FAILED')],
    ['busy', 'BUSY', refused('BUSY')]
  ])('a begin that is %s reads as %s', async (_label, message, reply) => {
    const w = world()
    placeCli(w)
    w.replies.set(BEGIN, reply)

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message })
  })

  test('without the CLI and with a failed download, nothing runs', async () => {
    const w = world({
      fetchArchive: async () => {
        throw new CliRefused('INSTALL_FAILED', 'offline')
      }
    })

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'INSTALL_FAILED' })
    assert.deepEqual(w.runs, [])
  })

  test('a CLI that no longer matches its pin reads as CLI_CHANGED, and nothing runs', async () => {
    const w = world({ fetchArchive: serving(release(Buffer.from('#!/bin/sh\necho changed\n'))) })

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'CLI_CHANGED' })
    assert.deepEqual(w.runs, [])
    assert.equal(fs.existsSync(w.binary), false)
  })

  test('an address in the Scheduler’s answer is never asked', async () => {
    const archive = release()
    const asked: Asked[] = []
    const cli = pinned({ sha256: sha(archive), size: archive.length, url: 'https://cdn.example/douyin-open-cli.tar.gz' })
    const w = world({ fetchArchive: serving(archive, asked) }, { ...OPEN, cli })
    w.replies.set('auth login --begin', ok({ verification_url: 'https://api.amemv.com/x' }))

    assert.equal((await douyinConnect(w.deps)).ok, true)
    assert.deepEqual(
      asked.map(one => one.url),
      [RELEASE_URL]
    )
  })

  test('after a refusal no other CLI is run in its place, and the next connect checks again', async () => {
    const archive = release()
    const asked: Asked[] = []
    const w = world({ fetchArchive: serving(archive, asked) }, { ...OPEN, cli: pinned({ size: archive.length }) })
    const older = path.join(w.root, 'cli', '1.0.11', CLI_EXECUTABLE)
    fs.mkdirSync(path.dirname(older), { recursive: true })
    fs.writeFileSync(older, STAND_IN, { mode: 0o700 })

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'CLI_CHANGED' })
    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'CLI_CHANGED' })
    assert.equal(asked.length, 2)
    assert.deepEqual(w.runs, [])
    assert.equal(fs.existsSync(w.binary), false)
  })
})

describe('waiting for the scan', () => {
  const COMPLETE = 'auth login --complete'

  test('a confirmed scan is kept as connected on this computer only', async () => {
    const w = world()
    placeCli(w)
    w.replies.set(COMPLETE, ok({ status: 'success', logged_in: true, scope_verification: {} }))

    assert.deepEqual(await douyinPoll(w.deps), { ok: true, status: 'success' })
    assert.deepEqual(w.runs.map(run => run.args), [['auth', 'login', '--complete']])

    const marker = path.join(w.folder, CONNECTED_FILE)

    assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), { connectedAt: NOW, version: '1.0.12' })

    if (posix) {
      assert.equal(mode(marker), 0o600)
    }
  })

  test.each([
    ['pending', 'pending', { status: 'pending' }],
    ['expired', 'expired', { status: 'expired' }],
    ['denied', 'denied', { status: 'denied' }],
    ['a status it does not know', 'pending', { status: 'scanned' }],
    ['success without a login', 'pending', { status: 'success', logged_in: false }]
  ])('%s reads as %s, and nothing is marked', async (_label, status, data) => {
    const w = world()
    placeCli(w)
    w.replies.set(COMPLETE, ok(data))

    assert.deepEqual(await douyinPoll(w.deps), { ok: true, status })
    assert.equal(fs.existsSync(path.join(w.folder, CONNECTED_FILE)), false)
  })

  test('a busy account is asked again on the next tick; any other refusal ends the wait', async () => {
    const w = world()
    placeCli(w)
    w.replies.set(COMPLETE, refused('BUSY'))
    assert.deepEqual(await douyinPoll(w.deps), { ok: true, status: 'pending' })

    w.replies.set(COMPLETE, refused('LOGIN_COMPLETE_FAILED'))
    assert.deepEqual(await douyinPoll(w.deps), { ok: false, message: 'LOGIN_FAILED' })
    assert.equal(fs.existsSync(path.join(w.folder, CONNECTED_FILE)), false)
  })
})

describe('status', () => {
  test('connected with another CLI version: reads as expired, so connecting again installs the one pinned', async () => {
    const w = world()
    markConnected(w)

    assert.deepEqual(await douyinStatus(w.deps), { available: true, connected: false, expired: true })
    assert.deepEqual(w.runs, [])
  })

  test('never connected here: Douyin is offered, and the CLI is not run', async () => {
    const w = world()
    placeCli(w)

    assert.deepEqual(await douyinStatus(w.deps), { available: true, connected: false, expired: false })
    assert.deepEqual(w.runs, [])
  })

  test.each([
    ['logged in', ok({ logged_in: true, credential_status: 'valid' }), { connected: true, expired: false }],
    ['lapsed', ok({ logged_in: false, credential_status: 'expired' }), { connected: false, expired: true }],
    ['not reachable', refused('NETWORK'), { connected: true, expired: false }]
  ])('connected here and Douyin says %s', async (_label, reply, expected) => {
    const w = world()
    placeCli(w)
    markConnected(w)
    w.replies.set('auth status', reply)

    assert.deepEqual(await douyinStatus(w.deps), { available: true, ...expected })
    assert.deepEqual(w.runs.map(run => run.args), [['auth', 'status']])
  })
})

describe('disconnecting', () => {
  test.each([
    ['Douyin ends the session', ok({ logged_out: true })],
    ['Douyin cannot be reached', refused('NETWORK')]
  ])('%s: the login files go either way, and the CLI stays', async (_label, reply) => {
    const w = world()
    placeCli(w)
    markConnected(w)
    w.replies.set('auth logout', reply)

    assert.deepEqual(await douyinDisconnect(w.deps), { ok: true })
    assert.deepEqual(w.runs.map(run => run.args), [['auth', 'logout']])
    assert.equal(fs.existsSync(path.join(w.folder, CONNECTED_FILE)), false)
    assert.equal(fs.existsSync(path.join(w.folder, 'auth')), false)
    assert.equal(fs.existsSync(w.binary), true)
  })
})

describe('spawnFile', () => {
  const node = (script: string, timeoutMs = 10_000) =>
    spawnFile(process.execPath, ['-e', script], { cwd: os.tmpdir(), env: { PATH: '/usr/bin:/bin' }, timeoutMs })

  test('keeps stdout and the exit code, and drops stderr', async () => {
    assert.deepEqual(await node("process.stdout.write('{\"ok\":true}'); process.stderr.write('noise'); process.exit(3)"), {
      code: 3,
      stdout: '{"ok":true}',
      timedOut: false
    })
  })

  test('the child’s stdin is closed, so a prompt cannot wait on it', async () => {
    const result = await node("process.stdin.on('data', () => {}); process.stdin.on('end', () => process.stdout.write('eof'))")

    assert.deepEqual(result, { code: 0, stdout: 'eof', timedOut: false })
  })

  test('a child past its time is killed', async () => {
    const result = await node('setTimeout(() => {}, 60_000)', 300)

    assert.equal(result.timedOut, true)
  })

  test('output past 4 MB is cut, and the child killed', async () => {
    const result = await node("process.stdout.write('x'.repeat(6 * 1024 * 1024)); setTimeout(() => {}, 60_000)")

    assert.equal(result.timedOut, false)
    assert.ok(result.stdout.length <= 4 * 1024 * 1024)
  })

  test('a program that is not there resolves instead of throwing', async () => {
    const result = await spawnFile(path.join(os.tmpdir(), 'no-such-douyin-cli'), [], {
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 1_000
    })

    assert.deepEqual(result, { code: null, stdout: '', timedOut: false })
  })
})

describe('wiring', () => {
  test('safely gives the fallback, and logs, when a handler throws', async () => {
    const lines: string[] = []

    const result = await safely({ log: line => lines.push(line) }, { ok: false }, async () => {
      throw new Error('boom')
    })

    assert.deepEqual(result, { ok: false })
    assert.deepEqual(lines, ['[douyin] boom'])
  })

  test('the live deps read this process’s switch and platform, run the real spawn, and start closed', () => {
    const reads = { accessToken: () => '', apiBase: () => '', getJson: async () => null, log: () => undefined }
    const deps = douyinDeps(reads, '/h')

    assert.equal(deps.env, process.env)
    assert.equal(deps.platform, process.platform)
    assert.equal(deps.runFile, spawnFile)
    assert.equal(deps.fetchArchive, fetchFromReleaseHost)
    assert.equal(deps.hermesHome, '/h')
    assert.deepEqual(deps.cache, { answer: DOUYIN_CLOSED, at: 0, key: '' })
  })

  test('main registers the four channels preload calls', () => {
    const reads = fs.readFileSync(path.join(__dirname, 'apex-account-reads.ts'), 'utf8')
    const preload = fs.readFileSync(path.join(__dirname, 'preload.ts'), 'utf8')

    for (const name of ['status', 'connect', 'poll', 'disconnect']) {
      assert.ok(reads.includes(`ipcMain.handle('hermes:douyin:${name}', async () =>`), name)
      assert.ok(preload.includes(`${name}: () => ipcRenderer.invoke('hermes:douyin:${name}')`), name)
    }
  })
})
