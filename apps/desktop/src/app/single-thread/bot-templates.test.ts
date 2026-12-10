/**
 * hc-1352 助手模板: the table of ready-made roles and its words, the switch, and what creating an
 * assistant from a role writes — its id beside the look, and its 「分工」 where hc-1079's first-open
 * questions put theirs, so the relay's reader (handoff/roles.ts) finds it like any other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { APEX_AVATAR_SHAPES, APEX_BOT_COLORS } from '@/components/apex-avatar-look'
import { BOT_TEMPLATES_COPY, type BotTemplateId } from '@/i18n/single-thread-bot-templates'
import type { Locale } from '@/i18n/types'
import { parseBotIntakeRecord } from '@/store/bot-intake'
import {
  $botTemplatesFlag,
  BOT_TEMPLATES_FEATURE,
  botTemplatesSwitchFrom,
  readBotTemplatesFlag,
  resetBotTemplatesForTest
} from '@/store/bot-templates'
import { BOT_NAME_MAX, botNameProblem, cleanBotName, createBot } from '@/store/single-thread-bot-ops'
import { fakeProfileEngine } from '@/test/fake-profile-engine'

import { composeApexBotSoul } from '../../../shared/apex-bot-soul'

import { BOT_ROLE_OTHER_MAX_CHARS, cleanRoleOther } from './bot-intake-soul'
import {
  BOT_TEMPLATES,
  botTemplateAnswers,
  botTemplateById,
  botTemplateOf,
  freeTemplateName,
  isTemplateIntake
} from './bot-templates'
import { soulRole } from './handoff/roles'

type Request = (profile: string, method: string, params: Record<string, unknown>) => Promise<unknown>

const gateway = vi.hoisted(() => ({ request: null as null | Request }))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForProfile: (profile: string, method: string, params: Record<string, unknown> = {}) =>
    gateway.request!(profile, method, params)
}))

const LOCALES = Object.keys(BOT_TEMPLATES_COPY) as Locale[]
const IDS: BotTemplateId[] = ['topics', 'script', 'editing', 'review', 'remake', 'sales']

describe('the ready-made roles', () => {
  it('are six, in the order the sheet shows them, each with a look of its own', () => {
    expect(BOT_TEMPLATES.map(template => template.id)).toEqual(IDS)
    expect(new Set(BOT_TEMPLATES.map(template => template.shape)).size).toBe(6)
    expect(new Set(BOT_TEMPLATES.map(template => template.color)).size).toBe(6)

    for (const template of BOT_TEMPLATES) {
      expect(APEX_AVATAR_SHAPES).toContain(template.shape)
      expect(APEX_BOT_COLORS.map(color => color.id)).toContain(template.color)
    }
  })

  it.each(LOCALES)('%s: every role has a name the name field accepts as it is', locale => {
    const names = IDS.map(id => BOT_TEMPLATES_COPY[locale].templates[id].name)

    for (const name of names) {
      expect(cleanBotName(name)).toBe(name)
      expect(Array.from(name).length).toBeLessThanOrEqual(BOT_NAME_MAX)
      expect(botNameProblem(name, ['APEX'])).toBeNull()
    }

    expect(new Set(names).size).toBe(IDS.length)
  })

  it.each(LOCALES)('%s: every role is a phrase the 「分工」 keeps whole, and has two things to ask', locale => {
    for (const id of IDS) {
      const { asks, tagline, work } = BOT_TEMPLATES_COPY[locale].templates[id]

      expect(work.length).toBeGreaterThan(0)
      expect(Array.from(work).length).toBeLessThanOrEqual(BOT_ROLE_OTHER_MAX_CHARS)
      expect(cleanRoleOther(work)).toBe(work)
      expect(tagline.trim()).toBe(tagline)
      expect(asks).toHaveLength(2)
      expect(asks.every(ask => ask.trim() === ask && ask.length > 0)).toBe(true)
      expect(new Set(asks).size).toBe(2)
    }
  })

  it('zh and zh-hant are written out, not left to English', () => {
    for (const id of IDS) {
      for (const locale of ['zh', 'zh-hant'] as const) {
        const words = BOT_TEMPLATES_COPY[locale].templates[id]

        expect([words.name, words.tagline, words.work, ...words.asks].every(text => /[一-鿿]/.test(text))).toBe(
          true
        )
      }
    }
  })

  it('answers the role and the platforms for the assistant, and leaves how it talks open', () => {
    const answers = botTemplateAnswers(BOT_TEMPLATES_COPY.zh.templates.script)

    expect(answers).toEqual({ platform: 'same', role: 'other', roleOther: '写口播稿和视频脚本' })
    expect(isTemplateIntake(answers)).toBe(true)
    // What the three cards leave is told apart: it has a way of talking, or a picked role.
    expect(isTemplateIntake({ ...answers, style: 'brief' })).toBe(false)
    expect(isTemplateIntake({ platform: 'same', role: 'editing' })).toBe(false)
    expect(isTemplateIntake({ platform: ['douyin'], role: 'other', roleOther: '写口播稿' })).toBe(false)
  })

  it('reads the role an assistant was made from out of its ui_meta, and nothing from anything else', () => {
    expect(botTemplateOf({ apex: { name: '口播稿助手', template: 'script' } })?.id).toBe('script')
    expect(botTemplateOf({ apex: { name: '口播稿助手' } })).toBeNull()
    expect(botTemplateOf({ apex: { template: 'no-such-role' } })).toBeNull()
    expect(botTemplateOf({ 'apex-intake': { template: 'script' } })).toBeNull()
    expect(botTemplateOf(undefined)).toBeNull()
    expect(botTemplateById('toString')).toBeNull()
  })

  it.each([
    ['选题助手', ['APEX'], '选题助手'],
    ['选题助手', ['APEX', '选题助手'], '选题助手 2'],
    ['选题助手', ['选题助手', ' 选题助手  2 '], '选题助手 3'],
    ['Topics', ['topics'], 'Topics 2'],
    // 12 characters already: there is no room for a number, so the field is left to fill in.
    ['一二三四五六七八九十十一', ['一二三四五六七八九十十一'], '']
  ])('starts the name field on %s with %j taken as %j', (base, taken, expected) => {
    expect(freeTemplateName(base, taken)).toBe(expected)
  })
})

describe('the multi_bot_templates switch', () => {
  afterEach(() => {
    resetBotTemplatesForTest()
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
  })

  it.each([
    ['nothing says on', { installSwitches: {}, payload: { desktop_features: {} } }, false],
    ['the platform says true', { installSwitches: {}, payload: { desktop_features: { multi_bot_templates: true } } }, true],
    ['the platform says "true" in a string', { installSwitches: {}, payload: { desktop_features: { multi_bot_templates: 'true' } } }, false],
    ['this install switches it on', { installSwitches: { multi_bot_templates: true }, payload: null }, true],
    ['this install keeps it off', { installSwitches: { multi_bot_templates: false }, payload: { desktop_features: { multi_bot_templates: true } } }, false],
    ['another switch is on', { installSwitches: { multi_bot: true }, payload: { desktop_features: { multi_bot: true } } }, false]
  ])('%s', (_label, state, expected) => {
    expect(BOT_TEMPLATES_FEATURE).toBe('multi_bot_templates')
    expect(botTemplatesSwitchFrom(state)).toBe(expected)
  })

  it('is off until read, follows what main hands over, and keeps its value when the read fails', async () => {
    expect($botTemplatesFlag.get()).toBe(false)
    expect(await readBotTemplatesFlag()).toBe(false)

    const get = vi.fn(async () => ({ installSwitches: { multi_bot_templates: true }, payload: null }))

    ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = { clientConfig: { get } }

    expect(await readBotTemplatesFlag()).toBe(true)

    get.mockRejectedValueOnce(new Error('bridge down'))
    expect(await readBotTemplatesFlag()).toBe(true)
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('creating an assistant from a role', () => {
  const SEED = {
    answers: botTemplateAnswers(BOT_TEMPLATES_COPY.zh.templates.script),
    locale: 'zh' as const,
    template: 'script'
  }

  const LOOK = { color: 'blue', name: '口播稿助手', shape: 'squircle' } as const
  let engine: ReturnType<typeof fakeProfileEngine>
  let order: string[]

  beforeEach(() => {
    engine = fakeProfileEngine({ default: { soul: 'APEX\n' } })
    order = []

    gateway.request = async (profile, method, params) => {
      order.push(`${profile}:${method}`)

      if (method === 'profiles.create') {
        engine.profiles.set(String(params.name), { soul: String(params.soul), uiMeta: {} })

        return {}
      }

      return engine.request(method, params)
    }

    ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
      healApexProfileConfig: async (profile: string) => {
        order.push(`main:heal:${profile}`)

        return { fixed: [], ok: true, profile }
      },
      syncApexProfileSkills: async (profile: string) => {
        order.push(`main:skills:${profile}`)

        return { filled: true, ok: true }
      }
    }
  })

  afterEach(() => {
    gateway.request = null
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
  })

  it('keeps the role beside the look and writes its 「分工」 where the first-open questions write theirs', async () => {
    expect(await createBot(LOOK, { count: 1, max: 5 }, SEED)).toBe('apex-bot-2')

    const made = engine.profiles.get('apex-bot-2')!

    expect(made.uiMeta.apex).toEqual({
      color: 'blue',
      created: expect.any(Number),
      name: '口播稿助手',
      origin: 'product',
      shape: 'squircle',
      template: 'script'
    })
    expect(made.uiMeta['apex-intake']).toEqual({
      answers: { platform: 'same', role: 'other', roleOther: '写口播稿和视频脚本' },
      status: 'noted',
      v: 1
    })
    expect(parseBotIntakeRecord(made.uiMeta['apex-intake'])?.status).toBe('noted')
    expect(made.soul).toBe(
      `${composeApexBotSoul({ name: '口播稿助手' })}\n` +
        '## 分工\n\n' +
        '用户第一次打开你时定的（用户这次说的不一样时以这次为准）：\n' +
        '- 主要帮用户：写口播稿和视频脚本\n' +
        '- 主要给哪个平台做：跟 APEX 一样，按用户画像里的主要发布平台\n'
    )
    // The relay's own reader of that section names the same role.
    expect(soulRole(made.soul)).toBe('写口播稿和视频脚本')
    expect(made.uiMeta['hermes-bots']).toBeUndefined()
  })

  it('asks only APEX’s engine, and writes the 「分工」 after main has set the profile up', async () => {
    await createBot(LOOK, { count: 1, max: 5 }, SEED)

    expect(order).toEqual([
      'default:profiles.list',
      'default:profiles.create',
      'default:profiles.configure',
      'main:heal:apex-bot-2',
      'main:skills:apex-bot-2',
      'default:profiles.describe',
      'default:profiles.configure',
      'default:profiles.configure'
    ])
  })

  it.each(['soul', 'ui_meta'] as const)(
    'still makes the assistant when its 「分工」 does not save (%s write refused): it will ask its cards',
    async section => {
      const configure = gateway.request!
      let look = false

      // The first configure is the look; refuse the one after it that writes `section`.
      gateway.request = async (profile, method, params) => {
        if (method === 'profiles.configure' && look && (section === 'soul' ? 'soul' in params : 'ui_meta' in params)) {
          engine.failNext(section)
        }

        look ||= method === 'profiles.configure'

        return configure(profile, method, params)
      }

      expect(await createBot(LOOK, { count: 1, max: 5 }, SEED)).toBe('apex-bot-2')

      const made = engine.profiles.get('apex-bot-2')!

      expect((made.uiMeta.apex as Record<string, unknown>).template).toBe('script')
      expect(made.uiMeta['apex-intake']).toBeUndefined()
    }
  )

  it('without a role writes no template and no 「分工」', async () => {
    await createBot(LOOK, { count: 1, max: 5 })

    const made = engine.profiles.get('apex-bot-2')!

    expect(made.uiMeta.apex).not.toHaveProperty('template')
    expect(made.uiMeta['apex-intake']).toBeUndefined()
    expect(made.soul).toBe(composeApexBotSoul({ name: '口播稿助手' }))
    expect(order.filter(step => step.endsWith('profiles.describe'))).toEqual([])
  })
})
