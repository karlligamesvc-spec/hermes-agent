import { useCallback, useEffect, useReducer, useState } from 'react'

import { StatusDot, type StatusTone } from '@/components/status-dot'
import { AvatarChip } from '@/components/ui/avatar-chip'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { type DouyinCopy, useDouyinCopy } from '@/i18n/douyin'
import {
  DOUYIN_HIDDEN,
  douyinBridge,
  type DouyinConnectResult,
  type DouyinStatus,
  readDouyinStatus
} from '@/lib/douyin'
import { AlertTriangle, CheckCircle2, Loader2, Plus, Trash2 } from '@/lib/icons'
import { notify } from '@/store/notifications'

import { useQrDataUrl } from './binding-dialog'
import {
  type DeviceCodeErrorReason,
  deviceCodeReduce,
  type DeviceCodeState,
  initialDeviceCodeState
} from './device-code-machine'

/**
 * hc-1329 Settings › 连接微信和飞书 › 抖音: connect the person's own Douyin account on
 * this computer, read-only, for the assistant's three Douyin tools.
 *
 * Shown only when main says Douyin is open here (the switch, macOS, signed in, the
 * account's entitlement); otherwise nothing renders. Connecting draws the page
 * Douyin's CLI gives as a QR code and polls until the person confirms in the
 * Douyin app, with the IM bindings' state machine (device-code-machine.ts). The
 * login stays in main's folder for it; nothing of it reaches this page.
 */
export function DouyinConnection() {
  const copy = useDouyinCopy()
  const [status, setStatus] = useState<DouyinStatus>(DOUYIN_HIDDEN)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => setStatus(await readDouyinStatus()), [])

  // Stable, so the dialog says it once when the scan succeeds.
  const connected = useCallback(() => {
    notify({ kind: 'success', message: copy.connectedToast })
    void refresh()
  }, [copy, refresh])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!status.available) {
    return null
  }

  const disconnect = async () => {
    const bridge = douyinBridge()

    if (!bridge || busy || !window.confirm(copy.disconnectConfirm)) {
      return
    }

    setBusy(true)

    try {
      await bridge.disconnect()
      notify({ kind: 'info', message: copy.disconnected })
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const state = status.connected ? 'connected' : status.expired ? 'expired' : 'notConnected'
  const tone: StatusTone = status.connected ? 'good' : status.expired ? 'warn' : 'muted'

  return (
    <div className="mt-6" data-slot="douyin-connection">
      <h3 className="text-sm font-semibold">{copy.section}</h3>
      <p className="mt-1 text-xs text-muted-foreground">{copy.sectionIntro}</p>
      <div className="mt-2.5 flex items-center gap-2.5 rounded-xl border border-border/50 p-3">
        <AvatarChip brand={{ color: '#FE2C55', monogram: '抖' }} name={copy.section} />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium" data-douyin-state={state}>
          <StatusDot tone={tone} />
          {copy.state[state]}
        </span>
        {status.connected ? (
          <Button
            className="shrink-0 hover:text-destructive"
            disabled={busy}
            onClick={() => void disconnect()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
            {copy.disconnect}
          </Button>
        ) : (
          <Button onClick={() => setScanning(true)} size="sm" type="button">
            <Plus className="size-3.5" />
            {status.expired ? copy.reconnect : copy.connect}
          </Button>
        )}
      </div>
      {scanning && (
        <DouyinScanDialog
          onClose={() => {
            setScanning(false)
            void refresh()
          }}
          onConnected={connected}
        />
      )}
    </div>
  )
}

const CONNECT_FAILURES: Record<NonNullable<DouyinConnectResult['message']>, DeviceCodeErrorReason> = {
  BUSY: 'rate_limited',
  // Says why on its own (cliChanged): the state machine only needs to stop.
  CLI_CHANGED: 'request_failed',
  INSTALL_FAILED: 'request_failed',
  LOGIN_FAILED: 'request_failed',
  UNAVAILABLE: 'service_unavailable'
}

/** The scan, start to end: one connect, then one poll per interval until a stop. */
export function useDouyinScan(): { state: DeviceCodeState; cliChanged: boolean; retry: () => void } {
  const [state, dispatch] = useReducer(deviceCodeReduce, undefined, initialDeviceCodeState)
  const [cliChanged, setCliChanged] = useState(false)

  const start = useCallback(async () => {
    setCliChanged(false)
    dispatch({ type: 'START' })

    try {
      const result = (await douyinBridge()?.connect()) ?? { ok: false, message: 'UNAVAILABLE' as const }

      if (result.ok && result.qrUrl) {
        dispatch({
          type: 'ISSUED',
          provisionId: 'douyin',
          qrUrl: result.qrUrl,
          intervalMs: result.intervalMs ?? 2_000,
          expiresAt: Date.now() + (result.expiresInMs ?? 300_000)
        })
      } else {
        setCliChanged(result.message === 'CLI_CHANGED')
        dispatch({ type: 'ISSUE_FAILED', reason: CONNECT_FAILURES[result.message ?? 'LOGIN_FAILED'] })
      }
    } catch {
      dispatch({ type: 'ISSUE_FAILED', reason: 'request_failed' })
    }
  }, [])

  useEffect(() => {
    void start()
  }, [start])

  // One poll per interval; each answer is a new state, which schedules the next.
  useEffect(() => {
    if (state.phase !== 'awaiting_scan') {
      return
    }

    let cancelled = false

    const timer = window.setTimeout(async () => {
      try {
        const result = await douyinBridge()?.poll()

        if (cancelled) {
          return
        }

        if (result?.ok && result.status) {
          dispatch({ type: 'POLL_RESULT', status: result.status })
        } else {
          dispatch({ type: 'POLL_FAILED', reason: result?.message === 'UNAVAILABLE' ? 'service_unavailable' : 'request_failed' })
        }
      } catch {
        if (!cancelled) {
          dispatch({ type: 'POLL_FAILED', reason: 'request_failed' })
        }
      }
    }, state.intervalMs)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [state])

  useEffect(() => {
    if (state.phase !== 'awaiting_scan' || !state.expiresAt) {
      return
    }

    const timer = window.setTimeout(() => dispatch({ type: 'EXPIRE' }), Math.max(0, state.expiresAt - Date.now()))

    return () => window.clearTimeout(timer)
  }, [state.phase, state.expiresAt])

  return { state, cliChanged, retry: () => void start() }
}

function DouyinScanDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const copy = useDouyinCopy()
  const { state, cliChanged, retry } = useDouyinScan()
  const qr = useQrDataUrl(state.phase === 'awaiting_scan' ? state.qrUrl : '')
  const connected = state.phase === 'success'

  useEffect(() => {
    if (connected) {
      onConnected()
    }
  }, [connected, onConnected])

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-left text-[0.95rem]">{copy.dialogTitle}</DialogTitle>
          <DialogDescription className="text-left text-xs">{copy.scopes}</DialogDescription>
        </DialogHeader>
        <ScanBody cliChanged={cliChanged} copy={copy} onClose={onClose} qr={qr} retry={retry} state={state} />
      </DialogContent>
    </Dialog>
  )
}

function ScanBody({
  cliChanged,
  copy,
  onClose,
  qr,
  retry,
  state
}: {
  cliChanged: boolean
  copy: DouyinCopy
  onClose: () => void
  qr: string
  retry: () => void
  state: DeviceCodeState
}) {
  if (state.phase === 'success') {
    return (
      <div className="flex flex-col items-center gap-3 py-2 text-center" data-douyin-scan="success">
        <CheckCircle2 className="size-8 text-primary" />
        <p className="text-sm">{copy.success}</p>
        <Button onClick={onClose} size="sm" type="button">
          {copy.close}
        </Button>
      </div>
    )
  }

  if (state.phase === 'error') {
    // A changed CLI stays refused until a new pin: trying again now would only say the same.
    return (
      <div
        className="flex flex-col items-center gap-3 py-2 text-center"
        data-douyin-scan={cliChanged ? 'cli-changed' : 'error'}
        role="alert"
      >
        <AlertTriangle className="size-7 text-amber-500" />
        <p className="text-sm">{cliChanged ? copy.cliChanged : copy.failed[state.errorReason ?? 'request_failed']}</p>
        <Button onClick={cliChanged ? onClose : retry} size="sm" type="button">
          {cliChanged ? copy.close : copy.retry}
        </Button>
      </div>
    )
  }

  if (state.phase !== 'awaiting_scan' || !qr) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center" data-douyin-scan="preparing">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <p className="text-xs text-muted-foreground">{copy.preparing}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-3 py-1 text-center" data-douyin-scan="awaiting">
      <p className="text-sm">{copy.scanSteps}</p>
      <img alt={copy.dialogTitle} className="size-56 rounded-lg bg-white p-1" src={qr} />
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {copy.waiting}
      </p>
    </div>
  )
}
