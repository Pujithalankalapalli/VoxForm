import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/auth': 'http://127.0.0.1:8000',
      '/admin': 'http://127.0.0.1:8000',
      '/user-forms': 'http://127.0.0.1:8000',
      '/api': 'http://127.0.0.1:8000',
      '/legacy': 'http://127.0.0.1:8000',
      '/static': 'http://127.0.0.1:8000',
      '/widget': 'http://127.0.0.1:8000',
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
      },
    },
  },
})
