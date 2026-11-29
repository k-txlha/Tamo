import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

describe('thumbnail protocol in Electron', () => {
  it('loads a managed thumbnail in a sandboxed renderer', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const dir = mkdtempSync(join(tmpdir(), 'whelf-protocol-electron-'))
    const filename = join(process.cwd(), 'electron', 'main', 'protocol.ts')
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    }).outputText
    const script = `
      const { app, BrowserWindow, nativeImage, protocol } = require('electron');
      const { writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      const Module = require('node:module');
      const dir = ${JSON.stringify(dir)};
      app.setPath('userData', dir);
      protocol.registerSchemesAsPrivileged([{ scheme: 'whelf', privileges: { standard: true, secure: true } }]);
      const protocolModule = new Module(${JSON.stringify(filename)}, module);
      protocolModule.filename = ${JSON.stringify(filename)};
      protocolModule.paths = Module._nodeModulePaths(${JSON.stringify(process.cwd())});
      protocolModule._compile(${JSON.stringify(source)}, protocolModule.filename);
      app.whenReady().then(async () => {
        const thumb = join(dir, 'thumb.png');
        const image = nativeImage.createFromBuffer(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 });
        writeFileSync(thumb, image.toPNG());
        const db = { prepare: (sql) => ({ get: (id) => id === 1
          ? sql.includes('SELECT a.path') ? { path: thumb, storage: 'linked', item_type: 'image' } : { thumb_path: thumb }
          : undefined }) };
        protocolModule.exports.registerThumbnailProtocol(db, dir);
        const html = join(dir, 'index.html');
        writeFileSync(html, '<meta http-equiv="Content-Security-Policy" content="default-src \\'self\\'; img-src whelf:"><img src="whelf://thumbnail/1"><img src="whelf://asset/1">');
        const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        await window.loadFile(html);
        const widths = await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('img'), img => img.naturalWidth)");
        if (widths.some(width => width !== 1)) throw new Error('Image or thumbnail did not load');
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
