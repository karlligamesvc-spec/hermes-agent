import { afterEach, describe, expect, it } from 'vitest'

import { buildTurnProcess, stepChain, type TurnPart } from '@/components/assistant-ui/process/turn-process'

import { chatcutStepKey, DESKTOP_ONLY_STEPS, MEMORY_FORGET_STEP, MEMORY_LIST_STEP } from './desktop-only-steps'
import { enProcess } from './en-process'
import { setRuntimeI18nLocale } from './runtime'
import { zhHantProcess } from './zh-hant-process'
import { zhProcess } from './zh-process'

const memory = (id: string, args: Record<string, unknown>): TurnPart =>
  ({ args, result: { ok: true }, toolCallId: id, toolName: 'apex_memory', type: 'tool-call' }) as TurnPart

const download = (id: string): TurnPart =>
  ({ args: {}, result: { ok: true }, toolCallId: id, toolName: 'social_download', type: 'tool-call' }) as TurnPart

afterEach(() => setRuntimeI18nLocale('en'))

describe('hc-1063 the memory ledger step in 「看过程」', () => {
  it.each([
    ['zh', '记住一条', '记好了', '忘掉一条'],
    ['zh-hant', '記住一條', '記好了', '忘掉一條'],
    ['en', 'Remember one thing', 'Noted', 'Forget one thing']
  ] as const)(
    '%s: named for remembering, and for forgetting when that is all it did',
    (locale, title, done, forget) => {
      setRuntimeI18nLocale(locale)

      const added = buildTurnProcess(
        [download('d'), memory('m', { action: 'add', content: '不露脸', kind: 'about_you' })],
        false
      )

      const step = added.steps.find(candidate => candidate.toolName === 'apex_memory')!

      expect(step.copy.title).toBe(title)
      expect(step.copy.done(step.facts)).toBe(done)
      expect(stepChain(added.steps, ' → ', total => `${total}`)).not.toMatch(/处理|處理|Working/)

      const forgot = buildTurnProcess([memory('f', { action: 'forget', ref: 'a1b2c3d4' })], false)

      expect(forgot.steps.map(candidate => candidate.copy.title)).toEqual([forget])

      // A step that added and forgot is still named for remembering.
      const both = buildTurnProcess(
        [memory('a', { action: 'add', content: 'x', kind: 'recent' }), memory('b', { action: 'forget', ref: 'r' })],
        false
      )

      expect(both.steps.map(candidate => candidate.copy.title)).toEqual([title])
    }
  )

  it('keeps Desktop-only tools out of the tables the cloud mirrors, so neither side shadows the other', () => {
    const mirrored = new Set([enProcess, zhProcess, zhHantProcess].flatMap(table => Object.keys(table.steps)))

    for (const steps of Object.values(DESKTOP_ONLY_STEPS)) {
      expect(Object.keys(steps).filter(key => mirrored.has(key))).toEqual([])
      expect(Object.keys(steps).sort()).toEqual(
        [
          'apex_memory',
          'apex_rename',
          'chatcut:captions',
          'chatcut:cut',
          'chatcut:edit',
          'chatcut:export',
          'chatcut:read',
          'chatcut_save_export',
          'chatcut_upload_files',
          'douyin_my_favorites',
          'douyin_my_video_text',
          'douyin_my_works',
          'jianying_draft',
          MEMORY_FORGET_STEP,
          MEMORY_LIST_STEP
        ].sort()
      )
    }
  })
})

describe('hc-1122 ChatCut in 「看过程」', () => {
  it.each([
    ['mcp__chatcut__read_script', 'chatcut:read'],
    ['mcp__chatcut__apply_script', 'chatcut:cut'],
    ['mcp__chatcut__edit_captions', 'chatcut:captions'],
    ['mcp__chatcut__submit_export', 'chatcut:export'],
    ['mcp__chatcut__something_new', 'chatcut:edit'],
    ['mcp__other__read_script', 'mcp__other__read_script'],
    ['terminal', 'terminal']
  ])('%s reads as %s', (tool, key) => {
    expect(chatcutStepKey(tool)).toBe(key)
  })

  it.each(['zh', 'zh-hant', 'en'] as const)('%s: a ChatCut tool never shows its raw name', locale => {
    setRuntimeI18nLocale(locale)

    const parts: TurnPart[] = [
      {
        args: {},
        isError: false,
        result: '{}',
        toolCallId: 'c1',
        toolName: 'mcp__chatcut__apply_script',
        type: 'tool-call'
      }
    ] as never

    const [step] = buildTurnProcess(parts, false).steps

    expect(step.copy.title).toBe(DESKTOP_ONLY_STEPS[locale]['chatcut:cut'].title)
    expect(step.copy.title).not.toMatch(/mcp|apply_script/i)
  })

  it.each(['zh', 'zh-hant', 'en'] as const)('%s: the two file tools are named for what they do', locale => {
    setRuntimeI18nLocale(locale)

    for (const toolName of ['chatcut_upload_files', 'chatcut_save_export']) {
      const parts: TurnPart[] = [
        { args: {}, isError: false, result: '{}', toolCallId: 'c1', toolName, type: 'tool-call' }
      ] as never

      const [step] = buildTurnProcess(parts, false).steps

      expect(step.copy.title).toBe(DESKTOP_ONLY_STEPS[locale][toolName].title)
      expect(step.copy.title).not.toMatch(/chatcut_|_files|_export/)
    }
  })
})

describe('hc-1082 an assistant renaming itself in 「看过程」', () => {
  const rename = { name: '小李' }

  it.each([
    ['zh', '改名字', '改好了'],
    ['zh-hant', '改名字', '改好了'],
    ['en', 'Change my name', 'Renamed']
  ] as const)('%s: named for the rename, live and reloaded through the tool_call bridge', (locale, title, done) => {
    setRuntimeI18nLocale(locale)

    const live = { args: rename, result: { ok: true }, toolCallId: 'r', toolName: 'apex_rename', type: 'tool-call' }

    const reloaded = {
      ...live,
      args: { calls: [{ arguments: rename, name: 'apex_rename' }] },
      toolName: 'tool_call'
    }

    for (const part of [live, reloaded] as TurnPart[]) {
      const [step] = buildTurnProcess([part], false).steps

      expect(step.toolName).toBe('apex_rename')
      expect(step.copy.title).toBe(title)
      expect(step.copy.done(step.facts)).toBe(done)
    }
  })
})

describe('hc-1097 looking the ledger up in 「看过程」', () => {
  const bridged = (id: string, args: Record<string, unknown>): TurnPart =>
    ({
      args: { calls: [{ arguments: args, name: 'apex_memory' }] },
      result: { ok: true },
      toolCallId: id,
      toolName: 'tool_call',
      type: 'tool-call'
    }) as TurnPart

  it.each([
    ['zh', '查一下记得什么', '查好了', '忘掉一条', '记住一条'],
    ['zh-hant', '查一下記得什麼', '查好了', '忘掉一條', '記住一條'],
    ['en', 'Check what I remember', 'Checked', 'Forget one thing', 'Remember one thing']
  ] as const)(
    '%s: a look is never named for remembering, live or reloaded',
    (locale, title, done, forget, remember) => {
      setRuntimeI18nLocale(locale)

      for (const make of [memory, bridged]) {
        const [looked] = buildTurnProcess([make('l', { action: 'list' })], false).steps

        expect(looked.toolName).toBe('apex_memory')
        expect(looked.copy.title).toBe(title)
        expect(looked.copy.done(looked.facts)).toBe(done)

        const [forgot] = buildTurnProcess([make('f', { action: 'forget', ref: 'a1b2c3d4' })], false).steps

        expect(forgot.copy.title).toBe(forget)
      }

      // A step that looked and then remembered is named for remembering.
      const both = buildTurnProcess(
        [memory('l', { action: 'list' }), memory('a', { action: 'add', content: 'x', kind: 'recent' })],
        false
      )

      expect(both.steps.map(candidate => candidate.copy.title)).toEqual([remember])
    }
  )
})

describe('hc-1329 the three 抖音 reads in 「看过程」', () => {
  it.each([
    ['zh', ['读抖音作品', '读抖音收藏', '读视频文案'], '读好了'],
    ['zh-hant', ['讀抖音作品', '讀抖音收藏', '讀影片文案'], '讀好了'],
    ['en', ['Read your Douyin videos', 'Read your Douyin favorites', 'Read the video’s script'], 'Read']
  ] as const)('%s: each is named for what it reads, live and reloaded through the tool_call bridge', (locale, titles, done) => {
    setRuntimeI18nLocale(locale)

    const tools = ['douyin_my_works', 'douyin_my_favorites', 'douyin_my_video_text']

    tools.forEach((toolName, index) => {
      const live = { args: {}, result: { status: 'ok' }, toolCallId: 'd', toolName, type: 'tool-call' }
      const reloaded = { ...live, args: { calls: [{ arguments: {}, name: toolName }] }, toolName: 'tool_call' }

      for (const part of [live, reloaded] as TurnPart[]) {
        const [step] = buildTurnProcess([part], false).steps

        expect(step.toolName).toBe(toolName)
        expect(step.copy.title).toBe(titles[index])
        expect(step.copy.title).not.toMatch(/douyin_|_my_/)
        expect(step.copy.done(step.facts)).toBe(done)
      }
    })
  })
})
