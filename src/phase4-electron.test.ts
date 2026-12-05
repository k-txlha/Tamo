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
        let notifyDockStatus = () => {};
        window.probeSetImages = () => {
          items = [{ ...item, type: 'image' }, { ...item, id: 2, type: 'image' }];
          notifyItemsChanged();
        };
        window.probeResetItems = () => { items = [item]; notifyItemsChanged() };
        window.probeSetGroup = () => {
          items = [{ ...item, type: 'file', title: 'Group', assetCount: 5, filename: 'a.txt' }];
          notifyItemsChanged();
        };
        window.probeSetImageGroup = () => {
          items = [{ ...item, type: 'image', title: 'Images', assetCount: 2 }];
          notifyItemsChanged();
        };
        window.probeSetPosition = position => notifyDockStatus({ position, state: 'opening', mode: 'keyboard', dockExtent: 100 });
        window.probeSetIndicator = position => notifyDockStatus({ position, state: 'indicator', mode: 'keyboard', dockExtent: 100 });
        window.probeCancelDelete = () => { cancelDelete = true };
        const subscribe = () => () => {};
        const noop = () => Promise.resolve();
        window.contextMenu = { select: async id => ipcRenderer.send('selected', id), dismiss: noop };
        window.whelf = {
          getDockStatus: async () => ({ position: 'top', state: 'opening', mode: 'keyboard', dockExtent: 100 }),
          onDockStatus: handler => { notifyDockStatus = handler; return subscribe() }, onItemsChanged: handler => { notifyItemsChanged = handler; return subscribe() }, onIngestProgress: subscribe,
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
          getFileGroup: async () => ({ id: 1, title: 'Group', comment: null, isPinned: false, assets: [
            { id: 11, name: 'a.txt', caption: null, isPinned: true, hasThumbnail: false, hasOrigin: true },
            { id: 12, name: 'b.txt', caption: null, isPinned: true, hasThumbnail: false, hasOrigin: true },
            { id: 13, name: 'c.txt', caption: null, isPinned: false, hasThumbnail: false, hasOrigin: true },
            { id: 14, name: 'd.txt', caption: null, isPinned: false, hasThumbnail: false, hasOrigin: true },
            { id: 15, name: 'e.txt', caption: null, isPinned: false, hasThumbnail: false, hasOrigin: true }
          ] }),
          getStack: async () => ({ id: 1, title: 'Images', comment: null, isPinned: false, assets: [
            { id: 21, name: 'a.png', caption: null, isPinned: true, hasThumbnail: false, hasOrigin: true },
            { id: 22, name: 'b.png', caption: null, isPinned: false, hasThumbnail: false, hasOrigin: true }
          ] }),
          showContextMenu: async request => { ipcRenderer.send('action', 'group-menu', request); return null },
          closeContextMenu: noop,
          copyPreviewText: noop, setPreviewVisible: noop, setEditorActive: noop,
          prepareDrag: async () => ({ needsAction: false, token: 'test', text: 'text', url: null }),
          startDrag: async token => ipcRenderer.send('action', 'group-drag', token),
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
          for (const scale of ['compact', 'default', 'large']) {
            await run('document.documentElement.dataset.uiScale = ' + JSON.stringify(scale));
            const dimensions = {};
            for (const position of ['top', 'left', 'right']) {
              await run('window.probeSetIndicator(' + JSON.stringify(position) + ')');
              await wait(50);
              dimensions[position] = await run(\`(() => {
                const indicator = document.querySelector('.copy-indicator').getBoundingClientRect();
                const icon = document.querySelector('.copy-indicator svg').getBoundingClientRect();
                return { width: indicator.width, height: indicator.height,
                  iconWidth: icon.width, iconHeight: icon.height };
              })()\`);
            }
            for (const position of ['left', 'right']) {
              assert.equal(dimensions[position].width, dimensions.top.height, position + ' indicator depth at ' + scale);
              assert.equal(dimensions[position].height, dimensions.top.width, position + ' indicator length at ' + scale);
              assert.equal(dimensions[position].iconWidth, dimensions.top.iconWidth, position + ' icon width at ' + scale);
              assert.equal(dimensions[position].iconHeight, dimensions.top.iconHeight, position + ' icon height at ' + scale);
            }
          }
          await run('document.documentElement.dataset.uiScale = "default"; window.probeSetPosition("top")');
          await wait(50);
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
          await run('window.probeSetGroup()');
          while (await run('document.querySelector(".card")?.dataset.itemType') !== 'file') {
            if (Date.now() > deadline) throw new Error('Group card did not load');
            await wait(50);
          }
          await run('document.querySelector(".card-main").click()');
          while (await run('document.querySelectorAll(".stack-card").length') < 2) {
            if (Date.now() > deadline) throw new Error('Group members did not load');
            await wait(50);
          }
          for (const position of ['top', 'left', 'right']) {
            await run('window.probeSetPosition(' + JSON.stringify(position) + ')');
            for (const scale of ['compact', 'default', 'large']) {
              await run('document.documentElement.dataset.uiScale = ' + JSON.stringify(scale));
              const spacingDeadline = Date.now() + 2500;
              let gaps;
              do {
                gaps = await run(\`(() => {
                const rows = Array.from(document.querySelectorAll('.stack-row'));
                const first = rows[0]?.querySelectorAll('.stack-card');
                const second = rows[1]?.querySelector('.stack-card');
                const slotElement = document.querySelector('.virtual-card');
                if (!first?.length || !second || !slotElement) return null;
                const slot = getComputedStyle(slotElement);
                const a = first[0].getBoundingClientRect(), b = second.getBoundingClientRect();
                const mainCard = document.querySelector('.card').getBoundingClientRect();
                const mainButton = document.querySelector('.header .upload').getBoundingClientRect();
                const groupButton = document.querySelector('.stack-header .stack-action').getBoundingClientRect();
                return {
                  position: ['top', 'left', 'right'].find(value => document.querySelector('.surface').classList.contains('position-' + value)),
                  expected: parseFloat(document.querySelector('.surface').classList.contains('position-top') ? slot.paddingRight : slot.paddingBottom),
                  vertical: b.top - a.bottom,
                  groupHeight: a.height,
                  mainHeight: mainCard.height,
                  widthDifference: a.width - mainCard.width,
                  leftDifference: a.left - mainCard.left,
                  topDifference: a.top - mainCard.top,
                  buttonWidthDifference: groupButton.width - mainButton.width,
                  buttonHeightDifference: groupButton.height - mainButton.height,
                  horizontal: first.length > 1 ? first[1].getBoundingClientRect().left - a.right : null
                };
              })()\`);
                if (gaps && gaps.position === position && Math.abs(gaps.groupHeight - gaps.mainHeight) < 1 &&
                    Math.abs(gaps.widthDifference) < 1 && Math.abs(gaps.leftDifference) < 1 && Math.abs(gaps.topDifference) < 1 &&
                    Math.abs(gaps.vertical - gaps.expected) < 1 &&
                    (position !== 'top' || gaps.horizontal === null || Math.abs(gaps.horizontal - gaps.expected) < 1)) break;
                await wait(50);
              } while (Date.now() < spacingDeadline);
              assert.ok(gaps, 'Group rows did not load for ' + position + ' ' + scale);
              assert.equal(gaps.position, position);
              assert.ok(Math.abs(gaps.groupHeight - gaps.mainHeight) < 1, JSON.stringify({ position, scale, gaps }));
              for (const key of ['widthDifference', 'leftDifference', 'topDifference', 'buttonWidthDifference', 'buttonHeightDifference'])
                assert.ok(Math.abs(gaps[key]) < 1, JSON.stringify({ position, scale, gaps }));
              assert.ok(Math.abs(gaps.vertical - gaps.expected) < 1, JSON.stringify({ position, scale, gaps }));
              if (position === 'top' && gaps.horizontal !== null)
                assert.ok(Math.abs(gaps.horizontal - gaps.expected) < 1, JSON.stringify({ position, scale, gaps }));
            }
          }
          await run('window.probeSetPosition("top"); document.documentElement.dataset.uiScale = "default"');
          await wait(200);
          await run('document.querySelector(".stack-select-all").click()');
          await wait(50);
          assert.equal(await run('document.querySelector(".stack-selection-count").textContent'), '5');
          assert.equal(await run('document.querySelectorAll(".stack-select[aria-checked=true]").length'), 5);
          await run('document.querySelector(".stack-select-all").click()');
          await wait(50);
          await run('document.activeElement.blur()');
          assert.equal(await run('getComputedStyle(document.querySelector(".stack-select")).opacity'), '0');
          await run('document.querySelector(".stack-select").click()');
          await run('document.activeElement.blur()');
          assert.equal(await run('getComputedStyle(document.querySelector(".stack-select")).opacity'), '1');
          await run('document.querySelector(".stack-select").click(); document.activeElement.blur()');
          await run('document.querySelectorAll(".stack-card .card-action").forEach(button => { button.style.transition = "none" })');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('DOM.enable');
          await win.webContents.debugger.sendCommand('CSS.enable');
          const dom = await win.webContents.debugger.sendCommand('DOM.getDocument');
          const member = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: dom.root.nodeId, selector: '.stack-card' });
          await win.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId: member.nodeId, forcedPseudoClasses: ['hover'] });
          assert.equal(await run('getComputedStyle(document.querySelector(".stack-select")).opacity'), '1');
          assert.equal(await run('getComputedStyle(document.querySelector(".stack-card .card-action")).opacity'), '1');
          assert.equal(await run('document.querySelectorAll(".stack-card .pin-action, .stack-card .pin-handle").length'), 0);
          win.webContents.debugger.detach();
          await run('document.querySelector(".stack-card .card-action").click()');
          await wait(100);
          assert.ok(actions.some(([name, request]) => name === 'group-menu' && request.options.some(option => option.id === 'copy')));
          assert.ok(actions.filter(([name]) => name === 'group-menu').every(([, request]) => request.options.every(option => !option.id.includes('pin'))));
          await run('document.querySelector(".stack-card").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))');
          await wait(100);
          await run('document.querySelector(".stack-card").dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))');
          await wait(100);
          assert.ok(actions.some(([name, token]) => name === 'group-drag' && token === 'test'));
          await run('document.querySelector(".stack-close").click(); window.probeSetImageGroup()');
          while (await run('document.querySelector(".card")?.dataset.itemType') !== 'image') {
            if (Date.now() > deadline) throw new Error('Image group did not load');
            await wait(50);
          }
          await run('document.querySelector(".card-main").click()');
          while (await run('document.querySelectorAll(".stack-card").length') < 2) {
            if (Date.now() > deadline) throw new Error('Image group members did not load');
            await wait(50);
          }
          assert.equal(await run('document.querySelectorAll(".stack-card .pin-action, .stack-card .pin-handle").length'), 0);
          assert.equal(await run('document.querySelectorAll(".stack-card [aria-label^=Preview]").length'), 2);
          await run('document.querySelector(".stack-close").click(); window.probeResetItems()');
          while (await run('document.querySelector(".card")?.dataset.itemType') !== 'text') {
            if (Date.now() > deadline) throw new Error('Original card did not reload');
            await wait(50);
          }
          actions.length = 0;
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
        const child = spawn(executable, [entry], { cwd: process.cwd(), env, timeout: 60_000 })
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
  }, 75_000)
})
