import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

describe('context menu and toasts in Electron', () => {
  it('supports keyboard actions, toast timing, undo and menu shortcuts', async () => {
    const executable: unknown = createRequire(import.meta.url)('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const dir = mkdtempSync(join(tmpdir(), 'whelf-phase4-'))
    const server = await createServer({
      configFile: false, root: join(process.cwd(), 'src'), plugins: [react()],
      server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent'
    })
    try {
      await server.listen()
      const address = server.httpServer?.address()
      if (!address || typeof address === 'string') throw new Error('Renderer test server unavailable')
      const preload = join(dir, 'preload.cjs')
      writeFileSync(preload, `
        const { ipcRenderer } = require('electron');
        const item = { id: 1, type: 'text', title: 'First', comment: null, preview: 'Text',
          language: null, isPinned: false, lastUsedAt: Date.now(), assetCount: 0, filename: null,
          thumbnailAssetId: null, thumbnailAssetIds: [], hasOrigin: false, width: null, height: null,
          sizeBytes: null, storage: null };
        let items = [item];
        let cancelDelete = false;
        let notifyItemsChanged = () => {};
        window.probeSetImages = () => {
          items = [{ ...item, type: 'image' }, { ...item, id: 2, type: 'image' }];
          notifyItemsChanged();
        };
        window.probeResetItems = () => { items = [item]; notifyItemsChanged() };
        window.probeCancelDelete = () => { cancelDelete = true };
        const subscribe = () => () => {};
        const noop = () => Promise.resolve();
        window.contextMenu = { select: async id => ipcRenderer.send('selected', id), dismiss: noop };
        window.whelf = {
          getDockStatus: async () => ({ position: 'top', state: 'opening', mode: 'keyboard', dockExtent: 100 }),
          onDockStatus: subscribe, onItemsChanged: handler => { notifyItemsChanged = handler; return subscribe() }, onIngestProgress: subscribe,
          onDragInvalidated: subscribe, onPreferencesChanged: subscribe,
          getPreferences: async () => ({ preferences: { theme: 'light', uiScale: 'default',
            accent: null, clickAction: 'copy', reopenAll: false, retentionDays: null }, displays: [], canStartWithWindows: false }),
          listCards: async () => ({ items, total: items.length }),
          copyItem: async () => true,
          pinItems: async (ids, pinned) => ipcRenderer.send('action', 'pin', ids[0], pinned),
          pasteItem: async id => { ipcRenderer.send('action', 'paste', id); return true },
          deleteItems: async ids => {
            if (cancelDelete) { cancelDelete = false; await new Promise(resolve => setTimeout(resolve, 300)); return [] }
            items = []; return ids
          },
          restoreItems: async ids => { items = [item]; return { restored: ids, conflicts: [], unavailable: [] } },
          getItem: async () => ({ ...item, content: 'Text', assets: [] }),
          copyPreviewText: noop, setPreviewVisible: noop, setEditorActive: noop,
          prepareDrag: async () => ({ needsAction: false, token: 'test', text: 'text', url: null }),
          setDockInteractive: noop, focusDock: noop, dockAnimationFinished: noop
        };
      `)
      const entry = join(dir, 'test.cjs')
      writeFileSync(entry, `
        const { app, BrowserWindow, ipcMain } = require('electron');
        const assert = require('node:assert/strict');
        app.setPath('userData', ${JSON.stringify(dir)});
        app.on('window-all-closed', () => {});
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        let selected = null;
        const actions = [];
        ipcMain.on('selected', (_, id) => { selected = id });
        ipcMain.on('action', (_, ...values) => actions.push(values));
        app.whenReady().then(async () => {
          const create = () => new BrowserWindow({ show: false, width: 720, height: 240,
            webPreferences: { preload: ${JSON.stringify(preload)}, contextIsolation: false,
              sandbox: false, backgroundThrottling: false } });
          const win = create();
          const url = ${JSON.stringify(`http://127.0.0.1:${address.port}/`)};
          await win.loadURL(url);
          const run = script => win.webContents.executeJavaScript(script);
          const deadline = Date.now() + 10000;
          while (!await run('!!document.querySelector(".card-main")')) {
            if (Date.now() > deadline) throw new Error('Cards did not load');
            await wait(50);
          }
          await run('window.probeSetImages()');
          while (await run('document.querySelectorAll(".select-action").length') !== 2) {
            if (Date.now() > deadline) throw new Error('Image cards did not load');
            await wait(50);
          }
          await run('document.querySelectorAll(".select-action")[0].click()');
          assert.equal(await run('document.querySelector(".count").textContent'), '1');
          assert.equal(await run('!!document.querySelector("[aria-label^=\\\\"Merge selected into\\\\"]")'), false);
          await run('document.querySelectorAll(".select-action")[1].click()');
          assert.equal(await run('document.querySelector(".count").textContent'), '2');
          assert.equal(await run('!!document.querySelector("[aria-label=\\\\"Merge selected into image group\\\\"]")'), true);
          await run('document.querySelector("[aria-label=\\\\"Clear selection\\\\"]").click(); window.probeResetItems()');
          while (await run('document.querySelectorAll(".select-action").length') !== 1) {
            if (Date.now() > deadline) throw new Error('Original card did not reload');
            await wait(50);
          }
          await run('window.probeCancelDelete(); document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))');
          await wait(180);
          assert.equal(await run('!!document.querySelector(".card.deleting")'), false);
          await wait(200);
          assert.equal(await run('!!document.querySelector(".card-main")'), true);
          assert.equal(await run('!!document.querySelector(".toast")'), false);
          await run('document.querySelector(".search-wrap input").focus()');
          await run('document.querySelector(".search-wrap input").dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }))');
          await wait(100);
          assert.ok(actions.some(([name, id, pinned]) => name === 'pin' && id === 1 && pinned));
          actions.length = 0;
          await run('(() => { const input = document.querySelector(".search-wrap input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "query"); input.dispatchEvent(new Event("input", { bubbles: true })); input.blur(); })()');
          await wait(100);
          await run('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
          await wait(100);
          assert.equal(await run('document.querySelector(".search-wrap input").value'), '');
          await run('document.querySelector(".card-main").focus()');
          await run('document.querySelector(".card-main").dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }))');
          await wait(100);
          assert.ok(actions.some(([name, id, pinned]) => name === 'pin' && id === 1 && pinned));
          await run('document.querySelector(".card-main").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))');
          await wait(100);
          assert.ok(actions.some(([name, id]) => name === 'paste' && id === 1));
          await run('document.querySelector(".card-main").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))');
          assert.equal(await run('document.activeElement.classList.contains("rail")'), true);
          assert.equal(await run('document.querySelector(".rail").getAttribute("aria-activedescendant")'), 'item-1');
          await run('document.querySelector(".rail").dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }))');
          await wait(900);
          await run('document.querySelector(".card-main").click()');
          await wait(800);
          assert.equal(await run('document.querySelector(".toast")?.textContent.trim()'), 'Copied');
          await run('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))');
          await wait(250);
          assert.equal(await run('document.querySelectorAll(".toast").length'), 2);
          assert.match(await run('document.querySelector(".toast button").parentElement.textContent'), /Deleted.*Undo/);
          await wait(1100);
          assert.equal(await run('document.querySelectorAll(".toast").length'), 1);
          await run('document.querySelector(".rail").dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))');
          await wait(200);
          assert.equal(await run('document.querySelectorAll(".toast").length'), 0);
          assert.equal(await run('!!document.querySelector(".card-main")'), true);
          await run('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))');
          await wait(4500);
          assert.equal(await run('!!document.querySelector(".toast button")'), true);
          await wait(900);
          assert.equal(await run('!!document.querySelector(".toast button")'), false);
          const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
          win.webContents.reload();
          await reloaded;
          const previewDeadline = Date.now() + 10000;
          while (!await run('!!document.querySelector(".card-action")')) {
            if (Date.now() > previewDeadline) throw new Error('Card did not reload');
            await wait(50);
          }
          await run('document.querySelector(".card-main").focus()');
          await run('document.querySelector(".card-main").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))');
          while (!await run('!!document.querySelector(".preview-header button:not(.preview-close)")')) {
            if (Date.now() > previewDeadline) throw new Error('Preview did not load');
            await wait(50);
          }
          await run('document.querySelector(".preview-header button:not(.preview-close)").click()');
          await wait(150);
          await run('Array.from(document.querySelectorAll(".editor-actions button")).find(button => button.textContent === "Copy").click()');
          await wait(100);
          assert.equal(await run('document.querySelector(".toast")?.textContent.trim()'), 'Copied');
          const popup = create();
          const options = [{ id: 'copy', label: 'Copy', icon: 'clipboard', shortcut: 'Ctrl+C' },
            { id: 'preview', label: 'Preview', icon: 'expand', shortcut: 'Space', disabled: true },
            { id: 'delete', label: 'Delete', icon: 'trash', destructive: true, shortcut: 'Delete' }];
          const query = new URLSearchParams({ 'context-menu': '', items: JSON.stringify(options), theme: 'light' });
          await popup.loadURL(url + '?' + query);
          const popupRun = script => popup.webContents.executeJavaScript(script);
          const menuDeadline = Date.now() + 10000;
          while (!await popupRun('!!document.querySelector(".context-menu button")')) {
            if (Date.now() > menuDeadline) throw new Error('Menu did not load');
            await wait(50);
          }
          assert.equal(await popupRun('document.querySelector(".context-menu button").getBoundingClientRect().height'), 32);
          assert.equal(await popupRun('document.querySelector(".context-menu kbd").textContent'), 'Ctrl+C');
          await popupRun('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))');
          await wait(100);
          assert.equal(selected, null);
          await popupRun('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }))');
          await wait(100);
          assert.equal(selected, 'copy');
          win.destroy(); popup.destroy(); app.quit();
        }).catch(error => { console.error(error); app.exit(1) });
      `)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn(executable, [entry], { cwd: process.cwd(), env, timeout: 30_000 })
        let stderr = ''
        child.stderr.setEncoding('utf8')
        child.stderr.on('data', (data: string) => { stderr += data })
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, stderr }))
      })
      expect(result.stderr).toBe('')
      expect(result.code).toBe(0)
    } finally {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 45_000)
})
