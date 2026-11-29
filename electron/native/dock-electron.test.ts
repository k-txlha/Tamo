import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

describe('dock Win32 helpers in Electron', () => {
  it('updates a hidden window style and reads Windows state without touching the clipboard', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const dir = mkdtempSync(join(tmpdir(), 'whelf-dock-electron-'))
    const filename = join(process.cwd(), 'electron', 'native', 'win32.ts')
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    }).outputText
    const script = `
      const { app, BrowserWindow } = require('electron');
      const Module = require('node:module');
      app.setPath('userData', ${JSON.stringify(dir)});
      const nativeModule = new Module(${JSON.stringify(filename)}, module);
      nativeModule.filename = ${JSON.stringify(filename)};
      nativeModule.paths = Module._nodeModulePaths(${JSON.stringify(process.cwd())});
      nativeModule._compile(${JSON.stringify(source)}, nativeModule.filename);
      app.whenReady().then(() => {
        const window = new BrowserWindow({ show: false });
        nativeModule.exports.setNoActivate(window, true);
        nativeModule.exports.setNoActivate(window, false);
        if (typeof nativeModule.exports.isFullscreenOrUnavailable() !== 'boolean') throw new Error('Invalid fullscreen state');
        if (typeof nativeModule.exports.isPrimaryMouseButtonDown() !== 'boolean') throw new Error('Invalid mouse state');
        window.destroy();
        app.quit();
      }).catch((error) => { console.error(error); app.exit(1); });
    `
    const entry = join(dir, 'smoke.cjs')
    try {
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
