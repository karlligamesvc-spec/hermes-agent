/**
 * hc-1352 助手模板: the new-assistant sheet's first step while
 * `desktop_features.multi_bot_templates` is on — six ready-made roles and 「从零开始」 — and the
 * line the sheet's second step keeps above the name field, with the way back.
 *
 * Picking a role fills in its name and look; both stay editable, and nothing is made until the
 * sheet's own 「建好了」. 「从零开始」 is the sheet as it has always been.
 */

import { useState } from 'react'

import { ApexAvatar } from '@/components/apex-avatar'
import { apexBotColorHex } from '@/components/apex-avatar-look'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { useBotTemplatesCopy } from '@/i18n/single-thread-bot-templates'
import { $botTemplatesFlag } from '@/store/bot-templates'
import type { BotTemplateSeed } from '@/store/single-thread-bot-ops'

import { BOT_TEMPLATES, type BotTemplate, botTemplateAnswers } from './bot-templates'

const CARD_CLASS =
  'flex items-center gap-2.5 rounded-xl border border-(--ui-stroke-tertiary) bg-(--ui-chat-surface-background) p-2.5 text-left hover:bg-(--ui-control-hover-background)'

export interface BotTemplateStep {
  /** The first step is on screen: the sheet shows the roles instead of its fields. */
  picking: boolean
  /** Whether this sheet has the first step at all (the switch, read once when the sheet opened). */
  offered: boolean
  template: BotTemplate | null
  pick: (template: BotTemplate | null) => void
  back: () => void
  /** What creating the assistant adds for the picked role; undefined for one made from scratch. */
  seed: BotTemplateSeed | undefined
}

/** The sheet's template step. `isNew` false (an edit) never has one. */
export function useBotTemplateStep(isNew: boolean): BotTemplateStep {
  const copy = useBotTemplatesCopy()
  const { locale } = useI18n()
  // Read once: a switch that changes while the sheet is open must not swap what is on screen.
  const [offered] = useState(() => isNew && $botTemplatesFlag.get())
  const [picking, setPicking] = useState(offered)
  const [template, setTemplate] = useState<BotTemplate | null>(null)

  return {
    back: () => setPicking(true),
    offered,
    pick: picked => {
      setTemplate(picked)
      setPicking(false)
    },
    picking,
    seed: template
      ? { answers: botTemplateAnswers(copy.templates[template.id]), locale, template: template.id }
      : undefined,
    template
  }
}

export function BotTemplatePicker({
  cancelLabel,
  onCancel,
  onPick
}: {
  cancelLabel: string
  onCancel: () => void
  onPick: (template: BotTemplate | null) => void
}) {
  const copy = useBotTemplatesCopy()

  return (
    <div className="grid gap-3" data-bot-template-picker="">
      <div className="grid gap-1">
        <p className="m-0 text-[0.9375rem] font-semibold text-(--ui-text-primary)">{copy.pickTitle}</p>
        <p className="m-0 text-xs text-(--ui-text-tertiary)">{copy.pickHelp}</p>
      </div>
      <div aria-label={copy.pickTitle} className="grid grid-cols-2 gap-2" role="group">
        {BOT_TEMPLATES.map(template => (
          <button
            className={CARD_CLASS}
            data-bot-template={template.id}
            key={template.id}
            onClick={() => onPick(template)}
            type="button"
          >
            {/* Still, as the sheet's shape picker is: only the preview on the next step blinks. */}
            <ApexAvatar
              className="size-9 shrink-0 [&_rect]:animate-none!"
              color={apexBotColorHex(template.color)}
              shape={template.shape}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm font-semibold text-(--ui-text-primary)">
                {copy.templates[template.id].name}
              </span>
              <span className="text-xs leading-snug text-(--ui-text-tertiary)">
                {copy.templates[template.id].tagline}
              </span>
            </span>
          </button>
        ))}
      </div>
      <button
        className="flex flex-col gap-0.5 rounded-xl border border-dashed border-(--ui-stroke-secondary) px-3 py-2 text-left hover:bg-(--ui-control-hover-background)"
        data-bot-template="scratch"
        onClick={() => onPick(null)}
        type="button"
      >
        <span className="text-sm font-medium text-(--ui-text-primary)">{copy.scratch}</span>
        <span className="text-xs text-(--ui-text-tertiary)">{copy.scratchHint}</span>
      </button>
      <div className="flex justify-end">
        <Button onClick={onCancel} type="button" variant="ghost">
          {cancelLabel}
        </Button>
      </div>
    </div>
  )
}

/** Above the name field once the first step is done: what was picked, and the way back to the roles. */
export function BotTemplateLine({ onChange, template }: { onChange: () => void; template: BotTemplate | null }) {
  const copy = useBotTemplatesCopy()

  return (
    <p
      className="m-0 flex items-center justify-between gap-2 text-[0.8125rem] text-(--ui-text-secondary)"
      data-bot-template-line={template?.id ?? 'scratch'}
    >
      <span className="truncate">{template ? copy.roleLine(copy.templates[template.id].name) : copy.scratch}</span>
      <button className="shrink-0 text-[#6A4CEB] hover:underline" onClick={onChange} type="button">
        {copy.change}
      </button>
    </p>
  )
}
