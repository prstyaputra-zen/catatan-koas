// Tebak CXR: kuis foto toraks dari Wikimedia Commons (lisensi bebas per gambar, atribusi di tiap kasus).
// Data (data/tebak-cxr.json + data/cxr/*.jpg, ±1 MB) dimuat saat halaman dibuka lalu disimpan untuk offline.
import { icon } from './icons.js';
import { $, esc, releaseUrls, toast, view } from './core.js';
import { db } from './db.js';
import { tandaiLatihan } from './latihan.js';
import { openCxrCanvas } from './cxr.js';

// Kategori: label jawaban, kelompok (untuk pengecoh yang mirip), dan ciri kunci.
const CATS = {
  normal: ['Foto toraks normal', 'lain', 'Trakea di tengah, paru bersih sampai perifer, sudut kostofrenikus tajam, CTR < 0,5 pada PA, diafragma kubah normal.'],
  ptx: ['Pneumotoraks', 'pleura', 'Garis pleura viseral tipis dengan daerah tanpa corakan paru di luarnya. Pada foto berbaring cari deep sulcus sign.'],
  tension: ['Tension pneumotoraks', 'pleura', 'Pneumotoraks dengan mediastinum dan trakea terdorong ke sisi sehat, diafragma tertekan. Diagnosis klinis: dekompresi segera.'],
  efusi: ['Efusi pleura', 'pleura', 'Sudut kostofrenikus tumpul, opasitas homogen dengan batas atas meniskus. Masif bila mendorong mediastinum menjauh.'],
  hidropneumo: ['Hidropneumotoraks', 'pleura', 'Batas udara-cairan horizontal yang lurus di rongga pleura, dengan pneumotoraks di atasnya.'],
  pneumonia: ['Pneumonia (konsolidasi)', 'infeksi', 'Opasitas homogen segmental atau lobar, bisa dengan air bronchogram; silhouette sign membantu menentukan lobus.'],
  pcp: ['Pneumonia Pneumocystis (PCP)', 'infeksi', 'Opasitas retikular/ground-glass difus bilateral perihiler pada imunokompromais, umumnya tanpa efusi.'],
  tb: ['TB paru', 'infeksi', 'Infiltrat, kavitas, dan fibrosis terutama di zona atas dan segmen superior lobus bawah.'],
  milier: ['TB milier', 'infeksi', 'Nodul halus 1-3 mm tersebar merata di kedua paru (penyebaran hematogen).'],
  chf: ['Gagal jantung kongestif', 'jantung', 'Kardiomegali, sefalisasi, Kerley B, opasitas perihiler (batwing), efusi pleura bilateral.'],
  kardiomegali: ['Kardiomegali', 'jantung', 'CTR > 0,5 pada foto PA tegak. Pada foto AP jantung tampak lebih besar dari sebenarnya.'],
  emfisema: ['Emfisema/PPOK', 'lain', 'Paru hiperlusen dan hiperinflasi, diafragma rendah mendatar, jantung sempit memanjang, bisa dengan bula.'],
  kolaps: ['Kolaps/atelektasis', 'lain', 'Opasitas dengan kehilangan volume: trakea, fisura, hilus, atau diafragma tertarik ke arah lesi.'],
  massa: ['Massa paru', 'lain', 'Opasitas bulat > 3 cm (nodul bila < 3 cm). Nilai tepi, kalsifikasi, dan pembesaran hilus; lanjutkan CT.'],
};
const SESSION_TARGET = 5;

let DATA = null;
let S = { cur: null, answered: null, opts: [], zoom: 1, done: 0, right: 0, recent: [] };

async function loadData() {
  if (DATA) return DATA;
  const res = await fetch('data/tebak-cxr.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  DATA = { src: raw.src, cases: raw.cases.filter((c) => CATS[c.cat]) };
  // Ambil semua gambar di latar agar tersimpan service worker dan bisa dipakai offline.
  setTimeout(() => DATA.cases.forEach((c) => fetch(c.img).catch(() => {})), 1500);
  return DATA;
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Pilihan: jawaban + 2 pengecoh sekelompok + 1 dari kelompok lain. Kategori yang juga benar (alt) tidak dijadikan pengecoh.
function makeOptions(c) {
  const skip = new Set([c.cat, ...(c.alt || [])]);
  const group = CATS[c.cat][1];
  const same = shuffle(Object.keys(CATS).filter((k) => !skip.has(k) && CATS[k][1] === group)).slice(0, 2);
  const other = shuffle(Object.keys(CATS).filter((k) => !skip.has(k) && !same.includes(k) && CATS[k][1] !== group)).slice(0, 3 - same.length);
  return shuffle([c.cat, ...same, ...other]);
}

// Kasus berikutnya: pernah salah > belum pernah > pernah benar; tidak mengulang kategori yang sama berturut-turut.
function pickNext(stats) {
  const prevCat = S.cur?.cat;
  let pool = DATA.cases.filter((c) => !S.recent.includes(c.id) && c.cat !== prevCat);
  if (!pool.length) pool = DATA.cases.filter((c) => c.id !== S.cur?.id);
  const w = (c) => { const s = stats[c.id]; return !s ? 3 : s.no > s.ok ? 4 : 1; };
  const total = pool.reduce((a, c) => a + w(c), 0);
  let r = Math.random() * total;
  for (const c of pool) { r -= w(c); if (r <= 0) return c; }
  return pool[0];
}

async function renderTebakCxr() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/latihan" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Tebak CXR</span><span class="tb-score" id="tb-score"></span></div>
    <div id="tb-body"><p class="hint tb-loading">Memuat foto…</p></div>`;
  try { await loadData(); } catch (e) {
    $('#tb-body').innerHTML = `<div class="empty small"><p>Data CXR belum bisa dimuat (${esc(e.message || String(e))}). Buka sekali saat online; setelah itu tersedia offline.</p><button type="button" class="btn" id="tb-retry">Coba lagi</button></div>`;
    $('#tb-retry').onclick = renderTebakCxr;
    return;
  }
  if (!S.cur) await nextCase();
  else draw();
}

async function nextCase() {
  const stats = (await db.getMeta('tebakCxr')) || {};
  S.cur = pickNext(stats);
  S.recent = [...S.recent, S.cur.id].slice(-12);
  S.answered = null;
  S.zoom = 1;
  S.opts = makeOptions(S.cur);
  draw();
  window.scrollTo(0, 0);
}

function draw() {
  const body = $('#tb-body');
  if (!body) return;
  const c = S.cur;
  const ans = S.answered;
  const ok = ans === c.cat;
  $('#tb-score').textContent = S.done ? `${S.right}/${S.done} benar` : '';
  body.innerHTML = `
    <p class="tb-ctx">${c.ctx ? `${esc(c.ctx)} ` : ''}Apa temuan utama foto toraks ini?</p>
    <div class="tb-tools">
      <button type="button" class="iconbtn" id="tb-out" aria-label="Perkecil" ${S.zoom <= 1 ? 'disabled' : ''}>−</button>
      <span class="zoomv">${S.zoom}×</span>
      <button type="button" class="iconbtn" id="tb-in" aria-label="Perbesar" ${S.zoom >= 3 ? 'disabled' : ''}>+</button>
      <span class="grow"></span>
      <button type="button" class="btn ghost small" id="tb-baca">${icon('lungs')} Baca sistematis</button>
    </div>
    <div class="tb-film" id="tb-film"><img src="${esc(c.img)}" alt="Foto toraks kasus ${c.id}" style="width:${S.zoom * 100}%" decoding="async"></div>
    <div class="tb-opts" role="group" aria-label="Pilihan jawaban">
      ${S.opts.map((k) => {
        const cls = !ans ? '' : k === c.cat ? 'right' : k === ans ? 'wrong' : 'dim';
        return `<button type="button" class="tb-opt ${cls}" data-k="${k}" ${ans ? 'disabled' : ''}>${ans && k === c.cat ? icon('check') : ans && k === ans ? icon('x') : ''}<span>${esc(CATS[k][0])}</span></button>`;
      }).join('')}
    </div>
    ${ans ? `
      <section class="tb-explain ${ok ? 'ok' : 'no'}" aria-live="polite">
        <h3>${ok ? 'Tepat' : `Jawabannya: ${esc(CATS[c.cat][0])}`}</h3>
        <p>${esc(c.find)}</p>
        <p class="tb-vs"><b>Ciri ${esc(CATS[c.cat][0].toLowerCase())}:</b> ${esc(CATS[c.cat][2])}</p>
        ${!ok ? `<p class="tb-vs"><b>${esc(CATS[ans][0])}:</b> ${esc(CATS[ans][2])}</p>` : ''}
        <p class="tb-src">Gambar: <a href="${esc(c.src.page)}" target="_blank" rel="noopener">${esc(c.src.title)}</a> oleh ${esc(c.src.artist)}, ${c.src.licUrl ? `<a href="${esc(c.src.licUrl)}" target="_blank" rel="noopener">${esc(c.src.lic)}</a>` : esc(c.src.lic)}. Diperkecil dan diubah ke skala abu-abu. Label dari deskripsi pengunggah.</p>
      </section>
      <div class="tb-next"><button type="button" class="btn" id="tb-next">Foto berikutnya</button></div>` : ''}
    <p class="tb-credit">${esc(DATA.src)}</p>`;
  body.querySelectorAll('.tb-opt').forEach((b) => b.addEventListener('click', () => answer(b.dataset.k)));
  $('#tb-in').onclick = () => { S.zoom = Math.min(3, S.zoom + 1); draw(); };
  $('#tb-out').onclick = () => { S.zoom = Math.max(1, S.zoom - 1); draw(); };
  $('#tb-next')?.addEventListener('click', nextCase);
  $('#tb-baca').onclick = async () => {
    try {
      const img = $('#tb-film img');
      if (!img.complete) await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      cv.getContext('2d').drawImage(img, 0, 0);
      openCxrCanvas(cv, `${c.src.title} oleh ${c.src.artist} (${c.src.lic}), Wikimedia Commons`);
    } catch { toast('Gambar belum termuat'); }
  };
}

async function answer(k) {
  if (S.answered) return;
  S.answered = k;
  const ok = k === S.cur.cat;
  S.done++; if (ok) S.right++;
  const stats = (await db.getMeta('tebakCxr')) || {};
  const s = stats[S.cur.id] || { ok: 0, no: 0 };
  if (ok) s.ok++; else s.no++;
  s.last = Date.now();
  stats[S.cur.id] = s;
  db.setMeta('tebakCxr', stats).catch(() => {});
  if (S.done === SESSION_TARGET) { tandaiLatihan('cxr'); toast('5 foto selesai: latihan hari ini tercatat'); }
  draw();
  $('.tb-explain')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

export { renderTebakCxr, CATS as TEBAK_CXR_CATS };
