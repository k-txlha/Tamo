# Whelf

Whelf is a Windows clipboard shelf that runs in the system tray.

## Install

Download and run `Whelf-Setup-<version>-x64.exe` from a published GitHub Release,
or build it locally using the steps below. The installer lets you choose an
install location and creates Start Menu and Desktop shortcuts.

## Build the installer

On Windows with Node.js installed, run:

```powershell
npm ci
npm run dist
```

The x64 installer is written to `dist\Whelf-Setup-<version>-x64.exe`.
Run that file to install Whelf. `npm run dev` starts the app for development.
