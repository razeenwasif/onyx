/**
 * The Agent pane's conversation: what was asked, and what Claude Code,
 * Antigravity or Fairy did and said back, built from the events main/agents.ts
 * sends. Kept outside the view so a turn keeps running (and is still there)
 * when the pane's tab isn't on screen.
 */

import { create } from 'zustand'
import type { AgentEvent, AgentId } from '@shared/types'
import { useStore } from '../store'

export interface ToolStep {
  id: string
  name: string
  summary: string
  state: 'running' | 'done' | 'error'
  detail?: string
  writes: boolean
}

/** A turn's reply: text and tool steps in the order they happened. */
export type ReplyPart = { kind: 'text'; text: string } | { kind: 'tool'; step: ToolStep }

export type Turn =
  | { role: 'user'; id: string; text: string; notePath: string | null }
  | {
      role: 'agent'
      id: string
      agent: AgentId
      parts: ReplyPart[]
      running: boolean
      thinking: boolean
      error?: string
      costUsd?: number
      denied?: string[]
      /** Fairy's questions waiting for an answer in Fairy. */
      waiting?: Array<{ id: string; title: string; detail?: string }>
    }

interface AgentState {
  agent: AgentId
  /** The CLI's session, so the next turn continues the conversation. */
  sessionId: string | null
  /** The agent the session belongs to (a session can't move between them). */
  sessionAgent: AgentId | null
  turns: Turn[]
  runId: string | null
  available: Record<AgentId, boolean> | null
  fairyReason: string | null
  fairyRemote: boolean
  /** The pane at the far right of the window, and its width. */
  open: boolean
  width: number

  toggle(open?: boolean): void
  setWidth(width: number): void
  setAgent(agent: AgentId): void
  refreshAvailable(): Promise<void>
  send(prompt: string, notePath: string | null): void
  stop(): void
  reset(): void
}

/** The narrowest the note should get beside the side panels. */
const MIN_NOTE_WIDTH = 640
/** The Agent folded the Context panel away, to bring back on close. */
let contextFolded = false

function readPane(): { open: boolean; width: number } {
  try {
    const saved = JSON.parse(localStorage.getItem('agentPane') ?? 'null') as { open?: boolean; width?: number } | null
    return { open: saved?.open === true, width: saved?.width ?? 420 }
  } catch {
    return { open: false, width: 420 }
  }
}

function savePane(pane: { open: boolean; width: number }): void {
  try {
    localStorage.setItem('agentPane', JSON.stringify(pane))
  } catch {
    /* a convenience only */
  }
}

let counter = 0
const uid = (): string => `agent-${Date.now().toString(36)}-${counter++}`

export const useAgent = create<AgentState>((set, get) => ({
  agent: 'claude',
  sessionId: null,
  sessionAgent: null,
  turns: [],
  runId: null,
  available: null,
  fairyReason: null,
  fairyRemote: false,
  open: readPane().open,
  width: readPane().width,

  toggle(open) {
    const next = open ?? !get().open
    if (next === get().open) return
    const st = useStore.getState()
    if (next) {
      // Not room for the note beside the Library, Context and Agent: the
      // Context panel folds away while the Agent is open.
      const room = window.innerWidth - (st.panelOpen('left') ? st.leftWidth : 0) - get().width - st.rightWidth
      if (st.panelOpen('right') && room < MIN_NOTE_WIDTH) {
        st.toggleRight()
        contextFolded = true
      }
      void get().refreshAvailable()
    } else if (contextFolded) {
      contextFolded = false
      if (!st.panelOpen('right')) st.toggleRight()
    }
    set({ open: next })
    savePane({ open: next, width: get().width })
  },

  setWidth(width) {
    const w = Math.round(Math.min(Math.max(width, 320), 760))
    set({ width: w })
    savePane({ open: get().open, width: w })
  },

  setAgent(agent) {
    set({ agent })
    if (agent === 'fairy') void get().refreshAvailable()
  },

  async refreshAvailable() {
    const wasNull = get().available === null
    try {
      const status = window.onyx.agent.status
        ? await window.onyx.agent.status()
        : { available: await window.onyx.agent.available(), fairy: { available: false } }
      const available = status.available
      const patch: Partial<AgentState> = {
        available,
        fairyReason: status.fairy?.available ? null : (status.fairy?.reason ?? null),
        fairyRemote: Boolean(status.fairy?.remote),
      }
      if (wasNull) {
        const preferred = useStore.getState().settings?.agents?.default
        if (preferred && available[preferred]) patch.agent = preferred
        else if (!available.claude) {
          const other = (['antigravity', 'fairy'] as AgentId[]).find((a) => available[a])
          if (other) patch.agent = other
        }
      }
      set(patch)
    } catch {
      /* ignore transient IPC failures */
    }
  },

  send(prompt, notePath) {
    const text = prompt.trim()
    if (!text || get().runId) return
    const st = get()
    const settings = useStore.getState().settings?.agents
    const runId = uid()
    const reply: Turn = { role: 'agent', id: runId, agent: st.agent, parts: [], running: true, thinking: false }
    set({
      runId,
      turns: [...st.turns, { role: 'user', id: uid(), text, notePath }, reply],
    })
    void window.onyx.agent.run({
      runId,
      agent: st.agent,
      prompt: text,
      sessionId: st.sessionAgent === st.agent ? st.sessionId : null,
      model: (st.agent === 'claude' ? settings?.claudeModel : st.agent === 'antigravity' ? settings?.antigravityModel : '') ?? '',
      notePath,
      allowEdits: settings?.allowEdits !== false,
    })
  },

  stop() {
    const runId = get().runId
    if (runId) void window.onyx.agent.stop(runId)
  },

  reset() {
    get().stop()
    set({ sessionId: null, sessionAgent: null, turns: [], runId: null })
  },
}))

const fairyWrites = new Map<string, Set<string>>()
let syncTimers: ReturnType<typeof setTimeout>[] = []

async function reloadVaultAndDocs(paths: string[]): Promise<void> {
  if (window.onyx.vault.reload) await window.onyx.vault.reload()
  const st = useStore.getState()
  await st.refreshVault()
  await st.refreshGraph()
  const touched = new Set(paths.map((p) => p.replace(/^\/+/, '').toLowerCase()))
  const allOpen = paths.some((p) => !/\.(?:md|markdown|mdx)$/i.test(p))
  for (const [rel] of st.docs) {
    if (!allOpen && touched.size > 0 && !touched.has(rel.toLowerCase()) && !touched.has((rel.split('/').pop() ?? '').toLowerCase())) {
      continue
    }
    try {
      const content = await window.onyx.file.read(rel)
      const latest = useStore.getState().docs.get(rel)
      if (!latest || content === latest.content) continue
      if (!latest.dirty) useStore.getState().setDoc(rel, content, false)
      else useStore.getState().setStatus(`"${rel}" changed on disk — your unsaved copy is still open`)
    } catch {
      /* file may not be synced yet */
    }
  }
}

function syncAfterRemoteWrite(paths: string[]): void {
  for (const timer of syncTimers) clearTimeout(timer)
  syncTimers = []
  void reloadVaultAndDocs(paths)
  for (const delay of [2500, 7000]) {
    const timer = setTimeout(() => void reloadVaultAndDocs(paths), delay)
    syncTimers.push(timer)
  }
}

/** Folds one event into the turn it belongs to. */
export function applyAgentEvent(runId: string, event: AgentEvent): void {
  const st = useAgent.getState()
  const turnEntry = st.turns.find((t) => t.role === 'agent' && t.id === runId)
  const isFairy = turnEntry?.role === 'agent' && turnEntry.agent === 'fairy'
  const turns = st.turns.map((t) => {
    if (t.role !== 'agent' || t.id !== runId) return t
    const turn = { ...t, parts: [...t.parts] }
    switch (event.kind) {
      case 'text': {
        const last = turn.parts[turn.parts.length - 1]
        if (event.replace) {
          // Fairy's whole reply so far: it takes the place of the text she'd written.
          const keep = turn.parts.filter((p) => p.kind !== 'text')
          turn.parts = [...keep, { kind: 'text', text: event.delta }]
        } else if (last?.kind === 'text') turn.parts[turn.parts.length - 1] = { kind: 'text', text: last.text + event.delta }
        else turn.parts.push({ kind: 'text', text: event.delta })
        turn.thinking = false
        break
      }
      case 'approval': {
        const waiting = (turn.waiting ?? []).filter((w) => w.id !== event.id)
        turn.waiting = event.closed ? waiting : [...waiting, { id: event.id, title: event.title ?? 'Fairy needs your OK', detail: event.detail }]
        break
      }
      case 'thinking':
        turn.thinking = true
        break
      case 'tool': {
        const { kind: _k, ...step } = event
        const i = turn.parts.findIndex((p) => p.kind === 'tool' && p.step.id === step.id)
        if (i >= 0) turn.parts[i] = { kind: 'tool', step }
        else turn.parts.push({ kind: 'tool', step })
        turn.thinking = false
        break
      }
      case 'done':
        turn.running = false
        turn.thinking = false
        turn.waiting = undefined
        turn.error = event.error
        turn.costUsd = event.costUsd
        turn.denied = event.denied
        break
      case 'error':
        turn.running = false
        turn.thinking = false
        turn.waiting = undefined
        turn.error = event.message
        break
    }
    return turn
  })
  const patch: Partial<AgentState> = { turns }
  if (event.kind === 'session' && turnEntry?.role === 'agent') {
    Object.assign(patch, { sessionId: event.id, sessionAgent: turnEntry.agent })
  }
  if (event.kind === 'done' && event.sessionId && turnEntry?.role === 'agent') {
    Object.assign(patch, { sessionId: event.sessionId, sessionAgent: turnEntry.agent })
  }
  if ((event.kind === 'done' || event.kind === 'error') && st.runId === runId) patch.runId = null
  useAgent.setState(patch)
  // A note the agent wrote: pick up the change now rather than at the next poll.
  if (event.kind === 'tool' && event.writes && event.state === 'done') {
    void useStore.getState().refreshVault()
    if (isFairy && event.summary) {
      let set = fairyWrites.get(runId)
      if (!set) fairyWrites.set(runId, (set = new Set()))
      set.add(event.summary)
    }
  }
  if (event.kind === 'done') {
    const paths = [...(fairyWrites.get(runId) ?? [])]
    fairyWrites.delete(runId)
    if (isFairy && paths.length > 0) syncAfterRemoteWrite(paths)
  }
  if (event.kind === 'error') {
    fairyWrites.delete(runId)
    if (isFairy) void useAgent.getState().refreshAvailable()
  }
}

let listening = false

/** Starts routing agent events into the store (once). */
export function listenForAgents(): void {
  if (listening) return
  listening = true
  window.onyx.agent.onEvent(applyAgentEvent)
  window.addEventListener('focus', () => {
    if (useAgent.getState().open) void useAgent.getState().refreshAvailable()
  })
  void useAgent.getState().refreshAvailable()
}
