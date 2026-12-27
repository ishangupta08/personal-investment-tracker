/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// In dev, market data is proxied by the dev server, so prices work without deploying the relay
// in worker/price-relay.js.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Personal Investment Tracker',
        short_name: 'Investments',
        description: 'Private family net-worth tracker',
        theme_color: '#0f766e',
        background_color: '#f7f7f5',
        display: 'standalone',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: { globPatterns: ['**/*.{js,css,html,svg,json,mjs}'], maximumFileSizeToCacheInBytes: 5 * 1024 * 1024 },
    }),
  ],
  server: {
    port: 5173,
    // Same paths as worker/price-relay.js, so the app uses one relay base ('' in dev).
    proxy: {
      '^/(v8|v1|ws)/': {
        target: 'https://query1.finance.yahoo.com',
        changeOrigin: true,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      },
      '/amfi': {
        target: 'https://portal.amfiindia.com',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/amfi/, ''),
        headers: { 'User-Agent': 'Mozilla/5.0' },
      },
      '/niftyindices': {
        target: 'https://www.niftyindices.com',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/niftyindices/, ''),
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.niftyindices.com/' },
      },
    },
  },
  test: { environment: 'node' },
});
