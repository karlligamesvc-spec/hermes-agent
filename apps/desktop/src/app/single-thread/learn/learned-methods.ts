/**
 * hc-1322 「学会的做法」: the 做法 (skills) the assistant on this computer learned,
 * read through the engine's existing routes (no new engine code).
 *
 * "Learned on this computer" is the creation mark the engine keeps per skill
 * (tools/skill_usage.py `record_created`, `.usage.json` `created_by`), which
 * GET /api/learning/graph returns as `createdBy`:
 * - `learn`: created in a turn the user was in: `/learn` (「把这套做法学下来」), or the
 *   assistant creating one mid-conversation with skill_manage (what hc-1323's
 *   correction rule asks of it);
 * - `agent`: created by the assistant on its own (the background review after a
 *   turn, which `/refine` also starts).
 * A skill that only got extended keeps its mark: a learned one stays listed, one
 * that shipped with APEX stays out.
 * Everything else stays out: the skills that ship with APEX (bundled, and the
 * platform 做法 synced into skills/apexnodes, which carry no mark), hub installs
 * (`installed`), external folders, and memory cards. Their descriptions come
 * from GET /api/skills. Deleting is DELETE /api/learning/node, which archives
 * the skill (skills/.archive) and refuses a pinned one.
 */

import { deleteLearningNode, getSkills, getStarmapGraph } from '@/hermes'
import type { SkillInfo, StarmapGraph } from '@/types/hermes'

/** Who decided it should be kept: the user (`learn`) or the assistant on its own (`agent`). */
export type LearnedOrigin = 'itself' | 'you'

const ORIGIN_BY_MARK: ReadonlyMap<string, LearnedOrigin> = new Map([
  ['agent', 'itself'],
  ['learn', 'you']
])

export interface LearnedMethod {
  /** The graph node id: the skill's name, what delete takes. */
  id: string
  name: string
  description: string
  origin: LearnedOrigin
}

/** The learned 做法 in a graph, most recently active first. */
export function learnedMethods(graph: StarmapGraph, skills: readonly SkillInfo[]): LearnedMethod[] {
  const descriptions = new Map(skills.map(skill => [skill.name, skill.description]))

  return graph.nodes
    .flatMap(node => {
      const origin = node.kind === 'skill' && node.createdBy ? ORIGIN_BY_MARK.get(node.createdBy) : undefined

      return origin ? [{ node, origin }] : []
    })
    .sort((a, b) => (b.node.timestamp ?? 0) - (a.node.timestamp ?? 0) || a.node.label.localeCompare(b.node.label))
    .map(({ node, origin }) => ({
      description: descriptions.get(node.label)?.trim() ?? '',
      id: node.id,
      name: node.label,
      origin
    }))
}

/** Read them from the engine of the assistant on screen. Rejects when the graph cannot be read. */
export async function loadLearnedMethods(): Promise<LearnedMethod[]> {
  const [graph, skills] = await Promise.all([
    getStarmapGraph(),
    // Descriptions only: without them the names still list.
    Promise.resolve()
      .then(() => getSkills())
      .catch((): SkillInfo[] => [])
  ])

  return learnedMethods(graph, skills)
}

/** Delete (archive) one; false when the engine refused or could not be reached. */
export async function removeLearnedMethod(id: string): Promise<boolean> {
  try {
    return (await deleteLearningNode(id)).ok === true
  } catch {
    return false
  }
}
