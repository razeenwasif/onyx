/**
 * The only bridge between the renderer and Node. Everything the UI can do to
 * the filesystem is enumerated here; the main process re-validates every path.
 */

import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEvent,
  AgentId,
  AgentRunRequest,
  AgentStatus,
  DeviceLinkState,
  AppSettings,
  Backlink,
  BacklinkRef,
  CalEvent,
  DriveFile,
  GTask,
  GoogleStatus,
  GraphData,
  NoteMeta,
  OpenTask,
  ScribeHit,
  ScribePage,
  SearchHit,
  VaultSnapshot,
} from '../shared/types.js'

type Unsubscribe = () => void

function on(channel: string, fn: (...args: any[]) => void): Unsubscribe {
  const listener = (_e: Electron.IpcRendererEvent, ...args: any[]): void => fn(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export const api = {
  app: {
    info: (): Promise<{ platform: string; version: string; dark: boolean }> =>
      ipcRenderer.invoke('app:info'),
    onMenuCommand: (fn: (id: string) => void): Unsubscribe => on('menu:command', fn),
  },

  /** Electron and the embedded Scribe (macOS), and switching between them. */
  apps: {
    info: (): Promise<{ available: boolean; current: 'electron' | 'scribe' }> =>
      ipcRenderer.invoke('apps:info'),
    switchTo: (id: 'electron' | 'scribe'): Promise<void> => ipcRenderer.invoke('apps:switch', id),
    onChanged: (fn: (id: 'electron' | 'scribe') => void): Unsubscribe => on('apps:changed', fn),
    /** Scribe pages matching a search (empty when Scribe isn't available). */
    scribeSearch: (query: string): Promise<ScribeHit[]> => ipcRenderer.invoke('apps:scribe-search', query),
    /** Open a Scribe page and switch to Scribe. */
    scribeOpen: (pagePath: string): Promise<void> => ipcRenderer.invoke('apps:scribe-open', pagePath),
    /** Every Scribe page with its id and the links on it (empty without Scribe). */
    scribePages: (): Promise<ScribePage[]> => ipcRenderer.invoke('apps:scribe-pages'),
    /** Open the page (or area) a `scribe:` link target names; false without Scribe. */
    scribeOpenLink: (target: string): Promise<boolean> => ipcRenderer.invoke('apps:scribe-open-link', target),
    /** A PNG (base64) of the page or area a `scribe:` link names, for its card in a note. */
    scribeCard: (target: string, pixels: number): Promise<string | null> =>
      ipcRenderer.invoke('apps:scribe-card', target, pixels),
    /** Scribe's pages or their links changed; ask scribePages again. */
    onScribePagesChanged: (fn: () => void): Unsubscribe => on('apps:scribe-pages-changed', fn),
    /** Scribe asked to open a note (vault-relative path). */
    onOpenNote: (fn: (rel: string) => void): Unsubscribe => on('apps:open-note', fn),
  },

  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
    set: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:set', patch),
  },

  vault: {
    current: (): Promise<{ root: string; name: string; watchMode: string } | null> =>
      ipcRenderer.invoke('vault:current'),
    reload: (): Promise<{ notes: number; cachedBytes: number }> =>
      ipcRenderer.invoke('vault:reload'),
    pick: (): Promise<{ root: string; name: string } | null> => ipcRenderer.invoke('vault:pick'),
    open: (root: string): Promise<{ root: string; name: string }> =>
      ipcRenderer.invoke('vault:open', root),
    snapshot: (): Promise<VaultSnapshot> => ipcRenderer.invoke('vault:snapshot'),
    graph: (): Promise<GraphData> => ipcRenderer.invoke('vault:graph'),
    tags: (): Promise<Array<{ tag: string; count: number }>> => ipcRenderer.invoke('vault:tags'),
    backlinks: (rel: string): Promise<BacklinkRef[]> =>
      ipcRenderer.invoke('vault:backlinks', rel),
    resolve: (target: string, from?: string): Promise<string | null> =>
      ipcRenderer.invoke('vault:resolve', target, from),
    resolveFile: (target: string): Promise<string | null> =>
      ipcRenderer.invoke('vault:resolve-file', target),
    onChanged: (fn: (kind: 'add' | 'change' | 'unlink', rel: string) => void): Unsubscribe =>
      on('vault:changed', fn),
    onSettled: (fn: () => void): Unsubscribe => on('vault:settled', fn),
  },

  file: {
    read: (rel: string): Promise<string> => ipcRenderer.invoke('file:read', rel),
    readBinary: (rel: string): Promise<string> => ipcRenderer.invoke('file:read-binary', rel),
    write: (rel: string, content: string): Promise<NoteMeta | null> =>
      ipcRenderer.invoke('file:write', rel, content),
    create: (rel: string, content = ''): Promise<string> =>
      ipcRenderer.invoke('file:create', rel, content),
    mkdir: (rel: string): Promise<void> => ipcRenderer.invoke('file:mkdir', rel),
    rename: (from: string, to: string): Promise<string[]> =>
      ipcRenderer.invoke('file:rename', from, to),
    remove: (rel: string): Promise<void> => ipcRenderer.invoke('file:delete', rel),
    exists: (rel: string): Promise<boolean> => ipcRenderer.invoke('file:exists', rel),
    reveal: (rel: string): Promise<void> => ipcRenderer.invoke('file:reveal', rel),
    openExternal: (rel: string): Promise<string> => ipcRenderer.invoke('file:open-external', rel),
  },

  url: {
    open: (url: string): Promise<void> => ipcRenderer.invoke('url:open', url),
  },

  search: {
    query: (q: string): Promise<SearchHit[]> => ipcRenderer.invoke('search:query', q),
    unlinked: (rel: string): Promise<Backlink[]> => ipcRenderer.invoke('search:unlinked', rel),
    /** Notes linking to `rel`, with the lines the links are on. */
    linked: (rel: string): Promise<Backlink[]> => ipcRenderer.invoke('search:linked', rel),
    /** Open `- [ ]` tasks across the vault, most recently edited notes first. */
    tasks: (): Promise<OpenTask[]> => ipcRenderer.invoke('search:tasks'),
  },

  google: {
    status: (): Promise<GoogleStatus> => ipcRenderer.invoke('google:status'),
    connect: (): Promise<GoogleStatus> => ipcRenderer.invoke('google:connect'),
    disconnect: (): Promise<void> => ipcRenderer.invoke('google:disconnect'),
    events: (year: number, month: number): Promise<CalEvent[]> =>
      ipcRenderer.invoke('google:events', year, month),
    createEvent: (date: string, summary: string): Promise<CalEvent> =>
      ipcRenderer.invoke('google:create-event', date, summary),
    deleteEvent: (calendarId: string, eventId: string): Promise<void> =>
      ipcRenderer.invoke('google:delete-event', calendarId, eventId),
    tasks: (): Promise<GTask[]> => ipcRenderer.invoke('google:tasks'),
    setTaskCompleted: (listId: string, taskId: string, done: boolean): Promise<void> =>
      ipcRenderer.invoke('google:task-completed', listId, taskId, done),
    createTask: (title: string, listId?: string): Promise<GTask> =>
      ipcRenderer.invoke('google:create-task', title, listId),
    deleteTask: (listId: string, taskId: string): Promise<void> =>
      ipcRenderer.invoke('google:delete-task', listId, taskId),
  },

  drive: {
    list: (folderId?: string): Promise<DriveFile[]> => ipcRenderer.invoke('drive:list', folderId),
    search: (term: string): Promise<DriveFile[]> => ipcRenderer.invoke('drive:search', term),
    info: (fileId: string): Promise<DriveFile> => ipcRenderer.invoke('drive:info', fileId),
    read: (fileId: string): Promise<string> => ipcRenderer.invoke('drive:read', fileId),
    write: (fileId: string, content: string, mime?: string): Promise<void> =>
      ipcRenderer.invoke('drive:write', fileId, content, mime),
    openExternal: (fileId: string): Promise<string> =>
      ipcRenderer.invoke('drive:open-external', fileId),
    createFolder: (name: string, parentId?: string): Promise<DriveFile> =>
      ipcRenderer.invoke('drive:create-folder', name, parentId),
    trash: (fileId: string): Promise<void> => ipcRenderer.invoke('drive:trash', fileId),
    uploadNote: (rel: string, parentId?: string): Promise<DriveFile> =>
      ipcRenderer.invoke('drive:upload-note', rel, parentId),
    importFile: (fileId: string, rel: string): Promise<string> =>
      ipcRenderer.invoke('drive:import', fileId, rel),
  },

  /** Claude Code, Antigravity and Fairy, working on the vault (main/agents.ts). */
  agent: {
    available: (): Promise<Record<AgentId, boolean>> => ipcRenderer.invoke('agent:available'),
    status: (): Promise<AgentStatus> => ipcRenderer.invoke('agent:status'),
    run: (req: AgentRunRequest): Promise<void> => ipcRenderer.invoke('agent:run', req),
    stop: (runId: string): Promise<void> => ipcRenderer.invoke('agent:stop', runId),
    onEvent: (fn: (runId: string, event: AgentEvent) => void): Unsubscribe => on('agent:event', fn),
  },
  /** The iPad and iPhone's way to the Agent over Tailscale (main/phone-link.ts). */
  link: {
    state: (): Promise<DeviceLinkState | null> => ipcRenderer.invoke('link:state'),
    enable: (on: boolean): Promise<DeviceLinkState> => ipcRenderer.invoke('link:enable', on),
    pair: (): Promise<{ url: string; minutes: number }> => ipcRenderer.invoke('link:pair'),
    forget: (id: string): Promise<DeviceLinkState> => ipcRenderer.invoke('link:forget', id),
    onChange: (fn: (state: DeviceLinkState) => void): Unsubscribe => on('link:changed', fn),
  },
  ai: {
    models: (): Promise<string[]> => ipcRenderer.invoke('ai:models'),
    chat: (
      id: string,
      messages: Array<{ role: string; content: string }>,
      opts?: { notePath?: string; model?: string },
    ): Promise<void> => ipcRenderer.invoke('ai:chat', id, messages, opts ?? {}),
    summarize: (id: string, rel: string): Promise<void> =>
      ipcRenderer.invoke('ai:summarize', id, rel),
    rewrite: (selection: string, instruction: string): Promise<string> =>
      ipcRenderer.invoke('ai:rewrite', selection, instruction),
    ask: (id: string, question: string): Promise<unknown> => ipcRenderer.invoke('ai:ask', id, question),
    buildRag: (id: string): Promise<{ embedded: number; total: number }> =>
      ipcRenderer.invoke('ai:rag-build', id),
    complete: (before: string, after: string): Promise<string> =>
      ipcRenderer.invoke('ai:complete', before, after),
    cancel: (id: string): Promise<void> => ipcRenderer.invoke('ai:cancel', id),
    onChunk: (
      fn: (id: string, chunk: { content: string; thinking: string; done: boolean }) => void,
    ): Unsubscribe => on('ai:chunk', fn),
    onDone: (fn: (id: string, error: string | null) => void): Unsubscribe => on('ai:done', fn),
    onSources: (fn: (id: string, hits: unknown[]) => void): Unsubscribe => on('ai:sources', fn),
    onProgress: (fn: (id: string, p: { done: number; total: number }) => void): Unsubscribe =>
      on('ai:progress', fn),
  },
}

export type OnyxApi = typeof api

contextBridge.exposeInMainWorld('onyx', api)
