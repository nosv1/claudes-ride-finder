// Offline support. The app and road data come from the network when there is one (so updates
// show up straight away; version.json says which is the latest) and from cache when there isn't;
// map imagery, terrain and fonts are kept as you browse (up to a limit), so areas you've looked
// at keep working without signal. Routing and place search always need the network.
const VERSION = 'v11';
const APP = `rf-app-${VERSION}`, MAP = `rf-map-${VERSION}`;
const MAP_LIMIT = 4000;   // map tiles to keep (~150 MB at most)
const SHELL = [
  './', './index.html', './app.css', './manifest.webmanifest',
  './js/main.js', './js/config.js', './js/geo.js', './js/roads.js', './js/trip.js', './js/plan.js',
  './js/search.js', './js/routing.js', './js/elevation.js', './js/store.js', './js/mapview.js', './js/ui.js',
  './js/weather.js', './js/fly.js', './js/nav.js', './js/ride.js', './js/voice.js', './js/tags.js', './js/account.js', './js/seal.js', './js/bikes.js',
  './js/check.js', './js/usage.js', './js/loud.js',
  './tiles/index.js', './tiles/fuel.js', './tiles/search.js', './map/states.json', './favicon.svg',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.6.0/maplibre-gl.js',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.6.0/maplibre-gl.css',
];
const MAP_HOSTS = ['server.arcgisonline.com', 's3.amazonaws.com', 'tiles.openfreemap.org', 'cdnjs.cloudflare.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('rf-') && k !== APP && k !== MAP).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) return e.respondWith(networkFirst(e.request, APP));
  if (MAP_HOSTS.includes(url.hostname)) return e.respondWith(cacheFirst(e.request, MAP));
  // Everything else (routing, search) goes straight to the network.
});

// The app's own code: the page, its scripts and style, version.json and the manifest. GitHub Pages' CDN keeps each file
// for 10 minutes and ignores "no-cache", so just after an update it could hand out the new version.json with the old
// scripts, and Update reloaded into the same old version (12-09). These are asked for under an address the CDN has never
// seen (?fresh=<now>), so they come from the site itself. Tiles and voice clips can wait out the 10 minutes.
const CODE = /\/(index\.html|app\.css|version\.json|manifest\.webmanifest|js\/[\w-]+\.js)?$/;

async function networkFirst(req, name) {
  const cache = await caches.open(name), url = new URL(req.url), code = CODE.test(url.pathname);
  if (code) url.searchParams.set('fresh', String(Date.now()));
  try {
    // Everything else asks the site each time (a quick "not modified" when nothing changed): GitHub Pages lets
    // browsers reuse files for 10 minutes, which held updates back. A fresh address is never asked for again, so it
    // isn't kept.
    const res = await fetch(code ? url.href : req, { cache: code ? 'no-store' : 'no-cache' });
    if (res.status === 200) cache.put(req, res.clone());  // not a 206 (part of an audio file)
    return res;
  } catch (e) {
    return (await cache.match(req)) || Response.error();
  }
}

let puts = 0;
async function cacheFirst(req, name) {
  const cache = await caches.open(name), hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') {
    await cache.put(req, res.clone());
    if (++puts % 200 === 0) trim(cache);
  }
  return res;
}

// Drop the oldest map tiles once over the limit (cache keys come back in insertion order).
async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAP_LIMIT)).map(k => cache.delete(k)));
}
