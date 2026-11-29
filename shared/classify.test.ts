import { describe, expect, it } from 'vitest'
import { classify } from './classify'

describe('classify', () => {
  it('classifies colors and URLs', () => {
    expect(classify('#8b5cf6')).toBe('color')
    expect(classify('rgb(255, 128, 64)')).toBe('color')
    expect(classify('https://example.com/path?q=1')).toBe('url')
    expect(classify('www.example.com')).toBe('url')
  })

  it('treats code-like content as ordinary text', () => {
    expect(classify('const value = 42;\nconsole.log(value);')).toBe('text')
    expect(classify('Hello from Whelf')).toBe('text')
  })
})
