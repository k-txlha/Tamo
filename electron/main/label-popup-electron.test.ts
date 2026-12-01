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
          contextMenuModule.exports.registerContextMenuIpc(owner, () => {});
          await owner.loadURL('data:text/html,<html><body></body></html>');
          const point = require('electron').screen.getPrimaryDisplay().workArea;
          const request = {
            title: 'Edit Label',
            value: 'initial label',
            screenX: point.x + 100,
            screenY: point.y + 100,
            theme: 'dark',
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
          await popup.webContents.executeJavaScript('window.contextMenu.submitLabel("updated label")');
          await result;
          const submitted = await owner.webContents.executeJavaScript('window.__labelResult');
          if (submitted !== 'updated label') throw new Error('Label popup did not return the submitted value');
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
        open: request => ipcRenderer.invoke('label-popup:show', request)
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
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})