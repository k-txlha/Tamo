import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import ts from 'typescript'

describe('clipboard privacy flag in Electron', () => {
  it('reads synthetic DWORD values without accessing the system clipboard', () => {
    const require = createRequire(import.meta.url)
    const executable: unknown = require('electron')
    if (typeof executable !== 'string') throw new Error('Electron executable is unavailable')

    const filename = join(process.cwd(), 'electron', 'native', 'win32.ts')
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    }).outputText
    const script = `
      const Module = require('node:module');
      const nativeModule = new Module(${JSON.stringify(filename)}, module);
      nativeModule.filename = ${JSON.stringify(filename)};
      nativeModule.paths = module.paths;
      nativeModule._compile(${JSON.stringify(source)}, nativeModule.filename);
      const koffi = require('koffi');
      const kernel = koffi.load('kernel32.dll');
      const alloc = kernel.func('uintptr_t GlobalAlloc(uint32 flags, size_t size)');
      const lock = kernel.func('uintptr_t GlobalLock(uintptr_t handle)');
      const unlock = kernel.func('bool GlobalUnlock(uintptr_t handle)');
      const free = kernel.func('uintptr_t GlobalFree(uintptr_t handle)');
      const move = koffi.load('ntdll.dll').func('void RtlMoveMemory(void *destination, const void *source, size_t length)');
      const handle = BigInt(alloc(2, 4));
      if (!handle) throw new Error('Allocation failed');
      try {
        for (const value of [0, 1]) {
          const pointer = BigInt(lock(handle));
          if (!pointer) throw new Error('Lock failed');
          const bytes = Buffer.alloc(4);
          bytes.writeUInt32LE(value);
          move(pointer, koffi.as(bytes, 'void *'), bytes.length);
          unlock(handle);
          if (nativeModule.exports.readClipboardHistoryFlag(handle) !== (value === 0)) {
            throw new Error('Incorrect privacy flag result');
          }
        }
      } finally {
        free(handle);
      }
    `
    const result = spawnSync(executable, ['-e', script], {
      cwd: process.cwd(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 15_000
    })
    expect(result.error).toBeUndefined()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})
