export type TextKind = 'color' | 'url' | 'code' | 'text'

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

export function looksLikeCode(value: string): boolean {
  const trimmed = value.trim()
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed)
      return true
    } catch {
      // Fall through to the remaining code signals.
    }
  }
  const signals = [
    /^\s*(const|let|var|function|class|interface|import|export|def|public|private|package|func|fn)\s+[\w{*]/m,
    /[;{}]\s*$/m,
    /=>|::|!==|===|&&|\|\|/,
    /^\s*(SELECT\s[\s\S]+\sFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\b/im,
    /<\/[a-z][\w-]*>/i,
    /^(?: {2,}|\t)\S/m,
    /^\s*(npm|npx|git|docker|kubectl|pip)\s+\S+/m
  ]
  return signals.filter((pattern) => pattern.test(value)).length >= 2
}

export function classify(raw: string): TextKind {
  const value = raw.trim()
  if (isColor(value)) return 'color'
  if (isUrl(value)) return 'url'
  if (looksLikeCode(value)) return 'code'
  return 'text'
}
