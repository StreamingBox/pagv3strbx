/* global process */
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import compression from 'vite-plugin-compression'
import fs from 'node:fs'
import path from 'node:path'
import { providerReleaseGuard } from './build-guards/providerReleaseGuard.js'
import { criticalReleaseGuard } from './build-guards/criticalReleaseGuard.js'

// función de bypass: solo proxear peticiones XHR/Fetch, no navegaciones del browser
function apiOnly(req) {
  // Si es una navegación directa del browser (Accept: text/html), NO proxear -> Vite sirve el SPA
  const accept = req.headers?.accept || '';
  if (accept.includes('text/html')) {
    return req.url; // devuelve la URL sin cambios = Vite responde con index.html
  }
  // De lo contrario, proxear al backend (XHR, fetch, etc.)
  return undefined;
}

const backendTarget = 'http://localhost:3000';
const appBuildId = `${process.env.npm_package_version || '0.0.0'}-${Date.now()}`;

function readAndroidApkReleaseId() {
  try {
    const gradlePath = path.resolve(process.cwd(), 'android/app/build.gradle');
    const content = fs.readFileSync(gradlePath, 'utf8');
    const versionCodeMatch = content.match(/versionCode\s+(\d+)/);
    const versionNameMatch = content.match(/versionName\s+"([^"]+)"/);
    const versionCode = versionCodeMatch?.[1] || '0';
    const versionName = versionNameMatch?.[1] || process.env.npm_package_version || '0.0.0';
    return `${versionName}-${versionCode}`;
  } catch {
    return process.env.npm_package_version || '0.0.0';
  }
}

const apkReleaseId = readAndroidApkReleaseId();

// https://vite.dev/config/
export default defineConfig({
  define: {
    __APP_BUILD_ID__: JSON.stringify(appBuildId),
    __APK_RELEASE_ID__: JSON.stringify(apkReleaseId),
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    globals: true,
  },
  plugins: [
    tailwindcss(),
    react(),
    providerReleaseGuard(),
    criticalReleaseGuard(),
    compression({
      algorithm: 'brotliCompress',
      ext: '.br',
      threshold: 1024,
      deleteOriginFile: false,
    }),
  ],
  build: {
    // Source maps expose the original source in production DevTools.
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/recharts')) return 'vendor-recharts';
          if (id.includes('node_modules/@tanstack/react-query')) return 'vendor-react-query';
          if (id.includes('node_modules/@ui-sdk/')) return 'vendor-liquid-glass';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      // ── Todo lo que comience con /api va al Node backend (cubre auth, admin, upload, branding...) ──
      '/api': { target: backendTarget, changeOrigin: true, bypass: apiOnly },

      // ── Rutas sin prefijo /api (legacy, mantenidas por compatibilidad) ──
      '/auth': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/catalog': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/wallet': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/orders': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/platforms': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/codes': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      '/support': { target: backendTarget, changeOrigin: true, bypass: apiOnly },
      // Links de credenciales compartidas
      '/s/': { target: backendTarget, changeOrigin: true },
    }
  }
})
