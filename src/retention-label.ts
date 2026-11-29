import type { Preferences } from '../shared/settings'
import type { Item } from '../shared/types'

export function retentionLabel(item: Item, preferences: Preferences, now = Date.now()): string | null {
  if (preferences.retentionDays === null || item.is_pinned ||
    (preferences.keepCommented && item.comment?.replaceAll(' ', '')) ||
    (preferences.keepUploads && item.source === 'upload')) return null
  const days = Math.max(0, Math.ceil((item.last_used_at + preferences.retentionDays * 86_400_000 - now) / 86_400_000))
  return days === 0 ? 'Expires soon' : `Expires in ${days} day${days === 1 ? '' : 's'}`
}
