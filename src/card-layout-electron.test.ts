import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('adaptive card layout in Electron', () => {
  it('sizes cards and virtual slots from the dock and UI scale', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')

    const dir = mkdtempSync(join(tmpdir(), 'whelf-card-layout-'))
    const entry = join(dir, 'card-layout.cjs')
    const tokens = readFileSync(join(process.cwd(), 'src', 'tokens.css'), 'utf8')
    const styles = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8')
    const longText = 'Synthetic words for a long card layout that must truncate cleanly. '.repeat(30)
    const html = `<!doctype html><html data-theme="light"><style>${tokens}\n${styles}</style><body>
      <div id="position"><section class="dock" data-visible="true"><header class="header edge-header">
      <span class="pause-indicator" style="display:none">Paused</span><div class="categories">
      <span class="category-indicator"></span>${'<button><svg width="1rem" height="1rem"></svg></button>'.repeat(6)}</div>
      <div class="search-wrap"><svg width="1rem" height="1rem"></svg><input><kbd class="search-shortcut">Ctrl F</kbd></div>
      <span class="count">1</span><button class="clear-action">Clear</button>
      <div class="selection-toolbar" style="display:none"><button aria-label="Delete selected items"></button>
      <button aria-label="Clear selection"></button><button aria-label="Merge selected into image group"></button></div>
      <button class="upload" aria-label="Upload files"></button><button class="upload" aria-label="Settings"></button></header><div class="rail">
      <div class="card-sizer"></div><div class="virtual-card"><div class="card"><button class="card-main">
      <div class="text-content">${longText}</div><div class="file-footer category-footer">
      <div class="file-meta"><span class="type-label">Text</span></div>
      <div class="file-name-row"><strong>Footer sample</strong><time>now</time></div></div></button>
      <div class="card-actions"><button class="card-action"></button><button class="card-action"></button>
      <button class="pin-handle">⋮⋮</button><button class="pin-action pinned"></button></div></div></div>
      </div></section></div></body></html>`
    const script = `
      const { app, BrowserWindow } = require('electron');
      app.disableHardwareAcceleration();
      app.setPath('userData', ${JSON.stringify(dir)});
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
        try {
          await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(html)}));
          const errors = await window.webContents.executeJavaScript(\`(() => {
            const errors = [];
            const root = document.documentElement;
            const position = document.getElementById('position');
            const dock = document.querySelector('.dock');
            const rail = document.querySelector('.rail');
            const sizer = document.querySelector('.card-sizer');
            const slot = document.querySelector('.virtual-card');
            const card = document.querySelector('.card');
            rail.style.height = '100%';
            const cardMain = card.querySelector('.card-main');
            cardMain.focus();
            if (getComputedStyle(card).boxShadow !== 'none') errors.push('Focus alone highlights a card');
            card.classList.add('selected');
            if (getComputedStyle(card).boxShadow === 'none') errors.push('Selected card has no highlight');
            card.classList.remove('selected');
            rail.tabIndex = 0;
            rail.focus();
            if (getComputedStyle(rail).outlineStyle !== 'none') errors.push('Focused rail has an outer outline');
            for (const scale of ['compact', 'default', 'large']) {
              root.dataset.uiScale = scale;
              const rem = parseFloat(getComputedStyle(root).fontSize);
              for (const placement of ['top', 'left', 'right']) {
                const side = placement !== 'top';
                position.className = 'position-' + placement;
                const iconSize = parseFloat(getComputedStyle(document.querySelector('.categories svg')).width);
                if (Math.abs(iconSize - rem * (side ? 1.25 : 1)) > 1) errors.push('Incorrect category icon size');
                const input = document.querySelector('.search-wrap input');
                input.focus();
                if (getComputedStyle(input).outlineStyle !== 'none' ||
                    getComputedStyle(document.querySelector('.search-wrap')).outlineStyle !== 'none') errors.push('Unexpected search focus outline');
                if (getComputedStyle(document.querySelector('.search-wrap')).boxShadow !== 'none') errors.push('Unexpected search focus shadow');
                const header = document.querySelector('.header');
                const categories = document.querySelector('.categories');
                const search = document.querySelector('.search-wrap');
                const count = document.querySelector('.count');
                const upload = document.querySelector('[aria-label="Upload files"]');
                const settings = document.querySelector('[aria-label="Settings"]');
                const clear = document.querySelector('.clear-action');
                const selection = document.querySelector('.selection-toolbar');
                const merge = document.querySelector('[aria-label="Merge selected into image group"]');
                const pause = document.querySelector('.pause-indicator');
                for (const state of ['none', 'single', 'merge']) {
                  const selected = state !== 'none';
                  const hasMerge = state === 'merge';
                  for (const paused of [false, true]) {
                    header.className = 'header edge-header' + (selected ? ' has-selection' : '') +
                      (hasMerge ? ' has-merge' : '') + (paused ? ' is-paused' : '');
                    clear.style.display = selected ? 'none' : '';
                    selection.style.display = selected ? '' : 'none';
                    merge.style.display = hasMerge ? '' : 'none';
                    pause.style.display = paused ? '' : 'none';
                    for (const width of side ? [260, 346] : [960]) {
                      dock.style.width = width + 'px';
                      const categoryRect = categories.getBoundingClientRect();
                      const searchRect = search.getBoundingClientRect();
                      const uploadRect = upload.getBoundingClientRect();
                      const searchStyle = getComputedStyle(search);
                      for (const corner of ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius']) {
                        if (parseFloat(searchStyle[corner]) < searchRect.height / 2) errors.push('Search bar corners are not round');
                      }
                      if (Math.abs(categoryRect.height - uploadRect.height) > 1 ||
                          Math.abs(searchRect.height - uploadRect.height) > 1) errors.push('Toolbar heights differ');
                      if (selected) {
                        for (const button of selection.querySelectorAll('button:not([style*="display: none"])')) {
                          const rect = button.getBoundingClientRect();
                          if (Math.abs(rect.height - uploadRect.height) > 1 ||
                              Math.abs(rect.width - uploadRect.width) > 1)
                            errors.push('Selection action size differs');
                        }
                      }
                      if (Math.abs(document.querySelector('.category-indicator').getBoundingClientRect().height -
                          document.querySelector('.categories button').getBoundingClientRect().height) > 1) errors.push('Category indicator height differs');
                      if (side) {
                        const settingsRect = settings.getBoundingClientRect();
                        const countRect = count.getBoundingClientRect();
                        const firstRow = [categoryRect, uploadRect, settingsRect];
                        const secondRow = [searchRect, countRect, ...(selected
                          ? Array.from(selection.querySelectorAll('button:not([style*="display: none"])'), button => button.getBoundingClientRect())
                          : [clear.getBoundingClientRect()])].sort((a, b) => a.left - b.left);
                        if (Math.abs(uploadRect.top - settingsRect.top) > 1 ||
                            Math.abs(categoryRect.top - uploadRect.top) > 1 ||
                            Math.abs(searchRect.top - countRect.top) > 1 ||
                            searchRect.top <= uploadRect.top) errors.push('Side toolbar controls are in the wrong rows');
                        for (const row of [firstRow, secondRow]) {
                          for (let i = 1; i < row.length; i++) {
                            if (row[i].left < row[i - 1].right - 1) errors.push('Side toolbar controls overlap');
                          }
                        }
                        if (input.getBoundingClientRect().width < 4) errors.push('Side search input is unusably narrow');
                      }
                    }
                  }
                }
                for (const [width, height] of side ? [[260, 538], [346, 756]] : [[560, 220], [960, 280]]) {
                  dock.style.width = width + 'px';
                  dock.style.height = height + 'px';
                  const measured = sizer.getBoundingClientRect();
                  const expected = side
                    ? Math.min(10 * rem, Math.max(6 * rem, height * .18))
                    : Math.min(14 * rem, Math.max(9.5 * rem, width * .24));
                  slot.style.width = side ? '' : measured.width + 'px';
                  slot.style.height = side ? measured.height + 'px' : '100%';
                  const actual = card.getBoundingClientRect();
                  const extent = side ? actual.height : actual.width;
                  if (Math.abs(extent - expected) > 1) errors.push(scale + ' ' + side + ': ' + extent + ' != ' + expected);
                  if (side && Math.abs(actual.width - rail.getBoundingClientRect().width) > 1) errors.push('Side card does not fill the rail');
                  const actions = card.querySelector('.card-actions');
                  const pin = card.querySelector('.pin-action');
                  const handle = card.querySelector('.pin-handle');
                  const actionRect = actions.getBoundingClientRect();
                  const pinRect = pin.getBoundingClientRect();
                  const handleRect = handle.getBoundingClientRect();
                  const contentRect = card.querySelector('.card-main > :first-child').getBoundingClientRect();
                  const contentGap = parseFloat(getComputedStyle(root).fontSize) * 0.25;
                  if (Math.abs(pinRect.right - actionRect.right) > 1 ||
                      handle.nextElementSibling !== pin ||
                      Math.abs(handleRect.right + parseFloat(getComputedStyle(actions).columnGap) - pinRect.left) > 1) {
                    errors.push('Pinned controls are not adjacent at the card corner');
                  }
                  if (contentRect.top < actionRect.bottom + contentGap - 0.5) {
                    errors.push('Card item does not have enough space below the action row');
                  }
                }
              }
            }
            root.dataset.uiScale = 'default';
            position.className = 'position-top';
            for (const [height, lines] of [[96, 1], [128, 2], [144, 3], [160, 4]]) {
              slot.style.height = (height + 8) + 'px';
              const text = document.querySelector('.text-content');
              const actual = getComputedStyle(text).webkitLineClamp;
              if (Number(actual) !== lines) errors.push('Incorrect text clamp at ' + height + ': ' + actual);
              const textRect = text.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(text);
              const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
              const visibleRects = rects.filter(rect =>
                rect.top >= textRect.top - .5 && rect.bottom <= textRect.bottom + .5);
              const visibleLines = new Set(visibleRects.map(rect => Math.round(rect.top * 100) / 100));
              const partialLine = rects.some(rect =>
                rect.top < textRect.bottom - .5 && rect.bottom > textRect.bottom + .5);
              const footer = text.parentElement.querySelector('.file-footer');
              if (visibleLines.size !== lines || partialLine ||
                  textRect.bottom > footer.getBoundingClientRect().top + .5) {
                errors.push('Text content does not fit cleanly above the footer at ' + height +
                  ': ' + JSON.stringify({ expectedLines: lines, visibleLines: visibleLines.size,
                    clamp: actual, textHeight: textRect.height,
                    footerGap: footer.getBoundingClientRect().top - textRect.bottom, partialLine }));
              }
            }
            const luminance = value => {
              if (!value.startsWith('rgb(') || !value.endsWith(')')) throw new Error('Expected opaque RGB color: ' + value);
              const channels = value.slice(4, -1).split(',').map(Number);
              if (channels.length !== 3 || channels.some(Number.isNaN)) throw new Error('Invalid RGB color: ' + value);
              const rgb = channels
                .map(channel => { const v = channel / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 });
              return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
            };
            const contrast = (foreground, background) => {
              const a = luminance(foreground), b = luminance(background);
              return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
            };
            const label = card.querySelector('.type-label');
            const footer = card.querySelector('.file-name-row');
            for (const theme of ['light', 'dark', 'pitch-black']) {
              root.dataset.theme = theme;
              for (const checked of [false, true]) {
                card.classList.toggle('checked', checked);
                const background = getComputedStyle(card).backgroundColor;
                for (const element of [card.querySelector('.text-content'), label, footer]) {
                  const ratio = contrast(getComputedStyle(element).color, background);
                  if (ratio < 4.5) errors.push(theme + ' card text contrast: ' + ratio);
                }
              }
            }
            const comparison = document.createElement('div');
            comparison.style.cssText = 'position:fixed;left:0;top:0;display:flex;visibility:hidden';
            const footerMarkup = '<div class="file-footer"><div class="file-meta"><span class="type-file">PDF</span></div>' +
              '<div class="file-name-row"><strong>A long synthetic file name that must be truncated.pdf</strong></div></div>';
            comparison.innerHTML = '<div class="card" style="width:224px;height:160px"><button class="card-main">' +
              '<div class="file-content"></div>' + footerMarkup + '</button><button class="select-action" aria-pressed="false"></button></div>' +
              '<article class="stack-card" style="width:224px;height:160px">' +
              '<button class="select-action stack-select" role="checkbox" aria-checked="false"></button><div class="card-actions">' +
              '<button class="card-action"></button><button class="card-action"></button></div>' +
              '<div class="stack-card-content file-content"></div>' + footerMarkup + '</article>';
            document.body.appendChild(comparison);
            const mainCard = comparison.querySelector('.card');
            const groupCard = comparison.querySelector('.stack-card');
            const mainContent = mainCard.querySelector('.card-main');
            for (const scale of ['compact', 'default', 'large']) {
              root.dataset.uiScale = scale;
              for (const theme of ['light', 'dark', 'pitch-black']) {
                root.dataset.theme = theme;
                for (const checked of [false, true]) {
                  mainCard.classList.toggle('checked', checked);
                  groupCard.classList.toggle('checked', checked);
                  mainCard.querySelector('.select-action').setAttribute('aria-pressed', String(checked));
                  groupCard.querySelector('.stack-select').setAttribute('aria-checked', String(checked));
                  const mainSelect = getComputedStyle(mainCard.querySelector('.select-action'));
                  const groupSelect = getComputedStyle(groupCard.querySelector('.stack-select'));
                  for (const property of ['width', 'height', 'top', 'left', 'padding', 'border', 'borderRadius', 'backgroundColor', 'color']) {
                    if (mainSelect[property] !== groupSelect[property]) errors.push('Group selection control differs in ' + property);
                  }
                  for (const selector of ['.file-meta', '.type-file', '.file-name-row', '.file-name-row strong']) {
                    const a = mainCard.querySelector(selector), b = groupCard.querySelector(selector);
                    const as = getComputedStyle(a), bs = getComputedStyle(b);
                    for (const property of ['fontSize', 'fontWeight', 'lineHeight', 'color']) {
                      if (as[property] !== bs[property]) errors.push('Group ' + selector + ' differs in ' + property);
                    }
                    const ar = a.getBoundingClientRect(), br = b.getBoundingClientRect();
                    const ac = mainCard.getBoundingClientRect(), bc = groupCard.getBoundingClientRect();
                    if (Math.abs((ar.left - ac.left) - (br.left - bc.left)) > .5 ||
                        Math.abs((ar.top - ac.top) - (br.top - bc.top)) > .5)
                      errors.push('Group ' + selector + ' position differs');
                  }
                  const mainPadding = getComputedStyle(mainContent);
                  const groupPadding = getComputedStyle(groupCard);
                  if (mainPadding.padding !== groupPadding.padding) errors.push('Group card padding differs');
                  const mainPreview = mainCard.querySelector('.file-content');
                  const groupPreview = groupCard.querySelector('.stack-card-content');
                  for (const kind of ['file', 'image']) {
                    mainPreview.className = kind + '-content';
                    groupPreview.className = 'stack-card-content ' + kind + '-content';
                    const mainStyle = getComputedStyle(mainPreview), groupStyle = getComputedStyle(groupPreview);
                    for (const property of ['display', 'backgroundColor', 'color', 'borderRadius', 'width', 'height']) {
                      if (mainStyle[property] !== groupStyle[property]) errors.push('Group ' + kind + ' preview differs in ' + property);
                    }
                  }
                  mainPreview.className = 'file-content';
                  groupPreview.className = 'stack-card-content file-content';
                  if (groupCard.querySelector('.stack-card-content').getBoundingClientRect().top <
                      groupCard.querySelector('.card-actions').getBoundingClientRect().bottom)
                    errors.push('Group pin overlaps card content');
                }
              }
              groupCard.style.width = '9.5rem';
              const checkbox = groupCard.querySelector('.stack-select').getBoundingClientRect();
              const groupActions = groupCard.querySelector('.card-actions').getBoundingClientRect();
              if (checkbox.right > groupActions.left + .5 ||
                  getComputedStyle(groupCard.querySelector('.card-action')).display === 'none')
                errors.push('Group actions overlap selection on a narrow card');
              groupCard.style.width = '224px';
            }
            comparison.remove();
            const toolbarComparison = document.createElement('div');
            toolbarComparison.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden';
            toolbarComparison.innerHTML =
              '<header class="header edge-header"><div class="selection-toolbar"><button></button></div><span class="count">1</span></header>' +
              '<header class="stack-header"><strong>A synthetic group title</strong>' +
              '<button class="stack-action stack-label"></button><button class="stack-action stack-select-all"></button>' +
              '<span class="count stack-selection-count">1</span><button class="stack-action stack-move"></button>' +
              '<button class="stack-action stack-delete destructive"></button><button class="stack-close"></button></header>';
            document.body.appendChild(toolbarComparison);
            const mainHeader = toolbarComparison.querySelector('.header');
            const groupHeader = toolbarComparison.querySelector('.stack-header');
            const count = groupHeader.querySelector('.stack-selection-count');
            const selectionButtons = groupHeader.querySelectorAll('.stack-move, .stack-delete');
            for (const scale of ['compact', 'default', 'large']) {
              root.dataset.uiScale = scale;
              for (const placement of ['top', 'left', 'right']) {
                toolbarComparison.className = 'position-' + placement;
                for (const width of placement === 'top' ? [560, 960] : [260, 346]) {
                  toolbarComparison.style.width = (width - 1.5 * parseFloat(getComputedStyle(root).fontSize)) + 'px';
                  for (const checked of [false, true]) {
                    mainHeader.classList.toggle('has-selection', checked);
                    groupHeader.classList.toggle('has-selection', checked);
                    count.style.display = checked ? '' : 'none';
                    selectionButtons.forEach(button => { button.style.display = checked ? '' : 'none' });
                    const mainButton = getComputedStyle(mainHeader.querySelector('.selection-toolbar button'));
                    for (const button of groupHeader.querySelectorAll('.stack-action')) {
                      if (getComputedStyle(button).display === 'none') continue;
                      const groupButton = getComputedStyle(button);
                      for (const property of ['width', 'height', 'borderRadius', 'backgroundColor', 'padding']) {
                        if (groupButton[property] !== mainButton[property])
                          errors.push(placement + ' group toolbar button differs in ' + property);
                      }
                      if (checked) {
                        const mainCount = getComputedStyle(mainHeader.querySelector('.count'));
                        const groupCount = getComputedStyle(count);
                        for (const property of ['width', 'height', 'borderRadius', 'backgroundColor', 'color', 'fontSize', 'fontWeight']) {
                          if (groupCount[property] !== mainCount[property])
                            errors.push(placement + ' group selection count differs in ' + property);
                        }
                      }
                    }
                    const headerRect = groupHeader.getBoundingClientRect();
                    const controls = Array.from(groupHeader.querySelectorAll('button, .count'))
                      .filter(element => getComputedStyle(element).display !== 'none')
                      .map(element => element.getBoundingClientRect());
                    for (const rect of controls) {
                      if (rect.left < headerRect.left - .5 || rect.right > headerRect.right + .5)
                        errors.push(placement + ' group toolbar overflows at ' + scale);
                    }
                    for (let i = 0; i < controls.length; i++) {
                      for (let j = i + 1; j < controls.length; j++) {
                        const a = controls[i], b = controls[j];
                        if (a.left < b.right - .5 && b.left < a.right - .5 &&
                            a.top < b.bottom - .5 && b.top < a.bottom - .5)
                          errors.push(placement + ' group toolbar controls overlap at ' + scale);
                      }
                    }
                  }
                }
              }
            }
            toolbarComparison.remove();
            return errors;
          })()\`);
          if (errors.length) throw new Error(errors.join('; '));
          const regularMotion = await window.webContents.executeJavaScript(\`(() => {
            const dock = document.querySelector('.dock');
            dock.dataset.visible = 'false';
            const closing = getComputedStyle(dock);
            const result = { property: closing.transitionProperty, close: closing.transitionDuration };
            dock.dataset.visible = 'true';
            result.open = getComputedStyle(dock).transitionDuration;
            const card = document.querySelector('.card');
            card.className = 'card new';
            result.entry = getComputedStyle(card).animationDuration;
            card.className = 'card deleting';
            result.removal = getComputedStyle(card).animationDuration;
            return result;
          })()\`);
          if (regularMotion.property !== 'transform, opacity' || regularMotion.close !== '0.12s, 0.12s' ||
              regularMotion.open !== '0.18s' || regularMotion.entry !== '0.2s' ||
              regularMotion.removal !== '0.16s') throw new Error('Unexpected dock motion: ' + JSON.stringify(regularMotion));
          const transitionEnded = await window.webContents.executeJavaScript(\`new Promise(resolve => {
            const dock = document.querySelector('.dock');
            dock.dataset.visible = 'false';
            dock.style.transition = 'none';
            void dock.offsetWidth;
            dock.style.transition = '';
            void dock.offsetWidth;
            const timer = setTimeout(() => resolve(false), 2000);
            dock.addEventListener('transitionend', event => {
              if (event.target === dock && event.propertyName === 'opacity') { clearTimeout(timer); resolve(true); }
            });
            dock.dataset.visible = 'true';
          })\`);
          if (!transitionEnded) throw new Error('Dock opacity transition did not finish');
          window.webContents.debugger.attach('1.3');
          await window.webContents.debugger.sendCommand('DOM.enable');
          await window.webContents.debugger.sendCommand('CSS.enable');
          const documentNode = await window.webContents.debugger.sendCommand('DOM.getDocument');
          const cardNode = await window.webContents.debugger.sendCommand('DOM.querySelector', {
            nodeId: documentNode.root.nodeId, selector: '.card'
          });
          if (!cardNode.nodeId) throw new Error('Card was not available for hover verification');
          await window.webContents.executeJavaScript(\`document.querySelector('.card').className = 'card'\`);
          const beforeHover = await window.webContents.executeJavaScript(\`(() => {
            const { x, y, width, height } = document.querySelector('.card').getBoundingClientRect();
            return { x, y, width, height };
          })()\`);
          await window.webContents.debugger.sendCommand('CSS.forcePseudoState', {
            nodeId: cardNode.nodeId, forcedPseudoClasses: ['hover']
          });
          await new Promise(resolve => setTimeout(resolve, 150));
          const duringHover = await window.webContents.executeJavaScript(\`(() => {
            const card = document.querySelector('.card');
            const { x, y, width, height } = card.getBoundingClientRect();
            return { x, y, width, height, transform: getComputedStyle(card).transform,
              shadow: getComputedStyle(card).boxShadow };
          })()\`);
          await window.webContents.debugger.sendCommand('CSS.forcePseudoState', {
            nodeId: cardNode.nodeId, forcedPseudoClasses: []
          });
          if (['x', 'y', 'width', 'height'].some(key => Math.abs(beforeHover[key] - duringHover[key]) > .1) ||
              duringHover.transform !== 'none' || duringHover.shadow === 'none') {
            throw new Error('Hover changed card bounds or removed its hover affordance: ' + JSON.stringify(duringHover));
          }
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',
            { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          const reduced = await window.webContents.executeJavaScript(\`(() => {
            const dock = document.querySelector('.dock');
            const card = document.querySelector('.card');
            const action = document.createElement('button');
            action.className = 'pin-action';
            card.append(action);
            const toggle = document.createElement('label');
            toggle.className = 'settings-toggle';
            toggle.innerHTML = '<input type="checkbox">';
            document.body.append(toggle);
            dock.dataset.visible = 'false';
            card.className = 'card new';
            const entry = getComputedStyle(card).animationName;
            card.className = 'card deleting';
            return { matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
              property: getComputedStyle(dock).transitionProperty, transform: getComputedStyle(dock).transform,
              entry, removal: getComputedStyle(card).animationName,
              actionDuration: getComputedStyle(action).transitionDuration,
              toggleDuration: getComputedStyle(toggle.querySelector('input'), '::before').transitionDuration };
          })()\`);
          if (!reduced.matches || reduced.property !== 'opacity' || reduced.transform !== 'none' ||
              reduced.entry !== 'fade-in-item' || reduced.removal !== 'fade-item' ||
              reduced.actionDuration !== '0.001s' || reduced.toggleDuration !== '0.001s')
            throw new Error('Unexpected reduced motion: ' + JSON.stringify(reduced));
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',
            { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
          const transparency = await window.webContents.executeJavaScript(\`(() => {
            const menu = document.createElement('div');
            menu.className = 'context-menu';
            document.body.append(menu);
            return { matches: matchMedia('(prefers-reduced-transparency: reduce)').matches,
              backdrop: getComputedStyle(menu).backdropFilter,
              background: getComputedStyle(menu).backgroundColor };
          })()\`);
          if (!transparency.matches || transparency.backdrop !== 'none' || !transparency.background.startsWith('rgb('))
            throw new Error('Unexpected reduced transparency behavior: ' + JSON.stringify(transparency));
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',
            { features: [{ name: 'forced-colors', value: 'active' }] });
          const highContrast = await window.webContents.executeJavaScript(\`(() => {
            const menu = document.createElement('div');
            menu.className = 'context-menu';
            document.body.append(menu);
            const card = document.querySelector('.card');
            card.className = 'card selected';
            return { matches: matchMedia('(forced-colors: active)').matches,
              backdrop: getComputedStyle(menu).backdropFilter,
              outline: getComputedStyle(card).outlineStyle };
          })()\`);
          if (!highContrast.matches || highContrast.backdrop !== 'none' || highContrast.outline !== 'solid')
            throw new Error('Unexpected high contrast behavior: ' + JSON.stringify(highContrast));
          window.webContents.debugger.detach();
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
