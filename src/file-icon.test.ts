import { File, FileArchive, FileCode, FileSpreadsheet, FileText, Folder } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { fileIcon, fileTypeLabel, formatFileSize } from './file-icon'

describe('file icons', () => {
  it('uses icons for common file types regardless of extension case', () => {
    expect(fileIcon('report.PDF', 1)).toBe(FileText)
    expect(fileIcon('data.xlsx', 1)).toBe(FileSpreadsheet)
    expect(fileIcon('archive.tar.gz', 1)).toBe(FileArchive)
    expect(fileIcon('script.ts', 1)).toBe(FileCode)
  })

  it('uses a folder for groups and a generic file for unknown types', () => {
    expect(fileIcon('report.pdf', 2)).toBe(Folder)
    expect(fileIcon('unknown.custom', 1)).toBe(File)
    expect(fileIcon('README', 1)).toBe(File)
    expect(fileIcon(null, 1)).toBe(File)
  })

  it('labels file extensions and groups, with a fallback for files without an extension', () => {
    expect(fileTypeLabel('report.PDF', 1)).toBe('PDF')
    expect(fileTypeLabel('report.docx', 1)).toBe('Docs')
    expect(fileTypeLabel('report.odt', 1)).toBe('Docs')
    expect(fileTypeLabel('archive.tar.gz', 1)).toBe('GZ')
    expect(fileTypeLabel('file.longextensionname', 1)).toBe('LONGEXTENSIONNAME')
    expect(fileTypeLabel('report.pdf', 3)).toBe('3 Files')
    expect(fileTypeLabel('.gitignore', 1)).toBe('File')
    expect(fileTypeLabel('README', 1)).toBe('File')
    expect(fileTypeLabel('file.', 1)).toBe('File')
    expect(fileTypeLabel(null, 1)).toBe('File')
  })

  it('formats file sizes across unit boundaries', () => {
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(1023)).toBe('1023 B')
    expect(formatFileSize(1536)).toBe('1.5 KB')
    expect(formatFileSize(12 * 1024 * 1024)).toBe('12 MB')
  })
})
