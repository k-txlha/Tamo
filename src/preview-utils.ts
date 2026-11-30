import type { Item, ItemAsset } from '../shared/types'

export function colorValues(value: string): { hex: string; rgb: string; hsl: string } | null {
  if (!CSS.supports('color', value)) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Color conversion is unavailable')
  context.fillStyle = value
  context.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
  if (r === undefined || g === undefined || b === undefined || a === undefined) throw new Error('Could not read color')
  const alpha = Math.round(a / 255 * 1000) / 1000
  const hex = `#${[r, g, b, ...(a === 255 ? [] : [a])].map((part) => part.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
  const [h, s, l] = rgbToHsl(r, g, b)
  return {
    hex,
    rgb: a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`,
    hsl: a === 255 ? `hsl(${h}, ${s}%, ${l}%)` : `hsla(${h}, ${s}%, ${l}%, ${alpha})`
  }
}

export function previewHeading(item: Pick<Item, 'type' | 'title' | 'comment'> | null,
  asset: Pick<ItemAsset, 'caption' | 'original_name'> | undefined, editing: boolean, isGroup: boolean): string {
  if (!editing && (item?.type === 'image' || item?.type === 'file')) {
    return asset?.caption?.trim() || (!isGroup && (item.comment?.trim() || item.title?.trim())) ||
      asset?.original_name?.trim() || `Preview ${item.type}`
  }
  return `${editing ? 'Edit' : 'Preview'} ${item?.type ?? ''}`.trim()
}

export function cleanUrl(value: string): string {
  const trimmed = value.trim()
  const prefix = /^www\./i.test(trimmed)
  new URL(prefix ? `https://${trimmed}` : trimmed)
  const fragment = trimmed.indexOf('#')
  const beforeFragment = fragment < 0 ? trimmed : trimmed.slice(0, fragment)
  const suffix = fragment < 0 ? '' : trimmed.slice(fragment)
  const query = beforeFragment.indexOf('?')
  if (query < 0) return trimmed
  const parameters = beforeFragment.slice(query + 1).split('&')
  const kept = parameters.filter((parameter) => {
    const key = new URLSearchParams(parameter).keys().next().value
    return !key?.toLowerCase().startsWith('utm_')
  })
  if (kept.length === parameters.length) return trimmed
  return `${beforeFragment.slice(0, query)}${kept.length ? `?${kept.join('&')}` : ''}${suffix}`
}

export function titleCase(value: string): string {
  return value.toLowerCase().replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  const lightness = (max + min) / 2
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1))
  let hue = 0
  if (delta) {
    if (max === r) hue = ((g - b) / delta) % 6
    else if (max === g) hue = (b - r) / delta + 2
    else hue = (r - g) / delta + 4
    hue = (hue * 60 + 360) % 360
  }
  return [Math.round(hue), Math.round(saturation * 100), Math.round(lightness * 100)]
}
