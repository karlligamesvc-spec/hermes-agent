/**
 * hc-1352 助手模板: the ready-made roles the new-assistant sheet offers when
 * `desktop_features.multi_bot_templates` is on (store/bot-templates.ts).
 *
 * A template is a starting point, not a different kind of assistant: it fills in the name and the
 * look (both still editable before creating), and answers 「我主要帮你做什么」 for the assistant, the
 * first of hc-1079's first-open questions. What it writes is what those questions write, in the same
 * two places: the 「分工」 section of the assistant's own SOUL.md and `ui_meta['apex-intake']`. Its id
 * is kept in `ui_meta.apex.template`, so the assistant's first open can offer two things to ask it.
 *
 * Six roles, each one something the bundled skills already do. The looks are six different
 * shape-and-colour pairs, so two assistants made from different templates never look alike.
 */

import type { ApexAvatarShape, ApexBotColor } from '@/components/apex-avatar-look'
import type { BotTemplateId, BotTemplateWords } from '@/i18n/single-thread-bot-templates'
import { BOT_NAME_MAX, cleanBotName } from '@/store/single-thread-bot-ops'
import { APEX_BOT_META_KEY } from '@/store/single-thread-bots'

import type { BotIntakeAnswers } from './bot-intake-soul'

export interface BotTemplate {
  id: BotTemplateId
  shape: ApexAvatarShape
  color: ApexBotColor
}

/** In the order the sheet shows them. */
export const BOT_TEMPLATES: readonly BotTemplate[] = [
  { color: 'orange', id: 'topics', shape: 'hexagon' },
  { color: 'blue', id: 'script', shape: 'squircle' },
  { color: 'teal', id: 'editing', shape: 'pill' },
  { color: 'green', id: 'review', shape: 'circle' },
  { color: 'rose', id: 'remake', shape: 'cloud' },
  { color: 'gold', id: 'sales', shape: 'drop' }
]

/** The key under `ui_meta.apex` that names the template an assistant was made from. */
export const BOT_TEMPLATE_META_FIELD = 'template'

export function botTemplateById(id: unknown): BotTemplate | null {
  return BOT_TEMPLATES.find(template => template.id === id) ?? null
}

/** The template an assistant was made from, read from its `ui_meta`; null for one made from scratch. */
export function botTemplateOf(uiMeta: Readonly<Record<string, unknown>> | undefined): BotTemplate | null {
  const apex = uiMeta?.[APEX_BOT_META_KEY]

  return apex && typeof apex === 'object' && !Array.isArray(apex)
    ? botTemplateById((apex as Record<string, unknown>)[BOT_TEMPLATE_META_FIELD])
    : null
}

/**
 * What a template answers for the assistant: its role, in the words of the language the app is in,
 * and the account's own platforms. How it talks is left open: nobody chose that.
 */
export function botTemplateAnswers(words: Pick<BotTemplateWords, 'work'>): BotIntakeAnswers {
  return { platform: 'same', role: 'other', roleOther: words.work }
}

/** Whether a record is the one a template leaves: a role, the account's platforms, no way of talking. */
export function isTemplateIntake(answers: BotIntakeAnswers): boolean {
  return answers.role === 'other' && Boolean(answers.roleOther) && answers.platform === 'same' && !answers.style
}

/**
 * The name the field starts with: the template's, or with 2, 3, … after it when an assistant already
 * has that name. Empty when no such name fits the limit, so the field is simply left to fill in.
 */
export function freeTemplateName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map(name => cleanBotName(name).toLocaleLowerCase()))

  for (let n = 1; n <= 9; n += 1) {
    const candidate = n === 1 ? base : `${base} ${n}`

    if (Array.from(candidate).length > BOT_NAME_MAX) {
      return ''
    }

    if (!used.has(candidate.toLocaleLowerCase())) {
      return candidate
    }
  }

  return ''
}
