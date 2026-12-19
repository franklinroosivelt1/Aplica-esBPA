import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Atualização automática: ao abrir/recarregar com internet, a nova
      // versão baixa, assume sozinha e a página recarrega uma vez nela.
      // (No modo 'prompt' usuários ficavam presos na versão antiga em
      // cache, sem tocar no banner.) Dados salvos não são tocados.
      registerType: 'autoUpdate',
      // Registro manual em src/main.tsx (registerSW), sem script injetado.
      injectRegister: false,
      workbox: {
        // Precache enxuto: só o que o aplicativo usa offline. Sem fontes
        // externas (fontes do sistema), sem screenshots/ZIP de referência.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm}'],
        // sql-wasm.wasm fica no precache: é o motor SQLite da importação
        // .gpkg offline. (O canvaskit.wasm do adaptador Node do GeoPackage
        // foi removido: no navegador usa-se o canvas HTML, nunca o CanvasKit.)
        // Os ícones do manifest já entram no precache pelo plugin; ignorar
        // no glob evita entradas duplicadas.
        globIgnores: ['pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024, // 30 MB for wasm and large bundles
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
        // O novo service worker assume imediatamente e limpa os caches
        // antigos (cleanupOutdatedCaches acima): ninguém fica na versão
        // antiga. IndexedDB/localStorage (dados do usuário) intactos.
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/.*tile\.openstreetmap\.org\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'osm-tiles-cache',
              expiration: {
                maxEntries: 12000, // sem expiração por idade: só despejo LRU no teto
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'satellite-tiles-cache',
              expiration: {
                maxEntries: 12000,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/mt[0-3]\.google\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-tiles-cache',
              expiration: {
                maxEntries: 12000,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      manifest: {
        id: '/',
        name: 'Aplicações BPA',
        short_name: 'Aplicações BPA',
        lang: 'pt-BR',
        description: 'Aplicações BPA: foto georreferenciada, mapas georreferenciados, cubagem de madeiras, validação de DOF, busca de mandados, fotos em PDF e diário de bordo.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait-primary',
        theme_color: '#123c4d',
        background_color: '#edf2f5',
        categories: ['utilities', 'productivity', 'government'],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  server: {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    hmr: process.env.DISABLE_HMR !== 'true',
  },
});
