/**
 * Copy for hc-1352 助手模板: the ready-made roles the new-assistant sheet offers, and what an
 * assistant made from one says the first time it opens.
 *
 * `work` is what the role reads as inside a sentence (「以后找选题直接找我」) and what lands on the
 * 「主要帮用户」 line of that assistant's SOUL.md 「分工」, in the language the app was in when the
 * assistant was made. It is one short phrase: at most 40 characters, no line breaks, none of 【】<>
 * (bot-intake-soul.ts `cleanRoleOther` would cut them).
 *
 * `name` is what the name field starts with: at most 12 characters (BOT_NAME_MAX). `asks` are two
 * things the assistant can be asked right away; a tap sends the words as typed.
 *
 * Kept beside the main catalogs (they are past the code-health size cap). Each locale is a whole
 * typed object, so a missing zh string is a type error rather than an English fallback; zh, zh-hant
 * and en are complete, ja and ar read en.
 */

import { useI18n } from './context'
import type { Locale } from './types'

export type BotTemplateId = 'editing' | 'remake' | 'review' | 'sales' | 'script' | 'topics'

export interface BotTemplateWords {
  name: string
  /** One line under the name on the role's card. */
  tagline: string
  work: string
  asks: readonly [string, string]
}

export interface BotTemplatesCopy {
  /** The sheet's first step. */
  pickTitle: string
  pickHelp: string
  scratch: string
  scratchHint: string
  /** Above the name field once a role is picked: 「角色：口播稿」. */
  roleLine: (name: string) => string
  change: string
  templates: Record<BotTemplateId, BotTemplateWords>
  /** The assistant's line after its greeting, the first time it opens. */
  firstOpenRole: (work: string) => string
  firstOpenAsks: string
  asksGroup: string
}

const en: BotTemplatesCopy = {
  pickTitle: 'What should it mainly help you with?',
  pickHelp: 'Pick a ready-made role. You can still change its name and look next.',
  scratch: 'Start from scratch',
  scratchHint: 'Set its name, look and role yourself',
  roleLine: name => `Role: ${name}`,
  change: 'Change',
  templates: {
    topics: {
      name: 'Topics',
      tagline: 'Finds what to shoot next',
      work: 'finding topics and planning shoots',
      asks: ['Give me 3 topics I could shoot this week', 'What is doing well in my niche lately?']
    },
    script: {
      name: 'Scripts',
      tagline: 'Writes what you say on camera',
      work: 'spoken scripts and video scripts',
      asks: ['Write me a 30-second script. Ask me what it is about first.', 'I will send a draft. Make it sound spoken.']
    },
    editing: {
      name: 'Editing',
      tagline: 'Cuts footage into a finished video',
      work: 'editing videos',
      asks: ['I have footage to cut. Tell me what to send you first.', 'Add subtitles and music to one of my videos']
    },
    review: {
      name: 'Review',
      tagline: 'Reads the numbers and says what to change',
      work: 'reviewing the numbers',
      asks: ['Which of my recent videos did best, and why?', 'Sum up this week’s numbers and what to change next week']
    },
    remake: {
      name: 'Remakes',
      tagline: 'Breaks down a hit and remakes it your way',
      work: 'breaking down hits and remaking them',
      asks: ['I will send a link to a hit video. Break it down for me.', 'Turn that hit into a version I can shoot']
    },
    sales: {
      name: 'Sales',
      tagline: 'Writes scripts that sell a product',
      work: 'sales scripts',
      asks: ['Write me a sales script. Ask me what I am selling first.', 'Turn my product’s selling points into 3 lines']
    }
  },
  firstOpenRole: work =>
    `You made me for ${work}. Bring that straight to me, and everything else to APEX. I work for the same platforms as APEX; tell me if that should change.`,
  firstOpenAsks: 'You could start with one of these:',
  asksGroup: 'Things to start with'
}

const zh: BotTemplatesCopy = {
  pickTitle: '它主要帮你做什么？',
  pickHelp: '选一个现成的角色，名字和样子下一步还能改。',
  scratch: '从零开始',
  scratchHint: '名字、样子、分工都自己定',
  roleLine: name => `角色：${name}`,
  change: '换一个',
  templates: {
    topics: {
      name: '选题助手',
      tagline: '帮你找下一条拍什么',
      work: '找选题、排每天拍什么',
      asks: ['帮我想 3 个这周能拍的选题', '看看我这个领域最近什么内容火']
    },
    script: {
      name: '口播稿助手',
      tagline: '帮你写镜头前要说的话',
      work: '写口播稿和视频脚本',
      asks: ['帮我写一条 30 秒的口播稿，先问我要讲什么', '我发你一段稿子，帮我改得更口语']
    },
    editing: {
      name: '剪辑助手',
      tagline: '把素材剪成能发的成片',
      work: '剪辑出片',
      asks: ['我有一段素材要剪，告诉我先发你什么', '帮我给一条视频配上字幕和音乐']
    },
    review: {
      name: '复盘助手',
      tagline: '看数据，告诉你下一条怎么改',
      work: '看数据、做复盘',
      asks: ['帮我看看最近发的视频哪条最好，为什么', '帮我总结这周的数据，下周怎么调']
    },
    remake: {
      name: '复刻助手',
      tagline: '拆一条爆款，照着做出你的版本',
      work: '拆爆款、照着复刻',
      asks: ['我发你一条爆款的链接，帮我拆解一下', '照那条爆款，帮我出一版我能拍的']
    },
    sales: {
      name: '带货助手',
      tagline: '帮你写能卖货的脚本',
      work: '写带货脚本',
      asks: ['帮我写一条带货口播，先问我卖什么', '帮我把产品卖点理成 3 条']
    }
  },
  firstOpenRole: work =>
    `你建我的时候定了分工：${work}。这类事直接找我，别的还是找 APEX。主要平台跟 APEX 一样，想换直接告诉我。`,
  firstOpenAsks: '可以先让我做这个：',
  asksGroup: '可以先做的事'
}

const zhHant: BotTemplatesCopy = {
  pickTitle: '它主要幫你做什麼？',
  pickHelp: '選一個現成的角色，名字和樣子下一步還能改。',
  scratch: '從零開始',
  scratchHint: '名字、樣子、分工都自己定',
  roleLine: name => `角色：${name}`,
  change: '換一個',
  templates: {
    topics: {
      name: '選題助手',
      tagline: '幫你找下一條拍什麼',
      work: '找選題、排每天拍什麼',
      asks: ['幫我想 3 個這週能拍的選題', '看看我這個領域最近什麼內容火']
    },
    script: {
      name: '口播稿助手',
      tagline: '幫你寫鏡頭前要說的話',
      work: '寫口播稿和影片腳本',
      asks: ['幫我寫一條 30 秒的口播稿，先問我要講什麼', '我發你一段稿子，幫我改得更口語']
    },
    editing: {
      name: '剪輯助手',
      tagline: '把素材剪成能發的成片',
      work: '剪輯出片',
      asks: ['我有一段素材要剪，告訴我先發你什麼', '幫我給一條影片配上字幕和音樂']
    },
    review: {
      name: '復盤助手',
      tagline: '看數據，告訴你下一條怎麼改',
      work: '看數據、做復盤',
      asks: ['幫我看看最近發的影片哪條最好，為什麼', '幫我總結這週的數據，下週怎麼調']
    },
    remake: {
      name: '復刻助手',
      tagline: '拆一條爆款，照著做出你的版本',
      work: '拆爆款、照著復刻',
      asks: ['我發你一條爆款的連結，幫我拆解一下', '照那條爆款，幫我出一版我能拍的']
    },
    sales: {
      name: '帶貨助手',
      tagline: '幫你寫能賣貨的腳本',
      work: '寫帶貨腳本',
      asks: ['幫我寫一條帶貨口播，先問我賣什麼', '幫我把產品賣點理成 3 條']
    }
  },
  firstOpenRole: work =>
    `你建我的時候定了分工：${work}。這類事直接找我，別的還是找 APEX。主要平台跟 APEX 一樣，想換直接告訴我。`,
  firstOpenAsks: '可以先讓我做這個：',
  asksGroup: '可以先做的事'
}

export const BOT_TEMPLATES_COPY: Readonly<Record<Locale, BotTemplatesCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

export function useBotTemplatesCopy(): BotTemplatesCopy {
  return BOT_TEMPLATES_COPY[useI18n().locale]
}
