export type TextKind = 'color' | 'url' | 'text'

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const FUNC_COLOR = /^(?:rgb|rgba|hsl|hsla|oklch|oklab)\(\s*[\d.%\s,/+-]+(?:deg)?[\d.%\s,/+-]*\)$/i

export function isColor(value: string): boolean {
  return HEX.test(value) || FUNC_COLOR.test(value)
}

export function isUrl(value: string): boolean {
  if (/\s/.test(value)) return false
  const candidate = value.startsWith('www.') ? `https://${value}` : value
  if (!/^(https?|ftp):\/\//i.test(candidate)) return false
  try {
    return new URL(candidate).hostname.length > 0
  } catch {
    return false
  }
}

export function classify(raw: string): TextKind {
  const value = raw.trim()
  if (isColor(value)) return 'color'
  if (isUrl(value)) return 'url'
  return 'text'
}
