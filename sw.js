// Service worker: menyimpan seluruh aplikasi di perangkat agar terbuka tanpa internet.
const CACHE = 'catatan-koas-v59';
const ASSETS = [
  './',
  'index.html',
  'css/styles.css',
  'css/ui.css',
  'js/app.js',
  'js/core.js',
  'js/render.js',
  'js/home.js',
  'js/note.js',
  'js/docviewer.js',
  'js/annot.js',
  'js/editor.js',
  'js/tempel.js',
  'js/kuis.js',
  'js/latihan.js',
  'js/jaga.js',
  'js/tutor.js',
  'js/alat.js',
  'js/quick.js',
  'js/settings.js',
  'js/router.js',
  'js/shell.js',
  'js/ekg.js',
  'js/ekgcalc.js',
  'js/klinik.js',
  'js/klinikcalc.js',
  'js/tebakekg.js',
  'js/logbook.js',
  'js/soap.js',
  'js/soapcalc.js',
  'js/anak.js',
  'js/anakcalc.js',
  'js/imgtools.js',
  'js/cxr.js',
  'js/cxrcalc.js',
  'js/tebakcxr.js',
  'js/algoritma.js',
  'js/algodata.js',
  'js/kunci.js',
  'js/feed.js',
  'js/ai.js',
  'js/tanyaui.js',
  'js/syncui.js',
  'js/icons.js',
  'js/db.js',
  'js/search.js',
  'js/zip.js',
  'js/docs.js',
  'js/sync.js',
  'js/paste.js',
  'js/tools.js',
  'js/table.js',
  'js/config.js',
  'js/github.js',
  'js/tanya.js',
  'vendor/fonts/atkinson-next-latin.woff2',
  'vendor/fonts/atkinson-next-latin-italic.woff2',
  'vendor/pdfjs/pdf.min.mjs',
  'vendor/pdfjs/pdf.worker.min.mjs',
  'vendor/pdfjs/standard_fonts/FoxitDingbats.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixed.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSymbol.pfb',
  'vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  'vendor/pdfjs/wasm/jbig2.wasm',
  'vendor/pdfjs/wasm/jbig2_nowasm_fallback.js',
  'vendor/pdfjs/wasm/openjpeg.wasm',
  'vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js',
  'vendor/pdfjs/wasm/qcms_bg.wasm',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Cache dulu (cepat & offline), lalu perbarui diam-diam di latar belakang bila ada internet.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Feed ilmu baru selalu diambil langsung dari internet, tidak dari cache.
  if (url.pathname.includes('/feed/')) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const network = fetch(e.request)
        .then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => null);
      if (cached) { e.waitUntil(network); return cached; }
      const res = await network;
      return res || (e.request.mode === 'navigate' ? cache.match('index.html') : Response.error());
    }),
  );
});

// ---------- Pengingat latihan harian ----------
// Dipanggil browser secara berkala (Periodic Background Sync). Notifikasi dikirim sekali sehari setelah jam pilihan,
// hanya bila hari itu belum latihan. Pengaturan dibaca dari IndexedDB yang sama dengan aplikasi (store "meta").
function bacaMeta(key) {
  return new Promise((resolve) => {
    const req = indexedDB.open('catatan-koas');
    req.onerror = () => resolve(undefined);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) { db.close(); resolve(undefined); return; }
      const r = db.transaction('meta').objectStore('meta').get(key);
      r.onsuccess = () => { db.close(); resolve(r.result && r.result.value); };
      r.onerror = () => { db.close(); resolve(undefined); };
    };
  });
}
function tulisMeta(key, value) {
  return new Promise((resolve) => {
    const req = indexedDB.open('catatan-koas');
    req.onerror = () => resolve();
    req.onsuccess = () => {
      const db = req.result;
      const t = db.transaction('meta', 'readwrite');
      t.objectStore('meta').put({ key, value });
      t.oncomplete = () => { db.close(); resolve(); };
      t.onerror = () => { db.close(); resolve(); };
    };
  });
}
const tglLokal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function cekPengingat() {
  const cfg = await bacaMeta('pengingat');
  if (!cfg || !cfg.on) return;
  const now = new Date();
  const [h, m] = String(cfg.jam || '19:00').split(':').map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
  const hari = tglLokal(now);
  if ((await bacaMeta('latihanTerakhir')) === hari || (await bacaMeta('pengingatTerkirim')) === hari) return;
  await self.registration.showNotification('🔥 Waktunya latihan 5 menit', {
    body: 'Kuis 1 menit + 1 pasien Jaga IGD. Jangan putus beruntunmu hari ini.',
    icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'pengingat-harian', data: { url: './#/jaga' },
  });
  await tulisMeta('pengingatTerkirim', hari);
}

self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'pengingat-harian') e.waitUntil(cekPengingat());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => c.url.startsWith(self.registration.scope));
    if (win) { win.navigate(url).catch(() => {}); return win.focus(); }
    return self.clients.openWindow(url);
  }));
});
