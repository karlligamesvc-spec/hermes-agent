/**
 * hc-1322 「学会的做法」: the section of Settings › 记忆 (product-settings-pages.tsx)
 * that lists the 做法 the assistant on this computer learned (learned-methods.ts
 * says which count), says they are kept on this computer only, and deletes one
 * after a confirm. It does not depend on the APEX account: they live with the
 * engine on this computer, signed in or not. Renders nothing outside
 * single-thread product mode (`$singleThreadMode`).
 */

import { useEffect, useState } from 'react'

import { ListRow, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { codiconIcon } from '@/components/ui/codicon'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useLearnedMethodsCopy } from '@/i18n/learned-methods'
import { useSingleThreadMode } from '@/store/single-thread'

import { type LearnedMethod, loadLearnedMethods, removeLearnedMethod } from './learned-methods'

// The "+" menu row's icon (learn-entry.tsx).
const LearnedIcon = codiconIcon('mortar-board')

type Listing = { methods: LearnedMethod[]; status: 'ready' } | { status: 'loading' | 'unavailable' }

export function LearnedMethodsSection() {
  return useSingleThreadMode() ? <LearnedMethodsList /> : null
}

function LearnedMethodsList() {
  const copy = useLearnedMethodsCopy().settings
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  // Bumped after a delete: the list is read again (the shown one stays until then).
  const [reads, setReads] = useState(0)
  const [target, setTarget] = useState<LearnedMethod | null>(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let current = true

    loadLearnedMethods().then(
      methods => current && setListing({ methods, status: 'ready' }),
      () => current && setListing({ status: 'unavailable' })
    )

    return () => {
      current = false
    }
  }, [reads])

  const remove = async () => {
    if (!target || !(await removeLearnedMethod(target.id))) {
      throw new Error(copy.failed)
    }

    setReads(count => count + 1)
  }

  return (
    <div className="mt-8" data-learned-methods="">
      <SectionHeading icon={LearnedIcon} title={copy.title} />
      <p className="p5-section-intro">{copy.intro}</p>
      {listing.status === 'ready' ? (
        <div className="p5-card p5-rows mt-3.5">
          {listing.methods.length === 0 && (
            // wide: one column, so the line runs the card's whole width.
            <ListRow title={<span className="font-normal text-(--ui-text-tertiary)">{copy.empty}</span>} wide />
          )}
          {/* Not ListRow: its second column keeps 13.5-20rem for a settings control, which
              squeezed a 做法's description into half the card. The text takes the row, 删除 its end. */}
          {listing.methods.map(method => (
            <div className="flex min-h-15 items-center gap-3 py-3.5" data-learned-method={method.id} key={method.id}>
              <div className="min-w-0 flex-1">
                <div className="p5-row-title wrap-anywhere">{method.name}</div>
                {method.description && <div className="p5-row-desc">{method.description}</div>}
                <div className="p5-row-hint">{copy.origin[method.origin]}</div>
              </div>
              <Button
                className="shrink-0"
                onClick={() => {
                  setTarget(method)
                  setConfirming(true)
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                {copy.remove}
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p className="p5-section-intro" role="status">
          {listing.status === 'loading' ? copy.loading : copy.unavailable}
        </p>
      )}
      <ConfirmDialog
        busyLabel={copy.removing}
        confirmLabel={copy.remove}
        description={copy.confirmBody}
        destructive
        onClose={() => setConfirming(false)}
        onConfirm={remove}
        open={confirming}
        title={copy.confirmTitle(target?.name ?? '')}
      />
    </div>
  )
}
