/**
 * Fairy, the user's own assistant (desktop-buddies/Lyra), as the Agent
 * pane's third agent.
 *
 * Fairy runs each request as a turn of one of her work sessions in the
 * vault's folder, with her own provider, file tools, sandbox and approvals;
 * the chat shows in her sidebar under the vault's name. Electron reaches her
 * through a private socket in her data folder (Lyra's
 * desktop/electron-link.mjs), one line of JSON each way: `work` and `stop`
 * in; `started`, steps, text, approvals and `done` out. Electron shows an
 * approval but can't answer it: that's done in Fairy, her companion, or on
 * the iPhone she's paired with.
 */

import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { statSync } from 'node:fs'

import type { AgentEvent, AgentRunRequest, FairyStatus } from '../shared/types.js'

/** Where Fairy listens for Electron. */
export function fairySocketPath(): string {
  const dir = process.env.FAIRY_DATA_DIR || process.env.LYRA_DATA_DIR
  if (dir) return path.join(dir, 'electron.sock')
  return path.join(os.homedir(), 'Library', 'Application Support', 'lyra-companion', 'lyra', 'electron.sock')
}

/** Whether Fairy is running with the Electron link (her socket is there). */
export function fairyAvailable(): boolean {
  try {
    return statSync(fairySocketPath()).isSocket()
  } catch {
    return false
  }
}

function remoteLinkReason(link: string): string {
  switch (link) {
    case 'unpaired':
    case 'forgotten':
      return 'Fairy on this Mac isn’t paired with your Mac mini. Pair her in Fairy, then try again.'
    case 'changed':
      return 'Your Mac mini’s Fairy certificate changed. Pair Fairy again on this Mac.'
    case 'connecting':
      return 'Fairy is still connecting to your Mac mini. Wait a moment, then try again.'
    default:
      return 'Fairy can’t reach your Mac mini. Check that Tailscale is on and Fairy is open on the Mac mini.'
  }
}

/** Asks Fairy's socket `hello` to verify she's alive and, if running as a face, paired & connected. */
export function probeFairy(timeoutMs = 1500): Promise<FairyStatus> {
  if (!fairyAvailable()) {
    return Promise.resolve({ available: false, reason: 'Fairy isn’t running on this Mac. Open Fairy, then try again.' })
  }
  return new Promise((resolve) => {
    let settled = false
    let buffer = ''
    const finish = (status: FairyStatus): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.destroy()
      resolve(status)
    }
    const timer = setTimeout(() => {
      finish({ available: false, reason: 'Fairy isn’t answering on this Mac. Restart Fairy, then try again.' })
    }, timeoutMs)
    const conn = net.createConnection(fairySocketPath(), () => {
      conn.write(`${JSON.stringify({ type: 'hello' })}\n`)
    })
    conn.setEncoding('utf8')
    conn.on('data', (chunk: string) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        let j: Record<string, any>
        try {
          j = JSON.parse(line)
        } catch {
          continue
        }
        if (j?.type !== 'hello') continue
        const remote = j.remote === true
        const link = typeof j.link === 'string' ? j.link : undefined
        if (link && link !== 'connected') {
          finish({ available: false, remote, link, reason: remoteLinkReason(link) })
          return
        }
        finish({
          available: true,
          remote,
          link,
          name: typeof j.name === 'string' ? j.name : undefined,
          provider: typeof j.provider === 'string' ? j.provider : undefined,
        })
        return
      }
    })
    conn.on('error', () => {
      finish({ available: false, reason: 'Fairy isn’t running on this Mac. Open Fairy, then try again.' })
    })
    conn.on('close', () => {
      finish({ available: false, reason: 'Fairy isn’t answering on this Mac. Restart Fairy, then try again.' })
    })
  })
}

/** Fairy's file steps that change notes. */
const WRITES = new Set(['edit', 'write', 'bring-back'])

export interface FairyState {
  /** Her reply so far: she sends the whole text each time, the pane wants what's new. */
  text: string
  chat: string | null
}

export function newFairyState(): FairyState {
  return { text: '', chat: null }
}

/** One line from Fairy's socket, as Agent pane events. */
export function parseFairyLine(line: string, state: FairyState): AgentEvent[] {
  let j: Record<string, any>
  try {
    j = JSON.parse(line)
  } catch {
    return []
  }
  const text = (next: string): AgentEvent[] => {
    if (next === state.text) return []
    const replace = !next.startsWith(state.text)
    const delta = replace ? next : next.slice(state.text.length)
    state.text = next
    return [{ kind: 'text', delta, replace: replace || undefined }]
  }
  switch (j.type) {
    case 'started':
      state.chat = typeof j.chat === 'string' ? j.chat : null
      return state.chat ? [{ kind: 'session', id: state.chat }] : []
    case 'step': {
      const row = j.row ?? {}
      if (typeof row.id !== 'string' || typeof row.tool !== 'string') return []
      const s = row.status === 'running' ? 'running' : row.status === 'failed' ? 'error' : 'done'
      return [{ kind: 'tool', id: row.id, name: row.tool, summary: String(row.summary ?? ''), state: s, writes: WRITES.has(row.tool) }]
    }
    case 'thinking':
      return [{ kind: 'thinking' }]
    case 'ping':
      return []
    case 'text':
      if (typeof j.text !== 'string') return []
      if (j.text === '') {
        state.text = ''
        return []
      }
      return text(j.text)
    case 'approval':
      return [{ kind: 'approval', id: String(j.approval ?? ''), title: String(j.title ?? 'Fairy needs your OK'), detail: j.detail ? String(j.detail) : undefined }]
    case 'approval-closed':
      return [{ kind: 'approval', id: String(j.approval ?? ''), closed: true }]
    case 'done': {
      const doneText = typeof j.text === 'string' && j.text.trim() ? j.text : ''
      const preservePartial = Boolean(j.failed && state.text.trim() && doneText && !doneText.startsWith(state.text))
      const out = doneText && !preservePartial ? text(doneText) : []
      const error = j.failed ? (preservePartial ? doneText.trim() : 'Fairy didn’t finish') : undefined
      out.push({ kind: 'done', sessionId: state.chat ?? undefined, error })
      return out
    }
    case 'error':
      return [{ kind: 'error', message: String(j.message ?? 'Fairy couldn’t start this.') }]
    default:
      return []
  }
}

const conns = new Map<string, net.Socket>()

/** Asks Fairy to run one turn, reporting through `emit` until `done` or `error`. */
export function runFairy(
  req: AgentRunRequest,
  vaultRoot: string,
  context: string,
  emit: (event: AgentEvent) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const state = newFairyState()
    let finished = false
    let settled = false
    let buffer = ''
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const end = (event?: AgentEvent): void => {
      if (finished) return
      finished = true
      conns.delete(req.runId)
      if (event) emit(event)
      conn.end()
    }
    const conn = net.createConnection(fairySocketPath(), () => {
      conn.setKeepAlive(true, 15000)
      conns.set(req.runId, conn)
      conn.write(
        JSON.stringify({
          type: 'work',
          id: req.runId,
          folder: vaultRoot,
          prompt: req.prompt,
          context,
          chat: req.sessionId ?? undefined,
          mode: req.allowEdits ? 'edit' : 'read',
        }) + '\n',
      )
      done()
    })
    conn.setEncoding('utf8')
    conn.on('data', (chunk: string) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        for (const event of parseFairyLine(line, state)) {
          if (event.kind === 'done' || event.kind === 'error') end(event)
          else emit(event)
        }
      }
    })
    conn.on('error', (err: NodeJS.ErrnoException) => {
      const message =
        err?.code === 'ECONNREFUSED' || err?.code === 'ENOENT'
          ? 'Fairy isn’t running on this Mac. Open Fairy, then try again.'
          : err?.message || 'Could not reach Fairy.'
      end({ kind: 'error', message })
      done()
    })
    conn.on('close', () => {
      // She quit part way: the work stopped with her, and the chat keeps what was done.
      end({ kind: 'error', message: 'Fairy closed the connection before finishing. What she did is in her chat.' })
      done()
    })
  })
}

export function stopFairy(runId: string): boolean {
  const conn = conns.get(runId)
  if (!conn || conn.destroyed) return false
  conn.write(JSON.stringify({ type: 'stop', id: runId }) + '\n')
  return true
}
