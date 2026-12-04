import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { useGatewayRequest } from '@/app/gateway/hooks/use-gateway-request'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useI18n } from '@/i18n'
import { AlertTriangle, Check, ChevronDown, Sparkles } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { applyApprovalMode, setSessionYolo } from '@/lib/yolo-session'
import { $approvalModes, approvalModeForProfile } from '@/store/approval-mode'
import { $activeGatewayProfile } from '@/store/profile'
import { $activeSessionId, $yoloActive, setYoloActive } from '@/store/session'

// Three-tier approval selector in the composer (hc-514):
//   manual → GLOBAL approvals.mode="manual": gate ONLY commands the runtime
//            flags as dangerous (approval/detection/patterns.py detect_dangerous_command).
//            Honest copy — this is NOT a Codex-style "ask on every external
//            file write / internet use"; that gate doesn't exist yet (hc-514 b).
//   smart  → GLOBAL approvals.mode="smart": an assistant LLM weighs risk, asks.
//   full   → SESSION-scoped yolo override (the pre-hc-514 mechanism): temporary,
//            this chat only, gone when the session ends — the next session falls
//            back to the global gating tier. The pill NEVER writes the
//            persistent global approvals.mode to "off": a persistent
//            unrestricted default (affecting CLI / TUI / cron too) would be a
//            security regression over the old session-level toggle. That is
//            enforced statically by applyApprovalMode's Exclude<…,'off'>
//            parameter, not by convention here.
// The asymmetry is deliberate: the gating tiers are restrictive, so persisting
// them globally is safe (approvals.mode has no per-session form anyway); the
// permissive tier stays session-local. A legacy config where an older build
// left approvals.mode=off still renders as "full", and picking manual/smart
// from there re-homes the global mode to the chosen tier.
export type ApprovalTier = 'full' | 'manual' | 'smart'

const TIERS = ['manual', 'smart', 'full'] as const

const TIER_ICON = { full: AlertTriangle, manual: Check, smart: Sparkles } as const

const PILL = cn(
  'h-(--composer-control-size) shrink-0 gap-1 rounded-md px-2 text-xs font-normal',
  'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
)

/** The live tier and the one way to change it — shared by the pill (developer
 *  mode) and the composer's 高级 › 审批方式 rows, so both write the same way. */
export function useApprovalTier(): { select: (next: ApprovalTier) => Promise<void>; tier: ApprovalTier } {
  const { requestGateway } = useGatewayRequest()
  const yoloActive = useStore($yoloActive)
  const sessionId = useStore($activeSessionId)
  const profile = useStore($activeGatewayProfile)
  // approvals.mode became per-profile upstream; subscribing to the whole map
  // keeps the pill reactive, and the helper applies the same 'smart' default
  // the status bar uses so both surfaces can never disagree.
  useStore($approvalModes)
  const approvalMode = approvalModeForProfile(profile)

  // "full" whenever approvals are effectively bypassed — either the global mode
  // is off, or a per-session yolo override (status-bar zap) is armed for this
  // chat. Otherwise reflect the global gating mode.
  const tier: ApprovalTier =
    yoloActive || approvalMode === 'off' ? 'full' : approvalMode === 'smart' ? 'smart' : 'manual'

  async function select(next: ApprovalTier) {
    if (next === tier) {
      return
    }

    if (next === 'full') {
      // Session-scoped temporary override only — never the persistent global
      // mode. Before the first session exists, arm the local flag so the next
      // session inherits it (use-session-actions re-applies it at creation),
      // matching the pre-hc-514 behavior.
      if (sessionId) {
        await setSessionYolo(requestGateway, sessionId, true).catch(() => setYoloActive(true))
      } else {
        setYoloActive(true)
      }

      return
    }

    // Switching to a gating tier: clear any per-session yolo override first so
    // the global gate actually applies to this chat instead of the pick
    // snapping straight back to "full".
    if (sessionId && yoloActive) {
      await setSessionYolo(requestGateway, sessionId, false).catch(() => setYoloActive(false))
    } else if (yoloActive) {
      setYoloActive(false)
    }

    // Persist the picked gating tier for this profile. If a legacy build left
    // approvals.mode=off, this same write re-homes the profile default.
    await applyApprovalMode(requestGateway, profile, next === 'smart' ? 'smart' : 'manual')
  }

  return { select, tier }
}

/** The three tiers as radio rows, each with its one-line description. */
export function ApprovalTierItems({ onSelect, tier }: { onSelect: (next: ApprovalTier) => void; tier: ApprovalTier }) {
  const t = useI18n().t.composer.approvalMode

  return (
    <DropdownMenuRadioGroup onValueChange={value => onSelect(value as ApprovalTier)} value={tier}>
      {TIERS.map(value => {
        const Icon = TIER_ICON[value]

        return (
          <DropdownMenuRadioItem className="items-start gap-2 py-1.5" key={value} value={value}>
            <Icon className="mt-0.5 size-4 shrink-0 text-(--ui-text-tertiary)" />
            <span className="flex flex-col gap-0.5">
              <span className="text-foreground">{t[value].label}</span>
              <span className="text-(--ui-text-tertiary)">{t[value].desc}</span>
            </span>
          </DropdownMenuRadioItem>
        )
      })}
    </DropdownMenuRadioGroup>
  )
}

export function ApprovalPill({ disabled }: { disabled: boolean }) {
  const t = useI18n().t.composer.approvalMode
  const { select, tier } = useApprovalTier()
  const [open, setOpen] = useState(false)

  const TriggerIcon = TIER_ICON[tier]

  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={t.label}
          className={cn(PILL, tier === 'full' && 'text-amber-500 hover:text-amber-500')}
          disabled={disabled}
          title={t.label}
          type="button"
          variant="ghost"
        >
          <TriggerIcon className="size-3.5 shrink-0" />
          <span className="truncate">{t[tier].label}</span>
          <ChevronDown className="size-2.5 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      {/* Wide enough that each tier's one-line description never wraps. */}
      <DropdownMenuContent align="start" className="w-96" side="top" sideOffset={8}>
        <ApprovalTierItems
          onSelect={next => {
            setOpen(false)
            void select(next)
          }}
          tier={tier}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
