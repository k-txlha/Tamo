import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

describe('label popup in Electron', () => {
  it('submits a label from a sandboxed popup to its owner window', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')

    const dir = mkdtempSync(join(tmpdir(), 'whelf-label-popup-electron-'))
    const preloadPath = join(dir, 'context-menu.cjs')
    const popupPath = join(dir, 'label-popup.html')
    const modulePath = join(dir, 'context-menu-main.cjs')
    const preloadSource = ts.transpileModule(
      readFileSync(join(process.cwd(), 'electron', 'preload', 'context-menu.ts'), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
    ).outputText
    const mainSource = readFileSync(join(process.cwd(), 'electron', 'main', 'context-menu.ts'), 'utf8')
      .replace("join(import.meta.dirname, '../preload/context-menu.cjs')", JSON.stringify(preloadPath))
      .replace("join(import.meta.dirname, '../renderer/index.html')", JSON.stringify(popupPath))
      .replace('import.meta.env.DEV', 'false')
    const compiledMain = ts.transpileModule(mainSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const script = `
      const { app, BrowserWindow } = require('electron');
      const Module = require('node:module');
      app.setPath('userData', ${JSON.stringify(dir)});
      const mainPath = ${JSON.stringify(modulePath)};
      const contextMenuModule = new Module(mainPath, module);
      contextMenuModule.filename = mainPath;
      contextMenuModule.paths = Module._nodeModulePaths(${JSON.stringify(process.cwd())});
      contextMenuModule._compile(${JSON.stringify(compiledMain)}, mainPath);
      app.whenReady().then(async () => {
        const owner = new BrowserWindow({
          show: false,
          webPreferences: {
            preload: ${JSON.stringify(join(dir, 'owner-preload.cjs'))},
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false
          }
        });
        try {
          contextMenuModule.exports.registerContextMenuIpc(owner, () => {}, () => 'large');
          await owner.loadURL('data:text/html,<html><body></body></html>');
          const point = require('electron').screen.getPrimaryDisplay().workArea;
          const request = {
            title: 'Edit Label',
            value: 'initial label',
            screenX: point.x + 100,
            screenY: point.y + 100,
            theme: 'system',
            accent: null
          };
          const result = owner.webContents.executeJavaScript(
            'window.labelTest.open(' + JSON.stringify(request) + ').then(value => { window.__labelResult = value })'
          );
          const popup = await new Promise((resolve, reject) => {
            const deadline = Date.now() + 5000;
            const findPopup = () => {
              const found = BrowserWindow.getAllWindows().find(window => window !== owner);
              if (found) resolve(found);
              else if (Date.now() >= deadline) reject(new Error('Label popup did not open'));
              else setTimeout(findPopup, 20);
            };
            findPopup();
          });
          const title = await popup.webContents.executeJavaScript('document.title');
          if (title !== 'Edit Label') throw new Error('Label popup title was not passed to its renderer');
          const scale = new URL(popup.webContents.getURL()).searchParams.get('uiScale');
          if (scale !== 'large') throw new Error('UI scale was not passed to the popup');
          if (popup.getSize()[0] !== Math.min(point.width, 405)) throw new Error('Label popup width did not scale');
          await popup.webContents.executeJavaScript('window.contextMenu.submitLabel("updated label")');
          await result;
          const submitted = await owner.webContents.executeJavaScript('window.__labelResult');
          if (submitted !== 'updated label') throw new Error('Label popup did not return the submitted value');
          const menuRequest = {
            options: [{ id: 'copy', label: 'Copy', icon: 'clipboard', shortcut: 'Ctrl+C' },
              { id: 'delete', label: 'Delete', icon: 'trash', destructive: true, shortcut: 'Delete' }],
            screenX: point.x + 100, screenY: point.y + 100, theme: 'system', accent: null
          };
          const invalidRequest = { ...menuRequest, options: [{ ...menuRequest.options[0], shortcut: 'x'.repeat(33) }] };
          const invalid = await owner.webContents.executeJavaScript(
            'window.labelTest.openMenu(' + JSON.stringify(invalidRequest) + ').then(() => false, () => true)'
          );
          if (!invalid) throw new Error('Invalid menu shortcut was accepted');
          const menuResult = owner.webContents.executeJavaScript(
            'window.labelTest.openMenu(' + JSON.stringify(menuRequest) + ').then(value => { window.__menuResult = value })'
          );
          const menu = await new Promise((resolve, reject) => {
            const deadline = Date.now() + 5000;
            const findPopup = () => {
              const found = BrowserWindow.getAllWindows().find(window => window !== owner);
              if (found) resolve(found);
              else if (Date.now() >= deadline) reject(new Error('Context menu did not open'));
              else setTimeout(findPopup, 20);
            };
            findPopup();
          });
          await new Promise(resolve => menu.webContents.isLoading() ? menu.webContents.once('did-finish-load', resolve) : resolve());
          const options = JSON.parse(new URL(menu.webContents.getURL()).searchParams.get('items'));
          if (options[0].shortcut !== 'Ctrl+C' || options[1].shortcut !== 'Delete') throw new Error('Menu shortcuts were not passed to its renderer');
          if (menu.getSize()[1] !== Math.min(point.height, Math.round((2 * 34 + 16) * 1.125))) throw new Error('Context menu height does not match its rows');
          await menu.webContents.executeJavaScript('window.contextMenu.select("delete")');
          await menuResult;
          if (await owner.webContents.executeJavaScript('window.__menuResult') !== 'delete') throw new Error('Context menu did not return the selected action');
          owner.destroy();
          app.quit();
        } catch (error) {
          console.error(error);
          app.exit(1);
        }
      });
    `
    const ownerPreload = `
      const { contextBridge, ipcRenderer } = require('electron');
      contextBridge.exposeInMainWorld('labelTest', {
        open: request => ipcRenderer.invoke('label-popup:show', request),
        openMenu: request => ipcRenderer.invoke('context-menu:show', request)
      });
    `
    const entry = join(dir, 'smoke.cjs')

    try {
      writeFileSync(preloadPath, preloadSource)
      writeFileSync(join(dir, 'owner-preload.cjs'), ownerPreload)
      writeFileSync(popupPath, '<!doctype html><title></title><script>document.title = new URLSearchParams(location.search).get("title") || ""</script>')
      writeFileSync(entry, script)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = spawnSync(executable, [entry], {
        cwd: process.cwd(), env, encoding: 'utf8', timeout: 25_000
      })
      expect(result.error).toBeUndefined()
      expect(result.stderr).toContain("Error occurred in handler for 'context-menu:show': Error: Invalid context menu option")
      expect(result.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})