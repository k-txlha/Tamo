import { describe, expect, it } from 'vitest'
import { defaultPreferences } from '../shared/settings'
import type { Item } from '../shared/types'
import { retentionLabel } from './retention-label'

describe('preview retention label', () => {
  const item: Item = {
    id: 1, type: 'text', title: null, content: 'example', html: null, comment: null, language: null,
    content_hash: 'example', source: 'clipboard', is_pinned: 0, pin_order: null, is_sensitive: 0,
    use_count: 0, created_at: 0, updated_at: 0, last_used_at: 0, deleted_at: null
  }
  it('shows the remaining time only for items eligible for retention', () => {
    const now = 5 * 86_400_000
    expect(retentionLabel(item, defaultPreferences, now)).toBe('Expires in 2 days')
    expect(retentionLabel({ ...item, is_pinned: 1 }, defaultPreferences, now)).toBeNull()
    expect(retentionLabel({ ...item, comment: '\t' }, defaultPreferences, now)).toBeNull()
    expect(retentionLabel({ ...item, comment: '  ' }, defaultPreferences, now)).toBe('Expires in 2 days')
    expect(retentionLabel({ ...item, source: 'upload' }, defaultPreferences, now)).toBeNull()
    expect(retentionLabel(item, { ...defaultPreferences, retentionDays: null }, now)).toBeNull()
    expect(retentionLabel(item, defaultPreferences, 8 * 86_400_000)).toBe('Expires soon')
  })
})
