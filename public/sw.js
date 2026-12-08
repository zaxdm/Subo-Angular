// El trabajador de Subo: hace que la web se pueda instalar y que abra sin internet.
//
// - Las páginas van primero a la red; sin red se enseña la última copia guardada
//   (o la portada, que es la propia web y abre cualquier dirección).
// - Los archivos de la web (código, estilos, fuentes, iconos) se sirven de la copia
//   guardada y se renuevan por detrás.
// - La lista de líneas (/api/routes) va primero a la red y, sin red, sale de la última
//   que se bajó: así el mapa con todas las líneas abre sin internet.
// - Los cuadros del mapa ya vistos se guardan (los últimos 400) para que el mapa no
//   salga gris sin conexión.
// Nada más del servidor se guarda: cuentas, alertas, pagos y el panel van siempre a la red.
//
// Al cambiar cómo se guarda algo, subir VERSION: las copias viejas se borran solas.

const VERSION = 'v1';
const SHELL = `subo-shell-${VERSION}`;
const DATA = `subo-data-${VERSION}`;
const TILES = `subo-tiles-${VERSION}`;
const MAX_TILES = 400;

const PRECACHE = ['/', '/manifest.json', '/favicon.png', '/icons/Icon-192.png', '/icons/Icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL, DATA, TILES]);
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('subo-') && !keep.has(n)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    // El instalador de la app es grande y siempre debe ser el último.
    if (url.pathname.startsWith('/descargas/')) return;
    if (request.mode === 'navigate') {
      event.respondWith(page(request));
      return;
    }
    event.respondWith(staleWhileRevalidate(request, SHELL));
    return;
  }

  if (url.hostname.endsWith('.supabase.co') && url.pathname.endsWith('/api/routes')) {
    event.respondWith(networkFirst(request, DATA));
    return;
  }

  if (url.hostname === 'tile.openstreetmap.org' || url.hostname === 'server.arcgisonline.com') {
    event.respondWith(tile(request));
  }
});

/** Una página: de la red y, sin red, la copia guardada o la portada. */
async function page(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    return (await cache.match(request)) || (await cache.match('/')) || Response.error();
  }
}

async function networkFirst(request, name) {
  const cache = await caches.open(name);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(request, { ignoreSearch: true });
    if (saved) return saved;
    throw error;
  }
}

async function staleWhileRevalidate(request, name) {
  const cache = await caches.open(name);
  const saved = await cache.match(request);
  const fresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => saved || Response.error());
  return saved || fresh;
}

/** Un cuadro del mapa: el guardado si lo hay; si no, de la red, y se guarda. */
async function tile(request) {
  const cache = await caches.open(TILES);
  const saved = await cache.match(request);
  if (saved) return saved;
  // Se pide con CORS (los dos servidores de mapas lo permiten): una respuesta «opaca»
  // ocuparía varios MB de cuota cada una.
  const response = await fetch(request.url, { mode: 'cors', credentials: 'omit' }).catch(() => fetch(request));
  if (response.ok) {
    await cache.put(request, response.clone());
    trim(cache);
  }
  return response;
}

/** Deja solo los últimos MAX_TILES cuadros (se borran los más antiguos). */
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}
