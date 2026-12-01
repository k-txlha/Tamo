import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: 'electron/main/index.ts'
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: 'electron/preload/index.ts',
          'context-menu': 'electron/preload/context-menu.ts'
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    root: 'src',
    build: {
      rollupOptions: {
        input: 'index.html'
      }
    },
    plugins: [react()]
  }
})
