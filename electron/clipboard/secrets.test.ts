import { describe, expect, it } from 'vitest'
import { looksLikeSecret } from './secrets'

describe('conservative secret detection', () => {
  it('detects recognizable credential shapes', () => {
    expect(looksLikeSecret('-----BEGIN PRIVATE KEY-----')).toBe(true)
    expect(looksLikeSecret(`Bearer ${'a'.repeat(24)}`)).toBe(true)
    expect(looksLikeSecret(`sk_live_${'a'.repeat(24)}`)).toBe(true)
    expect(looksLikeSecret('api_key = "synthetic-value"')).toBe(true)
  })

  it('does not classify ordinary colors and text as secrets', () => {
    expect(looksLikeSecret('#8b5cf6')).toBe(false)
    expect(looksLikeSecret('A normal copied sentence.')).toBe(false)
  })
})
