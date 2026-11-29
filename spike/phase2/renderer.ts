import type { WhelfApi } from '../../shared/ipc'
import type { FlagName } from './privacy-test'

declare global {
  interface Window {
    whelf: WhelfApi
    phase2: { copyFlagged: (flag: FlagName) => Promise<void> }
  }
}

const list = document.querySelector<HTMLUListElement>('#items')
const status = document.querySelector<HTMLElement>('#status')
const refreshButton = document.querySelector<HTMLButtonElement>('#refresh')
if (!list || !status || !refreshButton) throw new Error('Diagnostic elements are missing')

const itemList = list
const statusLine = status

async function refresh(): Promise<void> {
  try {
    const items = await window.whelf.listItems({ type: null, limit: 50 })
    itemList.replaceChildren()
    for (const item of items) {
      const row = document.createElement('li')
      const label = document.createElement('span')
      label.textContent = `ID ${item.id}: ${item.type}, use count ${item.use_count}, ${item.assets?.length ?? 0} assets`
      const copy = document.createElement('button')
      copy.textContent = 'Copy'
      copy.onclick = async () => {
        try {
          await window.whelf.copyItem(item.id)
          statusLine.textContent = 'Copied. Paste into the target app.'
        } catch {
          statusLine.textContent = 'Copy failed. Check the target file exists.'
        }
      }
      const paste = document.createElement('button')
      paste.textContent = 'Paste into previous app'
      paste.onclick = async () => {
        try {
          const pasted = await window.whelf.pasteItem(item.id)
          statusLine.textContent = pasted ? 'Paste keys sent.' : 'Copied. Press Ctrl+V in the target app.'
        } catch {
          statusLine.textContent = 'Paste failed.'
        }
      }
      row.append(label, copy, paste)
      itemList.append(row)
    }
    statusLine.textContent = `${items.length} item(s)`
  } catch {
    statusLine.textContent = 'Could not load diagnostic items.'
  }
}

refreshButton.onclick = () => { void refresh() }
for (const button of document.querySelectorAll<HTMLButtonElement>('.flag')) {
  button.onclick = async () => {
    const flag = button.dataset.flag
    if (flag !== 'exclude' && flag !== 'history' && flag !== 'ignore') throw new Error('Invalid flag')
    try {
      await window.phase2.copyFlagged(flag)
      statusLine.textContent = 'Flagged test text copied. The item count should not change.'
    } catch {
      statusLine.textContent = 'Could not write flagged test text.'
    }
  }
}
window.whelf.onItemsChanged(() => { void refresh() })
void refresh()
