import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/react/') ||
            id.includes('node_modules/scheduler')
          ) {
            return 'react-vendor'
          }
          if (id.includes('node_modules/react-router')) {
            return 'router-vendor'
          }
          if (id.includes('node_modules/@tanstack/')) {
            return 'query-vendor'
          }
          if (id.includes('node_modules/@trpc/')) {
            return 'trpc-vendor'
          }
          if (id.includes('node_modules/radix-ui') || id.includes('node_modules/@radix-ui/')) {
            return 'radix-vendor'
          }
          if (id.includes('node_modules/jszip') || id.includes('node_modules/gifenc')) {
            return 'export-vendor'
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'icons-vendor'
          }
          return undefined
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        timeout: 420_000,
        proxyTimeout: 420_000,
      },
    },
  },
})
