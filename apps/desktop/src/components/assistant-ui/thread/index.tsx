import '@/app/single-thread/single-thread-chat.css'

import { createContext, memo, useCallback, useContext, useMemo, useRef, useState } from 'react'

// ApexNodes hc-1322: the 「把这套做法学下来」 request's bubble, then hc-1087's hand-over card, then the usual bubble.
import { UserMessage } from '@/app/single-thread/learn/learn-request-message'
import { SingleThreadEmptyState } from '@/app/single-thread/thread-empty'
import { AssistantMessage } from '@/components/assistant-ui/thread/assistant-message'
import { ThreadMessageList } from '@/components/assistant-ui/thread/list'
import { BackgroundResumeNotice, CenteredThreadSpinner } from '@/components/assistant-ui/thread/status'
import { SystemMessage } from '@/components/assistant-ui/thread/system-message'
import { useThreadCopy } from '@/components/assistant-ui/thread/thread-copy'
import { ThreadTimeline } from '@/components/assistant-ui/thread/timeline'
import { type RestoreMessageTarget } from '@/components/assistant-ui/thread/types'
import { UserEditComposer } from '@/components/assistant-ui/thread/user-edit-composer'
import { Intro, type IntroProps } from '@/components/chat/intro'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type { HermesGateway } from '@/hermes'
import { notifyError } from '@/store/notifications'
import { useSingleThreadMode } from '@/store/single-thread'

type ThreadLoadingState = 'response' | 'session'

interface ThreadEditContextValue {
  cwd: string | null
  gateway: HermesGateway | null
  sessionId: string | null
}

// Edit-composer context. The composer only exists while a message is being
// edited, and it mounts deep inside the memo'd ThreadMessageList, so the
// edit context can neither ride the component-map memo deps (that remints
// the component types on every session switch and remounts the outgoing
// transcript) nor sit in a render-time ref (a mounted composer never
// re-reads it when a same-session change leaves every list prop
// referentially equal). Context solves both: the component type stays
// stable, and a changed value propagates straight to the mounted consumer.
const ThreadEditContext = createContext<ThreadEditContextValue>({ cwd: null, gateway: null, sessionId: null })

interface ThreadProps {
  clampToComposer?: boolean
  cwd?: string | null
  gateway?: HermesGateway | null
  intro?: IntroProps
  loading?: ThreadLoadingState
  onBranchInNewChat?: (messageId: string) => void
  onCancel?: () => Promise<void> | void
  onDismissError?: (messageId: string) => void
  onRestoreToMessage?: (messageId: string, target?: RestoreMessageTarget) => Promise<void> | void
  sessionId?: string | null
  sessionKey?: string | null
}

// memo'd on purpose, and load-bearing for session-switch cost. ChatView
// re-renders on every route change (it reads `location`), and this subtree is
// the entire transcript — without a bail-out here the router's context update
// rebuilds every message of the OUTGOING thread before it is replaced. The
// props above are all stable across a plain re-render (see the component-map
// and loadingIndicator memos below), so the only thing that gets through is a
// genuine change.
export const Thread = memo(function Thread({
  clampToComposer = false,
  cwd = null,
  gateway = null,
  intro,
  loading,
  onBranchInNewChat,
  onCancel,
  onDismissError,
  onRestoreToMessage,
  sessionId = null,
  sessionKey
}: ThreadProps) {
  // hc-1101: the start-over confirm reads 「从这条重新开始？」 in single-thread mode.
  const copy = useThreadCopy()
  // hc-1014: one thread, so no "branch into a new chat", and an empty thread
  // greets in the conversation instead of showing the Start page.
  const singleThread = useSingleThreadMode()

  const [restoreConfirmTarget, setRestoreConfirmTarget] = useState<
    (RestoreMessageTarget & { messageId: string }) | null
  >(null)

  const closeRestoreConfirm = useCallback(() => setRestoreConfirmTarget(null), [])

  const confirmRestore = useCallback(() => {
    if (!restoreConfirmTarget || !onRestoreToMessage) {
      throw new Error('Restore is unavailable for this message.')
    }

    const { messageId, text, userOrdinal } = restoreConfirmTarget

    closeRestoreConfirm()
    void Promise.resolve(onRestoreToMessage(messageId, { text, userOrdinal })).catch((error: unknown) => {
      notifyError(error, 'Restore failed')
    })
  }, [closeRestoreConfirm, onRestoreToMessage, restoreConfirmTarget])

  const requestRestoreConfirm = useCallback((messageId: string, target: RestoreMessageTarget) => {
    setRestoreConfirmTarget({ messageId, ...target })
  }, [])

  // The values in this map are component *types*: when their identity
  // changes, React unmounts and remounts every visible message — async
  // re-rendered parts (shiki code blocks) collapse and re-expand, so the
  // whole thread visibly jumps. Parents re-render on unrelated state
  // (e.g. the 15s status-snapshot poll in the desktop controller) and
  // can't be trusted to keep callback identities stable (see #38333), so
  // route the callbacks through a ref instead of listing them as memo
  // deps. Only their definedness stays a dep — it gates UI (the user
  // Stop button, the restore-confirm affordance). Assigned during render
  // (the useStoreSelector pattern) so the ref never lags a render.
  //
  // cwd / gateway / sessionId stay OUT of the memo deps for the same
  // reason: all three change on EVERY session switch, so listing them
  // re-minted these types mid-switch and remounted the entire OUTGOING
  // transcript — thousands of renders of a thread that was about to be
  // replaced, all of it before the resume RPC had even been sent. They
  // reach the edit composer through ThreadEditContext instead (see above).
  const callbacksRef = useRef({ onBranchInNewChat, onCancel, onDismissError, onRestoreToMessage })
  callbacksRef.current = { onBranchInNewChat, onCancel, onDismissError, onRestoreToMessage }

  // Only changes identity when one of the three values does, so Thread
  // re-renders for unrelated reasons never re-render the composer.
  const editContext = useMemo(() => ({ cwd, gateway, sessionId }), [cwd, gateway, sessionId])

  const hasBranchInNewChat = Boolean(onBranchInNewChat) && !singleThread
  const hasCancel = Boolean(onCancel)
  const hasDismissError = Boolean(onDismissError)
  const hasRestoreToMessage = Boolean(onRestoreToMessage)

  const messageComponents = useMemo(
    () => ({
      AssistantMessage: () => (
        <AssistantMessage
          onBranchInNewChat={
            hasBranchInNewChat ? messageId => callbacksRef.current.onBranchInNewChat?.(messageId) : undefined
          }
          onDismissError={hasDismissError ? messageId => callbacksRef.current.onDismissError?.(messageId) : undefined}
        />
      ),
      SystemMessage,
      UserEditComposer: () => {
        const { cwd: editCwd, gateway: editGateway, sessionId: editSessionId } = useContext(ThreadEditContext)

        return <UserEditComposer cwd={editCwd} gateway={editGateway} sessionId={editSessionId} />
      },
      UserMessage: () => (
        <UserMessage
          onCancel={hasCancel ? () => callbacksRef.current.onCancel?.() : undefined}
          onRequestRestoreConfirm={hasRestoreToMessage ? requestRestoreConfirm : undefined}
        />
      )
    }),
    [hasBranchInNewChat, hasCancel, hasDismissError, hasRestoreToMessage, requestRestoreConfirm]
  )

  const emptyPlaceholder = intro ? (
    // Scroll-safe centering: the greeting alone centers as before, but the
    // hc-554 scenario shelf can make the block taller than the viewport — the
    // outer scroll + min-h-full inner center-if-fits/scroll-if-not pattern keeps
    // the top reachable (a plain justify-center flex clips it).
    //
    // Centred on what the user can SEE, not on the scroller (Kael, hc-590
    // review). Exactly one edge is covered: `--thread-viewport-height` already
    // stops this viewport above the composer's outer padding, so what overlaps
    // it is the composer SURFACE (plus any status stack riding on top of it) —
    // not the composer's full measured height. Pad that edge only and
    // `justify-center` lands the block in the middle of the visible band.
    //
    // Nothing overlaps the top: the one strip that can still appear above this
    // surface (the phone-remote live banner) is a flow sibling, so the scroller
    // already starts below it. Padding the top as well (as it used to)
    // re-centres on the raw box
    // and drops the block, and on a short window it turns into dead space the
    // user has to scroll past before reaching the greeting.
    //
    // Both vars are measured and go to 0 when the composer pops out, so the
    // block re-centres on the whole surface by itself.
    //
    // The bar itself stays hidden (Kael, hc-590 review): the zero state should
    // read as a calm landing surface, not a scrolling document — content still
    // scrolls when the window is short, same idiom as the terminal rail.
    <div className="min-h-0 w-full overflow-y-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="flex min-h-full w-full flex-col items-center justify-center pb-[calc(var(--composer-surface-measured-height)+var(--status-stack-measured-height))]">
        <Intro {...intro} />
      </div>
    </div>
  ) : singleThread && !loading ? (
    <SingleThreadEmptyState />
  ) : undefined

  // Stable element identity, for the same reason the component map above is
  // memoized: this is a prop of the memo'd ThreadMessageList, so a fresh
  // element every render defeats the bail-out and drags the whole transcript
  // into the switch's render pass. It takes no props, so one element is
  // always correct.
  const loadingIndicator = useMemo(() => <BackgroundResumeNotice />, [])

  // hc-1059: prototype v2's bubbles and centred column (single-thread-chat.css) key off this
  // attribute, so developer mode and the switch off never carry it.
  return (
    <ThreadEditContext.Provider value={editContext}>
      <div
        className="relative grid h-full min-h-0 max-w-full grid-rows-[minmax(0,1fr)] overflow-hidden bg-transparent contain-[layout_paint]"
        data-single-thread-chat={singleThread ? '' : undefined}
      >
        <ThreadMessageList
          clampToComposer={clampToComposer}
          components={messageComponents}
          emptyPlaceholder={emptyPlaceholder}
          loadingIndicator={loadingIndicator}
          sessionId={sessionId}
          sessionKey={sessionKey}
        />
        {loading === 'session' && <CenteredThreadSpinner />}
        <ThreadTimeline />
        <ConfirmDialog
          confirmLabel={copy.restoreConfirm}
          description={copy.restoreBody}
          destructive
          onClose={closeRestoreConfirm}
          onConfirm={confirmRestore}
          open={Boolean(restoreConfirmTarget)}
          title={copy.restoreTitle}
        />
      </div>
    </ThreadEditContext.Provider>
  )
})
