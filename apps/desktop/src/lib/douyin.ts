/**
 * hc-1329 抖音: the engine's three read tools (apex_overlay/douyin_read.py) and the
 * connection main keeps for them (electron/apex-douyin-account.ts).
 *
 * This file reads a tool's result into what its card shows
 * (components/chat/douyin-cards.tsx), from the tool part directly (live) or
 * through the `tool_call` bridge (a reloaded transcript keeps the bridge the
 * model called). Only what the card draws is kept, checked: a row's link is
 * Douyin's own page for that video or nothing. It also wraps the preload bridge
 * the Douyin section of 连接微信和飞书 uses (app/im-entry/douyin-connection.tsx).
 */

import { isRemoteGateway } from '@/lib/media'

export const DOUYIN_WORKS_TOOL = 'douyin_my_works'
export const DOUYIN_FAVORITES_TOOL = 'douyin_my_favorites'
export const DOUYIN_TEXT_TOOL = 'douyin_my_video_text'

const DOUYIN_TOOLS = new Set([DOUYIN_WORKS_TOOL, DOUYIN_FAVORITES_TOOL, DOUYIN_TEXT_TOOL])
const VIDEO_ID = /^\d{1,24}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const SHORT_TEXT = 300
const LONG_TEXT = 6000
const MAX_ROWS = 30

export interface DouyinVideoRow {
  id: string
  /** `YYYY-MM-DD HH:MM` on this computer's clock, or '' when Douyin did not say. */
  published: string
  title: string
  caption: string
  likes: number
  comments: number
  shares: number
  collects: number
  /** https://www.douyin.com/video/<id>, or '' (never a share link: those carry device ids). */
  link: string
  /** Favorites only: whose video it is. */
  author: string
}

export type DouyinCard =
  | { kind: 'favorites' | 'works'; readOn: string; videos: DouyinVideoRow[]; hasMore: boolean }
  | { kind: 'not_connected' }
  | { kind: 'text'; readOn: string; videoId: string; text: string; chars: number }

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return record(JSON.parse(value))
    } catch {
      return {}
    }
  }

  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** The Douyin tool a part ran, direct or as the one call through `tool_call`; else null. */
export function douyinToolOf(toolName: string | undefined, args: unknown): null | string {
  if (toolName && DOUYIN_TOOLS.has(toolName)) {
    return toolName
  }

  if (toolName !== 'tool_call') {
    return null
  }

  const bridge = record(args)
  const calls = Array.isArray(bridge.calls) ? bridge.calls : [bridge]
  const name = calls.length === 1 ? record(calls[0]).name : null

  return typeof name === 'string' && DOUYIN_TOOLS.has(name) ? name : null
}

export function isDouyinToolCall(toolName: string | undefined, args: unknown): boolean {
  return douyinToolOf(toolName, args) !== null
}

function words(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function day(value: unknown): string {
  return typeof value === 'string' && DAY.test(value) ? value : ''
}

/** Douyin's own page for the video, rebuilt from its id: any other address is dropped. */
function douyinPage(link: unknown, id: string): string {
  const page = `https://www.douyin.com/video/${id}`

  return link === page ? page : ''
}

function rowFrom(raw: unknown): DouyinVideoRow | null {
  const row = record(raw)
  const id = typeof row.id === 'string' && VIDEO_ID.test(row.id) ? row.id : null

  if (!id) {
    return null
  }

  return {
    id,
    published: words(row.published, 16),
    title: words(row.title, SHORT_TEXT),
    caption: words(row.caption, SHORT_TEXT),
    likes: count(row.likes),
    comments: count(row.comments),
    shares: count(row.shares),
    collects: count(row.collects),
    link: douyinPage(row.link, id),
    author: words(row.author, 80)
  }
}

function pageCard(body: Record<string, unknown>): DouyinCard | null {
  if ((body.kind !== 'works' && body.kind !== 'favorites') || !Array.isArray(body.videos)) {
    return null
  }

  const videos = body.videos.slice(0, MAX_ROWS).flatMap(raw => rowFrom(raw) ?? [])

  return { kind: body.kind, readOn: day(body.read_on), videos, hasMore: body.has_more === true }
}

function textCard(body: Record<string, unknown>): DouyinCard | null {
  const videoId = typeof body.video_id === 'string' && VIDEO_ID.test(body.video_id) ? body.video_id : null

  if (!videoId || typeof body.text !== 'string') {
    return null
  }

  const text = body.text.slice(0, LONG_TEXT)

  return { kind: 'text', readOn: day(body.read_on), videoId, text, chars: count(body.chars) || text.length }
}

/**
 * The card a Douyin result gets: a page of works or favorites, a video's text, or
 * the way to connect. Null for anything else (refused, busy, an error, a pending
 * call): those keep the normal row, and the assistant says what happened.
 */
export function douyinCardFromResult(result: unknown): DouyinCard | null {
  const body = record(result)

  if (body.status === 'not_connected') {
    return { kind: 'not_connected' }
  }

  if (body.status !== 'ok') {
    return null
  }

  return 'video_id' in body ? textCard(body) : pageCard(body)
}

// ── the connection (Settings › 连接微信和飞书 › 抖音) ───────────────────────────

export interface DouyinStatus {
  available: boolean
  connected: boolean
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

export interface DouyinBridge {
  status: () => Promise<DouyinStatus>
  connect: () => Promise<DouyinConnectResult>
  poll: () => Promise<DouyinPollResult>
  disconnect: () => Promise<{ ok: boolean }>
}

export const DOUYIN_HIDDEN: DouyinStatus = Object.freeze({ available: false, connected: false, expired: false })

/**
 * The preload bridge, when Douyin can be connected here: this Desktop's own
 * engine (a remote engine reads another computer's login), and a shell that has
 * the bridge at all.
 */
export function douyinBridge(): DouyinBridge | undefined {
  const bridge = (window.hermesDesktop as unknown as { douyin?: DouyinBridge } | undefined)?.douyin

  return bridge && typeof bridge.status === 'function' && !isRemoteGateway() ? bridge : undefined
}

export async function readDouyinStatus(): Promise<DouyinStatus> {
  try {
    const status = await douyinBridge()?.status()

    return status?.available === true ? status : DOUYIN_HIDDEN
  } catch {
    return DOUYIN_HIDDEN
  }
}
