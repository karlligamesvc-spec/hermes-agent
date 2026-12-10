/**
 * hc-1085: the developer controls single-thread product mode folds.
 *
 * Folded while `$singleThreadMode` is on (the switch on and not developer
 * mode), each with its shortcut (inert, like hc-960's model-picker chord), its
 * ⌘K row and its line in the shortcut lists. Developer mode and the switch
 * off are untouched.
 *
 * The titlebar keeps 打开设置 and the left edge's 隐藏侧边栏 and folds:
 * - 布局编辑器, and its ⌘-click 重置布局: ⌘⇧\, ⌘K 「Toggle layout edit mode」
 *   and 「Reset layout」;
 * - HUD 模式: ⌘⇧H;
 * - 交换侧边栏位置: ⌘\;
 * - 显示右侧栏: ⌘J. The right side holds the file tree, the git review and the
 *   terminal, and nothing in product mode opens them: previews of links,
 *   deliverables and attachments dock beside the chat as their own zone,
 *   outside this toggle.
 *
 * ⌘K folds the developer commands: Reload desktop plugins, Toggle tabs (⌥⌘T),
 * Export / Import profile, Toggle yolo (a per-session approval bypass the
 * product status bar never shows), the hide-only tabs' Toggle rows, Open
 * folder as project (⌘O) with the coding projects under it, Import session,
 * the technical 配置档案 and 派生树 pages, 前往's 技能与工具 / 消息平台 / 排程 /
 * 记忆图谱 and the command center's 会话 / 系统 / 重启网关 rows (排程 is the
 * page Settings › 助手与记录 opens as 定时运行); Toggle status bar (⇧⌘S), Toggle
 * terminal (⌃`, ⌃⇧`) and Toggle logs. 产物 stays: it lists the images, files
 * and links the conversations produced.
 *
 * hc-1324 folds the rest of ⌘K's way into those pages: a search's 技能与工具:
 * 技能 / 工具集 / MCP / 插件 rows (`cap-*`), its MCP-server and installed-plugin
 * rows (both open 技能与工具 on that row), and a typed folder path's Open
 * folder as project (⌘O's twin).
 *
 * hc-1109 folds Settings to eight sections (app/settings/product-settings.ts),
 * so the ⌘K rows into the folded ones go with them: their section rows, the
 * fields, keys and archived chats a search lists, and Keyboard shortcuts with
 * its ⌘/ (both open 键盘快捷键).
 *
 * 0.17.66 showed all of this in product mode, so a saved layout may already be
 * off the product default. The way back stays until it is used: 交换侧边栏位置
 * while the sessions sit right of the chat, the right edge's button while that
 * side is open or holds the sessions, Toggle status bar while the bar is
 * hidden, Toggle terminal / logs while that pane is on screen.
 *
 * hc-1349: which controls fold, and which shortcuts and ⌘K rows go with each,
 * is the policy table's (product-policy.ts); this module only acts on it. A
 * developer view revealed for the session folds nothing.
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'

import { settingsRowFolded } from '@/app/settings/product-settings'
import { $paneVisible } from '@/components/pane-shell/tree/store'
import { $fileBrowserOpen, $panesFlipped } from '@/store/layout'
import { $statusbarVisible } from '@/store/statusbar-prefs'
import { titlebarAppActionsClusterCounts, type TitlebarAppActionsSide } from '@/store/titlebar-app-actions'

import {
  $policyLayers,
  CONTROL_PALETTE_ROW_PREFIXES,
  CONTROL_PALETTE_ROWS,
  CONTROL_SHORTCUTS,
  type FoldControls,
  OWN,
  resolvePolicy
} from './product-policy'

/** Which developer controls are folded right now (true = off screen, its shortcut inert). */
export type ProductFold = FoldControls

const NOTHING_FOLDED: ProductFold = OWN.controls

// hc-1349: the policy table (product-policy.ts) decides; the layout inputs are the user's own arrangement. Every
// layout input is a boolean store, which notifies only when its value flips: a sash drag rewrites the tree every
// frame, and must not re-render the shell. The layers change only with the mode, the switch or a session reveal.
export const $productFold = computed(
  [$policyLayers, $panesFlipped, $fileBrowserOpen, $statusbarVisible, $paneVisible('terminal'), $paneVisible('logs')],
  (layers, flipped, rightOpen, statusbarShown, terminalShown, logsShown): ProductFold => {
    const controls = resolvePolicy('controls', layers, { flipped, logsShown, rightOpen, statusbarShown, terminalShown })

    return Object.values(controls).some(Boolean) ? controls : NOTHING_FOLDED
  }
)

/** A shortcut whose control is folded does nothing (like hc-960's model-picker chord). */
export function unlessFolded(actionId: string, run: () => void): () => void {
  const control = CONTROL_SHORTCUTS[actionId]

  return () => {
    if (!control || !$productFold.get()[control]) {
      run()
    }
  }
}

/** use-keybinds' built-in handlers with the folded controls' shortcuts gated; every other handler as given. */
export function withFoldedShortcuts<T extends Record<string, () => void>>(handlers: T): T {
  const gated: Record<string, () => void> = { ...handlers }

  for (const actionId of Object.keys(CONTROL_SHORTCUTS)) {
    if (gated[actionId]) {
      gated[actionId] = unlessFolded(actionId, gated[actionId])
    }
  }

  return gated as T
}

const NONE: ReadonlySet<string> = new Set()

/** Shortcut actions the shortcut lists leave out right now: the folded controls'. */
export function useFoldedShortcuts(): ReadonlySet<string> {
  const fold = useStore($productFold)

  if (fold === NOTHING_FOLDED) {
    return NONE
  }

  return new Set(Object.keys(CONTROL_SHORTCUTS).filter(actionId => fold[CONTROL_SHORTCUTS[actionId]]))
}

function rowControl(id: string): keyof ProductFold | undefined {
  return (
    CONTROL_PALETTE_ROWS[id] ??
    (CONTROL_PALETTE_ROW_PREFIXES.some(prefix => id.startsWith(prefix)) || settingsRowFolded(id)
      ? 'devCommands'
      : undefined)
  )
}

/** The palette's groups less the rows whose control is folded right now; empty groups leave too. */
export function withoutFoldedRows<G extends { items: readonly { id: string }[] }>(groups: G[]): G[] {
  const fold = $productFold.get()

  if (fold === NOTHING_FOLDED) {
    return groups
  }

  return groups
    .map(group => ({
      ...group,
      items: group.items.filter(item => {
        const control = rowControl(item.id)

        return !control || !fold[control]
      })
    }))
    .filter(group => group.items.length > 0)
}

/** The fixed clusters' button counts (the shell reserves their width) with the folded ones taken out. */
export function titlebarClusterCounts(
  side: TitlebarAppActionsSide,
  leftExtras: number,
  fold: ProductFold
): { left: number; right: number } {
  const counts = titlebarAppActionsClusterCounts(side, leftExtras, 0)
  const appActions = Number(fold.layout) + Number(fold.hud)
  const fixed = Number(fold.flip) + Number(fold.rightEdge)

  return side === 'left'
    ? { left: counts.left - appActions, right: counts.right - fixed }
    : { left: counts.left, right: counts.right - appActions - fixed }
}

export function useTitlebarClusterCounts(side: TitlebarAppActionsSide, leftExtras: number) {
  return titlebarClusterCounts(side, leftExtras, useStore($productFold))
}
