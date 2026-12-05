import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { defaultPreferences } from '../shared/settings'

describe('settings layout in Electron', () => {
  it('keeps settings controls accessible and themed at each dock position and UI scale', async () => {
    const executable: unknown = createRequire(import.meta.url)('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')
    const dir = mkdtempSync(join(tmpdir(), 'whelf-settings-'))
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
        let preferences = ${JSON.stringify({ ...defaultPreferences, accent: '#4388cc' })};
        let position = 'top';
        let notifyPreferences = () => {};
        let notifyDock = () => {};
        const status = () => ({ position, state: 'opening', mode: 'keyboard', dockExtent: 100 });
        const info = () => ({ preferences, displays: [{ id: 1, label: 'Test display' }], canStartWithWindows: true });
        const subscribe = () => () => {};
        const noop = () => Promise.resolve();
        window.probeEnvironment = (nextPosition, theme, uiScale) => {
          position = nextPosition;
          preferences = { ...preferences, theme, uiScale };
          notifyDock(status());
          notifyPreferences();
        };
        window.probePreferences = () => preferences;
        window.whelf = {
          getDockStatus: async () => status(),
          onDockStatus: handler => { notifyDock = handler; return subscribe() },
          onPreferencesChanged: handler => { notifyPreferences = handler; return subscribe() },
          getPreferences: async () => info(),
          setPreferences: async next => { preferences = next; return info() },
          listCards: async () => ({ items: [], total: 0 }),
          onItemsChanged: subscribe, onIngestProgress: subscribe, onDragInvalidated: subscribe,
          setDockInteractive: noop, focusDock: noop, dockAnimationFinished: noop
        };
      `)
      const entry = join(dir, 'settings.cjs')
      writeFileSync(entry, `
        const { app, BrowserWindow, nativeTheme } = require('electron');
        const assert = require('node:assert/strict');
        app.disableHardwareAcceleration();
        app.setPath('userData', ${JSON.stringify(dir)});
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        app.whenReady().then(async () => {
          const win = new BrowserWindow({ show: false, width: 560, height: 220, useContentSize: true,
            webPreferences: { preload: ${JSON.stringify(preload)}, contextIsolation: false, offscreen: true,
              sandbox: false, backgroundThrottling: false } });
          await win.loadURL(${JSON.stringify(`http://127.0.0.1:${address.port}/`)});
          const run = script => win.webContents.executeJavaScript(script);
          const waitFor = async (script, message) => {
            const until = Date.now() + 3000;
            while (!await run(script)) {
              if (Date.now() > until) throw new Error(message);
              await wait(20);
            }
          };
          const deadline = Date.now() + 10000;
          while (!await run('!!document.querySelector("[aria-label=Settings]:not(:disabled)")')) {
            if (Date.now() > deadline) throw new Error('Settings did not load');
            await wait(50);
          }
          await run('document.querySelector("[aria-label=Settings]").click()');
          while (!await run('!!document.querySelector(".settings-card")')) {
            if (Date.now() > deadline) throw new Error('Settings cards did not load');
            await wait(50);
          }
          await wait(250);
          const wheel = async (deltaY) => {
            const point = await run(\`(() => {
              const cards = document.querySelector('.settings-cards').getBoundingClientRect();
              const card = document.querySelector('.settings-card').getBoundingClientRect();
              return { x: Math.round(Math.max(cards.left, card.left) + 3),
                y: Math.round((card.top + card.bottom) / 2) };
            })()\`);
            win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
            win.webContents.sendInputEvent({ type: 'mouseWheel', ...point, deltaX: 0, deltaY, canScroll: true });
            await wait(150);
          };
          assert.equal(await run('getComputedStyle(document.querySelector(".settings-cards")).scrollbarWidth'), 'none');
          assert.equal(await run('getComputedStyle(document.querySelector(".settings-card")).scrollbarWidth'), 'none');
          assert.equal(await run('getComputedStyle(document.querySelector(".settings-cards"), "::-webkit-scrollbar").display'), 'none');
          assert.equal(await run('getComputedStyle(document.querySelector(".settings-card"), "::-webkit-scrollbar").display'), 'none');
          await run('document.querySelector(".settings-cards").scrollLeft = 0; document.querySelector(".settings-card").scrollTop = 0');
          assert.equal(await run('document.querySelector(".settings-card").scrollHeight > document.querySelector(".settings-card").clientHeight'), true);
          await wheel(-120);
          assert.ok(await run('document.querySelector(".settings-card").scrollTop') > 0, 'Mouse wheel did not scroll the card');
          assert.equal(await run('document.querySelector(".settings-cards").scrollLeft'), 0);
          await run('document.querySelector(".settings-card").scrollTop = document.querySelector(".settings-card").scrollHeight');
          await wheel(-120);
          assert.ok(await run('document.querySelector(".settings-cards").scrollLeft') > 0, 'Mouse wheel did not reach later cards');
          await run('document.querySelector(".settings-cards").scrollLeft = 80; document.querySelector(".settings-card").scrollTop = 0');
          await wheel(120);
          assert.ok(await run('document.querySelector(".settings-cards").scrollLeft') < 80, 'Mouse wheel did not return to earlier cards');
          win.setContentSize(260, 538);
          await run('window.probeEnvironment("left", "light", "default")');
          await waitFor('document.querySelector(".surface").classList.contains("position-left")', 'Side dock did not update');
          await run('document.querySelector(".settings-cards").scrollTop = 0');
          await wheel(-120);
          assert.ok(await run('document.querySelector(".settings-cards").scrollTop') > 0, 'Mouse wheel did not scroll side settings');
          win.setContentSize(960, 281);
          await run('window.probeEnvironment("top", "light", "default")');
          await waitFor('document.querySelector(".surface").classList.contains("position-top") && window.innerHeight === 281', 'Top dock did not resize');
          for (const section of ['Behaviour', 'Position', 'Appearance']) {
            await run('Array.from(document.querySelectorAll(".settings-nav button")).find(button => button.textContent === ' + JSON.stringify(section) + ').click()');
            await waitFor('document.querySelector(".settings-cards").getAttribute("aria-label") === ' + JSON.stringify(section), 'Settings section did not update');
            const overflowing = await run(\`Array.from(document.querySelectorAll('.settings-card'))
              .filter(card => card.scrollHeight > card.clientHeight + 1)
              .map(card => card.querySelector('h2').textContent)\`);
            assert.deepEqual(overflowing, [], section + ' cards should fit without internal scrolling');
          }
          for (const [position, sizes] of [
            ['top', [[560, 220], [1100, 340]]],
            ['left', [[260, 538], [346, 756]]],
            ['right', [[260, 538], [346, 756]]]
          ]) for (const [width, height] of sizes)
            for (const scale of ['compact', 'default', 'large'])
              for (const theme of ['light', 'dark', 'pitch-black']) {
                win.setContentSize(width, height);
                await run('window.probeEnvironment(' + JSON.stringify(position) + ',' + JSON.stringify(theme) + ',' + JSON.stringify(scale) + ')');
                await waitFor('document.querySelector(".surface").classList.contains(' + JSON.stringify('position-' + position) + ') && document.documentElement.dataset.theme === ' +
                  JSON.stringify(theme) + ' && document.documentElement.dataset.uiScale === ' + JSON.stringify(scale), 'Settings environment did not update');
                for (const section of ['Behaviour', 'Position', 'Appearance']) {
                  await run('Array.from(document.querySelectorAll(".settings-nav button")).find(button => button.textContent === ' + JSON.stringify(section) + ').click()');
                  await waitFor('document.querySelector(".settings-cards").getAttribute("aria-label") === ' + JSON.stringify(section), 'Settings section did not update');
                  const errors = await run(\`(() => {
                    const errors = [];
                    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
                    const panel = document.querySelector('.settings-panel');
                    const cards = Array.from(document.querySelectorAll('.settings-card'));
                    const tabs = Array.from(document.querySelectorAll('.settings-nav button'));
                    const nav = document.querySelector('.settings-nav');
                    const probe = document.createElement('span');
                    probe.style.backgroundColor = 'var(--panel)';
                    document.body.appendChild(probe);
                    const optionBackground = getComputedStyle(probe).backgroundColor;
                    probe.remove();
                    const expectedScheme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
                    if (getComputedStyle(panel).colorScheme !== expectedScheme) errors.push('Incorrect native control theme');
                    if (nav.scrollWidth > nav.clientWidth + 1) errors.push('Section tabs are clipped');
                    for (const tab of tabs) {
                      const r = tab.getBoundingClientRect(), n = nav.getBoundingClientRect();
                      if (r.left < n.left - 1 || r.right > n.right + 1) errors.push('Section tab is not fully visible');
                    }
                    for (const card of cards) {
                      const title = card.querySelector('h2').textContent;
                      if (card.scrollHeight > card.clientHeight + 1 && getComputedStyle(card).overflowY !== 'auto')
                        errors.push(title + ': overflowing content cannot scroll');
                      if (document.querySelector('.surface').classList.contains('position-left') ||
                          document.querySelector('.surface').classList.contains('position-right')) {
                        if (card.scrollHeight > card.clientHeight + 1) errors.push(title + ': side card is too short');
                      }
                      for (const control of card.querySelectorAll('button, select, input:not([type=checkbox])')) {
                        control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                        const rect = control.getBoundingClientRect(), bounds = card.getBoundingClientRect();
                        if (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1 ||
                            rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
                          errors.push(title + ': control is clipped');
                        if (rect.height < 2.5 * rem - 1) errors.push(title + ': control is too short');
                        if (control.tagName === 'BUTTON' && control.scrollWidth > control.clientWidth + 1)
                          errors.push(title + ': button text is clipped');
                      }
                      for (const select of card.querySelectorAll('select')) {
                        const option = select.querySelector('option');
                        if (getComputedStyle(option).backgroundColor !== optionBackground ||
                            getComputedStyle(option).color !== getComputedStyle(panel).color)
                          errors.push(title + ': dropdown options do not match the theme');
                      }
                    }
                    return errors;
                  })()\`);
                  assert.deepEqual(errors, [], JSON.stringify({ position, width, height, scale, theme, section, errors }));
                }
              }
          await run('Array.from(document.querySelectorAll(".settings-nav button")).find(button => button.textContent === "Behaviour").click()');
          await waitFor('document.querySelector(".settings-cards").getAttribute("aria-label") === "Behaviour"', 'Behaviour section did not update');
          await run('(() => { const select = document.querySelector(".settings-card select"); select.value = "paste"; select.dispatchEvent(new Event("change", { bubbles: true })); })()');
          await waitFor('window.probePreferences().clickAction === "paste"', 'Changed setting was not saved');
          assert.equal(await run('window.probePreferences().clickAction'), 'paste');
          await waitFor('!document.querySelector(".settings-card select").disabled', 'Settings remained busy');
          await wait(50);
          await run(\`(() => {
            const label = Array.from(document.querySelectorAll('.settings-card label')).find(element => element.textContent.startsWith('Custom retention'));
            const input = label.querySelector('input');
            input.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '0');
            input.dispatchEvent(new Event('input', { bubbles: true }));
          })()\`);
          await wait(30);
          await run(\`Array.from(document.querySelectorAll('.settings-card label'))
            .find(element => element.textContent.startsWith('Custom retention')).querySelector('input')
            .dispatchEvent(new FocusEvent('focusout', { bubbles: true }))\`);
          await waitFor('!!document.querySelector(".settings-card [role=alert]")', 'Validation message did not appear');
          assert.equal(await run('window.probePreferences().retentionDays'), 7);
          win.setContentSize(560, 220);
          await run('window.probeEnvironment("top", "light", "default")');
          await waitFor('document.querySelector(".surface").classList.contains("position-top") && document.documentElement.dataset.uiScale === "default"', 'Top dock did not update');
          assert.equal(await run(\`(() => {
            const alert = document.querySelector('.settings-card [role=alert]');
            alert.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const rect = alert.getBoundingClientRect(), card = alert.closest('.settings-card').getBoundingClientRect();
            return rect.top >= card.top - 1 && rect.bottom <= card.bottom + 1 &&
              rect.left >= card.left - 1 && rect.right <= card.right + 1;
          })()\`), true, 'Validation message is clipped');
          for (const scheme of ['light', 'dark']) {
            nativeTheme.themeSource = scheme;
            await run('window.probeEnvironment("top", "system", "default")');
            await waitFor('document.documentElement.dataset.theme === "system" && getComputedStyle(document.querySelector(".settings-panel")).colorScheme === ' +
              JSON.stringify(scheme), 'System theme did not update');
          }
          win.destroy();
          app.quit();
        }).catch(error => { console.error(error); app.exit(1) });
      `)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn(executable, [entry], { cwd: process.cwd(), env, timeout: 90_000 })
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
  }, 100_000)
})
