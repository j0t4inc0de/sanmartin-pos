import { pbkdf2Sync, createHash } from 'node:crypto'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'

// El manifiesto de recursos se genera desde el bundle de cada publicación.
function posOfflineShell(): Plugin {
  return {
    name: 'pos-offline-shell',
    apply: 'build',
    generateBundle(_, bundle) {
      const assets = Object.keys(bundle).filter(name => !name.endsWith('.map')).map(name => `/${name}`)
      const version = createHash('sha256').update(assets.join('|')).digest('hex').slice(0, 24)
      const productImages = readdirSync(resolve('public/productos'), { withFileTypes: true })
        .filter(file => file.isFile()).map(file => `/productos/${encodeURIComponent(file.name)}`)
      const shell = [...new Set(['/index.html', '/manifest.webmanifest', '/logo-sanmartin.png', ...assets, ...productImages])]
      const worker = `const CACHE = ${JSON.stringify(`sanmartin-pos-shell-${version}`)};
const SHELL = ${JSON.stringify(shell)};
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('sanmartin-pos-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin/')) return;
  if (url.pathname.startsWith('/media/') && event.request.destination !== 'image') return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/index.html')));
    return;
  }
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
    if (response.ok) { const copy = response.clone(); void caches.open(CACHE).then(cache => cache.put(event.request, copy)); }
    return response;
  })));
});`
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8000'

  // Solo se publica un verificador de contingencia. La clave nunca debe ser una cuenta del servidor.
  const account = env.VITE_OFFLINE_CONTINGENCY_USERNAME?.trim() || ''
  const secret = env.VITE_OFFLINE_CONTINGENCY_PASSWORD?.trim() || ''
  if (!!account !== !!secret) throw new Error('Configuración de contingencia incompleta')
  const verifier = secret ? pbkdf2Sync(secret, 'sanmartin-pos:v1:' + account, 600000, 32, 'sha256').toString('hex') : ''
  return {
    envPrefix: 'SANMARTIN_PUBLIC_',
    define: {
      'import.meta.env.POS_OFFLINE_ACCOUNT': JSON.stringify(account),
      'import.meta.env.POS_OFFLINE_VERIFIER': JSON.stringify(verifier),
    },
    plugins: [react(), tailwindcss(), posOfflineShell()],
    server: {
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/admin': { target: apiTarget, changeOrigin: true },
        '/media': { target: apiTarget, changeOrigin: true },
      },
    },
  }
})
