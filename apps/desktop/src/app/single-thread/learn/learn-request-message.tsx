/**
 * hc-1322: the thread's user-message component (thread/index.tsx imports it from
 * here). The engine stores the prompt `/learn` turns into as the user's message
 * (agent/learn_prompt.py: a page of English instructions that names the engine),
 * so in single-thread product mode that message reads as what the user asked
 * for, 「把这套做法学下来」, live and after a reload. Every other message, and every
 * message with the switch off or in developer mode, goes on to the hand-over
 * slot's component (handoff/thread-slots.tsx) as before.
 */

import { MessagePrimitive, useAuiState } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import type { ComponentProps } from 'react'

import { UserMessage as HandoffUserMessage } from '@/app/single-thread/handoff/thread-slots'
import { MessageTimelineTimestamp } from '@/components/assistant-ui/thread/timeline-timestamp'
import { StickyHumanMessageContainer, USER_BUBBLE_BASE_CLASS } from '@/components/assistant-ui/thread/user-message'
import { useLearnedMethodsCopy } from '@/i18n/learned-methods'
import { cn } from '@/lib/utils'
import { $singleThreadMode } from '@/store/single-thread'

import { isLearnRequestText } from './learn-request'

type UserMessageProps = ComponentProps<typeof HandoffUserMessage>

/** The first text part only: the prompt is long, and this runs for every user row on each update. */
function startsAsLearnRequest(content: unknown): boolean {
  if (typeof content === 'string') {
    return isLearnRequestText(content)
  }

  const first = Array.isArray(content)
    ? (content as { text?: unknown; type?: unknown }[]).find(part => part?.type === 'text')
    : undefined

  return typeof first?.text === 'string' && isLearnRequestText(first.text)
}

export function UserMessage(props: UserMessageProps) {
  const productMode = useStore($singleThreadMode)
  const learnRequest = useAuiState(s => productMode && startsAsLearnRequest(s.message.content))

  return learnRequest ? <LearnRequestBubble /> : <HandoffUserMessage {...props} />
}

/** Your bubble with the words of the entry: no copy, edit or start-over rail (there is nothing you wrote to act on). */
function LearnRequestBubble() {
  const copy = useLearnedMethodsCopy().entry
  const messageId = useAuiState(s => s.message.id)

  return (
    <MessagePrimitive.Root asChild>
      <StickyHumanMessageContainer messageId={messageId}>
        <div className="ml-auto w-fit max-w-[min(500px,100%)]" data-learn-request="">
          <div
            className={cn(
              USER_BUBBLE_BASE_CLASS,
              'text-[length:var(--conversation-text-font-size)] leading-(--dt-line-height) text-foreground/95'
            )}
            data-user-bubble=""
          >
            {copy.label}
          </div>
        </div>
        <MessageTimelineTimestamp className="self-end pr-1.5" />
      </StickyHumanMessageContainer>
    </MessagePrimitive.Root>
  )
}
