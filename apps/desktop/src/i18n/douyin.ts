/**
 * hc-1329 the words for 抖音: the result cards in chat (components/chat/douyin-cards.tsx)
 * and the Douyin section of 连接微信和飞书 (app/im-entry/douyin-connection.tsx).
 *
 * Kept beside the main catalogs: those files are past the code-health size cap.
 * Each locale is a whole typed object, so a missing string is a type error; zh,
 * zh-hant and en are complete, ja and ar read en. The prompts a card's button
 * sends are the person's own message, so they read as something the person says.
 */

import type { DeviceCodeErrorReason } from '@/app/im-entry/device-code-machine'

import { useI18n } from './context'
import type { Locale } from './types'

export type DouyinColumn = 'collects' | 'comments' | 'likes' | 'published' | 'shares'

export interface DouyinCopy {
  // ── the result cards ──
  works: (count: number) => string
  favorites: (count: number) => string
  readOn: (day: string) => string
  columns: Record<DouyinColumn | 'author' | 'title', string>
  sortBy: (column: string) => string
  number: (value: number) => string
  noTitle: string
  openInDouyin: string
  showAll: (count: number) => string
  showLess: string
  emptyWorks: string
  emptyFavorites: string
  readMore: string
  readMorePrompt: Record<'favorites' | 'works', string>
  readText: string
  readTextPrompt: (title: string, id: string) => string
  text: string
  textMeta: (chars: number) => string
  emptyText: string
  expand: string
  collapse: string
  copy: string
  copied: string
  notConnectedTitle: string
  notConnectedBody: string
  goConnect: string
  // ── Settings › 连接微信和飞书 › 抖音 ──
  section: string
  sectionIntro: string
  state: Record<'connected' | 'expired' | 'notConnected', string>
  connect: string
  reconnect: string
  disconnect: string
  disconnectConfirm: string
  disconnected: string
  connectedToast: string
  dialogTitle: string
  scanSteps: string
  preparing: string
  waiting: string
  success: string
  failed: Record<DeviceCodeErrorReason, string>
  /** Douyin's CLI no longer matches the version that was checked: nothing is installed until a new pin. */
  cliChanged: string
  retry: string
  close: string
  scopes: string
}

const wan = (value: number, unit: string) => {
  if (value < 10_000) {
    return String(value)
  }

  return `${(value / 10_000).toFixed(1).replace(/\.0$/, '')}${unit}`
}

const zhFailed = (busy: string, network: string, closed: string, denied: string, expired: string) => ({
  denied,
  expired,
  keychain: network,
  rate_limited: busy,
  request_failed: network,
  service_unavailable: closed,
  sign_in: closed
})

const zh: DouyinCopy = {
  works: count => `你的抖音作品 · ${count} 条`,
  favorites: count => `你的抖音收藏 · ${count} 条`,
  readOn: day => `读于 ${day}`,
  columns: {
    author: '作者',
    collects: '收藏',
    comments: '评论',
    likes: '点赞',
    published: '发布时间',
    shares: '分享',
    title: '标题'
  },
  sortBy: column => `按${column}排序`,
  number: value => wan(value, '万'),
  noTitle: '（没有标题）',
  openInDouyin: '在抖音打开',
  showAll: count => `展开全部 ${count} 条`,
  showLess: '收起',
  emptyWorks: '这个账号还没有作品。',
  emptyFavorites: '还没有收藏。',
  readMore: '读更早的',
  readMorePrompt: { favorites: '继续读我更早的抖音收藏。', works: '继续读我更早的抖音作品。' },
  readText: '看文案',
  readTextPrompt: (title, id) => `读一下我这条抖音作品的文案：「${title}」（作品 ID ${id}）。`,
  text: '视频文案',
  textMeta: chars => `${chars} 字`,
  emptyText: '这条视频没有读到文案。',
  expand: '展开',
  collapse: '收起',
  copy: '复制',
  copied: '已复制',
  notConnectedTitle: '还没有连接抖音',
  notConnectedBody: '用抖音 App 扫码连接后，助手才能读你的作品和收藏。只读：不会发布、评论或点赞。',
  goConnect: '去连接',
  section: '抖音（只读）',
  sectionIntro:
    '连接后，助手能读你的作品和数据、你的收藏，以及你自己作品的文案。只读：不会发布、评论或点赞。登录只保存在这台电脑上。',
  state: { connected: '已连接', expired: '连接已过期，请重新连接', notConnected: '未连接' },
  connect: '连接',
  reconnect: '重新连接',
  disconnect: '断开',
  disconnectConfirm: '断开抖音？这台电脑上的抖音登录会被删除，助手就读不到你的抖音了。',
  disconnected: '抖音已断开',
  connectedToast: '抖音已连接',
  dialogTitle: '用抖音 App 扫码连接',
  scanSteps: '用抖音 App 扫一扫下面的二维码，然后在手机上确认授权。',
  preparing: '正在准备二维码…第一次连接要先下载抖音官方的命令行工具（约 10 MB）。',
  waiting: '等你在手机上确认…',
  success: '连好了。现在可以让助手读你的抖音作品了。',
  failed: zhFailed(
    '助手正在用这个抖音连接，等几秒再试。',
    '没有连上抖音。检查网络后再试一次。',
    '抖音读取现在没有对这个账号开放。',
    '你在抖音 App 里没有同意授权。',
    '二维码过期了，重新生成一个。'
  ),
  cliChanged: '抖音那边的工具更新了，和我们核对过的版本对不上。为了安全，不会安装没核对过的版本，所以暂时连不上；核对好新版本后就能用。',
  retry: '再试一次',
  close: '关闭',
  scopes: '授权的是抖音开放平台的只读权限：你的作品和数据、收藏、你自己作品的文案。'
}

const zhHant: DouyinCopy = {
  works: count => `你的抖音作品 · ${count} 條`,
  favorites: count => `你的抖音收藏 · ${count} 條`,
  readOn: day => `讀於 ${day}`,
  columns: {
    author: '作者',
    collects: '收藏',
    comments: '評論',
    likes: '按讚',
    published: '發布時間',
    shares: '分享',
    title: '標題'
  },
  sortBy: column => `按${column}排序`,
  number: value => wan(value, '萬'),
  noTitle: '（沒有標題）',
  openInDouyin: '在抖音打開',
  showAll: count => `展開全部 ${count} 條`,
  showLess: '收起',
  emptyWorks: '這個帳號還沒有作品。',
  emptyFavorites: '還沒有收藏。',
  readMore: '讀更早的',
  readMorePrompt: { favorites: '繼續讀我更早的抖音收藏。', works: '繼續讀我更早的抖音作品。' },
  readText: '看文案',
  readTextPrompt: (title, id) => `讀一下我這條抖音作品的文案：「${title}」（作品 ID ${id}）。`,
  text: '影片文案',
  textMeta: chars => `${chars} 字`,
  emptyText: '這條影片沒有讀到文案。',
  expand: '展開',
  collapse: '收起',
  copy: '複製',
  copied: '已複製',
  notConnectedTitle: '還沒有連接抖音',
  notConnectedBody: '用抖音 App 掃碼連接後，助手才能讀你的作品和收藏。唯讀：不會發布、評論或按讚。',
  goConnect: '去連接',
  section: '抖音（唯讀）',
  sectionIntro:
    '連接後，助手能讀你的作品和數據、你的收藏，以及你自己作品的文案。唯讀：不會發布、評論或按讚。登入只保存在這台電腦上。',
  state: { connected: '已連接', expired: '連接已過期，請重新連接', notConnected: '未連接' },
  connect: '連接',
  reconnect: '重新連接',
  disconnect: '中斷連接',
  disconnectConfirm: '中斷抖音連接？這台電腦上的抖音登入會被刪除，助手就讀不到你的抖音了。',
  disconnected: '抖音已中斷連接',
  connectedToast: '抖音已連接',
  dialogTitle: '用抖音 App 掃碼連接',
  scanSteps: '用抖音 App 掃一掃下面的 QR 碼，然後在手機上確認授權。',
  preparing: '正在準備 QR 碼…第一次連接要先下載抖音官方的命令列工具（約 10 MB）。',
  waiting: '等你在手機上確認…',
  success: '連好了。現在可以讓助手讀你的抖音作品了。',
  failed: zhFailed(
    '助手正在用這個抖音連接，等幾秒再試。',
    '沒有連上抖音。檢查網路後再試一次。',
    '抖音讀取現在沒有對這個帳號開放。',
    '你在抖音 App 裡沒有同意授權。',
    'QR 碼過期了，重新產生一個。'
  ),
  cliChanged: '抖音那邊的工具更新了，和我們核對過的版本對不上。為了安全，不會安裝沒核對過的版本，所以暫時連不上；核對好新版本後就能用。',
  retry: '再試一次',
  close: '關閉',
  scopes: '授權的是抖音開放平台的唯讀權限：你的作品和數據、收藏、你自己作品的文案。'
}

const en: DouyinCopy = {
  works: count => `Your Douyin videos · ${count}`,
  favorites: count => `Your Douyin favorites · ${count}`,
  readOn: day => `Read on ${day}`,
  columns: {
    author: 'Author',
    collects: 'Saves',
    comments: 'Comments',
    likes: 'Likes',
    published: 'Posted',
    shares: 'Shares',
    title: 'Title'
  },
  sortBy: column => `Sort by ${column.toLowerCase()}`,
  number: value => value.toLocaleString('en'),
  noTitle: '(no title)',
  openInDouyin: 'Open in Douyin',
  showAll: count => `Show all ${count}`,
  showLess: 'Show less',
  emptyWorks: 'This account has no videos yet.',
  emptyFavorites: 'No favorites yet.',
  readMore: 'Read older ones',
  readMorePrompt: { favorites: 'Read my older Douyin favorites.', works: 'Read my older Douyin videos.' },
  readText: 'Script',
  readTextPrompt: (title, id) => `Read the script of my Douyin video “${title}” (video ID ${id}).`,
  text: 'Video script',
  textMeta: chars => `${chars} characters`,
  emptyText: 'No script was found for this video.',
  expand: 'Show all',
  collapse: 'Show less',
  copy: 'Copy',
  copied: 'Copied',
  notConnectedTitle: 'Douyin isn’t connected',
  notConnectedBody:
    'Scan a code with the Douyin app to let the assistant read your videos and favorites. Read-only: it never posts, comments or likes.',
  goConnect: 'Connect',
  section: 'Douyin (read-only)',
  sectionIntro:
    'Once connected, the assistant can read your videos and their numbers, your favorites, and the scripts of your own videos. Read-only: it never posts, comments or likes. The sign-in stays on this computer.',
  state: { connected: 'Connected', expired: 'Expired. Connect again', notConnected: 'Not connected' },
  connect: 'Connect',
  reconnect: 'Connect again',
  disconnect: 'Disconnect',
  disconnectConfirm:
    'Disconnect Douyin? The Douyin sign-in on this computer is deleted, and the assistant can no longer read your Douyin.',
  disconnected: 'Douyin disconnected',
  connectedToast: 'Douyin connected',
  dialogTitle: 'Connect with the Douyin app',
  scanSteps: 'Scan the code below with the Douyin app, then confirm on your phone.',
  preparing: 'Preparing the code… The first time, Douyin’s official command-line tool (about 10 MB) is downloaded.',
  waiting: 'Waiting for you to confirm on your phone…',
  success: 'Connected. You can ask the assistant about your Douyin videos now.',
  failed: {
    denied: 'The Douyin app didn’t get your approval.',
    expired: 'The code expired. Make a new one.',
    keychain: 'Couldn’t reach Douyin. Check the network and try again.',
    rate_limited: 'The assistant is using this Douyin connection. Try again in a few seconds.',
    request_failed: 'Couldn’t reach Douyin. Check the network and try again.',
    service_unavailable: 'Reading Douyin isn’t open to this account right now.',
    sign_in: 'Reading Douyin isn’t open to this account right now.'
  },
  cliChanged:
    'Douyin has changed its tool, and it no longer matches the version we checked. For safety, a version we haven’t checked is never installed, so connecting waits until we have checked the new one.',
  retry: 'Try again',
  close: 'Close',
  scopes: 'You grant read-only Douyin Open Platform access: your videos and numbers, your favorites, your own videos’ scripts.'
}

const COPY: Readonly<Record<Locale, DouyinCopy>> = { ar: en, en, ja: en, zh, 'zh-hant': zhHant }

export function useDouyinCopy(): DouyinCopy {
  return COPY[useI18n().locale] ?? en
}
