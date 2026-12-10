/**
 * ApexNodes hc-1358: which addresses a reply may load with no click. Only our own media
 * server's prefix passes; everything else remote waits for the user (lib/remote-media.ts).
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import {
  __resetRemoteMediaConsentForTest,
  allowRemoteMedia,
  isRemoteMediaSrc,
  isTrustedRemoteMediaUrl,
  remoteMediaHost,
  TRUSTED_REMOTE_MEDIA_PREFIXES,
  useRemoteMediaAllowed
} from './remote-media'

afterEach(() => __resetRemoteMediaConsentForTest())

describe('isRemoteMediaSrc', () => {
  it.each([
    ['https://evil.example/a.png', true],
    ['HTTP://evil.example/a.png', true],
    // The URL parser reads these as https://evil.example/… in the renderer.
    ['https:evil.example/a.png', true],
    ['//evil.example/a.png', true],
    ['\\\\evil.example\\a.png', true],
    // The URL parser drops leading C0 controls and every tab or newline before it reads the scheme;
    // a JSON `\u0001` or an HTML `&#1;` can put one there.
    ['\u0001https://evil.example/a.png', true],
    ['h\tttps://evil.example/a.png', true],
    ['/\n/evil.example/a.png', true],
    ['  https://evil.example/a.png', true],
    ['/home/me/a.png', false],
    ['file:///home/me/a.png', false],
    ['C:\\Users\\me\\a.png', false],
    ['data:image/png;base64,AAAA', false],
    ['blob:https://app/1234', false],
    ['a.png', false]
  ])('%s → %s', (value, expected) => {
    expect(isRemoteMediaSrc(value)).toBe(expected)
  })
})

describe('isTrustedRemoteMediaUrl', () => {
  it('trusts exactly our media prefix', () => {
    expect(TRUSTED_REMOTE_MEDIA_PREFIXES).toEqual(['https://apex-nodes.com/api/v1/media/'])
  })

  it.each([
    ['https://apex-nodes.com/api/v1/media/image/tok123', true],
    ['https://apex-nodes.com/api/v1/media/video/tok123', true],
    ['https://APEX-NODES.COM/api/v1/media/image/tok123', true],
    // Not our host, whatever the path says.
    ['https://evil.example/api/v1/media/image/tok', false],
    ['https://apex-nodes.com.evil.example/api/v1/media/image/tok', false],
    ['https://apex-nodes.com@evil.example/api/v1/media/image/tok', false],
    ['https://evil.example/https://apex-nodes.com/api/v1/media/', false],
    // Our host, but outside the media prefix once the path is normalised.
    ['https://apex-nodes.com/api/v1/media/../../account', false],
    ['https://apex-nodes.com/api/v1/media/%2e%2e/%2e%2e/account', false],
    ['https://apex-nodes.com/api/v1/mediax/tok', false],
    ['https://apex-nodes.com/api/v1/', false],
    // Our host with a different scheme, port or credentials.
    ['http://apex-nodes.com/api/v1/media/image/tok', false],
    ['https://apex-nodes.com:8443/api/v1/media/image/tok', false],
    ['https://user:pw@apex-nodes.com/api/v1/media/image/tok', false],
    // Takes the page's scheme, not https.
    ['//apex-nodes.com/api/v1/media/image/tok', false],
    ['/api/v1/media/image/tok', false]
  ])('%s → %s', (value, expected) => {
    expect(isTrustedRemoteMediaUrl(value)).toBe(expected)
  })
})

describe('consent', () => {
  const url = 'https://evil.example/a.png?d=secret'

  it('holds a remote address until it is allowed, one exact address at a time', () => {
    const first = renderHook(() => useRemoteMediaAllowed(url))
    const sibling = renderHook(() => useRemoteMediaAllowed('https://evil.example/b.png'))

    expect(first.result.current).toBe(false)

    act(() => allowRemoteMedia(url))

    expect(first.result.current).toBe(true)
    expect(sibling.result.current).toBe(false)
  })

  it('never holds a local path or our own media', () => {
    expect(renderHook(() => useRemoteMediaAllowed('/home/me/a.png')).result.current).toBe(true)
    expect(
      renderHook(() => useRemoteMediaAllowed('https://apex-nodes.com/api/v1/media/image/tok')).result.current
    ).toBe(true)
  })

  it('names the host the request would go to', () => {
    expect(remoteMediaHost(url)).toBe('evil.example')
  })
})
