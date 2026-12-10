import { useCallback, useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { type CommandCenterSection } from '@/app/command-center'
import {
  AGENTS_ROUTE,
  appViewForPath,
  COMMAND_CENTER_ROUTE,
  isOverlayView,
  NEW_CHAT_ROUTE,
  STARMAP_ROUTE
} from '@/app/routes'
import { useClosedPages } from '@/app/shell/product-policy'

const SECTIONS = ['sessions', 'system', 'usage'] as const

export function useOverlayRouting() {
  const location = useLocation()
  const navigate = useNavigate()

  const currentView = appViewForPath(location.pathname)
  // hc-1324: single-thread product mode has none of the developer overlays. Their
  // routes turn back to the conversation (surfaces.tsx); until they have, none of
  // them opens, so nothing of one mounts for the frame before. hc-1349: the policy table closes them, page by page.
  const closed = useClosedPages()
  const settingsOpen = currentView === 'settings'
  const commandCenterOpen = currentView === 'command-center'
  const agentsOpen = !closed.has('agents') && currentView === 'agents'
  const starmapOpen = !closed.has('starmap') && currentView === 'starmap'
  const profilesOpen = !closed.has('profiles') && currentView === 'profiles'
  // 个人资料 (PROFILE_STATS_ROUTE) — the ApexNodes account/usage card. Distinct
  // from `profilesOpen`, the multi-profile (配置档案) manager.
  const profileStatsOpen = currentView === 'profile'
  const sessionImportOpen = !closed.has('session-import') && currentView === 'session-import'
  const webhooksOpen = !closed.has('webhooks') && currentView === 'webhooks'
  const chatOpen = currentView === 'chat'
  const overlayOpen = isOverlayView(currentView)

  // Overlay routes (settings/command-center/agents) stash the underlying path
  // so closing them returns there instead of bouncing to /.
  const returnPathRef = useRef(NEW_CHAT_ROUTE)

  if (!overlayOpen) {
    returnPathRef.current = `${location.pathname}${location.search}${location.hash}`
  }

  const commandCenterInitialSection = useMemo<CommandCenterSection | undefined>(
    () => SECTIONS.find(value => value === new URLSearchParams(location.search).get('section')),
    [location.search]
  )

  const openCommandCenterSection = useCallback(
    (section: CommandCenterSection) => navigate(`${COMMAND_CENTER_ROUTE}?section=${section}`),
    [navigate]
  )

  const closeOverlayToPreviousRoute = useCallback(
    () => navigate(returnPathRef.current || NEW_CHAT_ROUTE, { replace: true }),
    [navigate]
  )

  const resetOverlayReturnRoute = useCallback(() => {
    returnPathRef.current = NEW_CHAT_ROUTE
  }, [])

  const toggleCommandCenter = useCallback(() => {
    if (commandCenterOpen) {
      closeOverlayToPreviousRoute()
    } else {
      navigate(COMMAND_CENTER_ROUTE)
    }
  }, [closeOverlayToPreviousRoute, commandCenterOpen, navigate])

  const openAgents = useCallback(() => navigate(AGENTS_ROUTE), [navigate])
  const openStarmap = useCallback(() => navigate(STARMAP_ROUTE), [navigate])

  return {
    agentsOpen,
    chatOpen,
    closeOverlayToPreviousRoute,
    commandCenterInitialSection,
    commandCenterOpen,
    currentView,
    openAgents,
    openCommandCenterSection,
    openStarmap,
    profilesOpen,
    profileStatsOpen,
    resetOverlayReturnRoute,
    sessionImportOpen,
    settingsOpen,
    starmapOpen,
    toggleCommandCenter,
    webhooksOpen
  }
}
