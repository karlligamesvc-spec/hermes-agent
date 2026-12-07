import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import type { DouyinBridge, DouyinStatus } from '@/lib/douyin'
import { notify } from '@/store/notifications'

import { DouyinConnection } from './douyin-connection'

// hc-1329 Settings › 连接微信和飞书 › 抖音. The bridge is a fake of preload's `hermesDesktop.douyin`
// (electron/apex-douyin-account.ts answers it for real); the QR image is drawn by a stand-in.

vi.mock('qrcode', () => ({ toDataURL: vi.fn(async (link: string) => `data:image/png;base64,${btoa(link)}`) }))
vi.mock('@/store/notifications', () => ({ notify: vi.fn(), notifyError: vi.fn() }))

const SCAN_PAGE = 'https://api.amemv.com/passport/open/device_code/?code=x'
const NOT_CONNECTED: DouyinStatus = { available: true, connected: false, expired: false }
const CONNECTED: DouyinStatus = { available: true, connected: true, expired: false }

function bridge(overrides: Partial<DouyinBridge> = {}): DouyinBridge {
  return {
    status: vi.fn(async () => NOT_CONNECTED),
    connect: vi.fn(async () => ({ ok: true, qrUrl: SCAN_PAGE, intervalMs: 10, expiresInMs: 60_000 })),
    poll: vi.fn(async () => ({ ok: true, status: 'pending' as const })),
    disconnect: vi.fn(async () => ({ ok: true })),
    ...overrides
  }
}

function renderSection(douyin?: DouyinBridge) {
  Object.assign(window, { hermesDesktop: douyin ? { douyin } : {} })

  return render(
    <I18nProvider initialLocale="zh">
      <DouyinConnection />
    </I18nProvider>
  )
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'hermesDesktop')
  vi.mocked(notify).mockClear()
  vi.restoreAllMocks()
})

describe('whether the section shows', () => {
  it.each([
    ['a shell without the bridge', undefined],
    ['Douyin not open to this account here', bridge({ status: vi.fn(async () => ({ ...NOT_CONNECTED, available: false })) })]
  ])('%s: nothing at all', async (_label, douyin) => {
    const { container } = renderSection(douyin)

    await act(async () => undefined)
    expect(container.innerHTML).toBe('')
  })

  it('open and not connected: what connecting gives, read-only, and a button', async () => {
    renderSection(bridge())

    expect(await screen.findByText('抖音（只读）')).toBeTruthy()
    expect(screen.getByText(/只读：不会发布、评论或点赞。登录只保存在这台电脑上。/)).toBeTruthy()
    expect(screen.getByText('未连接')).toBeTruthy()
    expect(screen.getByRole('button', { name: '连接' })).toBeTruthy()
  })

  it('a login Douyin no longer accepts asks to connect again', async () => {
    renderSection(bridge({ status: vi.fn(async () => ({ ...NOT_CONNECTED, expired: true })) }))

    expect(await screen.findByText('连接已过期，请重新连接')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新连接' })).toBeTruthy()
  })
})

describe('connecting', () => {
  it('draws Douyin’s page as a QR code, polls until the person confirms, and says so once', async () => {
    const status = vi.fn<() => Promise<DouyinStatus>>(async () => NOT_CONNECTED)

    const poll = vi
      .fn<DouyinBridge['poll']>()
      .mockResolvedValueOnce({ ok: true, status: 'pending' })
      .mockResolvedValueOnce({ ok: true, status: 'pending' })
      .mockImplementation(async () => {
        status.mockResolvedValue(CONNECTED)

        return { ok: true, status: 'success' }
      })

    const douyin = bridge({ status, poll })
    renderSection(douyin)
    fireEvent.click(await screen.findByRole('button', { name: '连接' }))

    const qr = (await screen.findByAltText('用抖音 App 扫码连接')) as HTMLImageElement

    expect(qr.src).toBe(`data:image/png;base64,${btoa(SCAN_PAGE)}`)
    expect(screen.getByText(/授权的是抖音开放平台的只读权限/)).toBeTruthy()

    const done = await screen.findByText('连好了。现在可以让助手读你的抖音作品了。')

    expect(poll).toHaveBeenCalledTimes(3)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    await act(async () => new Promise(resolve => setTimeout(resolve, 50)))
    expect(vi.mocked(notify).mock.calls).toEqual([[{ kind: 'success', message: '抖音已连接' }]])

    const success = done.closest('[data-douyin-scan="success"]') as HTMLElement

    fireEvent.click(within(success).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByAltText('用抖音 App 扫码连接')).toBeNull())
    expect(screen.getByRole('button', { name: '断开' })).toBeTruthy()
  })

  it.each([
    ['busy', { ok: false, message: 'BUSY' as const }, '助手正在用这个抖音连接，等几秒再试。'],
    ['a CLI that could not be installed', { ok: false, message: 'INSTALL_FAILED' as const }, '没有连上抖音。检查网络后再试一次。'],
    ['closed meanwhile', { ok: false, message: 'UNAVAILABLE' as const }, '抖音读取现在没有对这个账号开放。']
  ])('a connect that is %s says why, and tries again on request', async (_label, refusal, words) => {
    const connect = vi.fn<DouyinBridge['connect']>().mockResolvedValueOnce(refusal).mockResolvedValue({
      ok: true,
      qrUrl: SCAN_PAGE,
      intervalMs: 10,
      expiresInMs: 60_000
    })

    renderSection(bridge({ connect }))
    fireEvent.click(await screen.findByRole('button', { name: '连接' }))

    expect(await screen.findByText(words)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '再试一次' }))
    expect(await screen.findByAltText('用抖音 App 扫码连接')).toBeTruthy()
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('a CLI that no longer matches what was checked says why, and offers closing instead of trying again', async () => {
    const connect = vi.fn<DouyinBridge['connect']>(async () => ({ ok: false, message: 'CLI_CHANGED' as const }))

    renderSection(bridge({ connect }))
    fireEvent.click(await screen.findByRole('button', { name: '连接' }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('抖音那边的工具更新了，和我们核对过的版本对不上。为了安全，不会安装没核对过的版本，所以暂时连不上；核对好新版本后就能用。')).toBeTruthy()
    expect(within(alert).queryByRole('button', { name: '再试一次' })).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['declined in the app', 'denied' as const, '你在抖音 App 里没有同意授权。'],
    ['a code that lapsed', 'expired' as const, '二维码过期了，重新生成一个。']
  ])('%s ends the wait and says so', async (_label, ending, words) => {
    renderSection(bridge({ poll: vi.fn(async () => ({ ok: true, status: ending })) }))
    fireEvent.click(await screen.findByRole('button', { name: '连接' }))

    expect(await screen.findByText(words)).toBeTruthy()
    expect(notify).not.toHaveBeenCalled()
  })

  it('a code past its time ends the wait even while the polls say pending', async () => {
    renderSection(bridge({ connect: vi.fn(async () => ({ ok: true, qrUrl: SCAN_PAGE, intervalMs: 10, expiresInMs: 60 })) }))
    fireEvent.click(await screen.findByRole('button', { name: '连接' }))

    expect(await screen.findByText('二维码过期了，重新生成一个。')).toBeTruthy()
  })
})

describe('disconnecting', () => {
  it('asks first, then deletes the login and reads the state again', async () => {
    const status = vi.fn<() => Promise<DouyinStatus>>(async () => CONNECTED)

    const disconnect = vi.fn(async () => {
      status.mockResolvedValue(NOT_CONNECTED)

      return { ok: true }
    })

    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    renderSection(bridge({ status, disconnect }))

    fireEvent.click(await screen.findByRole('button', { name: '断开' }))
    expect(disconnect).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '断开' }))
    await waitFor(() => expect(screen.getByText('未连接')).toBeTruthy())
    expect(confirm).toHaveBeenLastCalledWith('断开抖音？这台电脑上的抖音登录会被删除，助手就读不到你的抖音了。')
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith({ kind: 'info', message: '抖音已断开' })
  })
})
