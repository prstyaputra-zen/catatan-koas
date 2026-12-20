// Latihan harian: target, beruntun, pengingat.
import { db } from './db.js';
import { icon } from './icons.js';
import { $, esc, releaseUrls, state, toast, view } from './core.js';
import { sesiKuis } from './kuis.js';

// ---------- Latihan harian: target, beruntun (streak), dan pengingat ----------
// Satu hari dihitung "latihan" bila sesi kuis atau satu kasus Jaga IGD selesai. Tanggal disimpan per perangkat;
// tanggal terakhir juga ditaruh di IndexedDB agar service worker tahu apakah pengingat masih perlu dikirim.

const LATIHAN_KEY = 'ck-latihan';
const tglLokal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function loadLatihan() { try { return JSON.parse(localStorage.getItem(LATIHAN_KEY) || '{}'); } catch { return {}; } }

// jenis: 'kuis' | 'jaga'
function tandaiLatihan(jenis) {
  const data = loadLatihan();
  const hari = tglLokal();
  data[hari] = { ...(data[hari] || {}), [jenis]: true };
  // Simpan secukupnya (setahun terakhir).
  const keys = Object.keys(data).sort();
  keys.slice(0, Math.max(0, keys.length - 400)).forEach((k) => delete data[k]);
  try { localStorage.setItem(LATIHAN_KEY, JSON.stringify(data)); } catch { /* diblokir */ }
  db.setMeta('latihanTerakhir', hari).catch(() => {});
}

// Beruntun: hari berturut-turut sampai hari ini (atau kemarin, bila hari ini belum latihan).
function hitungBeruntun() {
  const data = loadLatihan();
  const d = new Date();
  if (!data[tglLokal(d)]) d.setDate(d.getDate() - 1);
  let n = 0;
  while (data[tglLokal(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

function harianBannerHtml() {
  if (state.query.trim() || ![...state.notes.values()].some((n) => !n.quick)) return '';
  const hariIni = loadLatihan()[tglLokal()] || {};
  const streak = hitungBeruntun();
  const { kartu } = sesiKuis();
  const selesai = hariIni.kuis || hariIni.jaga;
  const item = (done, href, ic, label, sub) => `<a class="harian-item ${done ? 'done' : ''}" href="${href}"><span class="hi-ic" aria-hidden="true">${done ? '✓' : ic}</span><span class="grow"><b>${label}</b><small>${sub}</small></span>${icon('chevron')}</a>`;
  return `<section class="harian" aria-label="Latihan harian">
    <div class="harian-head">
      <span class="harian-api ${streak ? 'on' : ''}" title="Hari beruntun">🔥 ${streak}</span>
      <span class="grow"><b>${selesai ? 'Latihan hari ini beres' : 'Latihan hari ini'}</b><small>${streak ? `${streak} hari beruntun${selesai ? '' : '. Jangan putus hari ini!'}` : 'Mulai beruntunmu hari ini'}</small></span>
      <a class="harian-bell" href="#/pengingat" aria-label="Atur pengingat harian" title="Pengingat">🔔</a>
    </div>
    ${item(hariIni.kuis, '#/kuis/baru', '🃏', 'Kuis 1 menit', kartu.length ? `${kartu.length} soal dari catatanmu` : 'Soal dari catatanmu')}
    ${item(hariIni.jaga, '#/jaga', '🚑', 'Jaga IGD', 'Satu pasien, kamu yang memutuskan · ±3 menit')}
  </section>`;
}

// ----- Pengingat -----
// Notifikasi harian dikirim oleh service worker lewat Periodic Background Sync (Chrome/Edge Android & desktop untuk
// aplikasi yang terpasang). Waktunya diatur browser, jadi bisa meleset; karena itu ada cadangan pengingat kalender (.ics).

const pengingatDukung = () => 'serviceWorker' in navigator && 'Notification' in window && 'periodicSync' in ServiceWorkerRegistration.prototype;

async function aktifkanPengingat(jam) {
  if (!('Notification' in window)) throw new Error('Browser ini tidak mendukung notifikasi');
  const izin = await Notification.requestPermission();
  if (izin !== 'granted') throw new Error('Izin notifikasi ditolak. Aktifkan di pengaturan browser untuk situs ini.');
  const reg = await navigator.serviceWorker.ready;
  let periodic = false;
  if ('periodicSync' in reg) {
    try {
      const st = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (st.state === 'granted') { await reg.periodicSync.register('pengingat-harian', { minInterval: 60 * 60 * 1000 }); periodic = true; }
    } catch { /* tidak didukung */ }
  }
  await db.setMeta('pengingat', { on: true, jam, periodic });
  return periodic;
}

async function matikanPengingat() {
  await db.setMeta('pengingat', { on: false, jam: ((await db.getMeta('pengingat')) || {}).jam || '19:00' });
  try { const reg = await navigator.serviceWorker.ready; await reg.periodicSync?.unregister('pengingat-harian'); } catch { /* abaikan */ }
}

function icsPengingat(jam) {
  const [h, m] = jam.split(':');
  const d = new Date();
  const mulai = `${tglLokal(d).replace(/-/g, '')}T${h}${m}00`;
  const url = location.href.split('#')[0] + '#/jaga';
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Catatan Koas//Pengingat//ID', 'BEGIN:VEVENT',
    `UID:latihan-harian-${Date.now()}@catatan-koas`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}`,
    `DTSTART:${mulai}`, 'DURATION:PT10M', 'RRULE:FREQ=DAILY', 'SUMMARY:🔥 Latihan koas 5 menit',
    `DESCRIPTION:Kuis 1 menit + 1 kasus Jaga IGD. Buka: ${url}`, `URL:${url}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Latihan koas 5 menit', 'TRIGGER:PT0M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

async function renderPengingat() {
  releaseUrls();
  const cfg = (await db.getMeta('pengingat')) || { on: false, jam: '19:00' };
  const izin = 'Notification' in window ? Notification.permission : 'unsupported';
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">🔔 Pengingat harian</span></div>
    <div class="settings pengingat">
      <section>
        <h3>Jam pengingat</h3>
        <label class="field"><span>Ingatkan aku setiap hari pukul</span><input type="time" id="pg-jam" value="${esc(cfg.jam || '19:00')}"></label>
        <p class="hint">Pengingat hanya dikirim bila hari itu kamu belum latihan.</p>
      </section>
      <section>
        <h3>Notifikasi dari aplikasi</h3>
        ${pengingatDukung() ? '' : `<p class="hint">⚠️ ${ios ? 'Di iPhone, aplikasi web tidak bisa mengirim notifikasi terjadwal tanpa server.' : 'Browser ini tidak mendukung notifikasi terjadwal.'} Pakai pengingat kalender di bawah; cara itu paling andal.</p>`}
        <p>Status: <b id="pg-status">${cfg.on ? (cfg.periodic ? 'Aktif' : 'Aktif, tapi browser belum mengizinkan jadwal latar belakang') : 'Mati'}</b>${izin === 'denied' ? ' · izin notifikasi diblokir' : ''}</p>
        <div class="row-btns">
          <button type="button" class="btn" id="pg-on" ${pengingatDukung() ? '' : 'disabled'}>${cfg.on ? 'Simpan jam' : 'Aktifkan notifikasi'}</button>
          ${cfg.on ? '<button type="button" class="btn ghost" id="pg-off">Matikan</button>' : ''}
          <button type="button" class="btn ghost" id="pg-test" ${'Notification' in window ? '' : 'disabled'}>Coba notifikasi</button>
        </div>
        <p class="hint">Bekerja di Chrome/Edge bila Catatan Koas <b>dipasang</b> (Tambahkan ke layar utama). Browser menentukan sendiri waktu pemeriksaannya, kira-kira beberapa kali sehari, jadi notifikasi bisa datang agak terlambat dari jam yang dipilih.</p>
      </section>
      <section>
        <h3>Pengingat kalender (paling andal)</h3>
        <p>Unduh acara berulang setiap hari dengan alarm, lalu buka filenya untuk menambahkannya ke Google Calendar atau Kalender iPhone. Tautannya langsung membuka Jaga IGD.</p>
        <button type="button" class="btn ghost" id="pg-ics">📅 Tambah ke kalender</button>
      </section>
    </div>`;
  const jam = () => $('#pg-jam').value || '19:00';
  $('#pg-jam').onchange = async () => { const c = (await db.getMeta('pengingat')) || {}; await db.setMeta('pengingat', { ...c, jam: jam() }); toast('Jam disimpan'); };
  $('#pg-on').onclick = async () => {
    try {
      const periodic = await aktifkanPengingat(jam());
      toast(periodic ? `Pengingat aktif pukul ${jam()}` : 'Notifikasi diizinkan, tapi browser belum mengizinkan jadwal latar belakang. Pasang aplikasinya dulu, atau pakai pengingat kalender.', 6000);
      renderPengingat();
    } catch (e) { toast(e.message, 6000); }
  };
  if ($('#pg-off')) $('#pg-off').onclick = async () => { await matikanPengingat(); toast('Pengingat dimatikan'); renderPengingat(); };
  $('#pg-test').onclick = async () => {
    if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') { toast('Izin notifikasi ditolak'); return; }
    const reg = await navigator.serviceWorker.ready;
    reg.showNotification('🔥 Waktunya latihan 5 menit', { body: 'Contoh pengingat: kuis 1 menit + 1 kasus Jaga IGD.', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'pengingat-harian', data: { url: './#/jaga' } });
  };
  $('#pg-ics').onclick = () => {
    const blob = new Blob([icsPengingat(jam())], { type: 'text/calendar' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'latihan-koas-harian.ics';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
}
export {
  harianBannerHtml,
  hitungBeruntun,
  renderPengingat,
  tandaiLatihan,
};
