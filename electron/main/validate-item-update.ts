import type { ItemInput, ItemType } from '../../shared/types'

const types = new Set<ItemType>(['text', 'url', 'color', 'image', 'file'])
const nullableTextFields = new Set(['title', 'content', 'html', 'comment', 'language'])

export function validateItemUpdate(value: unknown): Partial<ItemInput> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid item changes')
  }
  const record = value as Record<string, unknown>
  for (const [key, field] of Object.entries(record)) {
    if (key === 'type') {
      if (typeof field !== 'string' || !types.has(field as ItemType)) throw new Error('Invalid item type')
    } else if (nullableTextFields.has(key)) {
      if (field !== null && (typeof field !== 'string' || field.length > 2 * 1024 * 1024)) {
        throw new Error('Invalid item text')
      }
      if (key === 'comment' && typeof field === 'string' && field.length > 200) {
        throw new Error('Comment must be at most 200 characters')
      }
    } else if (key === 'contentHash') {
      if (typeof field !== 'string' || field.length === 0 || field.length > 256) {
        throw new Error('Invalid item hash')
      }
    } else if (key === 'isSensitive') {
      if (typeof field !== 'boolean') throw new Error('Invalid item sensitivity')
    } else {
      throw new Error('Unknown item change field')
    }
  }
  return record as Partial<ItemInput>
}
