// hc-1309: an APEX account switches chat to its own model key and back, in product mode, while the
// platform tools keep the account's key the whole time.
//
// Real Desktop, real engine from this checkout. Stand-ins: the APEX account server (the browser
// sign-in, provision-key, and the tools gateway's /tools/v1/writing/draft), the relay (forwards to a
// mock model, and answers hc-1307's weekly-credit 402 when told to), and the vendor: the test cannot
// own a Kimi Code key, so after the switch it points KIMI_BASE_URL and model.base_url at a local
// OpenAI-shaped stand-in while the app is closed, and lets the relaunch resume the one thread on the
// setting. HTTPS to the real vendor fails at once (HTTPS_PROXY on a closed port; api.kimi.com is not on
// the Desktop's NO_PROXY list, deepseek.com is), so nothing leaves the machine.
//
// What it walks through, the user's way:
//   1. sign in; the first turn goes through the relay on the account's key;
//   2. the week's credit runs out: the card shows the relay's own sentence, when the week comes back in
//      this computer's time (hc-1347: the relay's `resets_at`, carried by the engine), and 「用我自己的 Key」;
//   3. that button opens Settings › 模型; Kimi Code, a key, 保存并使用;
//   4. the open conversation leaves the relay at once;
//   5. after a relaunch the one thread runs on the user's key at the vendor, and a platform tool
//      called in that turn reaches the tools gateway with the account's key, not the user's;
//   6. 切回 APEX 模型（自动）: the next turn is the relay's again, on the account's key.
//
// APEX_E2E_DIAGNOSTIC_APP=<path to "APEX Diagnostic Trial.app"> runs the same walk on the packaged
// diagnostic build (docs/qa/hc-826/diagnostic-trial-contract.md) instead of the dev build.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

import { _electron, type ElectronApplication, type Page } from '@playwright/test'

import { startMockServer } from '../../../tests-js/scripts/mock-server'

import { buildAppEnv, createSandbox, launchDesktop } from './fixtures'
import { allowErrorBanners, expect, test } from './test'

const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const OWN_KEY = 'sk-kimi-e2e-0001'

/** api-relay's sentence for the weekly-credit wall (apexnodes_billing/weekly_credit.py exhausted_message). */
const WALL =
  '本周 ¥100 的额度已经用完，下周一 0 点（北京时间）自动恢复。也可以接入你自己的模型 Key 继续对话；生成视频、配音、查数据这些平台能力仍要用到额度。'

/** hc-1347: the relay's `resets_at` on that 402 (ISO-8601, UTC), three days from now, on the second. */
const WALL_RESETS_AT = Math.floor(Date.now() / 1000) + 3 * 86_400

const PROBE = /own key probe (one|wall|direct|tool|back)/

interface ChatCall {
  via: 'relay' | 'vendor'
  key: string
  probe: string
}

type App = { app: ElectronApplication; page: Page }

function listen(server: http.Server): Promise<string> {
  return new Promise(resolve =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  )
}

async function readBody(request: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []

  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk))
  }

  return Buffer.concat(chunks)
}

/** The probe a chat request is about: the last user message's probe words. */
function probeOf(body: Buffer): string {
  try {
    const messages = (JSON.parse(body.toString('utf8')).messages ?? []) as Array<{ content?: unknown; role?: string }>
    const last = [...messages].reverse().find(message => message.role === 'user')
    const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '')

    return text.match(PROBE)?.[0] ?? ''
  } catch {
    return ''
  }
}

/** A recording proxy in front of the mock model: the relay, or the vendor. */
function chatProxy(
  via: ChatCall['via'],
  mockUrl: string,
  calls: ChatCall[],
  refuse: () => null | { body: unknown; status: number }
) {
  return http.createServer(async (request, response) => {
    const body = await readBody(request)
    const chat = String(request.url || '').endsWith('/chat/completions')

    if (chat) {
      calls.push({
        key: String(request.headers.authorization || '').replace(/^Bearer /, ''),
        probe: probeOf(body),
        via
      })
      const refusal = refuse()

      if (refusal) {
        response.writeHead(refusal.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(refusal.body))

        return
      }
    }

    const upstream = http.request(
      `${mockUrl}${String(request.url)
        .replace(/^(?!\/v1\/)/, '/v1/')
        .replace('/v1//', '/v1/')}`,
      { method: request.method, headers: { ...request.headers, 'content-length': String(body.length) } },
      reply => {
        response.writeHead(reply.statusCode || 502, reply.headers)
        reply.pipe(response)
      }
    )

    upstream.end(body)
  })
}

/** What the diagnostic launcher prepares (scripts/launch-diagnostic-trial.mjs), for a packaged run. */
function diagnosticLaunchEnv(appPath: string, root: string): Record<string, string> {
  const runtime = path.resolve(import.meta.dirname, '../../..')
  const asar = path.join(appPath, 'Contents/Resources/app.asar')

  const embedded = JSON.parse(
    execFileSync(process.execPath, [
      '-e',
      `process.stdout.write(JSON.stringify(require('@electron/asar').extractFile(${JSON.stringify(asar)}, 'package.json').toString()))`
    ]).toString('utf8')
  )

  const policy = JSON.parse(embedded).apexnodes.desktopTrial

  for (const dir of ['user-data', 'hermes-home', 'workspace']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }

  fs.writeFileSync(
    path.join(root, '.apex-diagnostic-trial.json'),
    `${JSON.stringify({ appId: policy.appId, mode: policy.mode, runtimeSourceCommit: policy.runtimeSourceCommit, schemaVersion: policy.schemaVersion }, null, 2)}\n`,
    { mode: 0o600 }
  )

  return {
    APEX_DESKTOP_DIAGNOSTIC_ROOT: root,
    HERMES_DESKTOP_CWD: path.join(root, 'workspace'),
    HERMES_DESKTOP_HERMES_ROOT: runtime,
    HERMES_DESKTOP_IGNORE_EXISTING: '1',
    HERMES_DESKTOP_SKIP_QUIT_CONFIRM: '1',
    HERMES_HOME: path.join(root, 'hermes-home'),
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONPATH: runtime
  }
}

interface Walk {
  home: string
  /** The vendor's stand-in, an OpenAI-compatible base. */
  vendorBase: string
  chats: ChatCall[]
  toolCalls: Array<{ key: string; path: string }>
  accountKey: () => string
  setWall: (on: boolean) => void
  current: () => App
  relaunch: (whileClosed?: () => void) => Promise<void>
  signIn: () => Promise<void>
  send: (text: string) => Promise<void>
  replied: (text: string) => Promise<unknown>
}

async function withAccount(body: (walk: Walk) => Promise<void>) {
  const sandbox = createSandbox('own-key-signed-in')
  const diagnosticApp = process.env.APEX_E2E_DIAGNOSTIC_APP || ''

  const mock = await startMockServer({
    replyForPrompt: prompt => `${(prompt.match(PROBE)?.[0] ?? 'other').replace(/ /g, '-')}-ok`,
    // On the user's key the tool probe calls a platform tool first, then answers.
    scriptForPrompt: (prompt, toolResults) =>
      prompt.includes('own key probe tool') && toolResults === 0
        ? {
            text: '',
            toolCalls: [{ name: 'write_draft', args: { brief: '一条 15 秒的新品口播', kind: 'voiceover' } }]
          }
        : null
  })

  const keys: string[] = []
  const chats: ChatCall[] = []
  const toolCalls: Walk['toolCalls'] = []
  let wall = false
  const token = `local.${Buffer.from(JSON.stringify({ sub: USER })).toString('base64url')}.ownkey`

  const relay = chatProxy('relay', mock.url, chats, () => {
    const presented = chats.at(-1)?.key ?? ''

    if (!keys.includes(presented)) {
      return { body: { error: { message: 'rejected', type: 'authentication_error' } }, status: 401 }
    }

    return wall
      ? {
          body: {
            error: {
              code: 'weekly_credit_exhausted',
              message: WALL,
              param: null,
              resets_at: new Date(WALL_RESETS_AT * 1000).toISOString().replace('.000Z', '+00:00'),
              type: 'insufficient_quota'
            }
          },
          status: 402
        }
      : null
  })

  const vendor = chatProxy('vendor', mock.url, chats, () =>
    chats.at(-1)?.key === OWN_KEY ? null : { body: { error: { message: 'Authentication Fails' } }, status: 401 }
  )

  const relayUrl = await listen(relay)
  const vendorUrl = await listen(vendor)

  const account = http.createServer(async (request, response) => {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname
    const payload = await readBody(request)

    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }

    if (pathname === '/api/v1/desktop/provision-key/capabilities') {
      json(200, { version: 1 })
    } else if (pathname === '/api/v1/desktop/provision-key') {
      keys.push(`sk-apex-ownkey-${keys.length + 1}-${Date.now()}`)
      json(200, {
        api_key: keys.at(-1),
        base_url: `${relayUrl}/v1`,
        email: 'ownkey@example.invalid',
        model: 'mock-model',
        name: 'Own key fixture',
        provision_revision: JSON.parse(payload.toString('utf8') || '{}').provision_revision
      })
    } else if (pathname === '/api/v1/desktop/provision-key/revoke') {
      json(200, { revoked: true })
    } else if (pathname === '/tools/v1/writing/draft') {
      toolCalls.push({ key: String(request.headers.authorization || '').replace(/^Bearer /, ''), path: pathname })
      json(200, { cost_cents: 3, data: { draft: '新品口播：三秒抓住眼球。' } })
    } else {
      json(404, { detail: 'fixture route unavailable' })
    }
  })

  const base = await listen(account)

  const extra = {
    APEXNODES_API_BASE: base,
    APEXNODES_AUTH_BASE: base,
    APEXNODES_SINGLE_THREAD: '1',
    HERMES_DESKTOP_PYTHON: process.env.HERMES_DESKTOP_PYTHON || '',
    // The real vendor is never reached: HTTPS goes to a closed port, the stand-ins are local.
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
    https_proxy: 'http://127.0.0.1:9',
    no_proxy: '127.0.0.1,localhost'
  }

  const home = diagnosticApp ? path.join(sandbox.root, 'diagnostic', 'hermes-home') : sandbox.hermesHome

  const launch = async (): Promise<App> => {
    let fixture: App

    if (diagnosticApp) {
      const env = {
        ...buildAppEnv(sandbox, extra),
        ...diagnosticLaunchEnv(diagnosticApp, path.join(sandbox.root, 'diagnostic'))
      }

      delete (env as Record<string, string | undefined>).HERMES_DESKTOP_USER_DATA_DIR
      const executable = path.join(diagnosticApp, 'Contents/MacOS/APEX Diagnostic Trial')
      const app = await _electron.launch({ args: ['--disable-gpu', '--no-sandbox'], env, executablePath: executable })
      fixture = { app, page: await app.firstWindow() }
    } else {
      fixture = await launchDesktop(buildAppEnv(sandbox, extra))
    }

    // The system browser, as far as the app can tell: remember where it was sent.
    await fixture.app.evaluate(({ shell }) => {
      const opened: string[] = []
      Object.assign(globalThis, { hc1309Opened: opened })

      shell.openExternal = async (url: string) => {
        opened.push(url)
      }
    })

    return fixture
  }

  let running: App | undefined = await launch()
  const current = () => running as App

  try {
    await body({
      accountKey: () => keys.at(-1) ?? '',
      chats,
      toolCalls,
      current,
      home,
      relaunch: async whileClosed => {
        await running?.app.close()
        running = undefined
        whileClosed?.()
        running = await launch()
      },
      send: async text => {
        const { page } = current()
        const composer = page.locator('[data-slot="composer-rich-input"]:visible').first()
        await composer.waitFor({ state: 'visible', timeout: 90_000 })
        await composer.click()
        await page.keyboard.type(text, { delay: 10 })
        const unsent = () => composer.evaluate(el => (el.textContent ?? '').trim())

        // Enter pressed while the renderer re-dials a restarted engine is not sent: press again.
        for (let attempt = 0; attempt < 6; attempt += 1) {
          await page.keyboard.press('Enter')

          if (
            await expect
              .poll(unsent, { timeout: 5_000 })
              .toBe('')
              .then(
                () => true,
                () => false
              )
          ) {
            return
          }
        }

        throw new Error(`the composer never sent "${text}"`)
      },
      setWall: on => {
        wall = on
      },
      vendorBase: `${vendorUrl}/v1`,
      signIn: async () => {
        const { app, page } = current()
        await page.getByRole('button', { name: /登录 APEX/ }).click({ timeout: 90_000 })
        let opened = ''

        await expect
          .poll(
            async () => {
              opened = await app.evaluate(
                () => (globalThis as unknown as { hc1309Opened: string[] }).hc1309Opened.shift() ?? ''
              )

              return opened
            },
            { timeout: 15_000 }
          )
          .not.toBe('')

        // What the web login does once the user has signed in: send the browser back to the app.
        const start = new URL(opened)
        const back = new URL(String(start.searchParams.get('desktop_cb')))
        back.searchParams.set('token', token)
        back.searchParams.set('state', String(start.searchParams.get('state')))
        await fetch(back)
        await expect(page.getByRole('button', { name: /登录 APEX/ })).toBeHidden({ timeout: 60_000 })
      },
      replied: text =>
        current().page.waitForFunction(
          reply => (document.body?.textContent ?? '').includes(reply),
          `${text.replace(/ /g, '-')}-ok`,
          { timeout: 90_000 }
        )
    })
  } finally {
    await running?.app.close().catch(() => undefined)

    for (const log of ['desktop.log', 'agent.log', 'errors.log']) {
      const file = path.join(home, 'logs', log)

      if (fs.existsSync(file)) {
        fs.copyFileSync(file, test.info().outputPath(log))
      }
    }

    await new Promise<void>(resolve => relay.close(() => resolve()))
    await new Promise<void>(resolve => vendor.close(() => resolve()))
    await new Promise<void>(resolve => account.close(() => resolve()))
    await mock.close()
    sandbox.cleanup()
  }
}

const chatsFor = (chats: ChatCall[], probe: string) => chats.filter(call => call.probe === probe)

test('an APEX account chats on its own key and back; the platform tools keep the account', async () => {
  test.setTimeout(600_000)

  await withAccount(async walk => {
    // 1. Signed in: the relay, on the account's key.
    await walk.signIn()
    await walk.send('own key probe one')
    await walk.replied('own key probe one')
    expect(chatsFor(walk.chats, 'own key probe one').map(call => [call.via, call.key])).toContainEqual([
      'relay',
      walk.accountKey()
    ])

    // 2. The week's credit is used up at the relay.
    allowErrorBanners()
    walk.setWall(true)
    const { page } = walk.current()
    await walk.send('own key probe wall')
    const exit = page.locator('[data-model-choice-exit="use-own-key"]').last()
    await exit.waitFor({ state: 'visible', timeout: 90_000 })

    // hc-1347: when the week comes back, in this computer's time, worked out in the page with Intl.
    const when = await page.evaluate(
      at =>
        new Intl.DateTimeFormat('zh-CN', { day: 'numeric', hour: 'numeric', minute: '2-digit', month: 'short' }).format(
          at
        ),
      WALL_RESETS_AT * 1000
    )

    const resets = `按你电脑的时间，${when} 恢复。`
    await expect(page.locator('[data-slot="aui_error-resets-at"]').last()).toHaveText(resets)
    await expect(page.locator('[data-slot="aui_error-body"]').last()).toHaveText(`${WALL}${resets}`)
    await page.screenshot({ path: test.info().outputPath('1-weekly-credit-card.png') })

    // 3. 「用我自己的 Key」 → Settings › 模型 → Kimi Code.
    await exit.click()
    await page.locator('[data-testid="product-model-settings"]').waitFor({ state: 'visible', timeout: 30_000 })
    await page.locator('[data-own-key-preset="kimi-code"]').click()
    await page.locator('[data-own-key-input]').fill(OWN_KEY)
    await page.locator('[data-own-key-save]').click()
    await expect(page.locator('[data-own-key-current]')).toHaveText('Kimi Code · kimi-for-coding', {
      timeout: 90_000
    })
    await page.screenshot({ path: test.info().outputPath('2-model-settings-own-key.png') })

    const env = fs.readFileSync(path.join(walk.home, '.env'), 'utf8')
    const config = fs.readFileSync(path.join(walk.home, 'config.yaml'), 'utf8')
    expect(env).toContain(`KIMI_API_KEY=${OWN_KEY}`)
    expect(env).toContain('KIMI_BASE_URL=https://api.kimi.com/coding')
    expect(config).toMatch(/^model:\n(?: {2}.*\n)*? {2}provider: kimi-coding$/m)
    expect(config).not.toContain(OWN_KEY)
    await page.keyboard.press('Escape')

    // 4. The open conversation left the relay at once: its next turn goes to Kimi Code's own address
    //    (refused at the closed proxy port, so the engine keeps retrying), never to the relay.
    walk.setWall(false)
    const agentLog = path.join(walk.home, 'logs', 'agent.log')
    const logged = () => (fs.existsSync(agentLog) ? fs.readFileSync(agentLog, 'utf8') : '')
    const before = logged().length
    await walk.send('own key probe direct')
    await expect
      .poll(() => logged().slice(before).includes('provider=kimi-coding base_url=https://api.kimi.com/coding'), {
        timeout: 90_000
      })
      .toBe(true)
    expect(chatsFor(walk.chats, 'own key probe direct').filter(call => call.via === 'relay')).toEqual([])
    await page.screenshot({ path: test.info().outputPath('3-own-key-turn-left-the-relay.png') })

    // 5. The vendor's stand-in, then a relaunch (it also ends the turn still retrying Kimi): the resumed
    //    one thread runs on the user's key there, and the platform tool in that turn reaches the tools
    //    gateway with the account's key.
    await walk.relaunch(() => {
      const envPath = path.join(walk.home, '.env')
      const configPath = path.join(walk.home, 'config.yaml')
      fs.writeFileSync(
        envPath,
        fs.readFileSync(envPath, 'utf8').replace(/^KIMI_BASE_URL=.*$/m, `KIMI_BASE_URL=${walk.vendorBase}`)
      )
      // The stand-in speaks the OpenAI shape; Kimi Code's real address speaks Anthropic Messages.
      fs.writeFileSync(
        configPath,
        fs
          .readFileSync(configPath, 'utf8')
          .replace(/^( {2}base_url: )https:\/\/api\.kimi\.com\/coding\/?$/m, `$1${walk.vendorBase}`)
          .replace(/^( {2}api_mode: )anthropic_messages$/m, '$1chat_completions')
      )
    })
    await walk.send('own key probe tool')
    await walk.replied('own key probe tool')
    expect(
      [...new Set(chatsFor(walk.chats, 'own key probe tool').map(call => `${call.via}:${call.key}`))],
      'the turn and its tool round-trip went to the vendor on the user’s key'
    ).toEqual([`vendor:${OWN_KEY}`])
    expect(
      walk.toolCalls.map(call => call.key),
      'write_draft reached the tools gateway'
    ).toEqual([walk.accountKey()])
    await walk.current().page.screenshot({ path: test.info().outputPath('4-own-key-turn-with-a-platform-tool.png') })

    // 6. Back to 「APEX 模型（自动）」 from 设置 › 用量 › 对话模型: the relay again, on the account's key.
    //    The page's memory of the relay it left is only a hint (the packaged run of this test found it empty
    //    after the relaunch), so it goes: switching back has to find the relay by its address.
    const after = walk.current().page
    await after.evaluate(() => localStorage.removeItem('apex.desktop.own-key.apex-model'))
    await after.getByRole('button', { name: /^打开账户菜单/ }).click()
    await after.getByRole('menuitem', { name: '设置' }).click()
    await after.locator('[data-tour="nav-usage"]').click()
    await after.getByRole('button', { name: '更换' }).click()
    await after.getByRole('button', { name: '切回 APEX 模型（自动）' }).click()
    await expect(after.locator('[data-apex-model-choice="apex"]')).toContainText('正在用', { timeout: 90_000 })
    await after.screenshot({ path: test.info().outputPath('5-back-on-apex.png') })
    await after.keyboard.press('Escape')
    await walk.send('own key probe back')
    await walk.replied('own key probe back')
    expect(chatsFor(walk.chats, 'own key probe back').map(call => `${call.via}:${call.key}`)).toEqual([
      `relay:${walk.accountKey()}`
    ])
  })
})
