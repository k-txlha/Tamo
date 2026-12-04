import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('system theme in Electron', () => {
  it('updates with Windows appearance and preserves explicit themes and accents', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')

    const dir = mkdtempSync(join(tmpdir(), 'whelf-theme-electron-'))
    const entry = join(dir, 'theme.cjs')
    const css = readFileSync(join(process.cwd(), 'src', 'tokens.css'), 'utf8')
    const html = `<!doctype html><html data-theme="system"><style>${css}</style><body></body></html>`
    const script = `
      const { app, BrowserWindow, nativeTheme } = require('electron');
      app.setPath('userData', ${JSON.stringify(dir)});
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false });
        const color = () => window.webContents.executeJavaScript(
          "getComputedStyle(document.documentElement).getPropertyValue('--bg-card').trim()"
        );
        const wait = () => new Promise(resolve => setTimeout(resolve, 150));
        try {
          nativeTheme.themeSource = 'light';
          await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(html)}));
          if (await color() !== '#ffffff') throw new Error('System light theme not applied');
          nativeTheme.themeSource = 'dark';
          await wait();
          if (await color() !== '#2c2c2e') throw new Error('System dark theme not applied');
          await window.webContents.executeJavaScript("document.documentElement.dataset.theme = 'light'");
          if (await color() !== '#ffffff') throw new Error('Explicit light theme not preserved');
          await window.webContents.executeJavaScript("document.documentElement.style.setProperty('--accent', '#123456')");
          const accent = await window.webContents.executeJavaScript(
            "getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"
          );
          if (accent !== '#123456') throw new Error('Custom accent not preserved');
          for (const [scale, size] of [['compact', '14px'], ['default', '16px'], ['large', '18px']]) {
            const result = await window.webContents.executeJavaScript(
              "document.documentElement.dataset.uiScale = " + JSON.stringify(scale) +
              "; getComputedStyle(document.documentElement).fontSize"
            );
            if (result !== size) throw new Error('Unexpected root font size for ' + scale + ': ' + result);
          }
          window.destroy();
          app.quit();
        } catch (error) {
          console.error(error);
          app.exit(1);
        }
      });
    `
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
