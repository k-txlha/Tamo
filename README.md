# Tamo

Tamo is a Windows clipboard shelf that runs in the system tray.

## Install

Download and run `Tamo-Setup-<version>-x64.exe` from a published GitHub Release,
or build it locally using the steps below. The installer lets you choose an
install location and creates Start Menu and Desktop shortcuts.

## Build the installer

On Windows with Node.js installed, run:

```powershell
npm ci
npm run dist
```

The x64 installer is written to `dist\Tamo-Setup-<version>-x64.exe`.
Run that file to install Tamo. `npm run dev` starts the app for development.

## Build a portable executable

On Windows with Node.js installed, run:

```powershell
npm.cmd ci
npm.cmd run dist:portable
```

The portable x64 executable is written to
`dist\Tamo-Portable-<version>-x64.exe`. Run it directly; no installation or
`npm run dev` command is needed.

Installed and portable builds use `%APPDATA%\Whelf-Clipboard-Shelf` for their
data, retaining this existing folder name so prior installs keep their history.
Development uses `%APPDATA%\Whelf-dev`, separate from that folder and other
applications using `%APPDATA%\Whelf`. To transfer history from this project's
development build or an older installed build, export a backup from its Settings
and import it in the new build. Existing data in the old folders is not deleted.

## Appearance

New installations follow the Windows light or dark theme. In Settings >
Appearance, choose System, Light, Dark, or OLED Black; existing saved theme
and accent choices are retained.
The UI scale can also be set to Compact, Default, or Large in Appearance.
New installations copy items when clicked; the click action remains configurable
in Behaviour, and existing preferences are preserved.

Copy actions show a brief confirmation. After deleting items, use Undo in the
notification within five seconds to restore them.

Use the arrow keys to navigate history, Enter to paste, Ctrl+C to copy,
Ctrl+P to pin, and Delete followed by Ctrl+Z to undo. Space previews supported
items. Ctrl+1–6 select categories and Alt+1–9 paste the corresponding item.
The global shortcut can be changed in Behaviour; unavailable shortcuts are
reported without replacing the existing shortcut.
