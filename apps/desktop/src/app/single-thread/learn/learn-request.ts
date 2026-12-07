/**
 * hc-1322 「把这套做法学下来」: what the entry sends, when it can, and how the
 * thread knows the request it made.
 *
 * The entry sends the engine's own `/learn` with no argument, through the
 * composer like a typed one (slash.exec → `/learn` → the turn the engine builds
 * with agent/learn_prompt.py `build_learn_prompt`). An empty request there means
 * "the workflow we just went through in this conversation": the conversation
 * the command runs in, which is the thread on screen.
 */

import type { ChatMessage } from '@/lib/chat-messages'

/** `/learn` alone: learn from this conversation. */
export const LEARN_THIS_CONVERSATION = '/learn'

/** A `/learn` send, from the entry or typed, with or without what to learn from (`/learning` is another command). */
export function isLearnCommand(text: string): boolean {
  return /^\/learn(?:\s|$)/i.test(text.trim())
}

/**
 * How the prompt `/learn` turns into begins (build_learn_prompt; the engine-side test
 * tests/apex_overlay/test_learn_entry_contract.py keeps the two the same). The engine
 * stores that prompt as the user's message, so the thread gets it live and after a reload.
 */
export const LEARN_PROMPT_HEAD = '[/learn] '

export function isLearnRequestText(text: string): boolean {
  return text.trimStart().startsWith(LEARN_PROMPT_HEAD)
}

/** Does the conversation hold a finished reply to learn from? */
export function hasFinishedTurn(messages: readonly ChatMessage[]): boolean {
  return messages.some(message => message.role === 'assistant' && !message.pending && !message.hidden && !message.error)
}

/** Why the entry is off right now: a turn is running, or nothing has been finished yet; null when it can run. */
export type LearnBlock = 'busy' | 'nothing-yet' | null

export function learnBlock(running: boolean, finishedTurn: boolean): LearnBlock {
  if (running) {
    return 'busy'
  }

  return finishedTurn ? null : 'nothing-yet'
}
