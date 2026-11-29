import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

describe('drop preload in Electron', () => {
  it('passes browser-created files as bytes from a sandboxed renderer', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const dir = mkdtempSync(join(tmpdir(), 'whelf-drop-preload-'))
    const preloadSource = readFileSync(join(process.cwd(), 'electron', 'preload', 'index.ts'), 'utf8')
    const preload = ts.transpileModule(preloadSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const script = `
      const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
      const { writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      app.setPath('userData', ${JSON.stringify(dir)});
      ipcMain.handle('ingest:files', (_event, data) => {
        const file = data.files[0];
        if (file.path !== null || file.name !== 'image.png' ||
          Buffer.from(file.bytes).toString('utf8') !== 'synthetic') throw new Error('Invalid drop payload');
      });
      app.whenReady().then(async () => {
        const image = nativeImage.createFromBuffer(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 });
        for (const [name, bytes] of [['pnghash', image.toPNG()], ['jpeghash', image.toJPEG(90)]]) {
          const path = join(${JSON.stringify(dir)}, name);
          writeFileSync(path, bytes);
          if (nativeImage.createFromPath(path).isEmpty()) throw new Error('Extensionless image could not be decoded');
        }
        const window = new BrowserWindow({ show: false, webPreferences: {
          preload: ${JSON.stringify(join(dir, 'preload.cjs'))}, sandbox: true, contextIsolation: true, nodeIntegration: false
        } });
        await window.loadURL('data:text/html,<html><body></body></html>');
        await window.webContents.executeJavaScript(
          "window.whelf.dropFiles([new File(['synthetic'], 'image.png', {type:'image/png'})], null, false)"
        );
        window.destroy();
        app.quit();
      }).catch((error) => { console.error(error); app.exit(1); });
    `
    const entry = join(dir, 'smoke.cjs')
    try {
      writeFileSync(join(dir, 'preload.cjs'), preload)
      writeFileSync(entry, script)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = spawnSync(executable, [entry], { cwd: process.cwd(), env, encoding: 'utf8', timeout: 25_000 })
      expect(result.error).toBeUndefined()
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
