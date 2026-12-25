const PREFIX = "thesis-reread-pwa-shell-";
const CACHE_NAME = PREFIX + "v17";
const SHELL = ["index.html", "practice.js", "practice.css", "sync.js", "manifest.webmanifest",
  "icon.svg", "apple-touch-icon.png", "icon-512.png"];
const files = SHELL.map((name) => new URL(name, self.registration.scope).href);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME)
    .then((cache) => cache.addAll(files.map((url) => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || event.request.headers.has("authorization")) return;
  const url = new URL(event.request.url);
  // Never cache API responses or a URL carrying private connection hints.
  const clean = url.origin + url.pathname;
  const asset = clean === self.registration.scope ? files[0] : clean;
  if (!files.includes(asset)) return;
  event.respondWith(caches.open(CACHE_NAME)
    .then((cache) => cache.match(asset))
    .then((hit) => hit || fetch(asset)));
});
