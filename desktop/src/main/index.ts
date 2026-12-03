/**
 * Electron main process: window lifecycle, the application menu, and every IPC
 * handler the renderer uses to reach the vault, the filesystem and Ollama.
 *
 * The renderer runs with `contextIsolation` and no Node integration; all
 * filesystem access is funnelled through the handlers below, which refuse any
 * path outside the open vault.
 */

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, screen, shell } from 'electron'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promises as fs } from 'node:fs'

import { Vault, defaultVaultPath, isMarkdown } from './vault.js'
import { SettingsStore, configDir } from './settings.js'
import { linkedMentions, openTasks, search, unlinkedMentions } from './search.js'
import {
  RagIndex,
  askPrompt,
  chatStream,
  completionPrompt,
  contextMessage,
  generate,
  listModels,
  rewritePrompt,
  summarizePrompt,
  ONYX_SYSTEM_PROMPT,
  type ChatMessage,
} from './ai.js'
import { fairyStatus, findAgent, runAgent, stopAgent, stopAllAgents } from './agents.js'
import { PhoneLink } from './phone-link.js'
import { syncAgenda } from './agenda.js'
import * as drive from './drive.js'
import * as google from './google.js'
import { SCOPES } from './google.js'
import { isPackaged } from './packaged.js'
import {
  applyMenu,
  attachScribe,
  currentApp,
  initScribe,
  openScribeLink,
  scribeCard,
  openScribePage,
  refreshScribePages,
  scribeAvailable,
  scribePages,
  searchScribe,
  setScribeVault,
  snapshotScribe,
  switchApp,
  windowMenu,
  type AppId,
} from './scribe.js'
import type { AgentId, AgentRunRequest, AgentStatus, AppSettings, BacklinkRef } from '../shared/types.js'
import { graphWithScribe, scribeBacklinks } from './scribe-links.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isDev = !isPackaged

// Pin Chromium's profile (caches, web storage) to the folder it used before the
// app was renamed from Onyx. Electron named that folder after the npm package,
// `onyx-desktop`; keeping it means nothing moves on upgrade, and the profile
// stays out of the settings folder (`onyx`, see settings.ts) and out of the
// generic `Electron` folder unnamed Electron apps share.
app.setPath('userData', path.join(app.getPath('appData'), 'onyx-desktop'))

let win: BrowserWindow | null = null
let vault: Vault | null = null
let rag: RagIndex | null = null
const settings = new SettingsStore()
/** In-flight AI streams, keyed by the renderer's request id. */
const aiStreams = new Map<string, AbortController>()

function send(channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// ---------------------------------------------------------------- window

/**
 * The app icon. Packaged builds get it from `extraResources`; a dev run reads
 * it straight out of `build/`. Linux window managers use this for the taskbar
 * entry, so it's worth setting even though the installers set it too.
 */
function iconPath(): string {
  return isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../build/icon.png')
}

/**
 * The saved window geometry, sanity-checked against the displays that actually
 * exist right now. A window restored onto a monitor that has since been
 * unplugged would open off-screen, so anything not intersecting a work area
 * falls back to a centred default.
 */
function restoredBounds(): Electron.BrowserWindowConstructorOptions {
  const saved = settings.get().window
  const primary = screen.getPrimaryDisplay().workArea
  const width = Math.max(700, Math.min(saved.width, primary.width))
  const height = Math.max(480, Math.min(saved.height, primary.height))
  if (saved.x === undefined || saved.y === undefined) return { width, height }

  const box = { x: saved.x, y: saved.y, width, height }
  const area = screen.getDisplayMatching(box).workArea
  const onScreen =
    box.x < area.x + area.width &&
    box.x + box.width > area.x &&
    box.y < area.y + area.height &&
    box.y + box.height > area.y
  return onScreen ? box : { width, height }
}

/** Remember size, position and maximized state; debounced, drags are noisy. */
function trackWindowState(window: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null
  const save = (): void => {
    if (window.isDestroyed()) return
    // `getNormalBounds` reports the un-maximized geometry, which is what we
    // want to restore to when the user un-maximizes later.
    const b = window.getNormalBounds()
    settings.update({
      window: {
        width: b.width,
        height: b.height,
        x: b.x,
        y: b.y,
        maximized: window.isMaximized(),
      },
    })
  }
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, 400)
  }
  window.on('resize', schedule)
  window.on('move', schedule)
  window.on('maximize', save)
  window.on('unmaximize', save)
  window.on('close', () => {
    if (timer) clearTimeout(timer)
    save()
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    ...restoredBounds(),
    icon: iconPath(),
    minWidth: 700,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#1e1e24',
    // macOS: no title bar and no traffic lights — the window is moved by
    // dragging the tab bar or ribbon (`-webkit-app-region` in app.css), and
    // closed / minimized / zoomed from the menu and its shortcuts.
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    webPreferences: {
      // ESM preload (`.mjs`) — the package is `"type": "module"`, so
      // electron-vite emits the preload bundle with that extension.
      preload: path.join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true,
    },
  })

  if (process.platform === 'darwin') {
    win.setWindowButtonVisibility(false)
    // AppKit puts the buttons back when the window leaves full screen.
    win.on('leave-full-screen', () => win?.setWindowButtonVisibility(false))
  }
  if (settings.get().window.maximized) win.maximize()
  trackWindowState(win)
  attachScribe(win)

  win.on('ready-to-show', () => {
    win?.show()
    // Reopen in whichever app was on screen last.
    if (settings.get().activeApp === 'scribe') switchApp('scribe')
    // Dev/CI aid: ONYX_CAPTURE=/path/shot.png renders, screenshots, and quits.
    if (process.env.ONYX_CAPTURE) captureAndQuit(process.env.ONYX_CAPTURE)
  })
  win.on('closed', () => {
    win = null
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Screenshot the window after it settles, then exit. Driven by `ONYX_CAPTURE`
 * so a build machine can prove the UI actually renders. `ONYX_CAPTURE_CMD`
 * runs a renderer command (e.g. `graph:open`) first, and `ONYX_CAPTURE_DELAY`
 * overrides how long to wait.
 */
function captureAndQuit(target: string): void {
  const delay = Number(process.env.ONYX_CAPTURE_DELAY ?? 3500)
  const commands = (process.env.ONYX_CAPTURE_CMD ?? '').split(',').filter(Boolean)
  commands.forEach((cmd, i) => {
    setTimeout(() => send('menu:command', cmd), Math.min(1200 + i * 800, delay - 400))
  })
  setTimeout(() => {
    // Scribe's native view sits over the web contents, which is all
    // capturePage can see, so it renders itself.
    if (currentApp() === 'scribe') {
      snapshotScribe(target)
      app.quit()
      return
    }
    void win?.webContents
      .capturePage()
      .then((img) => fs.writeFile(target, img.toPNG()))
      .catch(() => undefined)
      .finally(() => app.quit())
  }, delay)
}

/**
 * Electron's menu bar. Accelerators just forward a command id; the renderer
 * owns the commands. While Scribe is on screen the menu bar is Scribe's
 * instead (scribe.ts swaps them).
 */
function electronMenu(): Electron.Menu {
  const cmd = (id: string) => () => send('menu:command', id)
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New note', accelerator: 'CmdOrCtrl+N', click: cmd('file:new') },
        { label: 'New folder', click: cmd('file:new-folder') },
        { label: 'Open vault…', accelerator: 'CmdOrCtrl+Shift+O', click: cmd('vault:open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: cmd('file:save') },
        { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: cmd('tab:close') },
        { type: 'separator' },
        isMac ? { role: 'close' as const } : { role: 'quit' as const },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Command palette', accelerator: 'CmdOrCtrl+P', click: cmd('palette:open') },
        { label: 'Quick switcher', accelerator: 'CmdOrCtrl+O', click: cmd('switcher:open') },
        { label: 'Search', accelerator: 'CmdOrCtrl+Shift+F', click: cmd('search:open') },
        { type: 'separator' },
        { label: 'Graph view', accelerator: 'CmdOrCtrl+G', click: cmd('graph:open') },
        { label: 'Local graph', accelerator: 'CmdOrCtrl+Shift+G', click: cmd('graph:local') },
        { label: 'Canvas', click: cmd('canvas:new') },
        { type: 'separator' },
        { label: 'Toggle left sidebar', accelerator: 'CmdOrCtrl+B', click: cmd('sidebar:left') },
        { label: 'Toggle right sidebar', accelerator: 'CmdOrCtrl+Alt+B', click: cmd('sidebar:right') },
        { label: 'Toggle reading view', accelerator: 'CmdOrCtrl+E', click: cmd('editor:toggle-mode') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    windowMenu(),
    {
      role: 'help',
      submenu: [
        { label: 'Electron help', click: () => void shell.openExternal('https://github.com/') },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: cmd('settings:open') },
      ],
    },
  ]
  return Menu.buildFromTemplate(template)
}

// ----------------------------------------------------------------- vault

async function openVault(root: string): Promise<AppSettings['lastVault']> {
  await vault?.close()
  vault = new Vault(root)
  await fs.mkdir(root, { recursive: true })
  await vault.load()
  vault.watch(settings.get().watchMode)
  vault.on('change', (kind, rel) => send('vault:changed', kind, rel))
  vault.on('settled', () => send('vault:settled'))
  rag = new RagIndex(vault)
  await rag.load(settings.get().ai.embedModel)
  setScribeVault(root)
  settings.rememberVault(root)
  return root
}

function requireVault(): Vault {
  if (!vault) throw new Error('no vault is open')
  return vault
}

/** Reject any renderer-supplied path that escapes the vault. */
function safeRel(rel: string): string {
  const v = requireVault()
  const abs = path.resolve(v.root, rel)
  if (!v.contains(abs)) throw new Error(`path outside the vault: ${rel}`)
  return v.rel(abs)
}

// ------------------------------------------------------------------- IPC

function registerIpc(): void {
  ipcMain.handle('app:info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    dark: nativeTheme.shouldUseDarkColors,
  }))

  ipcMain.handle('apps:info', () => ({ available: scribeAvailable(), current: currentApp() }))
  ipcMain.handle('apps:switch', (_e, id: AppId) => switchApp(id))
  ipcMain.handle('apps:scribe-search', (_e, query: string) => searchScribe(query))
  ipcMain.handle('apps:scribe-open', (_e, pagePath: string) => openScribePage(pagePath))
  ipcMain.handle('apps:scribe-pages', () => {
    refreshScribePages()
    return scribePages()
  })
  ipcMain.handle('apps:scribe-open-link', (_e, target: string) => openScribeLink(target))
  ipcMain.handle('apps:scribe-card', (_e, target: string, pixels: number) => scribeCard(target, pixels))

  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:set', (_e, patch: Partial<AppSettings>) => settings.update(patch))

  ipcMain.handle('vault:current', () =>
    vault ? { root: vault.root, name: vault.name, watchMode: vault.watchMode } : null,
  )

  /** Re-scan from disk — the escape hatch when the watcher can't see changes. */
  ipcMain.handle('vault:reload', async () => {
    const v = requireVault()
    await v.load()
    return { notes: v.notes.size, cachedBytes: v.cachedBytes }
  })

  ipcMain.handle('vault:pick', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Open vault',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (res.canceled || !res.filePaths[0]) return null
    await openVault(res.filePaths[0])
    return { root: vault!.root, name: vault!.name }
  })

  ipcMain.handle('vault:open', async (_e, root: string) => {
    await openVault(root)
    return { root: vault!.root, name: vault!.name }
  })

  ipcMain.handle('vault:snapshot', () => {
    const v = requireVault()
    return {
      root: v.root,
      name: v.name,
      tree: v.tree(),
      notes: [...v.notes.values()],
      attachments: [...v.files],
    }
  })

  ipcMain.handle('vault:graph', () => {
    const v = requireVault()
    return graphWithScribe(v.graph(), v.notes, (t, f) => v.resolve(t, f), scribePages())
  })
  ipcMain.handle('vault:tags', () => requireVault().tags())
  ipcMain.handle('vault:backlinks', (_e, rel: string) => {
    const v = requireVault()
    const note = safeRel(rel)
    const notes: BacklinkRef[] = v.backlinks(note).map((p) => ({ path: p, title: v.notes.get(p)?.title ?? p }))
    return [...notes, ...scribeBacklinks(note, (t, f) => v.resolve(t, f), scribePages())]
  })
  ipcMain.handle('vault:resolve', (_e, target: string, from?: string) =>
    requireVault().resolve(target, from),
  )
  ipcMain.handle('vault:resolve-file', (_e, target: string) => requireVault().resolveFile(target))

  ipcMain.handle('file:read', (_e, rel: string) => requireVault().read(safeRel(rel)))
  ipcMain.handle('file:read-binary', async (_e, rel: string) => {
    const v = requireVault()
    const buf = await fs.readFile(v.abs(safeRel(rel)))
    return buf.toString('base64')
  })
  ipcMain.handle('file:write', (_e, rel: string, content: string) =>
    requireVault().write(safeRel(rel), content),
  )
  ipcMain.handle('file:create', async (_e, rel: string, content: string) => {
    const v = requireVault()
    const target = safeRel(rel)
    await v.create(target, content)
    return target
  })
  ipcMain.handle('file:mkdir', (_e, rel: string) => requireVault().mkdir(safeRel(rel)))
  ipcMain.handle('file:rename', (_e, from: string, to: string) =>
    requireVault().rename(safeRel(from), safeRel(to)),
  )
  ipcMain.handle('file:delete', (_e, rel: string) =>
    requireVault().remove(safeRel(rel), async (abs) => {
      const err = await shell.trashItem(abs).then(
        () => null,
        (e: Error) => e,
      )
      if (err) await fs.rm(abs, { recursive: true, force: true })
    }),
  )
  ipcMain.handle('file:exists', async (_e, rel: string) => {
    try {
      await fs.access(requireVault().abs(safeRel(rel)))
      return true
    } catch {
      return false
    }
  })
  ipcMain.handle('file:reveal', (_e, rel: string) => {
    shell.showItemInFolder(requireVault().abs(safeRel(rel)))
  })
  ipcMain.handle('file:open-external', (_e, rel: string) =>
    shell.openPath(requireVault().abs(safeRel(rel))),
  )
  ipcMain.handle('url:open', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
    return null
  })

  ipcMain.handle('search:query', (_e, q: string) => search(requireVault(), q))
  ipcMain.handle('search:tasks', () => openTasks(requireVault()))
  ipcMain.handle('search:linked', (_e, rel: string) => linkedMentions(requireVault(), safeRel(rel)))
  ipcMain.handle('search:unlinked', (_e, rel: string) =>
    unlinkedMentions(requireVault(), safeRel(rel)),
  )

  // --------------------------------------------------------------- Drive

  ipcMain.handle('drive:list', (_e, folderId?: string) => drive.listFolder(creds(), folderId))
  ipcMain.handle('drive:search', (_e, term: string) => drive.searchFiles(creds(), term))
  ipcMain.handle('drive:info', (_e, fileId: string) => drive.fileInfo(creds(), fileId))
  ipcMain.handle('drive:read', (_e, fileId: string) => drive.downloadText(creds(), fileId))
  ipcMain.handle('drive:write', (_e, fileId: string, content: string, mime?: string) =>
    drive.updateText(creds(), fileId, content, mime),
  )
  ipcMain.handle('drive:open-external', async (_e, fileId: string) =>
    drive.openExternally(creds(), await drive.fileInfo(creds(), fileId)),
  )
  ipcMain.handle('drive:create-folder', (_e, name: string, parentId?: string) =>
    drive.createFolder(creds(), name, parentId),
  )
  ipcMain.handle('drive:trash', (_e, fileId: string) => drive.trashFile(creds(), fileId))

  /** Upload an open vault note to Drive as a new file. */
  ipcMain.handle('drive:upload-note', async (_e, rel: string, parentId?: string) => {
    const v = requireVault()
    const target = safeRel(rel)
    const content = await v.read(target)
    const name = target.split('/').pop() ?? target
    return drive.createFile(creds(), name, content, parentId, drive.mimeForName(name))
  })

  /** Save a Drive text file into the vault as a note. */
  ipcMain.handle('drive:import', async (_e, fileId: string, rel: string) => {
    const v = requireVault()
    const content = await drive.downloadText(creds(), fileId)
    const target = safeRel(rel)
    await v.write(target, content)
    return target
  })

  // ------------------------------------------------------------------ AI

  // -------------------------------------------------------------- Google

  const creds = (): google.GoogleCredentials =>
    google.resolveCredentials(settings.get().google)

  // The iPad's Today reads the agenda the Mac writes into the vault
  // (agenda.ts): on start, every ten minutes, and after any change here.
  let agendaRunning = false
  const shareAgenda = async (): Promise<void> => {
    const g = settings.get().google
    if (!vault || agendaRunning || (!g.syncCalendar && !g.syncTasks)) return
    agendaRunning = true
    try {
      await syncAgenda(vault, creds(), { calendar: g.syncCalendar, tasks: g.syncTasks })
    } catch {
      /* offline, or signed out: try again next time */
    } finally {
      agendaRunning = false
    }
  }
  const afterChange = <T>(p: Promise<T>): Promise<T> => p.then((v) => (void shareAgenda(), v))
  setTimeout(() => void shareAgenda(), 15_000)
  setInterval(() => void shareAgenda(), 10 * 60_000)

  ipcMain.handle('google:status', async () => {
    const c = creds()
    const token = await google.loadToken()
    return { connected: Boolean(token?.access_token), source: c.source, scope: token?.scope ?? '' }
  })
  ipcMain.handle('google:connect', async () => {
    await google.runConsentFlow(creds())
    void shareAgenda()
    return { connected: true, source: creds().source, scope: SCOPES }
  })
  ipcMain.handle('google:disconnect', () => google.clearToken())
  ipcMain.handle('google:events', (_e, year: number, month: number) =>
    google.fetchMonth(creds(), year, month),
  )
  ipcMain.handle('google:create-event', (_e, date: string, summary: string) =>
    afterChange(google.createEvent(creds(), date, summary)),
  )
  ipcMain.handle('google:delete-event', (_e, calendarId: string, eventId: string) =>
    afterChange(google.deleteEvent(creds(), calendarId, eventId)),
  )
  ipcMain.handle('google:tasks', () => google.fetchTasks(creds()))
  ipcMain.handle('google:task-completed', (_e, listId: string, taskId: string, done: boolean) =>
    afterChange(google.setTaskCompleted(creds(), listId, taskId, done)),
  )
  ipcMain.handle('google:create-task', async (_e, title: string, listId?: string) =>
    afterChange(google.createTask(creds(), listId ?? (await google.defaultTaskList(creds())), title)),
  )
  ipcMain.handle('google:delete-task', (_e, listId: string, taskId: string) =>
    afterChange(google.deleteTask(creds(), listId, taskId)),
  )

  // ------------------------------------------------------------------ AI

  ipcMain.handle('ai:models', () => listModels(settings.get().ai.host))

  ipcMain.handle(
    'ai:chat',
    async (
      _e,
      id: string,
      messages: ChatMessage[],
      opts: { notePath?: string; model?: string } = {},
    ) => {
      const cfg = settings.get().ai
      const ctrl = new AbortController()
      aiStreams.set(id, ctrl)
      const full: ChatMessage[] = [{ role: 'system', content: ONYX_SYSTEM_PROMPT }]
      if (opts.notePath && vault) {
        try {
          full.push(contextMessage(opts.notePath, await vault.read(safeRel(opts.notePath))))
        } catch {
          /* note vanished — carry on without context */
        }
      }
      full.push(...messages)
      try {
        await chatStream(cfg.host, opts.model ?? cfg.model, full, ctrl.signal, (c) =>
          send('ai:chunk', id, c),
        )
        send('ai:done', id, null)
      } catch (e) {
        send('ai:done', id, (e as Error).message)
      } finally {
        aiStreams.delete(id)
      }
    },
  )

  // ------------------------------------------------------------ agents

  ipcMain.handle('agent:available', () => agentsAvailable())
  ipcMain.handle('agent:status', () => agentsStatus())
  ipcMain.handle('agent:run', async (_e, req: AgentRunRequest) => {
    if (!vault) {
      send('agent:event', req.runId, { kind: 'error', message: 'Open a vault first.' })
      return
    }
    await runAgent(req, vault.root, recentNotes(), (event) => send('agent:event', req.runId, event))
  })
  ipcMain.handle('agent:stop', (_e, runId: string) => stopAgent(runId))

  // The iPad and iPhone's way to the Agent, over Tailscale (phone-link.ts).
  ipcMain.handle('link:state', () => link?.state() ?? null)
  ipcMain.handle('link:enable', (_e, on: boolean) => link?.setEnabled(on === true))
  ipcMain.handle('link:pair', () => link?.pair())
  ipcMain.handle('link:forget', (_e, id: string) => link?.forget(String(id)))

  ipcMain.handle('ai:cancel', (_e, id: string) => {
    aiStreams.get(id)?.abort()
    aiStreams.delete(id)
  })

  ipcMain.handle('ai:summarize', async (_e, id: string, rel: string) => {
    const cfg = settings.get().ai
    const content = await requireVault().read(safeRel(rel))
    const ctrl = new AbortController()
    aiStreams.set(id, ctrl)
    try {
      await chatStream(cfg.host, cfg.model, summarizePrompt(content), ctrl.signal, (c) =>
        send('ai:chunk', id, c),
      )
      send('ai:done', id, null)
    } catch (e) {
      send('ai:done', id, (e as Error).message)
    } finally {
      aiStreams.delete(id)
    }
  })

  ipcMain.handle('ai:rewrite', async (_e, selection: string, instruction: string) => {
    const cfg = settings.get().ai
    const ctrl = new AbortController()
    let out = ''
    await chatStream(cfg.host, cfg.model, rewritePrompt(selection, instruction), ctrl.signal, (c) => {
      out += c.content
    })
    return out.trim()
  })

  ipcMain.handle('ai:rag-build', async (_e, id: string) => {
    const cfg = settings.get().ai
    const index = rag ?? (rag = new RagIndex(requireVault()))
    await index.load(cfg.embedModel)
    return index.build(cfg.host, cfg.embedModel, (done, total) =>
      send('ai:progress', id, { done, total }),
    )
  })

  ipcMain.handle('ai:ask', async (_e, id: string, question: string) => {
    const cfg = settings.get().ai
    const index = rag ?? (rag = new RagIndex(requireVault()))
    if (!index.size) await index.load(cfg.embedModel)
    const hits = await index.query(cfg.host, cfg.embedModel, question)
    send('ai:sources', id, hits)
    const ctrl = new AbortController()
    aiStreams.set(id, ctrl)
    try {
      await chatStream(cfg.host, cfg.model, askPrompt(question, hits), ctrl.signal, (c) =>
        send('ai:chunk', id, c),
      )
      send('ai:done', id, null)
    } catch (e) {
      send('ai:done', id, (e as Error).message)
    } finally {
      aiStreams.delete(id)
    }
    return hits
  })

  ipcMain.handle('ai:complete', async (_e, before: string, after: string) => {
    const cfg = settings.get().ai
    if (!cfg.autocomplete) return ''
    const ctrl = new AbortController()
    // Ghost text must never outlive the keystroke that asked for it.
    const timer = setTimeout(() => ctrl.abort(), 8000)
    try {
      const out = await generate(
        cfg.host,
        cfg.completionModel,
        completionPrompt(before, after),
        ctrl.signal,
        { temperature: 0.2, num_predict: 48, stop: ['\n\n'] },
      )
      return out.replace(/^["'`]+|["'`]+$/g, '').trimEnd()
    } catch {
      return ''
    } finally {
      clearTimeout(timer)
    }
  })
}

// ------------------------------------------------------------------ boot

/** Which agents can run now, plus Fairy's connection reason when unavailable. */
async function agentsStatus(): Promise<AgentStatus> {
  const [claude, antigravity, fairy] = await Promise.all([findAgent('claude'), findAgent('antigravity'), fairyStatus()])
  return {
    available: {
      claude: Boolean(claude),
      antigravity: Boolean(antigravity),
      fairy: fairy.available,
    },
    fairy,
  }
}

async function agentsAvailable(): Promise<Record<AgentId, boolean>> {
  return (await agentsStatus()).available
}

/** The vault's notes, most recently edited first, for the agents' context. */
function recentNotes(): string[] {
  if (!vault) return []
  return [...vault.notes.values()]
    .filter((m) => !m.path.startsWith('.onyx/'))
    .sort((a, b) => b.mtime - a.mtime)
    .map((m) => m.path)
}

let link: PhoneLink | null = null

/** The device link's certificate key, sealed by the Keychain where it can be. */
const SEALED = 'safe:'
const seal = (text: string): string =>
  safeStorage.isEncryptionAvailable() ? SEALED + safeStorage.encryptString(text).toString('base64') : text
const unseal = (text: string): string =>
  text.startsWith(SEALED) ? safeStorage.decryptString(Buffer.from(text.slice(SEALED.length), 'base64')) : text

function startLink(): void {
  link = new PhoneLink({
    file: path.join(configDir(), 'device-link.json'),
    seal,
    unseal,
    // A device's request runs with this Mac's own Agent settings.
    runAgent: async (req, emit) => {
      if (!vault) {
        emit({ kind: 'error', message: 'Electron on the Mac has no vault open.' })
        return
      }
      const agents = settings.get().agents
      const model = req.agent === 'claude' ? agents.claudeModel : req.agent === 'antigravity' ? agents.antigravityModel : ''
      await runAgent({ ...req, model, allowEdits: agents.allowEdits }, vault.root, recentNotes(), emit)
    },
    stopAgent,
    about: async () => {
      const agents = settings.get().agents
      const status = await agentsStatus()
      return {
        name: 'Electron',
        vault: vault ? path.basename(vault.root) : '',
        agents: status.available,
        fairyReason: status.fairy.available ? undefined : status.fairy.reason,
        defaultAgent: agents.default,
        allowEdits: agents.allowEdits,
      }
    },
    onChange: () => send('link:changed', link?.state()),
  })
  void link.start()
}

void app.whenReady().then(async () => {
  await settings.load()
  registerIpc()
  startLink()
  const scribeProblem = initScribe({
    electronMenu,
    onChange: (id) => {
      send('apps:changed', id)
      settings.update({ activeApp: id })
    },
    onPagesChanged: () => send('apps:scribe-pages-changed'),
    onOpenNote: (rel) => send('apps:open-note', rel),
  })
  if (scribeProblem && process.platform === 'darwin') console.warn(scribeProblem)
  applyMenu()

  const start = settings.get().lastVault ?? defaultVaultPath()
  try {
    await openVault(start)
  } catch {
    /* the renderer shows the vault picker */
  }

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', async () => {
  stopAllAgents()
  void link?.stop()
  await settings.flush()
  await vault?.close()
})

export { isMarkdown }
