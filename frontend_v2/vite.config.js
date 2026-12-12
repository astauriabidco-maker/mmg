import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { atelierPwa } from './build/atelierPwa.js'

export default defineConfig({
    plugins: [atelierPwa()],
    build: {
        // Keep the welcome logo available with the cached kiosk bundle offline.
        assetsInlineLimit: file => file.endsWith('/mmg-make-metal.webp') ? true : undefined,
    },
    server: {
        port: 5000,
        proxy: {
            '/api': {
                target: 'http://localhost:7000',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/api/, '')
            },
            '/ws': {
                target: 'ws://localhost:7000',
                ws: true
            }
        }
    }
})
