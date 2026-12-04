/**
 * hc-1319: 快速输入 in product mode. Its switch sat only in 高级
 * (config-settings.tsx), which hc-1109 folds out of product mode, so turning it
 * on took 开发者模式 first. Product mode shows the same rows (QuickEntrySettings:
 * the switch, the chord, and the line under it when another app holds the chord)
 * on 外观, the page that already holds this computer's own preferences,
 * 开发者模式 among them. Anywhere else this renders nothing and 高级 keeps the
 * rows, so no page shows them twice.
 *
 * The setting itself is unchanged: main owns it (electron/quick-entry.ts), off
 * until switched on, on the same chord.
 */

import { useQuickEntrySettingsCopy } from '@/i18n/quick-entry'
import { Keyboard } from '@/lib/icons'
import { canUseQuickEntry } from '@/store/quick-entry'
import { useSingleThreadMode } from '@/store/single-thread'

import { SectionHeading } from './primitives'
import { QuickEntrySettings } from './quick-entry-settings'

export function ProductQuickEntrySection() {
  const productMode = useSingleThreadMode()
  const copy = useQuickEntrySettingsCopy()

  // Without the shell's bridge (an older shell, the browser) the rows render nothing, so neither does their heading.
  if (!productMode || !canUseQuickEntry()) {
    return null
  }

  return (
    <div className="mt-6">
      <SectionHeading icon={Keyboard} title={copy.enabledTitle} />
      <p className="max-w-2xl text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)">
        {copy.productIntro}
      </p>
      <div className="mt-2">
        <QuickEntrySettings />
      </div>
    </div>
  )
}
