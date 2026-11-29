# Phase 2 diagnostic

This temporary tool exercises the root application's clipboard capture and
copy/paste IPC without implementing the Phase 3 UI. It uses
`%APPDATA%\Whelf-phase2-diagnostic` as a separate, unencrypted test database.
Use only harmless clipboard data. Close the normal Whelf process before testing.

From the project root:

```powershell
npm.cmd exec -- electron-vite build --config spike\phase2\electron.vite.config.ts
.\node_modules\.bin\electron.cmd .\spike\phase2\out\main\main.cjs
```

Copy in another application and return to the diagnostic. Rows show only item
type, ID, use count and asset count. Use Copy or Paste on a row. Paste hides the
diagnostic; press Ctrl+Shift+F12 to reopen it. The diagnostic does not show
clipboard contents. Closing its window stops the diagnostic.

The three privacy buttons replace the clipboard with harmless test text and
one privacy marker. After each button, the item count should remain unchanged.
