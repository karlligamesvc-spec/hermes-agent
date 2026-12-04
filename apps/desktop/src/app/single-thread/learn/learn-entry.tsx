/**
 * hc-1322 「把这套做法学下来」 in the composer's "+" menu (context-menu.tsx), in
 * single-thread product mode only: the main chat's composer there (prototype v2),
 * never the HUD bar, a session tile, the switch off or developer mode.
 *
 * Picking it sends `/learn` (learn-request.ts) through this composer, the same
 * path a typed `/learn` takes, so what comes back is the engine's own turn in the
 * thread. It is off, with the reason on hover, while a turn runs and before the
 * conversation has a finished reply. Under it a line says what it does and that
 * the result stays on this computer (Settings › 记忆 › 学会的做法 lists and deletes it).
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { useMemo } from 'react'

import { requestComposerSubmit } from '@/app/chat/composer/focus'
import { useComposerSurfaceId } from '@/app/chat/composer/scope'
import { useSingleThreadComposer } from '@/app/chat/composer/single-thread-gate'
import { useSessionView } from '@/app/chat/session-view'
import { Codicon } from '@/components/ui/codicon'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { Tip } from '@/components/ui/tooltip'
import { useLearnedMethodsCopy } from '@/i18n/learned-methods'

import { hasFinishedTurn, LEARN_THIS_CONVERSATION, learnBlock } from './learn-request'

// The "+" menu's rows (context-menu.tsx CAPABILITY_ROW).
const ROW = 'text-[length:var(--conversation-tool-font-size)] focus:bg-(--ui-bg-tertiary)'

/** The row and the separator after it, or nothing outside single-thread product mode. */
export function LearnEntryRow() {
  return useSingleThreadComposer() ? <LearnEntry /> : null
}

function LearnEntry() {
  const copy = useLearnedMethodsCopy().entry
  const view = useSessionView()
  const surfaceId = useComposerSurfaceId()
  const busy = useStore(view.$busy)
  const turnLive = useStore(view.$turnLive)
  // A boolean store: a streaming reply does not re-render the menu once per token.
  const $finished = useMemo(() => computed(view.$messages, hasFinishedTurn), [view])
  const finished = useStore($finished)
  const block = learnBlock(busy || turnLive, finished)

  const row = (
    <DropdownMenuItem
      className={ROW}
      data-learn-entry=""
      disabled={block !== null}
      onSelect={() => {
        requestComposerSubmit(LEARN_THIS_CONVERSATION, { surfaceId: surfaceId ?? undefined, target: 'main' })
      }}
    >
      <Codicon name="mortar-board" size="0.875rem" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate">{copy.label}</span>
        <span className="text-[0.7rem] leading-snug text-(--ui-text-tertiary)">{copy.hint}</span>
      </span>
    </DropdownMenuItem>
  )

  return (
    <>
      {block === null ? (
        row
      ) : (
        // A disabled item takes no pointer events, so the reason hangs on a wrapper that does.
        <Tip label={block === 'busy' ? copy.busy : copy.nothingYet} side="right">
          <div data-learn-entry-off={block}>{row}</div>
        </Tip>
      )}
      <DropdownMenuSeparator />
    </>
  )
}
