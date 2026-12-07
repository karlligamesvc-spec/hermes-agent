import { useStore } from '@nanostores/react'
import { useState } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'

import { requestComposerSubmit } from '@/app/chat/composer/focus'
import { IM_ENTRY_ROUTE } from '@/app/routes'
import { type DouyinColumn, type DouyinCopy, useDouyinCopy } from '@/i18n/douyin'
import { douyinBridge, type DouyinCard, type DouyinVideoRow } from '@/lib/douyin'
import { openExternalLink } from '@/lib/external-link'
import { ArrowUpRight, Check, ChevronDown, Copy, FileText, Link2, Video } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { $gatewayState } from '@/store/session'

import { RESULT_ACTION_CLASS } from './result-actions'

/**
 * hc-1329 what the assistant read from the person's own 抖音 account, drawn so it
 * can be read at a glance: a table of their works or favorites with the numbers
 * (sortable, 8 rows until opened), a video's text (folded, with copy), or, when
 * Douyin is not connected, the way to connect. A row's title opens the video on
 * Douyin's own site. The buttons that ask for more say so in the person's words,
 * as a message they could have typed; nothing here calls a tool by itself.
 * v1 shows no covers: their addresses expire and cost the model tokens.
 */
export function DouyinResultCard({ card }: { card: DouyinCard }) {
  if (card.kind === 'text') {
    return <DouyinTextCard card={card} />
  }

  if (card.kind === 'not_connected') {
    return <DouyinConnectCard />
  }

  return <DouyinVideosCard card={card} />
}

const CARD_CLASS = 'my-3 block max-w-2xl rounded-xl border border-(--ui-stroke-tertiary) bg-muted/35 p-3'
const FOLDED_ROWS = 8
const NUMBERS: readonly Exclude<DouyinColumn, 'published'>[] = ['likes', 'comments', 'shares', 'collects']

interface Sort {
  column: DouyinColumn
  descending: boolean
}

function sortRows(rows: DouyinVideoRow[], sort: null | Sort): DouyinVideoRow[] {
  if (!sort) {
    return rows
  }

  const direction = sort.descending ? -1 : 1

  return [...rows].sort((a, b) => {
    const x = a[sort.column]
    const y = b[sort.column]

    return (x < y ? -1 : x > y ? 1 : 0) * direction
  })
}

/** A message from the person, sent only while the assistant can take it. */
function useSend(): ((text: string) => void) | null {
  const open = useStore($gatewayState) === 'open'

  return open ? text => void requestComposerSubmit(text) : null
}

type VideosCard = Extract<DouyinCard, { kind: 'favorites' | 'works' }>

function DouyinVideosCard({ card }: { card: VideosCard }) {
  const copy = useDouyinCopy()
  const send = useSend()
  const [sort, setSort] = useState<null | Sort>(null)
  const [expanded, setExpanded] = useState(false)
  const works = card.kind === 'works'
  const rows = sortRows(card.videos, sort)
  const shown = expanded ? rows : rows.slice(0, FOLDED_ROWS)

  const sortBy = (column: DouyinColumn) =>
    setSort(current => ({ column, descending: current?.column === column ? !current.descending : true }))

  return (
    <div className={CARD_CLASS} data-douyin-kind={card.kind} data-slot="aui_douyin-videos">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Video className="size-3.5 shrink-0" />
        <span className="truncate" data-slot="aui_douyin-title">
          {works ? copy.works(card.videos.length) : copy.favorites(card.videos.length)}
        </span>
        {card.readOn && <span className="ml-auto shrink-0 font-normal">{copy.readOn(card.readOn)}</span>}
      </div>
      {card.videos.length === 0 ? (
        <p className="mt-2 text-sm text-foreground">{works ? copy.emptyWorks : copy.emptyFavorites}</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-xs tabular-nums">
            <thead className="text-muted-foreground">
              <tr className="border-b border-(--ui-stroke-tertiary)">
                {works ? (
                  <SortHeader column="published" copy={copy} onSort={sortBy} sort={sort} />
                ) : (
                  <th className="px-1.5 py-1 text-left font-medium">{copy.columns.author}</th>
                )}
                <th className="px-1.5 py-1 text-left font-medium">{copy.columns.title}</th>
                {NUMBERS.map(column => (
                  <SortHeader column={column} copy={copy} key={column} onSort={sortBy} sort={sort} />
                ))}
                {works && <th className="w-0 px-1.5 py-1" />}
              </tr>
            </thead>
            <tbody>
              {shown.map(row => (
                <VideoRow copy={copy} key={row.id} row={row} send={send} works={works} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <span className="mt-2 flex flex-wrap items-center gap-2">
        {rows.length > FOLDED_ROWS && (
          <button className={RESULT_ACTION_CLASS} onClick={() => setExpanded(open => !open)} type="button">
            <ChevronDown className={cn('size-3', expanded && 'rotate-180')} />
            {expanded ? copy.showLess : copy.showAll(rows.length)}
          </button>
        )}
        {card.hasMore && (
          <button
            className={RESULT_ACTION_CLASS}
            data-slot="aui_douyin-more"
            disabled={!send}
            onClick={() => send?.(copy.readMorePrompt[card.kind])}
            type="button"
          >
            {copy.readMore}
          </button>
        )}
      </span>
    </div>
  )
}

function SortHeader({
  column,
  copy,
  onSort,
  sort
}: {
  column: DouyinColumn
  copy: DouyinCopy
  onSort: (column: DouyinColumn) => void
  sort: null | Sort
}) {
  const active = sort?.column === column
  const label = copy.columns[column]

  return (
    <th
      aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
      className={cn('px-1.5 py-1 font-medium', column === 'published' ? 'text-left' : 'text-right')}
    >
      <button
        aria-label={copy.sortBy(label)}
        className={cn('inline-flex items-center gap-0.5 hover:text-foreground', active && 'text-foreground')}
        onClick={() => onSort(column)}
        type="button"
      >
        {label}
        {active && <ChevronDown className={cn('size-3', !sort.descending && 'rotate-180')} />}
      </button>
    </th>
  )
}

function VideoRow({
  copy,
  row,
  send,
  works
}: {
  copy: DouyinCopy
  row: DouyinVideoRow
  send: ((text: string) => void) | null
  works: boolean
}) {
  const title = row.title || row.caption || copy.noTitle

  return (
    <tr className="border-b border-(--ui-stroke-tertiary)/60 last:border-0" data-slot="aui_douyin-row">
      <td className="max-w-[7rem] truncate px-1.5 py-1 text-muted-foreground">
        {works ? row.published.slice(0, 10) : row.author}
      </td>
      <td className="max-w-[16rem] px-1.5 py-1 text-foreground">
        {row.link ? (
          <button
            className="flex max-w-full items-center gap-0.5 text-left hover:underline"
            onClick={() => openExternalLink(row.link)}
            title={`${copy.openInDouyin}: ${title}`}
            type="button"
          >
            <span className="truncate">{title}</span>
            <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-60" />
          </button>
        ) : (
          <span className="block truncate">{title}</span>
        )}
      </td>
      {NUMBERS.map(column => (
        <td className="px-1.5 py-1 text-right" key={column}>
          {copy.number(row[column])}
        </td>
      ))}
      {works && (
        <td className="px-1.5 py-1 text-right whitespace-nowrap">
          <button
            className={cn(RESULT_ACTION_CLASS, 'ml-auto py-0.5')}
            data-slot="aui_douyin-read-text"
            disabled={!send}
            onClick={() => send?.(copy.readTextPrompt(row.title || row.caption || copy.noTitle, row.id))}
            type="button"
          >
            <FileText className="size-3" />
            {copy.readText}
          </button>
        </td>
      )}
    </tr>
  )
}

const FOLDED_TEXT = 280

function DouyinTextCard({ card }: { card: Extract<DouyinCard, { kind: 'text' }> }) {
  const copy = useDouyinCopy()
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const long = card.text.length > FOLDED_TEXT || card.text.split('\n').length > 6

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(card.text)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className={CARD_CLASS} data-slot="aui_douyin-text">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <FileText className="size-3.5 shrink-0" />
        <span>{copy.text}</span>
        {card.text && <span className="font-normal">· {copy.textMeta(card.chars)}</span>}
        {card.readOn && <span className="ml-auto shrink-0 font-normal">{copy.readOn(card.readOn)}</span>}
      </div>
      {card.text ? (
        <p
          className={cn('mt-2 text-sm whitespace-pre-wrap text-foreground', long && !expanded && 'line-clamp-6')}
          data-slot="aui_douyin-text-body"
        >
          {card.text}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{copy.emptyText}</p>
      )}
      {card.text && (
        <span className="mt-2 flex flex-wrap items-center gap-2">
          {long && (
            <button className={RESULT_ACTION_CLASS} onClick={() => setExpanded(open => !open)} type="button">
              <ChevronDown className={cn('size-3', expanded && 'rotate-180')} />
              {expanded ? copy.collapse : copy.expand}
            </button>
          )}
          <button className={RESULT_ACTION_CLASS} onClick={() => void copyText()} type="button">
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            {copied ? copy.copied : copy.copy}
          </button>
        </span>
      )}
    </div>
  )
}

function DouyinConnectCard() {
  const copy = useDouyinCopy()
  // The connection lives with this Desktop's own engine; a remote one has none to offer here.
  const canConnect = Boolean(douyinBridge())
  // useNavigate() throws outside a <Router> (bare test renders), so the button mounts only inside one.
  const inRouter = useInRouterContext()

  return (
    <div className={CARD_CLASS} data-slot="aui_douyin-connect">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Link2 className="size-3.5 shrink-0" />
        <span>{copy.notConnectedTitle}</span>
      </div>
      <p className="mt-1 text-sm text-foreground">{copy.notConnectedBody}</p>
      {canConnect && inRouter && <GoConnect label={copy.goConnect} />}
    </div>
  )
}

function GoConnect({ label }: { label: string }) {
  const navigate = useNavigate()

  return (
    <span className="mt-2 flex">
      <button
        className={RESULT_ACTION_CLASS}
        data-slot="aui_douyin-go-connect"
        onClick={() => navigate(IM_ENTRY_ROUTE)}
        type="button"
      >
        <Link2 className="size-3" />
        {label}
      </button>
    </span>
  )
}
