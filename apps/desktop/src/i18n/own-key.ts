/**
 * Copy for hc-1309: Settings › 模型 for an APEX account in product mode (its
 * own key or 「APEX 模型（自动）」), the plan terms shown when a Token Plan is
 * picked, and the error card's words, button and reset time (hc-1347) when
 * the weekly credit runs out or the user's own key is refused.
 *
 * Kept beside the main catalogs instead of inside them: those files are past
 * the code-health size cap (they may only shrink). Each locale is a whole typed
 * object, so a missing zh string is a type error rather than an English
 * fallback; zh, zh-hant and en are complete, ja and ar read en.
 *
 * The terms lines paraphrase each vendor's plan terms as read on 2026-11-29
 * (help.aliyun.com token-plan, cloud.tencent.com 1823/130060, kimi.com/code/docs,
 * docs.bigmodel.cn coding-plan, mimo.mi.com tokenplan) and, for MiniMax, on
 * 2026-12-04 (platform.minimax.cn m-plan/faq). They say what the vendor allows;
 * they never say APEX is allowed.
 */

import type { OwnKeyPresetId } from '@/lib/own-key'

import { useI18n } from './context'
import type { Locale } from './types'

export interface OwnKeyCopy {
  /** The page title (and the rail entry's name where 模型 has one). */
  title: string
  intro: string
  apexTitle: string
  apexDescription: string
  ownTitle: string
  ownDescription: string
  /** Platform tools keep the account. */
  toolsNote: string
  /** On the option that is in use. */
  current: string
  /** With several assistants: the setting is the account's. */
  sharedNote: string
  vendor: string
  vendorNames: Record<OwnKeyPresetId, string>
  key: string
  keyPlaceholder: string
  /** A key for this vendor is already saved on this computer. */
  keySaved: string
  keyNeeded: string
  /** `prefixes` already joined (「sk-sp-」 or 「tp- / ttp-」). */
  keyPrefixHint: (prefixes: string) => string
  getKey: string
  model: string
  otherModel: string
  otherModelPlaceholder: string
  address: string
  save: string
  saving: string
  useApex: string
  savedOwn: (vendor: string) => string
  savedApex: string
  saveFailed: string
  loadFailed: string
  /** The user's own model, set somewhere else (developer mode), not one of the presets. */
  otherProvider: (provider: string) => string
  confirmTitle: string
  confirmLabel: string
  termsTitle: string
  /** What every Token Plan / Coding Plan says. */
  termsCommon: string
  /** One line per plan; DeepSeek has none (pay-as-you-go). */
  termsVendor: Partial<Record<OwnKeyPresetId, string>>
  /** DeepSeek is pay-as-you-go. */
  payAsYouGo: string
  /** 用量's row: which model the chats run on, and the way to 模型. */
  usageRowTitle: string
  usageRowOwn: (vendor: string) => string
  usageRowChange: string
  /** Error card: the weekly credit wall's way out. */
  useOwnKeyAction: string
  /** Error card, under the weekly credit wall's sentence: when the week comes back, in this computer's time (hc-1347). */
  creditResets: (when: string) => string
  /** Error card: the user's own key failed (billing or auth). */
  openModelSettings: string
  ownKeyBilling: string
  ownKeyAuth: string
}

const VENDOR_NAMES_ZH: Record<OwnKeyPresetId, string> = {
  'aliyun-token-plan': '阿里云百炼 Token Plan',
  'tencent-token-plan': '腾讯云 Token Plan',
  'kimi-code': 'Kimi Code',
  'glm-coding-plan': '智谱 GLM Coding Plan',
  'mimo-token-plan': '小米 MiMo Token Plan',
  'minimax-m-plan': 'MiniMax M Plan',
  deepseek: 'DeepSeek API'
}

const en: OwnKeyCopy = {
  title: 'Model',
  intro: 'Which model your chats run on: APEX’s models, or a model key of your own.',
  apexTitle: 'APEX models (auto)',
  apexDescription: 'APEX picks the tier for each task. Counts against this week’s allowance.',
  ownTitle: 'Use my own key',
  ownDescription:
    'Chats go straight to the vendor you pick, not through APEX, and don’t count against this week’s allowance.',
  toolsNote:
    'Platform tools (video, voice-over, social data, drafts) still run on your APEX account and still count against this week’s allowance.',
  current: 'In use',
  sharedNote: 'This setting is your account’s: every assistant uses it.',
  vendor: 'Vendor',
  vendorNames: {
    'aliyun-token-plan': 'Alibaba Cloud Model Studio Token Plan',
    'tencent-token-plan': 'Tencent Cloud Token Plan',
    'kimi-code': 'Kimi Code',
    'glm-coding-plan': 'Zhipu GLM Coding Plan',
    'mimo-token-plan': 'Xiaomi MiMo Token Plan',
    'minimax-m-plan': 'MiniMax M Plan',
    deepseek: 'DeepSeek API'
  },
  key: 'Key',
  keyPlaceholder: 'Paste the key the vendor gave you',
  keySaved: 'A key for this vendor is saved on this computer. Leave this empty to keep using it.',
  keyNeeded: 'Enter the key first.',
  keyPrefixHint: prefixes =>
    `This vendor’s keys usually start with ${prefixes}. A pay-as-you-go key doesn’t work on the plan’s address.`,
  getKey: 'Get a key from the vendor',
  model: 'Model',
  otherModel: 'Other model…',
  otherModelPlaceholder: 'The model id the vendor lists',
  address: 'Address',
  save: 'Save and use',
  saving: 'Switching…',
  useApex: 'Switch back to APEX models (auto)',
  savedOwn: vendor => `Now chatting on your own key (${vendor}).`,
  savedApex: 'Back on APEX models (auto).',
  saveFailed: 'Couldn’t switch. Try again.',
  loadFailed: 'Couldn’t read the current model setting.',
  otherProvider: provider => `On a model you set up yourself (${provider}).`,
  confirmTitle: 'Before you use this model',
  confirmLabel: 'Use it',
  termsTitle: 'Plan terms',
  termsCommon:
    'Token Plans and Coding Plans are for your own interactive use in the tools the vendor lists. Vendors ban scripts, automation and calls from apps people build, and may throttle, suspend or ban a key that breaks the terms. No vendor lists APEX among its tools, so check your plan’s terms before you connect it.',
  termsVendor: {
    'aliyun-token-plan':
      'Alibaba Cloud: interactive use in coding and agent tools only; platforms such as Dify, n8n and Coze, and your own apps, are not supported.',
    'tencent-token-plan':
      'Tencent Cloud: API calls are banned outright; use it only in the tools it lists (CodeBuddy, Claude Code, OpenClaw and others). APEX is not on that list.',
    'kimi-code':
      'Kimi: personal interactive use only; no resale and no batch scripts. Changing the client’s User-Agent counts as a violation. APEX never changes it: the engine sends its own.',
    'glm-coding-plan':
      'Zhipu: use it only in the tools it lists; apps, bots and sites may not call it directly. General-purpose agent tools may queue or slow down at peak times.',
    'mimo-token-plan': 'Xiaomi: coding tools only; no scripts and no app backends.',
    'minimax-m-plan':
      'MiniMax: for an individual developer’s interactive use; AI tools that speak the OpenAI or Anthropic API may connect. For production it recommends pay-as-you-go.'
  },
  payAsYouGo: 'Pay-as-you-go: DeepSeek charges your balance for each call.',
  usageRowTitle: 'Chat model',
  usageRowOwn: vendor => `Your own key · ${vendor}`,
  usageRowChange: 'Change',
  useOwnKeyAction: 'Use my own key',
  creditResets: when => `Back at ${when}, your computer’s time.`,
  openModelSettings: 'Model settings',
  ownKeyBilling: 'Your own key’s plan or balance has run out, so your message wasn’t answered.',
  ownKeyAuth:
    'The vendor didn’t accept your own key, so your message wasn’t answered. Check the key, and that your plan is still active.'
}

const zh: OwnKeyCopy = {
  title: '模型',
  intro: '对话用哪个模型：APEX 的模型，或者你自己的模型 Key。',
  apexTitle: 'APEX 模型（自动）',
  apexDescription: '按任务自动选档，计入本周额度。',
  ownTitle: '用我自己的 Key',
  ownDescription: '对话直连你选的厂商，不经过 APEX，不计入本周额度。',
  toolsNote: '视频、配音、社媒数据、写稿等平台工具照常用你的 APEX 账号，照常计入本周额度。',
  current: '正在用',
  sharedNote: '这是账号的设置，所有助手都用它。',
  vendor: '厂商',
  vendorNames: VENDOR_NAMES_ZH,
  key: 'Key',
  keyPlaceholder: '粘贴厂商给你的 Key',
  keySaved: '这台电脑上已经存了这家的 Key，留空就接着用。',
  keyNeeded: '先填 Key。',
  keyPrefixHint: prefixes => `这家的 Key 一般以 ${prefixes} 开头；按量付费的 Key 不能用在套餐的地址上。`,
  getKey: '去厂商控制台拿 Key',
  model: '模型',
  otherModel: '其他模型…',
  otherModelPlaceholder: '填厂商列出的模型名',
  address: '地址',
  save: '保存并使用',
  saving: '正在切换…',
  useApex: '切回 APEX 模型（自动）',
  savedOwn: vendor => `已改用你自己的 Key（${vendor}）。`,
  savedApex: '已切回 APEX 模型（自动）。',
  saveFailed: '没能切换，请再试一次。',
  loadFailed: '读不到现在的模型设置。',
  otherProvider: provider => `正在用你自己设的模型（${provider}）。`,
  confirmTitle: '用这个模型之前请确认',
  confirmLabel: '继续使用',
  termsTitle: '套餐条款',
  termsCommon:
    'Token Plan 和 Coding Plan 都是给你本人在厂商列出的工具里交互使用的。厂商禁止脚本、自动化和自建应用调用，违反条款时可以限流、暂停或封 Key。APEX 不在任何一家列出的工具里，接入前请先确认你的套餐条款。',
  termsVendor: {
    'aliyun-token-plan': '阿里云：只支持在编程和 Agent 工具里交互使用，Dify、n8n、扣子等平台和自建应用不在支持范围内。',
    'tencent-token-plan':
      '腾讯云：明确禁止 API 调用，只能在它列出的工具（如 CodeBuddy、Claude Code、OpenClaw）里用，列表里没有 APEX。',
    'kimi-code':
      'Kimi：只限本人交互使用，不许转售或批量脚本调用；改客户端标识（User-Agent）算违规，APEX 不改，照实发送引擎自己的标识。',
    'glm-coding-plan':
      '智谱：只在它列出的工具里使用，禁止自建应用、机器人或网站直接调用；通用 Agent 类工具高峰时可能排队或限速。',
    'mimo-token-plan': '小米：只在编程工具里使用，不许脚本或应用后端调用。',
    'minimax-m-plan':
      'MiniMax：面向个人开发者的交互式使用，支持 OpenAI 或 Anthropic 兼容接口的 AI 工具都可以接入；生产环境它建议改用按量付费。'
  },
  payAsYouGo: '按量计费：DeepSeek 按每次调用从你的余额里扣费。',
  usageRowTitle: '对话模型',
  usageRowOwn: vendor => `你自己的 Key · ${vendor}`,
  usageRowChange: '更换',
  useOwnKeyAction: '用我自己的 Key',
  creditResets: when => `按你电脑的时间，${when} 恢复。`,
  openModelSettings: '模型设置',
  ownKeyBilling: '你自己的 Key 那边额度或余额不够了，你的消息还没有得到回答。',
  ownKeyAuth: '厂商没有接受你自己的 Key，你的消息还没有得到回答。检查一下 Key 填得对不对、套餐还在不在有效期。'
}

const zhHant: OwnKeyCopy = {
  title: '模型',
  intro: '對話用哪個模型：APEX 的模型，或者你自己的模型 Key。',
  apexTitle: 'APEX 模型（自動）',
  apexDescription: '按任務自動選檔，計入本週額度。',
  ownTitle: '用我自己的 Key',
  ownDescription: '對話直連你選的廠商，不經過 APEX，不計入本週額度。',
  toolsNote: '影片、配音、社群數據、寫稿等平台工具照常用你的 APEX 帳號，照常計入本週額度。',
  current: '正在用',
  sharedNote: '這是帳號的設定，所有助手都用它。',
  vendor: '廠商',
  vendorNames: {
    'aliyun-token-plan': '阿里雲百煉 Token Plan',
    'tencent-token-plan': '騰訊雲 Token Plan',
    'kimi-code': 'Kimi Code',
    'glm-coding-plan': '智譜 GLM Coding Plan',
    'mimo-token-plan': '小米 MiMo Token Plan',
    'minimax-m-plan': 'MiniMax M Plan',
    deepseek: 'DeepSeek API'
  },
  key: 'Key',
  keyPlaceholder: '貼上廠商給你的 Key',
  keySaved: '這台電腦上已經存了這家的 Key，留空就接著用。',
  keyNeeded: '先填 Key。',
  keyPrefixHint: prefixes => `這家的 Key 一般以 ${prefixes} 開頭；按量付費的 Key 不能用在方案的位址上。`,
  getKey: '去廠商控制台拿 Key',
  model: '模型',
  otherModel: '其他模型…',
  otherModelPlaceholder: '填廠商列出的模型名',
  address: '位址',
  save: '儲存並使用',
  saving: '正在切換…',
  useApex: '切回 APEX 模型（自動）',
  savedOwn: vendor => `已改用你自己的 Key（${vendor}）。`,
  savedApex: '已切回 APEX 模型（自動）。',
  saveFailed: '沒能切換，請再試一次。',
  loadFailed: '讀不到現在的模型設定。',
  otherProvider: provider => `正在用你自己設的模型（${provider}）。`,
  confirmTitle: '用這個模型之前請確認',
  confirmLabel: '繼續使用',
  termsTitle: '方案條款',
  termsCommon:
    'Token Plan 和 Coding Plan 都是給你本人在廠商列出的工具裡互動使用的。廠商禁止腳本、自動化和自建應用呼叫，違反條款時可以限流、暫停或封 Key。APEX 不在任何一家列出的工具裡，接入前請先確認你的方案條款。',
  termsVendor: {
    'aliyun-token-plan':
      '阿里雲：只支援在程式設計和 Agent 工具裡互動使用，Dify、n8n、扣子等平台和自建應用不在支援範圍內。',
    'tencent-token-plan':
      '騰訊雲：明確禁止 API 呼叫，只能在它列出的工具（如 CodeBuddy、Claude Code、OpenClaw）裡用，清單裡沒有 APEX。',
    'kimi-code':
      'Kimi：只限本人互動使用，不許轉售或批次腳本呼叫；改用戶端標識（User-Agent）算違規，APEX 不改，照實發送引擎自己的標識。',
    'glm-coding-plan':
      '智譜：只在它列出的工具裡使用，禁止自建應用、機器人或網站直接呼叫；通用 Agent 類工具高峰時可能排隊或限速。',
    'mimo-token-plan': '小米：只在程式設計工具裡使用，不許腳本或應用後端呼叫。',
    'minimax-m-plan':
      'MiniMax：面向個人開發者的互動式使用，支援 OpenAI 或 Anthropic 相容介面的 AI 工具都可以接入；正式環境它建議改用按量付費。'
  },
  payAsYouGo: '按量計費：DeepSeek 按每次呼叫從你的餘額裡扣費。',
  usageRowTitle: '對話模型',
  usageRowOwn: vendor => `你自己的 Key · ${vendor}`,
  usageRowChange: '更換',
  useOwnKeyAction: '用我自己的 Key',
  creditResets: when => `按你電腦的時間，${when} 恢復。`,
  openModelSettings: '模型設定',
  ownKeyBilling: '你自己的 Key 那邊額度或餘額不夠了，你的訊息還沒有得到回答。',
  ownKeyAuth: '廠商沒有接受你自己的 Key，你的訊息還沒有得到回答。檢查一下 Key 填得對不對、方案還在不在有效期。'
}

export const OWN_KEY_COPY: Readonly<Record<Locale, OwnKeyCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

export function useOwnKeyCopy(): OwnKeyCopy {
  return OWN_KEY_COPY[useI18n().locale]
}
