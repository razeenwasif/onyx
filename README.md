<div align="center">

<img src="assets/electron-icon.svg" width="96" alt="Electron icon" />

# Electron & Scribe

**A local-first Markdown knowledge vault, Notion-hybrid database, and pen-first ink notebook — unified across Terminal (Rust TUI), Desktop (macOS/Linux/Windows), and iPad/iPhone (SwiftUI).**

[![TUI](https://img.shields.io/badge/TUI-Rust_%2B_ratatui-DEA584?style=flat-square&logo=rust&logoColor=white)](Cargo.toml)
[![Desktop](https://img.shields.io/badge/Desktop-TypeScript_%2B_WebGL_%2B_Stratus-7A89FF?style=flat-square)](desktop/README.md)
[![Scribe & iOS](https://img.shields.io/badge/Scribe_%26_iOS-Rust_%2B_SwiftUI_%2B_Widgets-4BC3F7?style=flat-square&logo=apple&logoColor=white)](scribe/README.md)
[![Local AI](https://img.shields.io/badge/Local_AI-Ollama_RAG_%C2%B7_Zero_Cloud-34D399?style=flat-square)](docs/AI.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-000000?style=flat-square)](Cargo.toml)

[Why Electron & Scribe](#why-electron--scribe) · [Three Front Ends](#three-front-ends-one-vault) · [Benchmarks](#measured-performance--architecture) · [Comparison](#how-electron--scribe-compare) · [Features](#key-features) · [Scribe Pen Notebook](#scribe-pen-first-notebook) · [Quick Start](#quick-start) · [Shortcuts](#keyboard-shortcuts)

</div>

---

**Electron & Scribe** form a single local-first knowledge workspace over plain `.md` files, `.onyx/` sidecar caches, and open JSON ink notebooks. Edit at keyboard speed in the **Rust terminal TUI**, switch to the **Electron Stratus** pitch-black Desktop GUI (with native SwiftUI **Scribe** embedded right in the same window on macOS via `⌃⌘1` / `⌃⌘2`), or write with Apple Pencil on **iPad and iPhone** (`app.electron.ios`) — every surface reads and writes the exact same vault on disk, live.

<div align="center">
<img src="assets/desktop-graph.png" alt="Electron Desktop graph view" />
</div>

---

## Why Electron & Scribe

- **Plain-Text Vault, Zero Lock-In, Multi-Client Live Sync:** Every note is a standard `.md` file with YAML frontmatter and `[[wikilinks]]`. Live filesystem watching (`notify`) and crash-safe atomic saves with conflict guards let the TUI, Desktop app, Scribe, Obsidian, and Git run side by side without clobbering edits.
- **Obsidian + Notion Hybrid in One Engine:** Full `[[wikilinks]]` and `#tag` autocomplete, aliases, backlinks, unlinked mentions, WebGL & ASCII graphs, and JSON Canvas boards — paired with typed frontmatter **Page Properties**, folder **Table & Kanban Board** views (`:database` / `:board`), nested-page breadcrumbs, collapsible callouts, multi-column blocks, slash menus, and one-command **Notion export import** (`:notion import`).
- **Native Pen-First Vector Ink Notebook (`Scribe`):** Pressure-varying Catmull-Rom spline outlines computed in Rust (`scribe-core`) and rendered natively in SwiftUI (`macos/` & `ios/`). Infinite pages mix handwriting, styled text, live LaTeX equations (`SwiftMath`), resizable tables, and images — bidirectionally linked with Markdown notes via `[[scribe:...]]` lasso links and `[[Note]]` backlinks.
- **Unified Command Bar (`⌘K`), Today (`⇧⌘D`) & Context Panel:** `⌘K` searches note titles, note bodies, Scribe handwriting, commands, and tags in one place (with *Ask your vault* a `Tab` away); **Today** brings together your daily note, quick capture, Google Calendar events, vault-wide `- [ ]` tasks, and recently edited ink pages.
- **Private Local AI (`Ollama`) + Optional Google Sync:** Streaming chat (`Ctrl-A` / `:ai`), cited full-vault semantic RAG (`:ask`), undoable in-place rewrites (`:rewrite`), `:summarize`, and Tab ghost-text autocomplete with zero cloud keys (`docs/AI.md`) — plus optional two-way Google Calendar, Google Tasks, and Google Drive sync (`--features full`).

---

## Three Front Ends, One Vault

| Front End | Stack | Highlights |
| --- | --- | --- |
| **`electron` (Terminal TUI)** | Rust + `ratatui` ([`Cargo.toml`](Cargo.toml)) | Zero-network default binary; Vim modal editing (Normal / Insert / Visual + `:ex`), live preview, database & board views, ASCII graph, local AI (`ai`), and Google sync (`cloud`). |
| **[Electron Desktop](desktop/README.md)** | TypeScript + Vite + React | Stratus pitch-black UI, Live Preview / Source / Reading modes, WebGL graph (Filters / Groups / Display / Forces), JSON Canvas, *Library* / *Today* / *Context* panels, and embedded Apple silicon Scribe (`libScribeEmbed.dylib`). |
| **[Scribe & Electron for iOS](scribe/README.md)** | Rust (`scribe-core`) + SwiftUI | Pen-first infinite notebook on macOS, iPad, and iPhone (`app.electron.ios`) with Stratus UI, embedded Scribe, bidirectional `[[scribe:...]]` links, and Home/Lock Screen widgets (`ElectronWidgets`). |

---

## Measured Performance & Architecture

| Metric / Aspect | Measured / Verified | Mechanism |
| --- | --- | --- |
| **Warm vault startup (`678`-note vault)** | **`4 ms`** vs `109 ms` cold (**~26× faster**) | Persistent mtime-validated `<vault>/.onyx/index-cache.json` skips re-reading/re-parsing unchanged Markdown files ([`docs/QUICKGUIDE.md`](docs/QUICKGUIDE.md)) |
| **Zero-network TUI core** | `default = []` features | Opt-in `--features cloud`, `--features ai`, or `--features full` (`LTO = "thin"`, `codegen-units = 1`, stripped release binary) |
| **Vector ink zoom clarity** | Crisp at **`15%`–`600%`** | `scribe-core` resamples pen input along Catmull-Rom splines into pressure-varying vector outlines — redrawn at any zoom, never bitmap-scaled |
| **60 Hz disk-free rendering** | Zero renderer `read()` calls | All disk I/O runs through `Vault` + `atomic_write` + self-write debouncing so preview/graph panes stay hitch-free |
| **Automated test coverage** | `93` TUI + `70` Scribe + `16` Desktop suites | `93` Rust tests in `src/`, `70` Rust tests in `scribe/crates/`, `16` Vitest test suites in `desktop/src/`, plus Swift tests via `./build.sh --test` |

---

## How Electron & Scribe Compare

| Capability | **Electron & Scribe** | Obsidian | Notion | Logseq | GoodNotes / Apple Notes |
| --- | --- | --- | --- | --- | --- |
| **Plain-text local `.md` vault (zero lock-in)** | Yes (TUI + Desktop + git-friendly) | Yes | Cloud proprietary DB | Yes (`.md` / `.org`) | Proprietary / Apple DB |
| **Native Rust Terminal TUI + Desktop + iOS** | All 3 over one vault | Desktop + Mobile (no TUI) | Web / Desktop / Mobile | Desktop + Mobile | Apple / Multi-platform GUI |
| **Pen-first vector ink + bidirectional note links** | Native Rust + SwiftUI (`[[scribe:...]]` lasso links) | Basic Excalidraw plugin | — | Whiteboards (no pen ink engine) | Ink only (no Markdown vault/graph) |
| **Notion-style properties, Table & Kanban views** | Built-in (`:props`, `:database`, `:board`) | Plugins / Properties | Native | Queries | — |
| **100% local AI RAG, rewrite & ghost autocomplete** | Built-in (`Ollama` — zero cloud keys) | Community plugins | Paid cloud AI | Plugins | Cloud / Apple Intelligence |
| **WebGL graph, JSON Canvas & task rollup** | Built-in (`Ctrl-G`, WebGL, Canvas, `:tasks`) | Built-in | — | Graph | — |
| **Two-way Google Calendar, Tasks & Drive** | Built-in (`--features cloud`) | Plugins | Separate Notion Calendar | — | — |
| **iOS Home & Lock Screen widgets** | `ElectronWidgets` (SwiftUI) | — | Basic widgets | — | Basic widgets |

---

## Key Features

### Markdown Vault, Wikilinks & Notion-Hybrid Databases
- **Interactive start page & bookmarks:** Launch into search, recent notes, daily notes, and `★`-pinned bookmarks (`:bookmark` or `b` in the tree).
- **`[[Wikilinks]]`, aliases & `#tags`:** Inline `[[` fuzzy note completion, `#tag` autocomplete, `aliases:` frontmatter matching, and `Ctrl-Enter` link following.
- **Typed page properties & folder databases:** Top-level YAML frontmatter renders as clean **Properties** (`:props` to edit inline); turn any folder into a sortable, filterable **Table** or **Kanban Board** (`:database` / `:board`, move cards across columns with `H` / `L`).
- **Nested pages, rich blocks & Notion import:** Breadcrumb trails and a **Pages** sidebar tab (`:up` to step up), styled & collapsible callouts (`> [!note]-`), multi-column layouts (`::: columns … +++ … :::`), `/` slash insertion, and `:notion import <folder>` to convert Notion Markdown & CSV exports cleanly into the vault.

### Desktop Workspace & Cross-Vault Search
- **Unified Library, Today & Context panels:** The left **Library** sidebar gathers *Today* (with open task count), *Pinned* notes, *Notes*, *Ink* notebooks, and a *Scratch pad*; **Today** (`⇧⌘D`) unites today's daily note, quick capture, weekly calendar events, checkable `- [ ]` tasks across the vault, and recent ink pages; the right **Context** panel shows *Linked* notes & Scribe pages, *Outline*, *Local Graph*, and *Calendar*.
- **`⌘K` Command Bar & `Ctrl-Shift-F` Vault Search:** Search across note titles, full note text, Scribe handwriting, commands (`>`), and tags (`#`), or press `Tab` for *Ask your vault* and `⌘↵` to open in a new tab. Full-vault search supports `tag:`, `path:`, and `line:N` filters, plus `:tasks` for a vault-wide task rollup.
- **Themes:** **Electron Stratus** (default pitch-black T3 theme), Electron Velvet, Electron Dark, Electron Light, Dracula, Nord, and custom user themes in `~/.config/onyx/config.toml`.

### Local AI Assistant & Optional Cloud Sync
- **Local LLM via Ollama (`--features ai`):** Streaming chat over the active note (`Ctrl-A` / `:ai`), cited full-vault semantic RAG (`:ask`), `:summarize`, undoable in-place `:rewrite` (selection, paragraph, or whole note), and Tab ghost-text autocomplete — zero cloud accounts or API keys ([`docs/AI.md`](docs/AI.md)).
- **Google Calendar, Tasks & Drive (`--features cloud`):** Calendar event dots (`·`) and two-way create/delete in the monthly calendar (`Ctrl-K`), Google Tasks merged into the Todo pane, and two-way Google Drive editing (`:drive`) ([`docs/CLOUD_SYNC.md`](docs/CLOUD_SYNC.md)).

### Vim Modal Editing, Reliability & Live Sync
- **Vim-first workflow:** Normal, Insert, and Visual (line-wise select → `y` / `d` / `p` / AI-rewrite `r`) modes with an `:ex` command line (`:w`, `:e`, `:e!`, `:w!`), editor tabs (`Ctrl-PgUp/PgDn`), and side-by-side `:vsplit`.
- **Quicknote & Todo scratchpads:** Left-column scratchpads that autosave to the vault, expand full-screen with `Ctrl-F`, and auto-clear completed tasks after a week.

---

## Scribe (Pen-First Notebook)

**Scribe** lives in [`scribe/`](scribe/README.md) as both a standalone macOS/iPad/iPhone SwiftUI app and an embedded native view inside Electron Desktop on Apple silicon (`⌃⌘1` / `⌃⌘2` switches seamlessly between Markdown and Ink in one window):

- **True vector ink engine (`scribe-core`):** Pressure-varying outlines via Catmull-Rom spline resampling and sliding-window pressure smoothing, full drawing-tablet & Apple Pencil pressure support, tablet eraser-end detection, and crisp `15%–600%` vector zoom.
- **Infinite mixed-media canvas:** Combine handwriting, highlighter, partial/stroke eraser, lasso selection (move, resize, copy, duplicate, recolour), rich per-word text boxes, live-typeset LaTeX equations via [SwiftMath](https://github.com/mgriebling/SwiftMath), resizable tables (HTML/TSV/Markdown clipboard), and pasted/dropped images.
- **Bidirectional Markdown ↔ Ink links:** Copy a lassoed ink region link in Scribe (`⌥⌘L`) or pick a page after `[[` in Electron to insert `[[scribe:...]]` links that jump straight to that canvas region and appear in backlinks & the graph; typing `[[Note]]` on a Scribe page links back to your vault.
- **iPad & iPhone (`app.electron.ios`):** Stratus-styled iOS companion bundling Electron, embedded Scribe, and Home/Lock Screen **`ElectronWidgets`**.

---

## Quick Start

### macOS One-Command Install (Desktop App + CLI)

```bash
./scripts/install-mac.sh             # Installs Electron.app to /Applications + `electron` & `electron-desktop` to PATH
./scripts/install-mac.sh --desktop   # Only install Electron Desktop GUI
./scripts/install-mac.sh --cli       # Only install Electron Terminal TUI
./scripts/install-mac.sh --uninstall # Uninstall both
```

### Rust Terminal TUI (from Source)

```bash
# Recommended — core + Google sync + local AI (Ollama)
cargo install --path . --force --features full

# Or pick individual features (default build has zero network/TLS deps)
cargo install --path . --force                    # core only (offline)
cargo install --path . --force --features cloud   # + Google Calendar/Tasks/Drive
cargo install --path . --force --features ai      # + local AI via Ollama
```

Launch in your terminal:

```bash
electron                  # opens last vault (or creates ~/OnyxVault)
electron /path/to/vault   # opens or creates a specific vault
```

### Electron Desktop (+ Embedded Scribe on Apple Silicon)

```bash
cd desktop
npm install
npm run build:scribe      # macOS Apple Silicon: builds libScribeEmbed.dylib (Rust + Xcode 16, macOS 15+)
npm run dev               # hot-reloading dev build
npm run pack:mac          # package .dmg + .zip (also pack:linux, pack:win, pack:win:docker)
```

See [`desktop/README.md`](desktop/README.md) for Linux `.deb`/AppImage, Docker-based Windows NSIS packaging, and full desktop options.

### Scribe Standalone (macOS & iOS)

```bash
cd scribe
./build.sh                # builds Rust core, icon, and dist/Scribe.app
./build.sh --test         # runs both Rust and Swift test suites
```

See [`scribe/README.md`](scribe/README.md) for standalone macOS/iOS build details.

### Running Tests

```bash
cargo test                # Rust TUI & vault tests (93 tests)
cd desktop && npm test    # Desktop Vitest suites (16 test files)
cd scribe && ./build.sh --test
```

---

## Keyboard Shortcuts

<details open>
<summary><strong>Electron (TUI & Desktop)</strong></summary>

| Shortcut / Command | Action |
| --- | --- |
| `⌘K` *(Desktop)* / `Ctrl-P` *(TUI)* | Command Bar / Palette (`>` commands, `#` tags, `Tab` for *Ask your vault*) |
| `⇧⌘D` *(Desktop)* | Open **Today** view (daily note, quick capture, calendar, vault tasks) |
| `⌃⌘1` / `⌃⌘2` *(Desktop macOS)* | Switch between **Electron** and **Scribe** in the same window |
| `Ctrl-O` | Quick file switcher (fuzzy note & Scribe page search) |
| `Ctrl-Shift-F` | Full-vault content search (`tag:`, `path:`, `line:N`) |
| `Ctrl-G` / `Ctrl-K` | Local ASCII graph / Monthly calendar (+ Google Calendar) |
| `Ctrl-A` / `:ask` / `:rewrite` | Local AI assistant (`Ollama`) chat, cited vault RAG, in-place rewrite |
| `:database` / `:board` / `:props` | Folder Table view, Kanban Board view, inline frontmatter properties |
| `:vsplit` / `Ctrl-PgUp` / `Ctrl-PgDn` | Vertical split view / switch editor tabs |
| `Ctrl-/` or `F1` | Full in-app keybinding glossary (`Ctrl-Q` to quit) |

</details>

<details>
<summary><strong>Scribe (Pen-First Notebook)</strong></summary>

| Shortcut | Action |
| --- | --- |
| `P` / `H` / `E` / `S` / `T` | Pen / Highlighter / Eraser (tap again for partial stroke) / Lasso / Text |
| `Space` (hold) | Pan infinite canvas |
| `⌥⌘L` | Copy `[[scribe:...]]` link to selected ink region or page |
| `⌥⌘T` / `⌥⌘E` / `⌥⌘I` | Insert Table, LaTeX Equation (`SwiftMath`), or Image |
| `⌘=` / `⌘−` / `⌘0` / `⌘9` | Zoom in, zoom out, actual size (`100%`), fit & centre page |
| `⌃⌘S` / `⌃⌘P` / `⌘\` | Toggle Notebooks rail / Pages panel / Focus mode |

</details>

---

## Project Structure

```text
.
├── Cargo.toml                  # Rust TUI crate (`electron`, features: cloud, ai, full)
├── src/                        # TUI app, Vim editor, Markdown parser, Vault, NoteIndex, index-cache, AI & Cloud sync
├── desktop/                    # Electron + TypeScript + React Desktop app (Stratus theme, WebGL graph, Canvas)
│   ├── native/scribe-bridge/   # Native macOS addon embedding Scribe inside the Desktop window
│   ├── scripts/                # macOS/Linux/Docker-Windows installers & packagers
│   └── README.md
├── scribe/                     # Rust (`scribe-core`) + SwiftUI macOS & iOS (`app.electron.ios` + `ElectronWidgets`)
│   ├── crates/                 # Ink geometry engine, JSON notebook store, search & theme colours
│   ├── macos/ & ios/           # Native SwiftUI canvases, SwiftMath equations & iOS widgets
│   └── README.md
├── assets/                     # App icons (`electron-icon.svg`) and desktop screenshots
├── docs/                       # `AI.md`, `CLOUD_SYNC.md`, `QUICKGUIDE.md`, `NOTION_MIGRATION.md`, `BACKLOG.md`
└── scripts/                    # Top-level macOS installer (`install-mac.sh`)
```

---

## License

Released under the **MIT License** (see [`Cargo.toml`](Cargo.toml) and [`desktop/package.json`](desktop/package.json)).
