import { afterEach, describe, expect, it } from 'vitest'
import * as net from 'node:net'
import { linkSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

import { fairyAvailable, fairySocketPath, newFairyState, parseFairyLine, probeFairy, runFairy, stopFairy } from './fairy'
import { contextPrompt } from './agents'
import type { AgentEvent, AgentRunRequest } from '../shared/types'

const req = (over: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  runId: 'r1',
  agent: 'fairy',
  prompt: 'Link the eigenvalue notes',
  sessionId: null,
  model: '',
  notePath: 'Week 7.md',
  allowEdits: true,
  ...over,
})

describe('Fairy’s messages', () => {
  it('turns her steps, whole-so-far text, approvals and end into pane events', () => {
    const st = newFairyState()
    const lines = [
      { type: 'started', id: 'r1', chat: 'chat-1' },
      { type: 'step', id: 'r1', row: { id: 's1', tool: 'read', summary: 'Week 6.md', status: 'running' } },
      { type: 'step', id: 'r1', row: { id: 's2', tool: 'edit', summary: 'Week 7.md', status: 'done' } },
      { type: 'text', id: 'r1', text: 'Linked' },
      { type: 'text', id: 'r1', text: 'Linked two notes.' },
      { type: 'text', id: 'r1', text: 'Done: linked two notes.' },
      { type: 'approval', id: 'r1', approval: 'a1', title: 'Run make', detail: 'make' },
      { type: 'approval-closed', id: 'r1', approval: 'a1' },
      { type: 'done', id: 'r1', text: 'Done: linked two notes.', failed: false },
    ].flatMap((l) => parseFairyLine(JSON.stringify(l), st))
    expect(lines).toEqual([
      { kind: 'session', id: 'chat-1' },
      { kind: 'tool', id: 's1', name: 'read', summary: 'Week 6.md', state: 'running', writes: false },
      { kind: 'tool', id: 's2', name: 'edit', summary: 'Week 7.md', state: 'done', writes: true },
      { kind: 'text', delta: 'Linked', replace: undefined },
      { kind: 'text', delta: ' two notes.', replace: undefined },
      { kind: 'text', delta: 'Done: linked two notes.', replace: true },
      { kind: 'approval', id: 'a1', title: 'Run make', detail: 'make' },
      { kind: 'approval', id: 'a1', closed: true },
      { kind: 'done', sessionId: 'chat-1', error: undefined },
    ])
  })

  it('reports a failed turn and a refusal', () => {
    const st = newFairyState()
    expect(parseFairyLine(JSON.stringify({ type: 'done', text: 'I stopped.', failed: true }), st).at(-1)).toEqual({ kind: 'done', sessionId: undefined, error: 'Fairy didn’t finish' })
    expect(parseFairyLine(JSON.stringify({ type: 'error', message: 'Fairy is still working in this chat.' }), st)).toEqual([{ kind: 'error', message: 'Fairy is still working in this chat.' }])
    expect(parseFairyLine('not json', st)).toEqual([])
  })

  it('handles thinking, pings, cleared commentary, and preserves partial text on remote disconnect', () => {
    const st = newFairyState()
    expect(parseFairyLine(JSON.stringify({ type: 'thinking' }), st)).toEqual([{ kind: 'thinking' }])
    expect(parseFairyLine(JSON.stringify({ type: 'ping' }), st)).toEqual([])
    expect(parseFairyLine(JSON.stringify({ type: 'text', text: 'Checking notes' }), st)).toEqual([{ kind: 'text', delta: 'Checking notes', replace: undefined }])
    expect(parseFairyLine(JSON.stringify({ type: 'text', text: '' }), st)).toEqual([])
    expect(st.text).toBe('')
    expect(parseFairyLine(JSON.stringify({ type: 'text', text: 'Partial answer' }), st)).toEqual([{ kind: 'text', delta: 'Partial answer', replace: undefined }])
    expect(
      parseFairyLine(
        JSON.stringify({ type: 'done', text: 'Lost the link to your other Mac. The work carries on there, in Fairy’s sidebar.', failed: true }),
        st,
      ),
    ).toEqual([
      {
        kind: 'done',
        sessionId: undefined,
        error: 'Lost the link to your other Mac. The work carries on there, in Fairy’s sidebar.',
      },
    ])
    expect(st.text).toBe('Partial answer')
  })

  it('tells her about the vault without the other agents’ no-commands rule, and lists fewer notes', () => {
    const notes = Array.from({ length: 300 }, (_, i) => `n${i}.md`)
    const forFairy = contextPrompt('/v', 'Week 7.md', notes, true)
    expect(forFairy).not.toContain('shell commands')
    expect(forFairy).toContain('The note open in the editor now is Week 7.md.')
    expect(forFairy.split('\n').length).toBe(152)
  })
})

describe('Fairy’s socket', () => {
  const savedLyra = process.env.LYRA_DATA_DIR
  const savedFairy = process.env.FAIRY_DATA_DIR
  afterEach(() => {
    if (savedLyra === undefined) delete process.env.LYRA_DATA_DIR
    else process.env.LYRA_DATA_DIR = savedLyra
    if (savedFairy === undefined) delete process.env.FAIRY_DATA_DIR
    else process.env.FAIRY_DATA_DIR = savedFairy
  })

  /** A stand-in for Fairy: answers each `work` with `script`, and records what came in. */
  async function fakeFairy(script: (msg: any, send: (m: object) => void) => void): Promise<{ got: any[]; dir: string; close: () => Promise<void> }> {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-'))
    delete process.env.FAIRY_DATA_DIR
    process.env.LYRA_DATA_DIR = dir
    const got: any[] = []
    const server = net.createServer((conn) => {
      let buf = ''
      conn.setEncoding('utf8')
      conn.on('data', (chunk: string) => {
        buf += chunk
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const msg = JSON.parse(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
          got.push(msg)
          script(msg, (m) => conn.write(JSON.stringify(m) + '\n'))
        }
      })
    })
    await new Promise<void>((r) => server.listen(path.join(dir, 'electron.sock'), r))
    return { got, dir, close: () => new Promise<void>((r) => server.close(() => r())) }
  }

  it('prefers FAIRY_DATA_DIR over LYRA_DATA_DIR and probes local, face, disconnected, stale and missing sockets', async () => {
    process.env.FAIRY_DATA_DIR = '/tmp/fairy-first'
    process.env.LYRA_DATA_DIR = '/tmp/lyra-second'
    expect(fairySocketPath()).toBe('/tmp/fairy-first/electron.sock')

    delete process.env.FAIRY_DATA_DIR
    process.env.LYRA_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'nofairy-probe-'))
    expect(await probeFairy()).toMatchObject({ available: false, reason: /isn’t running/ })

    let helloReply: object = { type: 'hello', name: 'Fairy', provider: 'Claude' }
    const fairy = await fakeFairy((msg, send) => {
      if (msg.type === 'hello') send(helloReply)
    })
    expect(await probeFairy()).toEqual({ available: true, remote: false, link: undefined, name: 'Fairy', provider: 'Claude' })

    helloReply = { type: 'hello', name: 'Fairy', provider: '', remote: true, link: 'connected' }
    expect(await probeFairy()).toEqual({ available: true, remote: true, link: 'connected', name: 'Fairy', provider: '' })

    helloReply = { type: 'hello', name: 'Fairy', provider: '', remote: true, link: 'unpaired' }
    expect(await probeFairy()).toMatchObject({ available: false, remote: true, link: 'unpaired', reason: /isn’t paired/ })

    helloReply = { type: 'hello', name: 'Fairy', provider: '', remote: true, link: 'changed' }
    expect(await probeFairy()).toMatchObject({ available: false, remote: true, link: 'changed', reason: /certificate changed/ })

    helloReply = { type: 'hello', name: 'Fairy', provider: '', remote: true, link: 'connecting' }
    expect(await probeFairy()).toMatchObject({ available: false, remote: true, link: 'connecting', reason: /still connecting/ })

    helloReply = { type: 'hello', name: 'Fairy', provider: '', remote: true, link: 'unreachable' }
    expect(await probeFairy()).toMatchObject({ available: false, remote: true, link: 'unreachable', reason: /can’t reach your Mac mini/ })

    await fairy.close()
    // Simulate a leftover socket file with no listener (`ECONNREFUSED`).
    const staleDir = mkdtempSync(path.join(tmpdir(), 'fairy-stale-'))
    const liveSock = path.join(staleDir, 'live.sock')
    const staleSock = path.join(staleDir, 'electron.sock')
    const staleServer = await new Promise<net.Server>((r) => {
      const s = net.createServer()
      s.listen(liveSock, () => r(s))
    })
    linkSync(liveSock, staleSock)
    await new Promise<void>((r) => staleServer.close(() => r()))
    process.env.LYRA_DATA_DIR = staleDir
    expect(fairyAvailable()).toBe(true)
    expect(await probeFairy()).toMatchObject({ available: false, reason: /isn’t running/ })

    // And a socket whose server never answers `hello` (times out).
    const silent = await fakeFairy(() => {})
    expect(await probeFairy(60)).toMatchObject({ available: false, reason: /isn’t answering/ })
    await silent.close()
  })

  it('sends the vault, the request, the context and the mode, and streams the turn', async () => {
    const fairy = await fakeFairy((msg, send) => {
      if (msg.type !== 'work') return
      send({ type: 'started', id: msg.id, chat: 'chat-7' })
      send({ type: 'text', id: msg.id, text: 'Linked.' })
      send({ type: 'done', id: msg.id, text: 'Linked.', failed: false })
    })
    expect(fairyAvailable()).toBe(true)
    const events: AgentEvent[] = []
    await new Promise<void>((done) => {
      void runFairy(req({ sessionId: 'chat-7', allowEdits: false }), '/v', 'About the vault', (e) => {
        events.push(e)
        if (e.kind === 'done' || e.kind === 'error') done()
      })
    })
    fairy.close()
    expect(fairy.got[0]).toEqual({ type: 'work', id: 'r1', folder: '/v', prompt: 'Link the eigenvalue notes', context: 'About the vault', chat: 'chat-7', mode: 'read' })
    expect(events.map((e) => e.kind)).toEqual(['session', 'text', 'done'])
  })

  it('passes Stop on, and says so when Fairy isn’t running', async () => {
    const fairy = await fakeFairy((msg, send) => {
      if (msg.type === 'work') send({ type: 'started', id: msg.id, chat: 'c' })
      if (msg.type === 'stop') send({ type: 'done', id: msg.id, text: 'Stopped.', failed: true })
    })
    const events: AgentEvent[] = []
    const finished = new Promise<void>((done) => {
      void runFairy(req(), '/v', '', (e) => {
        events.push(e)
        if (e.kind === 'session') stopFairy('r1')
        if (e.kind === 'done' || e.kind === 'error') done()
      })
    })
    await finished
    fairy.close()
    expect(fairy.got.map((m) => m.type)).toEqual(['work', 'stop'])
    expect(events.at(-1)).toMatchObject({ kind: 'done', error: 'Fairy didn’t finish' })

    process.env.LYRA_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'nofairy-'))
    expect(fairyAvailable()).toBe(false)
    const lonely: AgentEvent[] = []
    await runFairy(req(), '/v', '', (e) => lonely.push(e))
    expect(lonely).toEqual([{ kind: 'error', message: 'Fairy isn’t running on this Mac. Open Fairy, then try again.' }])
  })
})
