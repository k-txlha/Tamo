import { describe, expect, it } from 'vitest'
import { cleanUrl, rgbToHsl, titleCase } from './preview-utils'

describe('preview tools', () => {
  it('removes only utm parameters from a URL', () => {
    expect(cleanUrl('https://example.com/a?utm_source=x&gclid=y&UTM_medium=z#part'))
      .toBe('https://example.com/a?gclid=y#part')
    expect(cleanUrl('www.example.com/?utm_source=x')).toBe('www.example.com/')
    expect(cleanUrl('https://example.com?keep=a%20b%7E&utm_test=x#z'))
      .toBe('https://example.com?keep=a%20b%7E#z')
    expect(() => cleanUrl('not a URL')).toThrow()
  })

  it('converts colors and title-cases text', () => {
    expect(rgbToHsl(255, 0, 0)).toEqual([0, 100, 50])
    expect(rgbToHsl(128, 128, 128)).toEqual([0, 0, 50])
    expect(titleCase('hello WORLD')).toBe('Hello World')
  })
})
