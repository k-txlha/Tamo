import { describe, expect, it } from 'vitest'
import { cleanUrl, previewHeading, rgbToHsl, titleCase } from './preview-utils'

describe('preview tools', () => {
  it('uses each group member comment or filename instead of the group title or comment', () => {
    const stack = { type: 'image' as const, title: 'Stack title', comment: 'Stack note' }
    expect(previewHeading(stack, { original_name: 'first.png', caption: ' Image note ' }, false, true)).toBe('Image note')
    expect(previewHeading(stack, { original_name: 'second.png', caption: '  ' }, false, true)).toBe('second.png')
    expect(previewHeading({ ...stack, type: 'file' }, { original_name: 'report.pdf', caption: null }, false, true)).toBe('report.pdf')
  })

  it('keeps individual item comments and titles with type-based fallbacks', () => {
    const file = { type: 'file' as const, title: 'Report', comment: ' File note ' }
    expect(previewHeading(file, { original_name: 'report.pdf', caption: null }, false, false)).toBe('File note')
    expect(previewHeading({ ...file, comment: null }, { original_name: 'report.pdf', caption: null }, false, false)).toBe('Report')
    expect(previewHeading({ ...file, comment: null, title: null }, { original_name: 'report.pdf', caption: null }, false, false)).toBe('report.pdf')
    expect(previewHeading({ ...file, comment: null, title: null }, undefined, false, false)).toBe('Preview file')
    expect(previewHeading({ type: 'text', title: null, comment: 'Note' }, undefined, false, false)).toBe('Preview text')
    expect(previewHeading({ type: 'text', title: null, comment: 'Note' }, undefined, true, false)).toBe('Edit text')
  })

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
