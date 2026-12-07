/**
 * apex-account-reads.ts — the signed-in account reads main relays with the
 * stored login JWT, which never reaches the renderer: hc-447 更新日志 (list +
 * best-effort read receipt), hc-971 the account's team, the hc-991
 * first-use creator profile (read and written), the hc-995 creator-tip
 * catalog, the hc-995 今日点子 (read, 开做 and 不喜欢) and the hc-1016 memory
 * ledger (read and edited) and the hc-1061 plan usage line. Each handler's
 * request and ok:false shapes live in its own module;
 * this file only registers them, so main.ts holds one call instead of one
 * handler per read. hc-1131's developer-mode marker and hc-1219's 「在剪映中打开」
 * (jianying.ts) register here too: they need no account, but main.ts may not grow.
 * hc-1329's 抖音 connection (apex-douyin-account.ts) asks the account whether it may.
 */

import { fetchAnnouncements, markAnnouncementRead } from './apex-announcements'
import { type CreatorProfileDeps, creatorProfileRequest } from './apex-creator-profile'
import { type CreatorTipsCache, fetchCreatorTips } from './apex-creator-tips'
import { dailyIdeasRequest } from './apex-daily-ideas'
import { syncDeveloperModeMarker } from './apex-developer-mode'
import { douyinConnect, douyinDeps, douyinDisconnect, douyinPoll, douyinStatus, safely } from './apex-douyin-account'
import { memoryLedgerRequest } from './apex-memory-ledger'
import { fetchPlanUsage } from './apex-plan-usage'
import { fetchMyTeam } from './apex-team'
import { jianyingDeps, openDraftInJianying } from './jianying'

export interface IpcHandleRegistry {
  handle: (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => void
}

export function registerApexAccountReads(
  ipcMain: IpcHandleRegistry,
  reads: CreatorProfileDeps,
  hermesHome: string
): void {
  ipcMain.handle('hermes:announcements:list', async () => fetchAnnouncements(reads))
  ipcMain.handle('hermes:announcements:markRead', async (_event, announcementId) =>
    markAnnouncementRead(reads, announcementId)
  )
  ipcMain.handle('hermes:managed:team', async () => fetchMyTeam(reads))
  ipcMain.handle('hermes:managed:planUsage', async () => fetchPlanUsage(reads))
  ipcMain.handle('hermes:managed:creatorProfile', async (_event, request) =>
    creatorProfileRequest(reads, hermesHome, request)
  )
  const creatorTips: CreatorTipsCache = { hash: '', tips: [] }
  ipcMain.handle('hermes:managed:creatorTips', async (_event, request) =>
    fetchCreatorTips(reads, process.env, creatorTips, request)
  )
  ipcMain.handle('hermes:managed:dailyIdeas', async (_event, request) =>
    dailyIdeasRequest(reads, process.env, request)
  )
  ipcMain.handle('hermes:managed:memoryLedger', async (_event, request) =>
    memoryLedgerRequest(reads, hermesHome, request)
  )
  ipcMain.handle('hermes:apex:developerMode', async (_event, on) =>
    syncDeveloperModeMarker(hermesHome, on === true, reads.log)
  )
  ipcMain.handle('hermes:jianying:open', async (_event, folder) => openDraftInJianying(folder, jianyingDeps(reads.log)))
  const douyin = douyinDeps(reads, hermesHome)
  ipcMain.handle('hermes:douyin:status', async () =>
    safely(douyin, { available: false, connected: false, expired: false }, () => douyinStatus(douyin))
  )
  ipcMain.handle('hermes:douyin:connect', async () =>
    safely(douyin, { ok: false, message: 'LOGIN_FAILED' as const }, () => douyinConnect(douyin))
  )
  ipcMain.handle('hermes:douyin:poll', async () =>
    safely(douyin, { ok: false, message: 'LOGIN_FAILED' as const }, () => douyinPoll(douyin))
  )
  ipcMain.handle('hermes:douyin:disconnect', async () => safely(douyin, { ok: false }, () => douyinDisconnect(douyin)))
}
