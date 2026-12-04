export type Theme = 'system' | 'pitch-black' | 'dark' | 'light'
export type ClickAction = 'paste' | 'copy'
export type UiScale = 'compact' | 'default' | 'large'

export interface Preferences {
  theme: Theme
  uiScale: UiScale
  accent: string | null
  retentionDays: number | null
  keepCommented: boolean
  keepUploads: boolean
  maxItems: number
  budgetBytes: number
  copyLimitBytes: number
  hotkey: string
  displayId: number | null
  startWithWindows: boolean
  clickAction: ClickAction
  pastePlain: boolean
  moveToFront: boolean
  reopenAll: boolean
  edgeHover: boolean
  hoverDelay: number
  autoClose: boolean
  closeOnBlur: boolean
  keepOpen: boolean
  hideFullscreen: boolean
  copyIndicator: boolean
  pausedUntil: number | null
  excludedApps: string[]
  captureImages: boolean
  captureFiles: boolean
  skipSecrets: boolean
  clearOnRestart: boolean
}

export interface SettingsInfo {
  preferences: Preferences
  displays: Array<{ id: number; label: string }>
  canStartWithWindows: boolean
}

export const defaultPreferences: Preferences = {
  theme: 'system',
  uiScale: 'default',
  accent: null,
  retentionDays: 7,
  keepCommented: true,
  keepUploads: true,
  maxItems: 500,
  budgetBytes: 1024 * 1024 * 1024,
  copyLimitBytes: 100 * 1024 * 1024,
  hotkey: 'Alt+Space',
  displayId: null,
  startWithWindows: false,
  clickAction: 'copy',
  pastePlain: false,
  moveToFront: true,
  reopenAll: true,
  edgeHover: true,
  hoverDelay: 200,
  autoClose: true,
  closeOnBlur: true,
  keepOpen: false,
  hideFullscreen: true,
  copyIndicator: true,
  pausedUntil: null,
  excludedApps: [],
  captureImages: true,
  captureFiles: true,
  skipSecrets: true,
  clearOnRestart: false
}
