/**
 * hc-1352 助手模板: what an assistant made from a ready-made role says after its greeting the
 * first time it opens, in place of hc-1079's three cards — the role it was given (already in its
 * SOUL.md 「分工」, written when it was made) and two things to ask it right away. A tap sends
 * the words into this conversation, the way a next-step button does.
 */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { useBotTemplatesCopy } from '@/i18n/single-thread-bot-templates'
import { $gatewayState } from '@/store/session'

import { requestComposerSubmit } from '../chat/composer/focus'

import type { BotTemplate } from './bot-templates'
import { FIRST_OPEN_BUBBLE_CLASS } from './first-open-ideas'

/** `work` is the role as it was saved (the words of the language the app was in then). */
export function BotTemplateFirstOpen({ template, work }: { template: BotTemplate; work: string }) {
  const copy = useBotTemplatesCopy()
  const gatewayOpen = useStore($gatewayState) === 'open'

  return (
    <>
      <p className={FIRST_OPEN_BUBBLE_CLASS} data-bot-template-first-open={template.id}>
        {copy.firstOpenRole(work)}
      </p>
      <p className={FIRST_OPEN_BUBBLE_CLASS}>{copy.firstOpenAsks}</p>
      <div aria-label={copy.asksGroup} className="flex max-w-[35rem] flex-col items-start gap-1.5" role="group">
        {copy.templates[template.id].asks.map(ask => (
          <Button
            className="h-auto min-h-8 py-1.5 text-left whitespace-normal"
            data-bot-template-ask=""
            disabled={!gatewayOpen}
            key={ask}
            onClick={() => void requestComposerSubmit(ask, { target: 'main' })}
            size="sm"
            type="button"
            variant="outline"
          >
            {ask}
          </Button>
        ))}
      </div>
    </>
  )
}
