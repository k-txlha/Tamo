import type Database from 'better-sqlite3'
import { defaultPreferences, type Preferences } from '../../shared/settings'

const booleanKeys = new Set<keyof Preferences>([
  'keepCommented', 'keepUploads', 'startWithWindows', 'pastePlain', 'moveToFront', 'reopenAll',
  'edgeHover', 'autoClose', 'closeOnBlur', 'keepOpen', 'hideFullscreen', 'copyIndicator',
  'captureImages', 'captureFiles', 'skipSecrets', 'clearOnRestart'
])
const themes = new Set(['system', 'pitch-black', 'dark', 'light'])

function assertPreferences(value: unknown): asserts value is Preferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid settings')
  const record = value as Record<string, unknown>
  const keys = Object.keys(defaultPreferences)
  if (Object.keys(record).some((key) => !keys.includes(key)) || keys.some((key) => !Object.hasOwn(record, key))) {
    throw new Error('Invalid settings fields')
  }
  for (const key of booleanKeys) if (typeof record[key] !== 'boolean') throw new Error(`Invalid setting: ${key}`)
  if (typeof record.theme !== 'string' || !themes.has(record.theme)) throw new Error('Invalid theme')
  if (record.uiScale !== 'compact' && record.uiScale !== 'default' && record.uiScale !== 'large') throw new Error('Invalid UI scale')
  if (record.accent !== null && (typeof record.accent !== 'string' || !/^#[a-f\d]{6}$/i.test(record.accent))) {
    throw new Error('Invalid accent color')
  }
  if (record.retentionDays !== null && (!Number.isSafeInteger(record.retentionDays) || Number(record.retentionDays) < 1 ||
    Number(record.retentionDays) > 36500)) throw new Error('Invalid retention period')
  for (const key of ['maxItems', 'budgetBytes', 'copyLimitBytes']) {
    if (!Number.isSafeInteger(record[key]) || Number(record[key]) < 1) throw new Error(`Invalid setting: ${key}`)
  }
  if (!Number.isSafeInteger(record.hoverDelay) || Number(record.hoverDelay) < 0 || Number(record.hoverDelay) > 10_000) {
    throw new Error('Invalid hover delay')
  }
  if (record.displayId !== null && !Number.isSafeInteger(record.displayId)) throw new Error('Invalid display')
  if (record.pausedUntil !== null && (!Number.isSafeInteger(record.pausedUntil) || Number(record.pausedUntil) < -1)) {
    throw new Error('Invalid pause duration')
  }
  if (record.clickAction !== 'paste' && record.clickAction !== 'copy') throw new Error('Invalid click action')
  if (typeof record.hotkey !== 'string' || record.hotkey.length > 100 ||
    !/^(?:(?:CommandOrControl|Control|Ctrl|Alt|Option|Shift|Super|Meta|Command|Cmd)\+)+[A-Za-z0-9]+$/i.test(record.hotkey)) {
    throw new Error('Shortcut must include a modifier and a key')
  }
  if (!Array.isArray(record.excludedApps) || record.excludedApps.length > 100 ||
    record.excludedApps.some((name) => typeof name !== 'string' || !/^[^\\/:*?"<>|\x00-\x1f]{1,255}\.exe$/i.test(name))) {
    throw new Error('Excluded apps must be executable file names')
  }
}

export function validatePreferences(value: unknown): Preferences {
  assertPreferences(value)
  return value
}

export class PreferencesStore {
  constructor(private readonly db: Database.Database) {}

  get(): Preferences {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('preferences') as { value: string } | undefined
    if (!row) {
      const legacy = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('excludedApps') as { value: string } | undefined
      return validatePreferences({ ...defaultPreferences, excludedApps: legacy ? JSON.parse(legacy.value) : [] })
    }
    const saved: unknown = JSON.parse(row.value)
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const record = saved as Record<string, unknown>
      if (!Object.hasOwn(record, 'uiScale') || record.theme === 'graphite' || record.theme === 'midnight' || record.theme === 'forest') {
        const theme = record.theme === 'graphite' || record.theme === 'midnight' || record.theme === 'forest'
          ? 'dark' : record.theme
        const migrated = validatePreferences({ ...record, uiScale: Object.hasOwn(record, 'uiScale') ? record.uiScale : 'default', theme })
        this.set(migrated)
        return migrated
      }
    }
    return validatePreferences(saved)
  }

  set(value: Preferences): void {
    const checked = validatePreferences(value)
    this.db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run('preferences', JSON.stringify(checked))
  }
}
