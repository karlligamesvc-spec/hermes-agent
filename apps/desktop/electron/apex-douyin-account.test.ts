/**
 * hc-1329: connecting the person's own 抖音 account on this computer (apex-douyin-account.ts).
 *
 * Douyin's CLI never runs here. `runFile` is a fake that answers each command in the shape CLI 1.0.12
 * answered it when measured (2026-12-06/07; shapes only, no real data); the install tests run the real
 * `/usr/bin/tar` on an archive made here around a stand-in executable, and spawnFile runs node itself.
 * Every test works in its own temporary Hermes home.
 *
 * Run with: npx vitest run electron/apex-douyin-account.test.ts --project electron
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, test } from 'vitest'

import { DOUYIN_ACTIVE_ENV } from './apex-douyin'
import {
  CLI_EXECUTABLE,
  CLI_RELEASE_BASE,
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
const ARCHIVE = 'douyin-open-cli-1.0.12-darwin-arm64.tar.gz'
const STAND_IN = Buffer.from("#!/bin/sh\n# a stand-in for douyin-open-cli: never Douyin's own\nexit 0\n")
const NOW = 1_800_000_000_000

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** The block the Scheduler sends (apex-nodes douyin_read_access.desktop_answer), pinned to the stand-in. */
function pinned(overrides: Record<string, unknown> = {}) {
  return {
    version: '1.0.12',
    url: `${CLI_RELEASE_BASE}${ARCHIVE}`,
    sha256: 'f'.repeat(64),
    size: 9_579_530,
    executable: CLI_EXECUTABLE,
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
    download: async () => {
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
        url: `${CLI_RELEASE_BASE}${ARCHIVE}`,
        sha256: 'f'.repeat(64),
        size: 9_579_530,
        executable: CLI_EXECUTABLE,
        executableSha256: sha(STAND_IN),
        executableSize: STAND_IN.length
      }
    })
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
    ['an address outside Douyin’s release directory', { ...OPEN, cli: pinned({ url: `https://cdn.example/${ARCHIVE}` }) }],
    ['plain http', { ...OPEN, cli: pinned({ url: `${CLI_RELEASE_BASE.replace('https', 'http')}${ARCHIVE}` }) }],
    ['a way out of the directory', { ...OPEN, cli: pinned({ url: `${CLI_RELEASE_BASE}../${ARCHIVE}` }) }],
    ['an archive of another version', { ...OPEN, cli: pinned({ url: `${CLI_RELEASE_BASE}douyin-open-cli-1.0.13-darwin-arm64.tar.gz` }) }],
    ['an archive of another program', { ...OPEN, cli: pinned({ url: `${CLI_RELEASE_BASE}other-1.0.12-darwin-arm64.tar.gz` }) }],
    ['a zip', { ...OPEN, cli: pinned({ url: `${CLI_RELEASE_BASE}douyin-open-cli-1.0.12-darwin-arm64.zip` }) }],
    ['a version that is not three numbers', { ...OPEN, cli: pinned({ version: '1.0' }) }],
    ['another executable', { ...OPEN, cli: pinned({ executable: 'sh' }) }],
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

    const reply = await runDouyinCli(w.deps, { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }, ['auth', 'status'])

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
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }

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
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code } })
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), false)
  })

  test('a run that cannot start reads as START_FAILED, and the lock is released', async () => {
    const w = world()
    placeCli(w)
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: false, error: { code: 'START_FAILED' } })
    assert.equal(fs.existsSync(path.join(w.folder, LOCK_NAME)), false)
  })

  test('while another run holds the account, this one waits 30 s and gives up as BUSY', async () => {
    const w = world()
    placeCli(w)
    w.replies.set('auth status', ok({ logged_in: true }))
    fs.mkdirSync(w.folder, { recursive: true })
    fs.writeFileSync(path.join(w.folder, LOCK_NAME), '999\n')
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }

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
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: '' }

    assert.deepEqual(await runDouyinCli(w.deps, paths, ['auth', 'status']), { ok: true, data: { logged_in: true } })
    assert.equal(w.runs.length, 1)
    assert.equal(fs.existsSync(lock), false)
  })
})

/** A real archive around `bytes`, named as Douyin names it, with another file beside it. */
function archiveAround(bytes: Buffer, name = CLI_EXECUTABLE): string {
  const source = tempDir('apex-douyin-src-')
  fs.writeFileSync(path.join(source, name), bytes, { mode: 0o755 })
  fs.writeFileSync(path.join(source, 'README.md'), 'not the executable')
  const archive = path.join(tempDir('apex-douyin-pkg-'), ARCHIVE)
  execFileSync('tar', ['-czf', archive, '-C', source, name, 'README.md'])

  return archive
}

function downloadsFrom(archive: string, asked: unknown[]): DouyinDeps['download'] {
  return async o => {
    asked.push({ url: o.url, sha256: o.sha256, size: o.size, name: path.basename(o.dest) })
    fs.mkdirSync(path.dirname(o.dest), { recursive: true })
    fs.copyFileSync(archive, o.dest)
  }
}

describe('installing the CLI', () => {
  const cli = parseDouyinAnswer(OPEN).cli!

  test('one already in place that matches its pin is kept, and nothing is downloaded', async () => {
    const w = world()
    placeCli(w)
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: path.join(w.root, 'downloads') }

    assert.equal(await installDouyinCli(w.deps, paths, cli), true)
    assert.deepEqual(w.runs, [])
  })

  test.skipIf(!posix)('the archive is fetched against its pin, and only the matching executable is moved in', async () => {
    const asked: unknown[] = []
    const w = world({ download: downloadsFrom(archiveAround(STAND_IN), asked), runFile: spawnFile })
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: path.join(w.root, 'downloads') }
    placeCli(w, Buffer.from('changed since it was installed'))

    assert.equal(await installDouyinCli(w.deps, paths, cli), true)
    assert.deepEqual(asked, [{ url: cli.url, sha256: cli.sha256, size: cli.size, name: ARCHIVE }])
    assert.deepEqual(fs.readFileSync(w.binary), STAND_IN)
    assert.equal(mode(w.binary), 0o755)
    assert.deepEqual(fs.readdirSync(paths.downloads), [], 'no archive, staging folder or README is left')
    assert.deepEqual(fs.readdirSync(path.dirname(w.binary)), [CLI_EXECUTABLE])
  })

  test.skipIf(!posix)('an executable that does not match its pin is not installed', async () => {
    const w = world({ download: downloadsFrom(archiveAround(Buffer.from('#!/bin/sh\necho other\n')), []), runFile: spawnFile })
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: path.join(w.root, 'downloads') }

    assert.equal(await installDouyinCli(w.deps, paths, cli), false)
    assert.equal(fs.existsSync(w.binary), false)
    assert.deepEqual(fs.readdirSync(paths.downloads), [])
    assert.match(w.lines.join('\n'), /does not match its pin/)
  })

  test.skipIf(!posix)('an archive without the executable is not installed', async () => {
    const w = world({ download: downloadsFrom(archiveAround(STAND_IN, 'other-cli'), []), runFile: spawnFile })
    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: path.join(w.root, 'downloads') }

    assert.equal(await installDouyinCli(w.deps, paths, cli), false)
    assert.equal(fs.existsSync(w.binary), false)
    assert.deepEqual(fs.readdirSync(paths.downloads), [])
  })

  test('a download that fails installs nothing and is logged', async () => {
    const w = world({
      download: async () => {
        throw new Error('sha256 mismatch')
      }
    })

    const paths = { root: w.root, binary: w.binary, folder: w.folder, downloads: path.join(w.root, 'downloads') }

    assert.equal(await installDouyinCli(w.deps, paths, cli), false)
    assert.equal(fs.existsSync(w.binary), false)
    assert.deepEqual(w.runs, [])
    assert.match(w.lines.join('\n'), /install failed: sha256 mismatch/)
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
      download: async () => {
        throw new Error('offline')
      }
    })

    assert.deepEqual(await douyinConnect(w.deps), { ok: false, message: 'INSTALL_FAILED' })
    assert.deepEqual(w.runs, [])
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
