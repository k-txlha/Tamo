import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { defaultPreferences } from '../../shared/settings'
import { PreferencesStore, validatePreferences } from './preferences'

describe('preferences', () => {
  it('uses defaults, preserves legacy exclusions and persists validated values', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    try {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('excludedApps', '["example.exe"]')
      const store = new PreferencesStore(db)
      const settings = store.get()
      expect(settings.retentionDays).toBe(7)
      expect(settings.excludedApps).toEqual(['example.exe'])
      store.set({ ...settings, theme: 'forest', retentionDays: null, maxItems: 25 })
      expect(new PreferencesStore(db).get()).toMatchObject({
        theme: 'forest', retentionDays: null, maxItems: 25, excludedApps: ['example.exe']
      })
    } finally {
      db.close()
    }
  })

  it('rejects invalid or unexpected settings instead of silently defaulting', () => {
    expect(() => validatePreferences({ ...defaultPreferences, maxItems: 0 })).toThrow('maxItems')
    expect(() => validatePreferences({ ...defaultPreferences, excludedApps: ['C:\\test.exe'] })).toThrow('Excluded apps')
    expect(() => validatePreferences({ ...defaultPreferences, hotkey: 'Space' })).toThrow('modifier')
    expect(() => validatePreferences({ ...defaultPreferences, theme: 'other' })).toThrow('theme')
    expect(() => validatePreferences({ ...defaultPreferences, extra: true })).toThrow('fields')
  })
})
