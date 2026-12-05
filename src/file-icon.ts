import { File, FileArchive, FileAudio, FileCode, FileSpreadsheet, FileText, FileVideo, Folder, Presentation } from 'lucide-react'

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${Number(value.toFixed(value < 10 ? 1 : 0))} ${units[unit]}`
}

export function fileTypeLabel(filename: string | null, count: number): string {
  if (count > 1) return `${count} Files`
  const dot = filename?.lastIndexOf('.') ?? -1
  const extension = dot > 0 ? filename?.slice(dot + 1) : undefined
  if (extension?.toLowerCase() === 'pdf') return 'PDF'
  if (extension && ['doc', 'docx', 'odt', 'rtf'].includes(extension.toLowerCase())) return 'Docs'
  return extension ? extension.toUpperCase() : 'File'
}

export function fileIcon(filename: string | null, count: number) {
  if (count > 1) return Folder
  const extension = filename?.split('.').pop()?.toLowerCase()
  if (!filename?.includes('.') || !extension) return File
  if (['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md'].includes(extension)) return FileText
  if (['xls', 'xlsx', 'ods', 'csv', 'tsv'].includes(extension)) return FileSpreadsheet
  if (['ppt', 'pptx', 'odp'].includes(extension)) return Presentation
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(extension)) return FileArchive
  if (['mp3', 'wav', 'flac', 'm4a', 'ogg'].includes(extension)) return FileAudio
  if (['mp4', 'mov', 'mkv', 'avi', 'webm'].includes(extension)) return FileVideo
  if (['js', 'jsx', 'ts', 'tsx', 'py', 'html', 'css', 'json', 'xml'].includes(extension)) return FileCode
  return File
}
