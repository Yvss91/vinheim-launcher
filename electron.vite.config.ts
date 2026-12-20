import path from 'node:path'
import pkg from './package.json'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  // electron-vite only exposes VITE_* values to the renderer by default.
  // Load every key for the Node/Electron process so private values remain in main.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ''))

  return {
    main: {
      plugins: [externalizeDepsPlugin()],
      // Le launcher installe n'a pas de .env : panel et serveur de secours sont figes dans le build.
      // Le serveur du panel (Launcher > Reglages > Serveur de jeu) passe avant celui-ci.
      define: Object.fromEntries(
        ['VINHEIM_PANEL_URL', 'VINHEIM_SERVER_HOST', 'VINHEIM_SERVER_PORT', 'VINHEIM_SERVER_QUERY_PORT', 'VINHEIM_DEV_SERVER_PORT', 'VINHEIM_DEV_SERVER_QUERY_PORT', 'VINHEIM_MAP_MANIFEST_URL', 'VINHEIM_HELP_URL', 'VINHEIM_SITE_URL']
          .filter(key => process.env[key])
          .map(key => [`process.env.${key}`, JSON.stringify(process.env[key])])
      )
    },
    preload: { plugins: [externalizeDepsPlugin()] },
    renderer: {
      define: { __APP_VERSION__: JSON.stringify(pkg.version) },
      resolve: { alias: { '@renderer': path.resolve('src/renderer/src'), '@shared': path.resolve('src/shared') } },
      plugins: [react()]
    }
  }
})
