# Whelf: Implementation Guide

A lightweight Windows clipboard shelf built with **Electron + SQLite**, with an EdgeDrop-style dock.

> "Whelf" is used as the app name. Versions and APIs were checked on 29 November 2026. Code samples are starting points and still need testing on a real Windows machine.

## Contents

1. [Scope and key decisions](#1-scope-and-key-decisions)
2. [Tech stack and setup](#2-tech-stack-and-setup)
3. [Architecture](#3-architecture)
4. [Database design](#4-database-design)
5. [Dock window](#5-dock-window)
6. [Clipboard engine](#6-clipboard-engine)
7. [Paste, drag in and drag out](#7-paste-drag-in-and-drag-out)
8. [Feature implementation](#8-feature-implementation)
9. [UI and UX specification](#9-ui-and-ux-specification)
10. [Settings](#10-settings)
11. [IPC and security](#11-ipc-and-security)
12. [Performance](#12-performance)
13. [Suggested additions](#13-suggested-additions)
14. [Build roadmap with AI IDE prompts](#14-build-roadmap-with-ai-ide-prompts)
15. [Testing](#15-testing)
16. [Packaging and release](#16-packaging-and-release)
17. [Risks](#17-risks)
18. [References](#18-references)

---

## 1. Scope and key decisions

### Approved UI and scope changes

The following user-approved changes supersede earlier references to the affected
features in this guide:

- Remove the dedicated code-snippet category, classification, preview and editor.
  New code-like clipboard text is ordinary text. The user explicitly approved
  permanent removal of all existing code items, including pinned items. Older
  backup imports skip unsupported code items and report their count; backup files
  themselves are not modified.
- Remove New group and dock-position controls from the toolbar. Dock position is
  changed in Settings. Selecting multiple files in the upload dialog automatically
  creates an image group when all are images, or one file group otherwise,
  including mixed images and other files. Selecting existing dock cards does not
  automatically merge them.
- Move card preview and comment actions to the item options menu. Remove its Close
  entry and dismiss it when clicking outside. Include Copy, comment, Preview,
  Delete and applicable Show in folder and Copy path actions. File-path actions are
  offered only for items with a single file or image.
- Keep the normal toolbar visible during selection. Remove the card-level More and
  Copy buttons; right-click remains the item-options entry point. Make the selection
  control smaller and cards larger with more spacing, without selection borders.
  At the start of the card rail, keep the first card's leading edge fully visible;
  retain the edge fade when scrolling.
- Selected dock images and files can be dragged onto another image or file card to
  combine them into one image group or, for mixed/other files, one file group.
  Preserve their assets, pin status and compatible metadata; reject conflicts rather
  than discard data. Internal drags should not show the external Drop to save overlay.
- Keep normal native dragging, including native drag-to-merge, for compatibility
  with other applications. For a path-free thumbnail preview during internal
  merging, hold Alt while dragging image/file cards onto another image/file card;
  this gesture stays inside Whelf. File cards and their merge previews use icons
  appropriate to their file type; groups use a folder icon and unknown types a
  generic file icon. File cards center a larger icon and filename. Image cards
  retain image thumbnails. Native file dragging uses the Windows shell icon for
  the first dragged file, with a generic fallback.
- Remove Pin from right-click menus; use a circular pin control on the card, visible
  for pinned items. Show all item and group-member menus in separate custom-styled
  popup windows positioned at the pointer, clamped to the display work area, and
  matched to the current theme. Hide the menu scrollbar while retaining wheel
  scrolling. Style comments after the supplied reference. Use an original outlined
  arrow cursor and the user-provided hand pointer for actionable controls; retain
  text and drag cursors where appropriate.
- Offer OLED Black, Dark and Light themes and apply the chosen theme throughout
  Whelf. Existing retired dark themes migrate to Dark; the former System option
  migrates to the current Windows light or dark appearance.

### 1.1 Requirement map

| # | Requirement | Section |
|---|---|---|
| F1 | Copy text, images, URLs and colors | 6 |
| F2 | Drop to copy | 7.3 |
| F3 | Multi-file select and drag | 7.4, 8.3 |
| F4 | Pick and drop to paste | 7.4 |
| F5 | Comment on an item | 8.1 |
| F6 | Select or unselect many, then delete | 8.3 |
| F7 | Pin items | 8.2 |
| F8 | Item preview | 8.5 |
| F9 | In-app editor for text and URLs | 8.6 |
| F10 | Upload PDFs, docs and other files | 8.7 |
| F11 | Category separation | 8.8 |
| F12 | All Items as the main view | 8.8 |
| F13 | Clear all except pinned | 8.4 |
| F14 | Image groups | 8.9 |
| S1-S4 | Dock position, theme, retention, extra settings | 10 |
| U1-U6 | Hotkey, animation, size, scroll, positions, extra UX | 5, 9 |

### 1.2 Decisions to know before coding

| Topic | Decision | Reason |
|---|---|---|
| Categories | Add **Files** to your five | Uploaded PDFs and docs need a home |
| Side docks | Items scroll **vertically** on Left and Right; tabs and settings chips scroll horizontally | A narrow side dock fits only one card across |
| Top dock scroll | Mouse wheel moves cards **horizontally** | Matches your requirement |
| Hotkey | `Alt+Space` default, user can change it | It can clash with other software (5.5) |
| Pinned items | Never removed by Clear, retention or storage limits | Predictable behaviour |
| Commented items | Protected from retention by default (toggle) | A comment signals that you want to keep it |
| "Not used" | Based on `last_used_at`: copy, paste, drag, edit, or re-copy | Opening or hovering does not count |
| Network | None in v1, except an optional update check | Privacy and speed |
| UI framework | React + TypeScript | Good fit for cards, selection and virtual lists |

### 1.3 Using EdgeDrop as a reference

EdgeDrop is also an Electron app, and its repository is **Apache-2.0** licensed.

- You may reuse and modify its code, including for commercial use.
- If you copy code or assets, include the Apache-2.0 license, keep existing copyright and attribution notices, and mark the files you changed.
- Check bundled third-party assets (fonts, emoji, icons) separately, since they can have their own licenses.
- The Apache license does not grant trademark rights. Use your own name, logo and icons.
- Matching the layout and feel is your goal. Adding your own file icons and accent gives Whelf its own identity.

Files worth studying:

| EdgeDrop path | What to learn |
|---|---|
| `electron/main/window.ts` | Non-activating overlay, edge detection, multi-monitor |
| `electron/main/drag.ts` | Native drag-out and temp file staging |
| `electron/clipboard/formats.ts` | Format detection, file lists, privacy flags |
| `electron/clipboard/osClipboard.ts` | Win32 clipboard reads next to Electron's async API |
| `src/components/Panel.tsx` | Spring open and close using `clip-path` |
| `src/styles/tokens.css` | Colors, radius, motion tokens |

**Main difference:** EdgeDrop's README describes an encrypted history store managed by its own code. Whelf uses SQLite, which gives you queries, full-text search and clean retention rules.

---

## 2. Tech stack and setup

### 2.1 Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Electron 45 | Clipboard API is async (see 6.1) |
| Language | TypeScript | Shared types across processes |
| Build | electron-vite 6 + Vite 8 | Hot reload |
| UI | React 19 + `@vitejs/plugin-react` 6 | |
| State | Zustand | Small and simple |
| Database | `better-sqlite3` 13 | Ships N-API prebuilds, including Windows x64 and arm64 |
| Win32 calls | `koffi` 3 | Clipboard events, file lists, focus, paste |
| Lists | `@tanstack/react-virtual` | Horizontal and vertical virtualization |
| Code editor | CodeMirror 6 | Load only when the editor opens |
| Icons | `lucide-react` | |
| Packaging | electron-builder 26 | NSIS installer |
| Tests | Vitest + Playwright | |

### 2.2 Setup

Requirements: Windows 10 or 11, Node.js 22.12 or newer, Git.

```bash
mkdir whelf && cd whelf
npm init -y
npm i better-sqlite3@^13 koffi@^3 zustand react@^19 react-dom@^19 @tanstack/react-virtual lucide-react
npm i -D electron@^45 electron-vite@^6 vite@^8 @vitejs/plugin-react@^6 typescript electron-builder@^26 vitest @types/node @types/react @types/react-dom @types/better-sqlite3
```

`package.json` essentials:

```json
{
  "type": "module",
  "main": "out/main/index.js",
  "scripts": {
    "postinstall": "install-electron",
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "dist": "npm run build && electron-builder --win nsis"
  }
}
```

Run `npm run postinstall` once after the first install if you added the script afterwards.

`electron.vite.config.ts` (a sandboxed preload must be CommonJS):

```ts
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {},
  preload: {
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: { plugins: [react()] }
})
```

Keep native modules (`better-sqlite3`, `koffi`) in `dependencies` so they are not bundled.

### 2.3 Folder structure

```text
whelf/
├─ shared/                 types.ts, ipc.ts, classify.ts
├─ electron/
│  ├─ main/
│  │  ├─ index.ts          lifecycle, single instance
│  │  ├─ window.ts         dock window, positions, show and hide
│  │  ├─ hotkey.ts
│  │  ├─ edgeTrigger.ts    hover and drag detection
│  │  ├─ tray.ts
│  │  ├─ ipc.ts
│  │  └─ protocol.ts       whelf:// for thumbnails and assets
│  ├─ clipboard/           watcher.ts, capture.ts, write.ts
│  ├─ native/              win32.ts, paste.ts, fileDrop.ts
│  ├─ drag/                dragOut.ts, ingest.ts
│  ├─ db/                  connection.ts, migrations/, items.repo.ts
│  ├─ services/            retention.ts, thumbnails.ts, settings.ts
│  └─ preload/             index.ts
├─ src/
│  ├─ components/          Dock, Header, CardRail, cards/, Preview, Editor, Settings
│  ├─ hooks/               useHorizontalWheel, useSelection, useKeyboardNav
│  ├─ store/
│  └─ styles/              tokens.css, themes.css
└─ resources/              icons
```

---

## 3. Architecture

```mermaid
flowchart LR
  W[Windows<br/>clipboard, files, hotkey] --> M
  subgraph M[Main process]
    C[Clipboard engine] --> R[Items repository]
    D[Drag and paste] --> R
    T[Retention job] --> R
    R --> DB[(SQLite)]
    R --> FS[Asset folder]
  end
  M <-->|typed IPC| P[Preload bridge]
  P <--> UI[React dock]
```

Rules:

- Only the **main process** touches SQLite, the file system and Win32.
- The renderer asks for data through one typed API, `window.whelf`.
- After any change, main sends `items:changed` and the UI refreshes the affected items.
- Large binaries live on disk. SQLite stores metadata and relative paths.

Storage layout:

```text
%APPDATA%/Whelf/
├─ whelf.db
├─ assets/ab/ab3f...e1.png      (named by SHA-256)
├─ thumbs/ab3f...e1.png
└─ drag-temp/                   (staging older than 24 hours cleared on startup)
```

Development runs use `%APPDATA%\Whelf-dev\` instead, to avoid touching an existing
database at the production location. Whelf must reject an incompatible or newer
database schema at startup rather than modifying or silently replacing it.

---

## 4. Database design

### 4.1 Model

- One **item** is one card.
- An item can have many **assets** (images or files).
- A **stack** is simply an image item with two or more assets. No separate stack table is needed.
- A **file group** (several files copied together) is a file item with several assets.

### 4.2 Schema (`migrations/001_init.sql`)

```sql
CREATE TABLE items (
  id            INTEGER PRIMARY KEY,
  type          TEXT NOT NULL CHECK (type IN ('text','url','code','color','image','file')),
  title         TEXT,
  content       TEXT,
  html          TEXT,
  comment       TEXT,
  language      TEXT,
  content_hash  TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'clipboard'
                CHECK (source IN ('clipboard','drop','upload','manual')),
  is_pinned     INTEGER NOT NULL DEFAULT 0,
  pin_order     INTEGER,
  is_sensitive  INTEGER NOT NULL DEFAULT 0,
  use_count     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_used_at  INTEGER NOT NULL,
  deleted_at    INTEGER
);

CREATE INDEX idx_items_recent ON items(is_pinned, last_used_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_items_type   ON items(type, last_used_at DESC)      WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_items_hash ON items(content_hash)            WHERE deleted_at IS NULL;

CREATE TABLE item_assets (
  id            INTEGER PRIMARY KEY,
  item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL DEFAULT 0,
  storage       TEXT NOT NULL CHECK (storage IN ('managed','linked')),
  path          TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime          TEXT,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  sha256        TEXT,
  width         INTEGER,
  height        INTEGER,
  thumb_path    TEXT,
  caption       TEXT
);
CREATE INDEX idx_assets_item ON item_assets(item_id, position);
CREATE INDEX idx_assets_hash ON item_assets(sha256);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Trigram tokenizer gives substring search ("script" finds "TypeScript")
CREATE VIRTUAL TABLE items_fts USING fts5(
  title, content, comment, filenames, tokenize = 'trigram'
);

CREATE TRIGGER trg_items_delete AFTER DELETE ON items BEGIN
  DELETE FROM items_fts WHERE rowid = old.id;
END;
```

`managed` means Whelf owns a copy inside `assets/`. `linked` means the card points to the user's original file. **Whelf must never delete a linked file.**

Migration `003_original_paths.sql` adds nullable `item_assets.original_path`.
Migration `004_asset_pins.sql` adds `item_assets.is_pinned`, preserving independent
pin state for group members.
New managed imports retain their source location when one is available; old
managed items, clipboard images and browser-created drops may not have one.
Linked items use `path` as their original location. Source locations are protected
from managed writes and deletion while referenced.

### 4.3 Connection and migrations

```ts
import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'node:path'

export function openDb(migrations: string[]) {
  const db = new Database(join(app.getPath('userData'), 'whelf.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')

  const current = db.pragma('user_version', { simple: true }) as number
  for (let v = current; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]!)
      db.pragma(`user_version = ${v + 1}`)
    })()
  }
  return db
}
```

Import SQL files with Vite's `?raw` suffix so they are included in the build.

### 4.4 Core queries

**Reindex** (call inside the same transaction as any item or asset change):

```sql
DELETE FROM items_fts WHERE rowid = :id;

INSERT INTO items_fts (rowid, title, content, comment, filenames)
SELECT i.id, i.title, i.content, i.comment,
       (SELECT group_concat(a.original_name || ' ' || coalesce(a.caption,''), ' ')
          FROM item_assets a WHERE a.item_id = i.id)
FROM items i WHERE i.id = :id;
```

**List** (pinned first, optional category; `:type` is `NULL` for All Items):

```sql
SELECT * FROM items
WHERE deleted_at IS NULL AND (:type IS NULL OR type = :type)
ORDER BY is_pinned DESC,
         CASE WHEN is_pinned = 1 THEN pin_order END ASC,
         last_used_at DESC
LIMIT :limit OFFSET :offset;
```

**Search** (3 or more characters):

```sql
SELECT i.* FROM items_fts f
JOIN items i ON i.id = f.rowid
WHERE items_fts MATCH :query
  AND i.deleted_at IS NULL AND (:type IS NULL OR i.type = :type)
ORDER BY i.is_pinned DESC, bm25(items_fts)
LIMIT 100;
```

- Trigram search needs at least 3 characters. For 1-2 characters, fall back to `LIKE` on title, content and comment.
- Quote user input so symbols do not break FTS syntax: `'"' + q.replaceAll('"', '""') + '"'`.

**Duplicates:** if `content_hash` already exists, update `last_used_at` and increase `use_count` instead of inserting. The card moves to the front.

---

## 5. Dock window

### 5.1 Window design

Use **one pre-created window**. Show and hide it instead of creating it on each hotkey press.

| Position | Visible dock | Window bounds (preview closed / open) | Card flow |
|---|---|---|---|
| Top middle | 960 x 248 | 1020 x 248 / 1020 x 700 | Horizontal |
| Left middle | 340 x 620 | 340 x 660 / 1100 x 660 | Vertical |
| Right middle | 340 x 620 | 340 x 660 / 1100 x 660 | Vertical |

- Sizes are in DIP, so Windows scaling is handled.
- Clamp to the work area, for example `Math.min(960, workArea.width - 80)`.
- The extra transparent space holds the preview and menus. It must be **click-through**.

```ts
import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'

export type DockPosition = 'top' | 'left' | 'right'

export function dockBounds(pos: DockPosition, preview = false) {
  const { workArea: wa } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const top = pos === 'top'
  const width = Math.min(top ? 1020 : preview ? 1100 : 340, wa.width)
  const height = Math.min(top ? (preview ? 700 : 248) : 660, wa.height)
  const centerX = Math.round(wa.x + (wa.width - width) / 2)
  const centerY = Math.round(wa.y + (wa.height - height) / 2)
  return {
    width,
    height,
    x: top ? centerX : pos === 'left' ? wa.x : wa.x + wa.width - width,
    y: top ? wa.y : centerY
  }
}

export function createDock(pos: DockPosition) {
  const win = new BrowserWindow({
    ...dockBounds(pos),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    movable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(true, { forward: true })
  return win
}
```

**Click-through:** with `forward: true`, the renderer still receives mouse moves. On `mouseenter` of a solid element (dock, preview, menu), call `setIgnoreMouseEvents(false)`. On `mouseleave`, set it back. Test this during a file drag too, because OS drags do not behave like normal mouse moves. During a detected drag, make the window interactive from the main process.

### 5.2 Focus: the most important detail

To paste into the previous app, Whelf must handle focus carefully.

| How it opens | Focus | Why |
|---|---|---|
| Hotkey | **Takes focus** | Keyboard navigation and type-to-search |
| Edge hover or drag | **Does not take focus** | Clicking a card pastes straight into the current app |
| Search, comment or editor clicked | Takes focus | Typing is needed |

Implementation:

1. Before focusing, save the target window with `GetForegroundWindow()`. Ignore it if it is Whelf's own window.
2. For mouse mode, add the `WS_EX_NOACTIVATE` extended style (below) and use `showInactive()`.
3. For keyboard mode, remove that style, then call `show()` and `focus()`.
4. Before pasting, hide the dock and call `SetForegroundWindow(savedHwnd)`.

`electron/native/win32.ts`:

```ts
import koffi from 'koffi'
import type { BrowserWindow } from 'electron'

const user32 = koffi.load('user32.dll')

export const GetForegroundWindow = user32.func('uintptr_t GetForegroundWindow()')
export const SetForegroundWindow = user32.func('bool SetForegroundWindow(uintptr_t hWnd)')
export const AddClipboardFormatListener = user32.func('bool AddClipboardFormatListener(uintptr_t hWnd)')
export const GetClipboardSequenceNumber = user32.func('uint32 GetClipboardSequenceNumber()')
export const GetAsyncKeyState = user32.func('int16 GetAsyncKeyState(int vKey)')

const GetWindowLongPtr = user32.func('intptr_t GetWindowLongPtrW(uintptr_t hWnd, int nIndex)')
const SetWindowLongPtr = user32.func('intptr_t SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t value)')

export const hwndOf = (win: BrowserWindow) => win.getNativeWindowHandle().readBigUInt64LE(0)

const GWL_EXSTYLE = -20
const WS_EX_NOACTIVATE = 0x08000000

export function setNoActivate(win: BrowserWindow, on: boolean) {
  const hwnd = hwndOf(win)
  const style = Number(GetWindowLongPtr(hwnd, GWL_EXSTYLE))
  SetWindowLongPtr(hwnd, GWL_EXSTYLE, on ? style | WS_EX_NOACTIVATE : style & ~WS_EX_NOACTIVATE)
}
```

These samples target 64-bit Windows.

### 5.3 State machine

```mermaid
stateDiagram-v2
  [*] --> Hidden
  Hidden --> Opening: hotkey, edge hover, drag near
  Opening --> Open: animation done
  Open --> Closing: Esc, hotkey, paste, click outside, mouse leave
  Closing --> Hidden: animation done
  Closing --> Opening: reopened mid-close
  Open --> Held: editor, comment, menu or drag active
  Held --> Open: finished
```

- **Held** blocks auto-close. This prevents losing text while typing.
- Mouse-leave closes only a mouse-opened dock, after a 400 ms delay.
- To open: render the closed state, show the window, wait one frame, then set `data-state="open"`.
- To close: set `data-state="closed"`, wait for `transitionend` (with a timeout fallback), then `win.hide()`.

### 5.4 Edge and drag trigger

A hidden window receives no events, so detect the trigger zone in main.

- Zone: a strip 3 px thick and about 240 px long at the middle of the chosen edge.
- Poll `screen.getCursorScreenPoint()` every 50 ms; slow to 250 ms when the cursor is far away.
- Hover must last for the **open delay** (default 200 ms) to avoid accidental opens.
- If the left button is held (`GetAsyncKeyState(0x01) & 0x8000`), treat it as a possible drag and open sooner.
- Allow a larger drag zone (about 16 px). A held button does not prove a file is being dragged, so close again if nothing enters the dock.
- Handle swapped mouse buttons (`GetAsyncKeyState` reads physical buttons).
- Disable triggers while a fullscreen app or game is active.

### 5.5 Hotkey

```ts
import { globalShortcut } from 'electron'

export function bindHotkey(next: string, previous: string | null, toggle: () => void) {
  if (previous) globalShortcut.unregister(previous)
  const ok = globalShortcut.register(next, toggle)
  if (!ok && previous) globalShortcut.register(previous, toggle)
  return ok
}
```

- `Alt+Space` normally opens the Windows window menu. Launchers and AI assistants, such as PowerToys Run or Copilot, may also use it.
- A successful registration does not guarantee that no other tool reacts to the same keys. Test with your usual apps running.
- On first run, show a **Test your shortcut** step.
- If registration fails, show a clear message and offer `Ctrl+Shift+Space` or `Alt+V`.
- The settings page needs a hotkey recorder that requires at least one modifier.
- Call `globalShortcut.unregisterAll()` on quit.

### 5.6 Multi-monitor and lifecycle

- Setting: **Cursor display** (default) or **a fixed display**.
- Recalculate bounds on `display-added`, `display-removed` and `display-metrics-changed`.
- If the fixed display disappears, use the primary display.
- Use `app.requestSingleInstanceLock()`.
- Keep the app alive in the tray when the window closes.
- Tray menu: Open, Pause capture, Settings, Quit.
- Pause capture on lock or suspend using `powerMonitor`.

---

## 6. Clipboard engine

### 6.1 Important Electron change

Electron's current `clipboard` API is **promise based** and built around `ClipboardItem`. Older tutorials using `readImage()`, `writeImage()` or `availableFormats()` will not work as written. Renderer access is deprecated, so keep all clipboard code in main.

```ts
import { clipboard, ClipboardItem, nativeImage, type NativeImage } from 'electron'

export async function readImage(): Promise<NativeImage | null> {
  const [item] = await clipboard.read()
  if (!item?.types.includes('image/png')) return null
  const blob = (await item.getType('image/png')) as Blob
  return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
}

export async function writeImage(image: NativeImage) {
  const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': png })])
}

export async function writeRichText(text: string, html?: string) {
  const data: Record<string, string> = { 'text/plain': text }
  if (html) data['text/html'] = html
  await clipboard.write([new ClipboardItem(data)])
}
```

### 6.2 Detecting changes

Use Windows clipboard events instead of constant polling.

```ts
import type { BrowserWindow } from 'electron'
import { AddClipboardFormatListener, GetClipboardSequenceNumber, hwndOf } from '../native/win32'

const WM_CLIPBOARDUPDATE = 0x031d

export function watchClipboard(win: BrowserWindow, onChange: () => Promise<void>) {
  let lastSeq = GetClipboardSequenceNumber()
  let timer: NodeJS.Timeout | undefined
  let queue = Promise.resolve()

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const seq = GetClipboardSequenceNumber()
      if (seq === lastSeq) return
      lastSeq = seq
      queue = queue.then(onChange).catch(console.error)
    }, 80)
  }

  AddClipboardFormatListener(hwndOf(win))
  win.hookWindowMessage(WM_CLIPBOARDUPDATE, schedule)
  const safetyNet = setInterval(schedule, 2000)
  return () => clearInterval(safetyNet)
}
```

- The 80 ms debounce handles apps that write several formats in quick succession.
- After a capture, compare the sequence number again. If it changed mid-read, discard and retry.
- Retry briefly when another app has the clipboard locked.

### 6.3 Capture pipeline

1. **Skip** if capture is paused.
2. **Skip** if the privacy flags say so (6.4).
3. **Skip** if the source app is in the user's excluded list.
4. **Detect** in priority order: files, image, then text.
5. **Check size limits** (defaults: text 2 MB, image 25 MB).
6. **Classify** text as color, URL, code or plain text.
7. **Hash** the normalized content with SHA-256.
8. **Skip** if it is Whelf's own write.
9. **Insert or bump** inside one transaction.
10. **Create a thumbnail** (320 px wide) for images.
11. **Notify** the UI and show the copy indicator.

Suppress your own writes with a short-lived set of hashes added **before** writing to the clipboard. Expire entries after 2 seconds. For images, hash decoded pixels (`toBitmap()`) rather than PNG bytes, because re-encoding can change the bytes.

When copied content has both files and an image, files win. When it has both text and an image (common with spreadsheet cells), prefer the text.

### 6.4 Privacy flags

Password managers and other apps can mark clipboard content as private. Check these registered formats by name **before reading the content**:

| Format | Skip when |
|---|---|
| `ExcludeClipboardContentFromMonitorProcessing` | Present |
| `CanIncludeInClipboardHistory` | Value is DWORD `0` |
| `Clipboard Viewer Ignore` | Present (widely used convention) |

Checking custom Windows formats needs `RegisterClipboardFormatW` and `IsClipboardFormatAvailable` through koffi. See EdgeDrop's `formats.ts` and `osClipboard.ts`.

Not every app sets these flags, so keep **Pause capture** and **Excluded apps** as backups.

### 6.5 Reading copied files

Files copied in Explorer use the `CF_HDROP` format. Read it natively:

1. `OpenClipboard`
2. `GetClipboardData(15)`
3. `DragQueryFileW` with index `0xFFFFFFFF` to get the count
4. `DragQueryFileW` for each path (UTF-16)
5. `CloseClipboard` inside `finally`

EdgeDrop's `readFileDropListNative()` is a good reference. Its README reports that native reading is far faster than launching PowerShell.

Routing:

- All paths are images: create an image item (a stack if more than one).
- Otherwise: create a file item with all paths as **linked** assets.

### 6.6 Classification (`shared/classify.ts`)

```ts
export type TextKind = 'color' | 'url' | 'code' | 'text'

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const FUNC_COLOR = /^(?:rgb|rgba|hsl|hsla|oklch|oklab)\(\s*[\d.%\s,/+-]+(?:deg)?[\d.%\s,/+-]*\)$/i

export function isColor(s: string) {
  return HEX.test(s) || FUNC_COLOR.test(s)
}

export function isUrl(s: string) {
  if (/\s/.test(s)) return false
  const candidate = s.startsWith('www.') ? `https://${s}` : s
  if (!/^(https?|ftp):\/\//i.test(candidate)) return false
  try {
    return new URL(candidate).hostname.length > 0
  } catch {
    return false
  }
}

export function looksLikeCode(s: string) {
  const trimmed = s.trim()
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed)
      return true
    } catch { /* not JSON */ }
  }
  const signals = [
    /^\s*(const|let|var|function|class|interface|import|export|def|public|private|package|func|fn)\s+[\w{*]/m,
    /[;{}]\s*$/m,
    /=>|::|!==|===|&&|\|\|/,
    /^\s*(SELECT\s[\s\S]+\sFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\b/im,
    /<\/[a-z][\w-]*>/i,
    /^(?: {2,}|\t)\S/m,
    /^\s*(npm|npx|git|docker|kubectl|pip)\s+\S+/m
  ]
  return signals.filter((r) => r.test(s)).length >= 2
}

export function classify(raw: string): TextKind {
  const s = raw.trim()
  if (isColor(s)) return 'color'
  if (isUrl(s)) return 'url'
  if (looksLikeCode(s)) return 'code'
  return 'text'
}
```

Heuristics will sometimes be wrong (a short one-line command may be saved as text). Add **Change category** to the right-click menu.

Store the original text unchanged. Trim only for classification.

---

## 7. Paste, drag in and drag out

### 7.1 Card actions

| Action | Result |
|---|---|
| Click | Paste into the previous app (configurable: copy only) |
| `Ctrl` + click | Toggle selection |
| `Shift` + click | Select a range |
| `Shift` + `Enter` | Paste as plain text |
| Drag | Drop into another app |
| Double-click | Disabled, to avoid delaying single-click paste |

### 7.2 Click to paste

Flow: write to clipboard, hide dock, restore focus, wait for modifier keys to be released, send `Ctrl+V`.

If Electron cannot decode an image file into pixels, notify the user and copy or paste
the file using `CF_HDROP` instead. Some destinations may accept a file but not image
pixels. This fallback was approved for Phase 4; do not silently substitute it.

```ts
import koffi from 'koffi'
import { GetAsyncKeyState, GetForegroundWindow, SetForegroundWindow } from './win32'

const user32 = koffi.load('user32.dll')
const keybd_event = user32.func(
  'void keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr_t dwExtraInfo)'
)

const VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_V = 0x56, KEYUP = 0x2
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const held = (vk: number) => (GetAsyncKeyState(vk) & 0x8000) !== 0

export async function pasteInto(target: number | bigint): Promise<boolean> {
  SetForegroundWindow(target)
  for (let i = 0; i < 20; i++) {
    const ready = BigInt(GetForegroundWindow()) === BigInt(target)
    if (ready && ![VK_SHIFT, VK_CONTROL, VK_MENU].some(held)) {
      keybd_event(VK_CONTROL, 0, 0, 0)
      keybd_event(VK_V, 0, 0, 0)
      keybd_event(VK_V, 0, KEYUP, 0)
      keybd_event(VK_CONTROL, 0, KEYUP, 0)
      return true
    }
    await sleep(15)
  }
  return false
}
```

- `keybd_event` keeps the first version short. Microsoft recommends `SendInput` for new code, so consider moving to it later.
- If this returns `false`, show **Copied. Press Ctrl+V to paste.**
- Windows blocks simulated input into apps running as administrator when Whelf is not elevated. This failure may not be reported, so detect elevated targets if possible and show the same message. Do not run Whelf as administrator.
- Some terminals use `Ctrl+Shift+V`. Consider per-app paste rules later.
- Ignore repeated paste requests for about 300 ms to prevent double paste.

**Writing files to the clipboard** needs the native `CF_HDROP` format so Explorer, Outlook and chat apps receive real files. Build the buffer like this (`electron/native/fileDrop.ts`):

```ts
export function buildDropFiles(paths: string[]): Buffer {
  const header = Buffer.alloc(20)
  header.writeUInt32LE(20, 0) // pFiles: offset to the path list
  header.writeUInt32LE(1, 16) // fWide: paths are UTF-16
  const list = Buffer.from(paths.join('\0') + '\0\0', 'utf16le')
  return Buffer.concat([header, list])
}
```

Then: `GlobalAlloc(GMEM_MOVEABLE)`, copy the buffer in, `OpenClipboard(whelfHwnd)`, `EmptyClipboard`, `SetClipboardData(15, handle)`, `CloseClipboard`. Pass a real window handle, not zero. If `SetClipboardData` fails, free the memory; if it succeeds, Windows owns it.

### 7.3 Drop to copy (drag in)

Accept files, folders, text, links and web images.

`File.path` is no longer available in current Electron. Get paths in the preload with `webUtils.getPathForFile()`:

```ts
// preload
import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('whelf', {
  dropFiles: (files: File[], targetId?: number) =>
    ipcRenderer.invoke('ingest:files', files.map((f) => webUtils.getPathForFile(f)), targetId),
  dropText: (text: string) => ipcRenderer.invoke('ingest:text', text),
  startDrag: (ids: number[]) => ipcRenderer.send('drag:start', ids)
})
```

```ts
// renderer
function onDrop(e: React.DragEvent, targetId?: number) {
  e.preventDefault()
  e.stopPropagation()
  const files = Array.from(e.dataTransfer.files)
  if (files.length) return window.whelf.dropFiles(files, targetId)
  const uri = e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find((l) => l && !l.startsWith('#'))
  const text = uri || e.dataTransfer.getData('text/plain')
  if (text) return window.whelf.dropText(text)
}
```

- Call `preventDefault()` on `dragover`, or the drop will not fire.
- Also block default drop behaviour on `window`, so the app never navigates to a dropped file.
- A browser image may arrive as a file with no local path, or only as a URL. If the path is empty, send the file's bytes (`arrayBuffer()`) to main. Downloading from a URL requires network access, so make that opt-in.
- Show a full-dock **Drop to save** overlay for external drags, not drags started in Whelf.

| Dropped on | Result |
|---|---|
| Empty dock area | New item (several images become separate cards by default) |
| Empty area with `Alt` held | New group from all dropped images |
| Image card or open group | Add images to that group |
| Whelf image or file card onto another image or file card | Combine the cards as an image group or file group |

### 7.4 Pick and drop to paste (drag out)

Use two methods, based on item type.

| Type | Method | Target receives |
|---|---|---|
| Text, code, URL, color | HTML5 `dataTransfer.setData` | Text inserted at the drop point |
| Image, stack, file | Electron `webContents.startDrag` | Real files |
| Mixed multi-selection | `startDrag` (text exported as `.txt` or `.url`) | Real files |

```ts
// renderer: dragIds = the selection if the dragged card is in it, otherwise just that card
function onDragStart(e: React.DragEvent, item: Item, dragIds: number[]) {
  if (dragIds.length === 1 && ['text', 'code', 'url', 'color'].includes(item.type)) {
    e.dataTransfer.setData('text/plain', item.content ?? '')
    if (item.type === 'url') e.dataTransfer.setData('text/uri-list', item.content ?? '')
    e.dataTransfer.effectAllowed = 'copy'
    return
  }
  e.preventDefault()
  window.whelf.startDrag(dragIds)
}
```

The list query returns shortened text for cards, so load the full `content` on pointer-down before a drag can start. `dragstart` cannot wait for a database call.

```ts
// main
import { ipcMain, nativeImage } from 'electron'

export function registerDrag(
  resolvePaths: (ids: number[]) => string[],
  iconFor: (ids: number[]) => string
) {
  ipcMain.on('drag:start', (event, ids: number[]) => {
    const files = resolvePaths(ids)
    if (!files.length) return
    const icon = nativeImage.createFromPath(iconFor(ids)).resize({ width: 64 })
    event.sender.startDrag({ file: files[0]!, files, icon })
  })
}
```

- `resolvePaths` must be **fast and synchronous**. Prepare temp files on pointer hover or pointer-down.
- Phase 4 decision: automatic preparation stages at most 100 MB per drag. For a larger
  staged selection, the first drag attempt starts preparation; show its status and ask
  the user to drag again when ready. This avoids copying large files merely on hover.
- Phase 4 decision: keep staging for at least 24 hours and remove older staging on
  startup, because the Windows clipboard or a destination may still reference it.
  References retained longer than this are not guaranteed to remain valid.
- Managed assets have hashed names. Stage a hard link or copy in `drag-temp/` using the **original filename**.
- Native file drags use the source card snapshot as the drag image, falling back
  to the file icon if capture is unavailable. Windows controls the native
  file/path label; Alt-drag remains the path-free internal grouping gesture.
- Check that linked files still exist. Show **File moved or deleted** if not.
- Resolve paths from item IDs only. Never accept raw paths from the renderer for drag-out.
- While Whelf's own drag is active, remember the IDs. If it drops back onto a card, treat it as **merge into group**, not a new import.
- Verify both methods early with Notepad, Word, VS Code, Explorer, Chrome upload fields, Slack and WhatsApp Desktop, using the non-activating window.

---

## 8. Feature implementation

### 8.1 Comments (F5)

- Right-click then **Add label**, or press `C` on a focused card.
- Small popover anchored to the card, up to 200 characters.
- `Enter` saves, `Esc` cancels.
- On the card, the comment becomes the **title line**, like EdgeDrop's notes.
- Included in search.
- Individual stack or file-group members can have comments. Existing per-image
  captions are used as member comments and remain stored as asset captions.
- Phase 5 decision: combine comments when stacking images. If the combined comment
  exceeds 200 characters, stop the merge and ask the user to shorten the comments.

### 8.2 Pinning (F7)

- Pin icon on hover, always visible when pinned, or press `P`.
- Pinned cards stay at the start of every category, followed by a thin divider.
- Drag to reorder pinned cards and save `pin_order`. This internal reorder uses a pin handle, so it does not conflict with drag-out.
- Members inside image and file groups can be pinned independently without leaving
  the group. Ungrouping carries each member's pin to its new card.
- A group containing a pinned member is protected from Clear, retention and storage
  limits; removing a pinned member requires confirmation.

### 8.3 Multi-select (F3, F6)

| Input | Result |
|---|---|
| Checkbox on hover | Select or unselect |
| `Ctrl` + click | Toggle one |
| `Shift` + click | Range select |
| `Ctrl` + `A` | Select all in the current view |
| `Delete` | Delete selected |
| `Esc` | Clear selection, then close dock |

The selection toolbar replaces Clear while items are selected, with actions to
delete the selection or clear the selection. Image selections can be merged into
an image group; file-only or mixed image/file selections can be merged into a file group.
In All, merge is offered only when all selected items are loaded and supported.
Other categories offer deletion without merge. Drag a selected card to drag the
selection; drag selected image or file cards onto another image or file card to
combine them. The right-click menu also provides selection actions.

- Store selected IDs in a `Set` plus one `anchorId` for ranges.
- Clicking a card during selection mode toggles it instead of pasting.
- Deleting a selection that includes pinned items asks for confirmation.
- Individual files inside a group or stack can be selected and dragged externally,
  removed with Undo, or moved out into separate Whelf cards.
- Phase 5 decision: stop file-group removal if the remaining group matches another
  existing card; ask the user to resolve the duplicate rather than merging it.
- Phase 5 decision: Copy joins text-only selections with newlines; a selection
  containing files or images is copied as files, with text exported as text files.

### 8.4 Delete, Clear and Undo (F13)

All deletes are **soft deletes** first.

```sql
-- Clear: everything except pinned. :type limits it to the open category, NULL clears all.
UPDATE items SET deleted_at = :now
WHERE deleted_at IS NULL AND is_pinned = 0
  AND (:type IS NULL OR type = :type);
```

- The button label shows the scope: **Clear all** or **Clear Images**.
- Show **Cleared 24 items. Undo** for 8 seconds.
- Undo restores only the IDs from that action.
- Capture the affected IDs inside the same transaction.
- If undo fails because the same content was copied again, keep the newer card.
- A purge job permanently removes soft-deleted rows after 60 seconds, and again at startup.
- Then delete managed files that **no remaining asset row** references. Include soft-deleted rows in this check.
- Add `PRAGMA secure_delete = ON` if deleted text should be overwritten in the database file. This does not guarantee forensic erasure.

### 8.5 Preview (F8)

Open eligible items with `Space` or the context menu. Files and colors have no
preview action; file groups can be opened to access their members. The preview is
a flyout **below** the top dock or **beside** a side dock.

| Type | Preview |
|---|---|
| Text | Scrollable text, word and character count |
| URL | Domain, path, full URL, **Open** and **Copy clean link** |
| Image | Fully fitted preview without scrolling |
| Stack | One fitted image at a time with Previous/Next arrows over the image; no thumbnail strip |

- File and image context menus provide **Open** for individual assets using the
  Windows association, with confirmation for executables and scripts. Managed
  files are opened from a correctly named temporary copy, not the stored hash.
  Text **Open** writes a temporary `.txt` copy; external edits do not update Whelf.
  Temporary copies can remain in `drag-temp/` until a later startup after 24 hours.
- **Show in folder** reveals the recorded original; it reports an unavailable
  location for older managed items or items without an original file. **Copy
  RGB** on colors preserves alpha using RGBA when needed. Links retain Preview
  and Open, and their cards do not repeat the URL or show a Link label.
- Serve assets through a custom `whelf://asset/<id>` protocol. Resolve the ID in main, and never expose raw file paths as URLs.
- Image and file group previews show each member's comment or filename, never the
  group comment or name. Single-item previews show their comment or title/filename.
- Render copied HTML as **plain text**. Never inject it into the app's DOM.
- Do not fetch link previews from the web in v1.

### 8.6 Editor (F9)

- Opens in the preview area, enlarging it to about 720 x 420.
- Text cards also offer direct **Edit** in their context menu.
- Text and URLs use a `textarea`. Code uses CodeMirror 6, loaded with `React.lazy`.
- Buttons: **Save** (`Ctrl+S`), **Save as new** (`Ctrl+Shift+S`), **Copy**, **Cancel**.
- Tools: trim, UPPER, lower, Title Case, format JSON, remove tracking parameters, undo.
- On save: reclassify, recompute the hash, reindex, set `updated_at` and `last_used_at`.
- If the new hash matches another card, ask whether to merge. Keep the comment and pin state.
- Editing text removes the saved `html`, so old formatting is never pasted.
- Auto-save a draft in memory, hold the dock open, and ask before discarding changes.
- Validate edited URLs and warn, but allow saving as plain text.
- Phase 6 decisions: on an edit merge, combine distinct comments; if they exceed
  200 characters, stop and ask the user to shorten them. Clean links remove only
  `utm_*` parameters.
- Phase 6 decision: use highlight.js for automatic code-preview highlighting,
  since captured code has no language label; keep CodeMirror lazy-loaded for editing.
  Automatic language detection is best effort.

### 8.7 Uploading files (F10)

Ways to add: **+** button (file dialog), drag and drop, or Explorer copy.

| Source | Default storage |
|---|---|
| **+** button | `managed` copy up to 100 MB; ask above that |
| Drag and drop | `managed` copy up to 100 MB, otherwise `linked` |
| Explorer `Ctrl+C` | `linked` |

- Uploaded files should be **pinned or exempt from retention** by default. Provide the setting **Keep uploads until I delete them** (on).
- Copy asynchronously with progress. Stream the hash for large files.
- Copy to a temp name, then rename, so a partial copy is never listed.
- Identical managed files share one stored copy.
- Folders are always `linked`.
- Show a badge: **Saved copy** or **Linked**.
- Never run a file automatically. Ask for confirmation before opening executables and scripts (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.js`, `.lnk`).

### 8.8 Categories (F11, F12)

Tabs, in order:

`All Items | Texts | Images | URLs | Code | Colors | Files`

- **All Items** is the default every time the app starts.
- Setting: **Reopen on All Items** (on) or remember the last tab.
- Use icons with tooltips, as in EdgeDrop. The selected icon sits in a white circle.
- `Ctrl+1` to `Ctrl+7` switches tabs.
- Search works inside the current tab.
- Each tab keeps its own scroll position while the dock is open.

### 8.9 Image groups (F14)

Example: an image group titled **Family Photos** holds all related images under one card.

Create a group:

- Select several image cards and drag them onto an image or file card.
- Drag one image card onto another.
- Drop images onto an image card.
- Upload several images together.
- Copy several image files together.

Manage a group:

- The card shows three layered thumbnails and a count badge without an inner background;
  clicking it or choosing **Open group** opens the group.
- **Ungroup** in the item options turns every member into a separate card.
- The vertically scrolling grid shows individual cards. Select members to delete
  with Undo or move them into separate Whelf cards; selecting all moves all out.
- The image-group header shows the group comment, falling back to "Image group".
  Selection actions are round icon buttons beside Close and do not shift the grid.
- Right-click a member to copy, comment, preview, show in folder, copy its path,
  delete it, or move it out. Drag a member or selection to another application.
- Each member has its own pin toggle; pinning does not pin the whole group.
- The group-name, caption and reorder controls are removed; existing names and
  captions remain stored, and existing captions are available as member comments.
- Member comments move to the resulting cards when members are moved out. If
  comments cannot be combined within 200 characters, stop without data loss.
- If moving file-group members would collide with an existing card, stop without
  modifying either card. Linked originals are never modified or deleted.
- **Paste** places all image files on the clipboard. Some apps accept only one pasted image or none, so dragging is the fallback.
- No hard limit; virtualize the grid for large groups.

Rules:

- A stack's `content_hash` is `stack:<random UUID>`, so editing it never causes duplicate conflicts.
- Merge in one transaction: move assets, renumber `position`, merge comments, keep pinned if either was pinned, delete the empty source, reindex.
- If one image remains, recompute its normal hash. If that hash already exists, merge with that card.
- Phase 5 decision: if matching images have different nonempty captions, stop the
  split or merge and ask the user to reconcile the captions rather than discard one.
- Phase 5 decision: if merging images would discard different custom names, stop
  and ask the user to reconcile the names first.
- A stack with zero images is deleted.

---

## 9. UI and UX specification

### 9.1 EdgeDrop-style layout

Based on EdgeDrop's demo recordings and style files:

- A **pure black** panel that appears to grow out of the screen edge.
- **Concave flare corners** where it meets the edge, plus large rounded outer corners.
- One header row: filter icons, a wide search pill, item count, Clear, settings.
- Dark grey cards with large radius and no heavy borders.
- Card footer: type or title on the left, time on the right.
- Hover shows a small floating action pill: pin, expand, copy, delete.
- A rounded dark context menu and matching detached label popup, plus a detached
  preview panel.

**Top dock**

```text
══╗                                                                        ╔══  screen edge
  ║ (●)T 🔗 ▢ </> ◐ 📄   [ 🔍 Search history...      ]  [24] [+] [Clear] ⚙ ║
  ║ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌─────           ║
  ║ │  image   │ │  stack   │ │ link     │ │ code     │ │                ║
  ║ │          │ │  ▣▣▣ 12  │ │ title    │ │ const .. │ │   → scroll     ║
  ║ │ name  2m │ │ Family   │ │ url  5m  │ │ js   1h  │ │                ║
  ║ └──────────┘ └──────────┘ └──────────┘ └──────────┘ └─────           ║
  ╚══════════════════════════════════════════════════════════════════════╝
```

**Side dock**

```text
┌────────────────────┐
│ (●)T 🔗 ▢ </> ◐ 📄 ⚙│
│ [ 🔍 Search...    ] │
│ ┌────────────────┐ │
│ │     card       │ │
│ └────────────────┘ │
│ ┌────────────────┐ │
│ │     card       │ │  ↓ scroll
│ └────────────────┘ │
│ 24        + Clear  │
└────────────────────┘
```

The icons in these sketches are placeholders. Use Lucide icons in the app.

### 9.2 Design tokens

The base values follow EdgeDrop's `tokens.css`.

```css
:root {
  --bg-dock: #000000;
  --bg-card: #141414;
  --bg-card-hover: #1c1c1c;
  --text-1: #ffffff;
  --text-2: rgba(255, 255, 255, 0.78);
  --text-3: rgba(255, 255, 255, 0.48);
  --divider: rgba(255, 255, 255, 0.08);
  --accent: #8b5cf6;
  --danger: #ff6b6b;
  --radius-dock: 24px;
  --radius-card: 18px;
  --radius-pill: 999px;
  --dur-fast: 140ms;
  --dur-base: 240ms;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --font-ui: 'Plus Jakarta Sans', 'Segoe UI', sans-serif;
  --font-mono: 'JetBrains Mono', 'Cascadia Mono', monospace;
}
```

Bundle fonts locally and include their licenses before release. For Phase 3, the user
approved using the local Windows fallback fonts and deferring this bundling to Phase 8;
the application must not fetch fonts over the network.

| Element | Size |
|---|---|
| Top dock | 960 x 248 |
| Card (top) | 188 x 168 |
| Card (side) | Full width x 120-168 |
| Header | 48 high |
| Card gap | 12 |
| Dock padding | 14 |
| Click target | At least 28 x 28 |

### 9.3 Card designs

| Type | Card content |
|---|---|
| Text | 5 lines, clamped |
| Code | Monospace, 6 lines, light highlighting, language tag |
| URL | Domain, readable title from the path, shortened URL |
| Color | Full swatch with value; text color chosen for contrast |
| Image | Thumbnail, dimensions |
| Stack | Layered thumbnails, name, count |
| File | Thumbnail or type icon, filename, size |

Add a color-coded type label (PDF red, spreadsheet green, and so on) and always include the text label too.

### 9.4 Animation

| Moment | Motion | Duration |
|---|---|---|
| Dock open | `clip-path` reveal from the edge, slight spring feel | 260-290 ms |
| Content | Fade in just behind the dock shape | 160 ms, 60 ms delay |
| Dock close | Faster, no bounce | 180-220 ms |
| New item | Slides and fades into first position | 220 ms |
| Card hover | Background change, actions fade in | 140 ms |
| Card press | Scale to 0.985 | 80 ms |
| Delete | Fade and shrink, others close the gap | 180 ms |
| Preview | Fade with 8 px offset | 180 ms |
| Drag near | Edge bar swells, drop overlay appears | 200 ms |
| Copied while closed | Small curve or pill pulses from the edge | 700 ms |

```css
.dock {
  clip-path: inset(0 35% 100% 35% round 0 0 24px 24px);
  transition: clip-path 200ms var(--ease-out);
}
.dock[data-state='open'] {
  clip-path: inset(0 0 0 0 round 0 0 24px 24px);
  transition: clip-path 280ms cubic-bezier(0.25, 1.1, 0.4, 1);
}
.dock-content {
  opacity: 0;
  transition: opacity 90ms linear;
}
.dock[data-state='open'] .dock-content {
  opacity: 1;
  transition: opacity 160ms linear 60ms;
}
.dock[data-position='left'] { clip-path: inset(35% 100% 35% 0 round 0 24px 24px 0); }
.dock[data-position='right'] { clip-path: inset(35% 0 35% 100% round 24px 0 0 24px); }
.dock[data-position='left'][data-state='open'] { clip-path: inset(0 round 0 24px 24px 0); }
.dock[data-position='right'][data-state='open'] { clip-path: inset(0 round 24px 0 0 24px); }

@media (prefers-reduced-motion: reduce) {
  .dock, .dock-content { transition-duration: 1ms !important; transition-delay: 0ms !important; }
}
```

- Draw flare corners as small SVGs **outside** the clipped element, and fade them in with the dock.
- Mirror the flare shapes for each position.
- Accept input as soon as opening starts. Never make the user wait for animation.
- The copy indicator needs a small visible window while the dock is hidden. Use the dock window with only the indicator rendered, shown inactive and fully click-through. Hide it afterwards.

### 9.5 Horizontal wheel scrolling

```ts
import { useEffect, type RefObject } from 'react'

export function useHorizontalWheel(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 0) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 40 : 1
      el.scrollBy({ left: e.deltaY * unit, behavior: 'auto' })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ref, enabled])
}
```

- Apply it to the card rail, category tabs and settings sections.
- Do not intercept the wheel inside a nested area that scrolls vertically, such as a long dropdown.
- Add edge fades to show that more content exists.
- Show a **Back to start** button after scrolling far.

**Settings layout:** Settings stays within the dock window bounds and uses three tabs: Behaviour, Position, and Appearance. Each tab contains horizontally scrollable cards with a short category label, title, description, and related controls. The mouse wheel scrolls between cards without a visible scrollbar, and individual cards do not scroll. Behaviour contains startup, item actions, visibility, history, data, and privacy options; Position contains edge placement, display, and edge activation; Appearance contains theme, accent, and feedback indicators.

### 9.6 Keyboard map

| Key | Action |
|---|---|
| `Alt+Space` | Open or close |
| `←` `→` (top) / `↑` `↓` (side) | Move between cards |
| `Enter` | Paste |
| `Shift+Enter` | Paste as plain text |
| `Ctrl+C` | Copy without pasting |
| `Space` | Preview |
| `E` | Edit |
| `C` | Comment |
| `P` | Pin |
| `Delete` | Delete |
| `Ctrl+Z` | Undo delete |
| `Ctrl+F` or just type | Search |
| `Ctrl+1` to `Ctrl+6` | Categories |
| `Alt+1` to `Alt+9` | Quick paste by position |
| `Esc` | Close one layer at a time |

When a text field is focused, single-key shortcuts must be disabled.

### 9.7 Extra UX suggestions

- **First-run tour** with three steps: hotkey test, copy something, drag it out.
- **Helpful empty states**, for example "Copy something, or drop a file here."
- **Toasts** for copied, deleted (with Undo) and errors.
- **Return to top on reopen** after a configurable idle period.
- **Newest item pre-selected** so `Alt+Space` then `Enter` pastes it.
- **Pause indicator** in the header and tray icon.
- **Missing file state:** dimmed card with a Remove button.
- **Accessibility:** visible focus ring, ARIA labels, good contrast, reduced motion.

---

## 10. Settings

### 10.1 Requested settings

**Dock position:** Top middle (default), Left middle, Right middle. Apply instantly and show a short preview animation.

**Color theme:** change both surface colors and accent.

| Theme | Dock | Card | Accent |
|---|---|---|---|
| OLED Black (default) | `#000000` | `#141414` | `#8b5cf6` |
| Dark | `#18181b` | `#29292e` | `#8b5cf6` |
| Light | `#f7f7f8` | `#ffffff` | `#6d28d9` |

Offer a custom accent picker. Apply themes with `data-theme` on the root element. The flares and edge bar must use the same color variables.

**Retention:** remove items not used for **1 day, 7 days (default), 30 days, custom, or Never**.

```sql
UPDATE items SET deleted_at = :now
WHERE deleted_at IS NULL
  AND is_pinned = 0
  AND last_used_at < :cutoff
  AND NOT (:keepCommented = 1 AND coalesce(trim(comment), '') <> '')
  AND NOT (:keepUploads = 1 AND source = 'upload');
```

- `cutoff = now - days * 86_400_000`. Skip the query when set to Never.
- Run at startup, hourly, after resume from sleep, and after the setting changes.
- Before applying a shorter period, show how many items will be removed.
- Show **Expires in 2 days** in the preview.

### 10.2 Suggested settings

| Group | Setting | Default |
|---|---|---|
| **General** | Start with Windows | Off, asked during onboarding |
| | Language | English |
| | Click action: paste or copy only | Paste |
| | Paste as plain text by default | Off |
| | Move item to front after paste | On |
| | Reopen on All Items | On |
| **Dock** | Global hotkey | `Alt+Space` |
| | Display | Cursor display |
| | Size: compact, medium, large | Medium |
| | Open on edge hover | On |
| | Hover delay | 200 ms |
| | Auto-close after paste | On |
| | Close on click outside | On |
| | Keep dock open | Off |
| | Hide in fullscreen apps | On |
| **Appearance** | Theme and accent | OLED Black |
| | Card density | Comfortable |
| | Font size | Normal |
| | Animation: full, reduced, off | Follow Windows |
| | Copy indicator | On |
| | Sound effects | Off |
| **Storage** | Retention | 7 days |
| | Keep commented items | On |
| | Keep uploads | On |
| | Maximum history items | 500 |
| | Storage budget | 1 GB |
| | Copy files up to | 100 MB |
| | Open data folder | Action |
| | Export and import backup | Action |
| **Privacy** | Pause capture (15 min, 1 hour, until resumed) | Off |
| | Excluded apps | Password managers |
| | Capture images, files | On |
| | Skip content that looks like a secret | On |
| | Clear unpinned items on restart | Off |
| | Delete all data, including pinned | Action with confirmation |
| **Shortcuts** | View and rebind | |
| **About** | Version, updates, licenses, logs | |

- Item and storage limits remove the **oldest unprotected** items first.
- If protected items alone exceed the budget, warn the user and delete nothing.
- "Delete all data" is deliberately different from Clear.
- Phase 7 decisions: backups are portable and unencrypted, with an explicit
  warning. Import merges into current history and preserves existing items when
  there are conflicts; importing keeps the current settings. A backup is a folder containing the database export and
  managed files. For history and storage limits, only pinned items are protected;
  comment and upload protection settings apply to retention. The storage budget
  counts stored text and unique managed assets and thumbnails, not linked originals.
  The budget is calculated from live items: text, titles, comments, languages,
  filenames and captions plus unique managed assets and thumbnails. The budget
  excludes database overhead, staging and orphaned files; physical disk use may
  also differ while deleted files await purge.
  Backups include recorded original paths for managed items as well as linked
  paths; these paths can reveal local folder and file names. Pinned group members
  protect their containing group from history and storage limits. Linked contents are not copied,
  so links may be unavailable on another PC. Conservative secret detection is enabled
  by default and is imperfect.

---

## 11. IPC and security

### 11.1 API surface

| Channel | Purpose |
|---|---|
| `items:list` | Page by category or search |
| `items:get` | Full item with assets |
| `items:update` | Title, comment, content, category |
| `items:pin` | Pin, unpin, reorder |
| `group:pin-asset` | Pin or unpin one group member |
| `items:delete`, `items:restore` | Delete and undo |
| `items:clear` | Clear except pinned |
| `items:copy`, `items:paste` | Use items |
| `stack:merge`, `stack:split`, `group:split` | Stacks and file groups |
| `ingest:files`, `ingest:text` | Drop and upload |
| `drag:start` | Native drag-out |
| `settings:get`, `settings:set` | Preferences |
| `dock:hide`, `dock:hold`, `dock:interactive` | Window control |
| `items:changed`, `dock:state` | Main to renderer events |

Keep channel names and payload types in `shared/ipc.ts`.

### 11.2 Security checklist

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Expose specific functions only, never raw `ipcRenderer`.
- Validate every IPC argument and sender in main (Zod works well).
- Use parameterized SQL only.
- Content Security Policy in `index.html`:

```html
<meta http-equiv="Content-Security-Policy"
  content="default-src 'self'; img-src 'self' whelf: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'">
```

- The development server may need a relaxed policy. Keep the strict one for production.
- Block navigation (`will-navigate`) and new windows (`setWindowOpenHandler`).
- Open only `http` and `https` links with `shell.openExternal`.
- Never log clipboard contents.
- Validate paths so managed operations cannot leave the data folder. Validate imported backups the same way.

### 11.3 Data protection

**Be honest with users:** this v1 design stores the database and asset files **unencrypted**. Any program running as that Windows user can potentially read them.

- Skip content flagged as private (6.4).
- Optionally detect likely secrets (private key headers, JWTs, common API key prefixes) and skip them.
- Detection is imperfect, so never describe it as guaranteed.
- For encryption later, either use an SQLCipher-compatible SQLite build, or encrypt content with a key protected by Electron `safeStorage`. Field encryption affects search, so decide before adding it. Asset files and thumbnails need protection too.

---

## 12. Performance

Targets to measure on your own PC (these are goals, not guarantees):

| Metric | Target |
|---|---|
| Hotkey to first visible frame | Under 100 ms |
| Search results with 5,000 items | Under 50 ms |
| Text capture to saved | Under 150 ms |
| Idle CPU | Close to 0% |
| Idle memory (all processes) | Under 200 MB |

How to get there:

- Pre-create the window and keep one renderer.
- Use clipboard events; keep polling slow.
- Page results (50 at a time) and virtualize cards.
- Send previews to the UI (first 500 characters), not full content.
- Load thumbnails lazily and never load originals in the card rail.
- `better-sqlite3` is synchronous: keep queries short.
- Hash and copy large files with streams, off the critical path. Use a utility process for heavy work.
- Lazy-load the editor, preview and settings.
- Animate `clip-path`, `transform` and `opacity` only, then profile on a low-end machine.
- Avoid blur effects on large surfaces.
- Pause timers and effects while hidden.

Electron is not the smallest option, so measure memory from Phase 1.

---

## 13. Suggested additions

### Add soon

| Feature | Value |
|---|---|
| **Quick paste** (`Alt+1-9`) | Very fast daily use |
| **Paste stack** | Queue several items, paste one by one in order |
| **Combine and paste** | Join selected text with newline, comma or custom separator |
| **Text transforms** | Case change, trim, JSON format, URL encode |
| **Clean URL** | Remove `utm_*` and similar tracking parameters |
| **Color converter** | HEX, RGB, HSL, CSS variable |
| **Incognito mode** | One-click pause from tray |
| **Source app label** | Know where an item was copied from |
| **Search filters** | `type:image`, `is:pinned`, `from:chrome` |
| **Backup and restore** | Move to a new PC |

`Source app label` and `Excluded apps` need the foreground or clipboard-owner process, plus a new `source_app` column. Treat the result as best effort.

### Later

- **Boards or collections** such as Work, College, Job Applications.
- **Snippets with placeholders** such as `{date}` and `{name}`.
- **OCR** to search text inside screenshots, run locally.
- **Screenshot redaction** before sharing.
- **QR code** for a URL, to open it on your phone.
- **Drag a stack out as ZIP**.
- **Per-app paste rules**.
- **Optional app lock** with Windows Hello.
- **Encrypted sync**, only after local use is stable.

Skip cloud sync, accounts and AI features in v1.

---

## 14. Build roadmap with AI IDE prompts

Estimates assume part-time work by one developer and are rough.

| Phase | Goal | Estimate |
|---|---|---|
| 0 | Risk spike | 3-4 days |
| 1 | Foundation and database | 1 week |
| 2 | Clipboard capture and paste | 1 week |
| 3 | Dock UI and categories | 1-1.5 weeks |
| 4 | Drag and drop, uploads | 1.5 weeks |
| 5 | Organize: comment, pin, select, clear, stacks | 1.5 weeks |
| 6 | Preview and editor | 1 week |
| 7 | Settings, themes, retention | 1 week |
| 8 | Polish, tests, installer | 1-2 weeks |

**MVP:** Phases 0-4, plus pin, delete, Clear and basic retention.

### How to use the prompts

- Add this guide to the project root and reference it in each prompt.
- Run **one phase at a time**.
- Test on Windows and commit before starting the next.
- Start each prompt with this block:

```text
Read whelf-implementation-guide.md. Implement only the phase below.
Rules: TypeScript strict mode. All SQLite, filesystem and Win32 code stays in the main process.
Use Electron's async clipboard API. Do not use File.path.
Show your plan and file list first. Do not add features from later phases.
When done, run typecheck and tests, then list the manual checks I must do on Windows.
```

If this is an existing codebase, add: **"First compare the current code with the guide, list the gaps, and change only what this phase needs."**

### Phase 0: Risk spike

```text
Build a throwaway Electron app that proves: (1) a transparent top-center window opens with Alt+Space,
(2) non-activating mouse mode and focused keyboard mode (section 5.2), (3) click-to-paste into the
previous app, (4) HTML5 text drag-out and startDrag multi-file drag-out, (5) file drop in using
webUtils.getPathForFile, (6) click-through on transparent areas.
```

**Done when:** all six work in Notepad, VS Code, Explorer, Chrome and one chat app. If one fails, fix the design before continuing.

### Phase 1: Foundation

```text
Set up the project from section 2. Add the schema and migrations from section 4, an items repository
with list, search, insert-or-bump, update, soft delete and restore, a typed preload bridge,
tray icon and single-instance lock. Write Vitest tests for the SQL.
```

**Done when:** repository tests pass and data survives a restart. Run database tests under Electron or Node with the same `better-sqlite3` package.

### Phase 2: Clipboard

```text
Implement section 6 and section 7.2: event-based watcher, privacy flags, CF_HDROP reading,
classification with unit tests, deduplication, thumbnails, self-write suppression,
copy and paste for text, images and files.
```

**Done when:** all types appear once, Whelf's own pastes create no duplicates, and flagged content is skipped.

### Phase 3: Dock UI

```text
Implement sections 5 and 9: all three positions, state machine, open and close animation, flare corners,
header, seven category tabs with All Items as default, type-specific cards, search, horizontal wheel
scrolling, virtualization and keyboard navigation.
```

For image cards, implement the thumbnail-only portion of the ID-based `whelf://` protocol
in this phase. Resolve IDs in main and serve only managed thumbnails; full asset serving
and previews remain in Phase 6. This timing change was approved for Phase 3.

**Done when:** it opens smoothly at 100%, 150% and 200% scaling and on two monitors.

### Phase 4: Drag and drop

```text
Implement sections 7.3, 7.4 and 8.7: drop to copy, edge-drag opening, native drag-out,
multi-item drag, temp file staging, upload button, managed and linked storage.
```

For Phase 4 drag-and-drop, the user approved bringing forward only the minimal
multi-selection and image-grouping behavior needed for multi-item drag and drops
onto image cards. Full selection and stack-management controls remain in Phase 5.

**Done when:** five mixed files drag into Explorer with correct names, and originals are never deleted.

### Phase 5: Organize

```text
Implement sections 8.1 to 8.4 and 8.9: comments, pins, multi-select bar, soft delete with undo,
Clear except pinned, purge of unreferenced assets, and image groups with merge, split,
reorder, captions and ungroup.
```

**Done when:** Clear never removes pinned items, and Undo restores exactly what was removed.

### Phase 6: Preview and editor

```text
Implement sections 8.5 and 8.6. Lazy-load CodeMirror. Extend whelf:// to serve assets by ID.
Never render copied HTML. Protect unsaved changes.
```

**Done when:** every type has a preview, and edited items are searchable immediately.

### Phase 7: Settings

```text
Implement section 10: horizontal settings columns, hotkey recorder with conflict handling,
themes, retention job, limits, privacy controls, start with Windows and backup export/import.
Show only settings that work.
```

**Done when:** every visible setting applies and persists. Test retention by editing timestamps, not by waiting.

### Phase 8: Polish and release

```text
Add onboarding, empty and error states, accessibility, reduced motion, performance measurements
against section 12, Playwright smoke tests and the NSIS installer.
Review against the security checklist in section 11.2.
```

**Done when:** a clean Windows machine can install, use and uninstall the app.

---

## 15. Testing

### Automated

- `classify()` with a table of URLs, colors, code and normal sentences.
- Insert-or-bump, search with quotes and symbols, short queries.
- Clear keeps pinned items.
- Retention respects pinned, commented, uploaded and Never.
- Purge keeps shared and linked files.
- Stack merge, split and one-image cases.
- `buildDropFiles()` with spaces and non-English names.
- Migrations from every earlier version.

### Manual checklist

- [ ] Copy from Notepad, Word, Excel, Chrome, VS Code and Snipping Tool.
- [ ] Copy 1, 10 and 500 files.
- [ ] Copy from a password manager: nothing is saved.
- [ ] Paste into normal and administrator apps.
- [ ] Drag out to Explorer, Word, Gmail upload, Slack and WhatsApp Desktop.
- [ ] Drag in from Explorer and a browser.
- [ ] Hotkey with PowerToys, Copilot or other assistants running.
- [ ] 100%, 125%, 150% and 200% scaling.
- [ ] Two monitors with different scaling; unplug one.
- [ ] Taskbar on auto-hide.
- [ ] Sleep, lock, resume and Explorer restart.
- [ ] Fullscreen video and game.
- [ ] Hindi, Marathi and emoji in text and filenames.
- [ ] Disk full or read-only data folder.
- [ ] Windows 10 and Windows 11, if you plan to support both.

---

## 16. Packaging and release

Add to `package.json`:

```json
{
  "build": {
    "appId": "com.yourname.whelf",
    "productName": "Whelf",
    "directories": { "output": "dist", "buildResources": "resources" },
    "files": ["out/**/*", "resources/**/*", "package.json"],
    "asarUnpack": ["**/*.node", "**/node_modules/koffi/**/*", "**/node_modules/@koromix/**/*"],
    "win": { "target": [{ "target": "nsis", "arch": ["x64"] }], "icon": "resources/icon.ico" },
    "nsis": { "oneClick": false, "perMachine": false, "allowToChangeInstallationDirectory": true }
  }
}
```

- Test the **packaged** app early. Native module paths often differ from development.
- Startup: `app.setLoginItemSettings({ openAtLogin })`.
- Back up the database before running a new migration, using SQLite's backup API.
- Unsigned installers can trigger Windows SmartScreen. Consider code signing or the Microsoft Store.
- Add updates with `electron-updater` after the first stable release.
- Keep Electron updated to a supported version.
- Publish a short privacy statement that matches what the app really does.

---

## 17. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| `Alt+Space` conflict | Dock does not open, or two tools react | Test step and rebinding |
| Focus restore fails | Paste goes nowhere | Phase 0 test, copy-only fallback |
| Administrator apps | Auto-paste is blocked | Ask the user to press `Ctrl+V` |
| Drag behaviour differs between apps | Some drops fail | Compatibility matrix |
| Transparent window glitches | Flicker or blocked clicks | Phase 0, multi-monitor tests |
| Clipboard locked or delayed | Missed copies | Retry, sequence check |
| Sensitive data saved | Privacy exposure | Flags, exclusions, pause, clear notice |
| Storage growth | Slow app, full disk | Limits and purge |
| Antivirus reaction to input and clipboard APIs | Warnings | Code signing, clear documentation |
| Too much scope | Release delay | Ship the MVP first |

### Definition of done for v1

- [ ] All 14 functional requirements work in the packaged app.
- [ ] All three dock positions work.
- [ ] Pinned items survive Clear, retention and limits.
- [ ] Linked source files are never modified or deleted.
- [ ] Privacy-flagged content is not stored.
- [ ] Performance has been measured.
- [ ] Required third-party licenses are included.

---

## 18. References

- [EdgeDrop website](https://www.edgedrop.app/)
- [EdgeDrop repository](https://github.com/Deepender25/Edge-Drop)
- [Electron clipboard API](https://www.electronjs.org/docs/latest/api/clipboard)
- [Electron breaking changes](https://github.com/electron/electron/blob/main/docs/breaking-changes.md)
- [better-sqlite3 releases](https://github.com/WiseLibs/better-sqlite3/releases)
- [Windows clipboard formats](https://learn.microsoft.com/en-in/windows/win32/dataxchg/clipboard-formats)
