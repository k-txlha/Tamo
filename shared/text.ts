export function normalizedText(text: string): string {
  return text.replace(/\r\n?/g, '\n').normalize('NFC')
}
