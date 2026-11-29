import { clipboard, ClipboardItem, nativeImage, type NativeImage } from 'electron'

export async function writeText(text: string, html?: string): Promise<void> {
  const data: Record<string, string> = { 'text/plain': text }
  if (html) data['text/html'] = html
  await clipboard.write([new ClipboardItem(data)])
}

export async function writeImage(image: NativeImage): Promise<void> {
  const png = new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': png })])
}
