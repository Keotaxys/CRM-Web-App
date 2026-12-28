import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export const pwaOptions = {
  registerType: 'autoUpdate',
  injectRegister: null,
  manifest: false,
  workbox: {
    navigateFallback: '/index.html',
    // Firebase must serve its own OAuth popup and iframe, including on repeat visits.
    navigateFallbackDenylist: [/^\/__(?:\/|\?|$)/],
    globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}'],
    runtimeCaching: [],
  },
  devOptions: {
    enabled: false,
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), VitePWA(pwaOptions)],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    globals: true,
    exclude: [
      'tests/rules/**',
      'functions/**',
      'node_modules/**',
      'dist/**',
      'artifacts/**',
    ],
  },
})
