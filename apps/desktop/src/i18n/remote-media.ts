/**
 * ApexNodes hc-1358: the words on the placeholder that stands in for remote content a reply
 * names (an image, a video, an audio file, a diagram that points outside) until the user
 * clicks to load it. See `lib/remote-media.ts` for why it waits.
 *
 * Kept beside the main catalogs instead of inside them: those files are past the code-health
 * size cap. Each locale is a whole typed object, so a missing zh string is a type error; zh,
 * zh-hant and en are complete, ja and ar read en.
 */

import type { MediaKind } from '@/lib/media'

import { useI18n } from './context'
import type { Locale } from './types'

export interface RemoteMediaCopy {
  /** The diagram or SVG names an outside address, so it was not drawn. */
  diagramHeld: string
  /** The button that draws it anyway. */
  drawDiagram: string
  /** Second line of the placeholder: who would receive the request. */
  from: (host: string) => string
  /** The button that loads the file. */
  load: Record<MediaKind, string>
  /** First line of the placeholder. */
  notLoaded: Record<MediaKind, string>
}

const en: RemoteMediaCopy = {
  diagramHeld: 'This diagram points to outside content, so it wasn’t drawn automatically.',
  drawDiagram: 'Draw it',
  from: host => `From ${host}`,
  load: { audio: 'Load audio', file: 'Load file', image: 'Load image', video: 'Load video' },
  notLoaded: {
    audio: 'Outside audio not loaded',
    file: 'Outside file not loaded',
    image: 'Outside image not loaded',
    video: 'Outside video not loaded'
  }
}

const zh: RemoteMediaCopy = {
  diagramHeld: '这张图引用了外部内容，没有自动画出来。',
  drawDiagram: '画出来',
  from: host => `来自 ${host}`,
  load: { audio: '加载音频', file: '加载文件', image: '加载图片', video: '加载视频' },
  notLoaded: {
    audio: '外部音频没有自动加载',
    file: '外部文件没有自动加载',
    image: '外部图片没有自动加载',
    video: '外部视频没有自动加载'
  }
}

const zhHant: RemoteMediaCopy = {
  diagramHeld: '這張圖引用了外部內容，沒有自動畫出來。',
  drawDiagram: '畫出來',
  from: host => `來自 ${host}`,
  load: { audio: '載入音訊', file: '載入檔案', image: '載入圖片', video: '載入影片' },
  notLoaded: {
    audio: '外部音訊沒有自動載入',
    file: '外部檔案沒有自動載入',
    image: '外部圖片沒有自動載入',
    video: '外部影片沒有自動載入'
  }
}

const REMOTE_MEDIA_COPY: Readonly<Record<Locale, RemoteMediaCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

export function useRemoteMediaCopy(): RemoteMediaCopy {
  return REMOTE_MEDIA_COPY[useI18n().locale] ?? en
}
