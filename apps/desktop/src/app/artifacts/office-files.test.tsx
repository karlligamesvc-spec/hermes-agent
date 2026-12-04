import { fileURLToPath } from 'node:url'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionInfo, SessionMessage } from '@/types/hermes'

import { collectArtifactsForSession } from './artifact-utils'

import { ArtifactsView } from './index'

/**
 * hc-1320: the Word, Excel and PowerPoint files the conversations make are on 产物 and
 * open as themselves.
 */

const transcript = vi.hoisted(() => ({ messages: [] as unknown[] }))

vi.mock('@/hermes', async () => ({
  ...(await vi.importActual('@/hermes')),
  listAllProfileSessions: async () => ({
    sessions: [{ id: 'office-session', profile: 'default', title: '选题' }]
  }),
  getAllSessionMessages: async () => ({ messages: transcript.messages })
}))

// Where the doc, sheet and deck writers and the transcript put their files on a Mac.
const DOCS = '/Users/xiaoman/.apexnodes/cache/documents'
const WIN_DOCS = String.raw`C:\Users\xiaoman\AppData\Local\apexnodes\cache\documents`

const SESSION: SessionInfo = {
  ended_at: null,
  id: 'office-session',
  input_tokens: 0,
  is_active: false,
  last_active: 1000,
  message_count: 1,
  model: null,
  output_tokens: 0,
  preview: null,
  source: null,
  started_at: 1000,
  title: '选题',
  tool_call_count: 0
}

const said = (content: string): SessionMessage => ({ content, role: 'assistant', timestamp: 2000 })

// `tool_result(...)` in the plugins: json.dumps(..., ensure_ascii=False), `, ` and `: ` between fields.
const toolResult = (fields: Record<string, unknown>) =>
  `{${Object.entries(fields)
    .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(', ')}}`

const onArtifacts = (messages: SessionMessage[]) =>
  collectArtifactsForSession(SESSION, messages).map(({ kind, value }) => ({ kind, value }))

afterEach(() => {
  cleanup()
  transcript.messages = []
  vi.unstubAllGlobals()
})

describe('which values 产物 lists as a file', () => {
  it.each([
    ['a docx the reply sends', `MEDIA:${DOCS}/选题方案_1a2b3c4d.docx`, `${DOCS}/选题方案_1a2b3c4d.docx`],
    ['an xlsx', `MEDIA:${DOCS}/投放数据_1a2b3c4d.xlsx`, `${DOCS}/投放数据_1a2b3c4d.xlsx`],
    ['a pptx', `MEDIA:${DOCS}/季度复盘_1a2b3c4d.pptx`, `${DOCS}/季度复盘_1a2b3c4d.pptx`],
    ['an older doc', 'MEDIA:/Users/xiaoman/Downloads/合同.doc', '/Users/xiaoman/Downloads/合同.doc'],
    ['an older xls', 'MEDIA:/Users/xiaoman/Downloads/报价.xls', '/Users/xiaoman/Downloads/报价.xls'],
    ['an older ppt', 'MEDIA:/Users/xiaoman/Downloads/路演.ppt', '/Users/xiaoman/Downloads/路演.ppt'],
    ['an upper-case extension', 'MEDIA:/Users/xiaoman/Desktop/REPORT.DOCX', '/Users/xiaoman/Desktop/REPORT.DOCX'],
    [
      'an upper-case path in a sentence',
      '表格放在 /Users/xiaoman/Desktop/预算.XLSX 里了',
      '/Users/xiaoman/Desktop/预算.XLSX'
    ],
    [
      'a name with spaces, on its own line',
      `做好了：\nMEDIA:${DOCS}/口播稿 第二版_1a2b3c4d.docx\n要点有三条。`,
      `${DOCS}/口播稿 第二版_1a2b3c4d.docx`
    ],
    [
      'a transcript named after a video title with hashtags',
      `逐字稿在这里：\nMEDIA:${DOCS}/家常菜做法 #家常菜 #美食_逐字稿_1a2b3c4d.docx`,
      `${DOCS}/家常菜做法 #家常菜 #美食_逐字稿_1a2b3c4d.docx`
    ],
    [
      'a file with a note after it on the same line',
      `MEDIA:${DOCS}/选题方案_1a2b3c4d.docx （第一版）`,
      `${DOCS}/选题方案_1a2b3c4d.docx`
    ],
    [
      'a Windows path with a space, on its own line',
      `MEDIA:${WIN_DOCS}\\Agent report_1a2b3c4d.docx`,
      `${WIN_DOCS}\\Agent report_1a2b3c4d.docx`
    ]
  ])('%s', (_label, reply, file) => {
    expect(onArtifacts([said(reply)])).toEqual([{ kind: 'file', value: file }])
  })

  it.each([
    ['a temp file beside a docx', 'MEDIA:/Users/xiaoman/Desktop/notes.docx.tmp'],
    ['a backup of an xlsx', '备份在 /Users/xiaoman/Desktop/report.xlsx.bak'],
    ['a longer extension', 'MEDIA:/Users/xiaoman/Desktop/deck.pptxx'],
    ['a folder called docx', 'MEDIA:/Users/xiaoman/Desktop/docx']
  ])('%s is not on 产物', (_label, reply) => {
    expect(onArtifacts([said(reply)])).toEqual([])
  })

  it('a web address whose query names an xlsx stays a link', () => {
    const url = 'https://example.com/export?file=report.xlsx'

    expect(onArtifacts([said(`导出在 ${url}`)])).toEqual([{ kind: 'link', value: url }])
  })

  it.each([
    ['doc_file_write', `${DOCS}/Agent report_1a2b3c4d.docx`, '(例如 MEDIA:/path/to/file.docx)'],
    ['xlsx_file_write', `${DOCS}/Agent workbook_1a2b3c4d.xlsx`, ''],
    ['pptx_file_write', `${DOCS}/Agent deck_1a2b3c4d.pptx`, '']
  ])('%s: the file it wrote is listed once, with its whole name', (tool, file, example) => {
    const result = toolResult({
      success: true,
      file_path: file,
      media_tag: `MEDIA:${file}`,
      instruction: `在回复里单独一行输出 media_tag 的值${example}即可把文件发给用户;另附不超过五行的核心摘要。`
    })

    const messages: SessionMessage[] = [
      { content: result, role: 'tool', timestamp: 2000, tool_name: tool },
      said(`MEDIA:${file}\n核心摘要：三条。`)
    ]

    expect(onArtifacts(messages)).toEqual([{ kind: 'file', value: file }])
  })

  it('a transcript is listed when the reply sends it, not from the transcript result alone', () => {
    const file = `${DOCS}/家常菜做法 #家常菜 #美食_逐字稿_1a2b3c4d.docx`

    const result: SessionMessage = {
      content: toolResult({ transcript_doc_path: file, transcript_doc_media_tag: `MEDIA:${file}` }),
      role: 'tool',
      timestamp: 2000,
      tool_name: 'media_transcribe'
    }

    expect(onArtifacts([result])).toEqual([])
    expect(onArtifacts([result, said(`MEDIA:${file}`)])).toEqual([{ kind: 'file', value: file }])
  })
})

describe('the address 产物 opens a file by on this computer', () => {
  // What main does with it: new URL(...), then fileURLToPath (electron/hardening.ts).
  it.each([
    ['spaces and Chinese', `${DOCS}/口播稿 第二版_1a2b3c4d.docx`, false],
    ['#', `${DOCS}/家常菜做法 #家常菜 #美食_逐字稿_1a2b3c4d.docx`, false],
    ['%', `${DOCS}/完成度 100%_1a2b3c4d.xlsx`, false],
    ['?', `${DOCS}/为什么要做?_1a2b3c4d.pptx`, false],
    ['# on Windows', `${WIN_DOCS}\\家常菜做法 #家常菜_逐字稿_1a2b3c4d.docx`, true],
    ['% on Windows', `${WIN_DOCS}\\完成度 100%_1a2b3c4d.xlsx`, true]
  ])('%s: the address names the whole file', (_label, file, windows) => {
    const [artifact] = collectArtifactsForSession(SESSION, [said(`MEDIA:${file}`)])

    expect(artifact?.value).toBe(file)
    expect(fileURLToPath(artifact!.href, { windows })).toBe(file)
  })

  it.each([
    `${DOCS}/口播稿 第二版_1a2b3c4d.docx`,
    `${DOCS}/家常菜做法 #家常菜 #美食_逐字稿_1a2b3c4d.docx`,
    `${DOCS}/完成度 100%_1a2b3c4d.xlsx`,
    `${DOCS}/为什么要做?_1a2b3c4d.pptx`
  ])('clicking %s on the page opens that file', async file => {
    transcript.messages = [said(`给你：\nMEDIA:${file}\n`)]
    const openExternal = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('hermesDesktop', { openExternal })

    render(
      <MemoryRouter>
        <ArtifactsView />
      </MemoryRouter>
    )
    fireEvent.click(await screen.findByRole('button', { name: file.split('/').pop() }))

    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1))
    expect(fileURLToPath(openExternal.mock.calls[0]![0] as string)).toBe(file)
  })
})
