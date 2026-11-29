import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      outDir: resolve('spike/phase2/out/main'),
      rollupOptions: {
        input: resolve('spike/phase2/main.ts'),
        output: { format: 'cjs', entryFileNames: 'main.cjs' }
      }
    }
  },
  preload: {
    build: {
      outDir: resolve('spike/phase2/out/preload'),
      rollupOptions: {
        input: resolve('spike/phase2/preload.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    root: resolve('spike/phase2'),
    build: {
      outDir: resolve('spike/phase2/out/renderer'),
      rollupOptions: { input: resolve('spike/phase2/index.html') }
    }
  }
})
