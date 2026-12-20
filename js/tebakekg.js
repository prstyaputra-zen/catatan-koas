// Tebak EKG: kuis EKG 12 sadapan asli dari dataset PTB-XL (PhysioNet, CC BY 4.0).
// Data (data/tebak-ekg.json, ±330 KB terkompresi) dimuat saat halaman dibuka pertama kali lalu tersimpan untuk offline.
import { icon } from './icons.js';
import { $, esc, releaseUrls, toast, view } from './core.js';
import { db } from './db.js';
import { tandaiLatihan } from './latihan.js';
import { openEkgCanvas } from './ekg.js';

// Kategori: label jawaban, kelompok (untuk pengecoh yang mirip), dan ciri kunci.
const CATS = {
  norm: ['EKG normal', 'ritme', 'Irama sinus 60–100/menit, aksis normal, PR 120–200 ms, QRS < 120 ms, tanpa perubahan ST-T bermakna.'],
  stach: ['Takikardia sinus', 'ritme', 'Gelombang P sinus (positif di II) sebelum tiap QRS, teratur, laju > 100/menit. Cari penyebab: demam, nyeri, hipovolemia, anemia, sepsis, hipertiroid.'],
  sbrad: ['Bradikardia sinus', 'ritme', 'Irama sinus dengan laju < 60/menit. Normal pada atlet dan saat tidur; bermakna bila bergejala (beta-blocker, hipotiroid, sick sinus).'],
  afib: ['Fibrilasi atrium', 'ritme', 'RR tidak teratur total, tanpa gelombang P yang jelas, garis dasar bergelombang halus (gelombang f). Hitung CHA₂DS₂-VA untuk antikoagulan.'],
  aflt: ['Flutter atrium', 'ritme', 'Gelombang flutter gigi gergaji ±300/menit, paling jelas di II, III, aVF dan V1; konduksi sering 2:1 (laju ventrikel ±150) atau 4:1.'],
  psvt: ['Takikardia supraventrikular (SVT)', 'ritme', 'Takikardia QRS sempit teratur, biasanya 150–250/menit, P tidak terlihat atau retrograd. Bila stabil: manuver vagal, lalu adenosin.'],
  '1avb': ['AV blok derajat 1', 'konduksi', 'Interval PR > 200 ms dan konstan; setiap P diikuti QRS.'],
  '3avb': ['AV blok total (derajat 3)', 'konduksi', 'P dan QRS berjalan sendiri-sendiri (disosiasi AV): P teratur, QRS teratur lebih lambat, PR berubah-ubah. Siapkan pacu jantung.'],
  lbbb: ['LBBB komplit', 'konduksi', 'QRS ≥ 120 ms, QS atau rS lebar di V1, R lebar berlekuk di I, aVL, V5–V6 tanpa q septal, ST-T berlawanan arah QRS. LBBB dengan nyeri dada: pakai kriteria Sgarbossa.'],
  rbbb: ['RBBB komplit', 'konduksi', 'QRS ≥ 120 ms, rSR\' ("telinga kelinci") di V1–V2, S lebar dan tumpul di I dan V6.'],
  lafb: ['Hemiblok anterior kiri (LAFB)', 'konduksi', 'Aksis kiri (−45° atau lebih), qR di I dan aVL, rS di II, III, aVF, QRS < 120 ms.'],
  wpw: ['Pola WPW (pre-eksitasi)', 'konduksi', 'PR pendek < 120 ms, gelombang delta (awal QRS landai), QRS melebar. AF dengan pre-eksitasi: hindari obat penghambat nodus AV.'],
  lvh: ['Hipertrofi ventrikel kiri (LVH)', 'lain', 'Voltase tinggi: Sokolow-Lyon S V1 + R V5/V6 ≥ 35 mm, atau Cornell R aVL + S V3 > 28 mm (pria)/> 20 mm (wanita); sering dengan pola strain (ST depresi dan T terbalik asimetris di V5–V6).'],
  pvc: ['Ekstrasistol ventrikel (VES)', 'lain', 'QRS lebar dan aneh yang datang lebih awal tanpa P di depannya, diikuti jeda kompensasi.'],
  lngqt: ['QT memanjang', 'lain', 'QTc > 450 ms (pria) atau > 460 ms (wanita); > 500 ms berisiko torsades. Cek obat (makrolid, antipsikotik, ondansetron), K, Mg, Ca.'],
  stemi_inf: ['Infark akut inferior', 'iskemia', 'Elevasi ST di II, III, aVF dengan depresi resiprokal di I/aVL. Rekam V4R untuk infark ventrikel kanan dan cari infark posterior.'],
  stemi_ant: ['Infark akut anterior', 'iskemia', 'Elevasi ST di V1–V4 (anteroseptal), dapat meluas ke V5–V6, I, aVL (anterolateral). Sumbatan LAD: aktifkan jalur reperfusi.'],
  old_imi: ['Infark lama inferior', 'iskemia', 'Gelombang Q patologis (≥ 40 ms atau ≥ 25% tinggi R) di II, III, aVF tanpa elevasi ST akut.'],
  old_asmi: ['Infark lama anteroseptal', 'iskemia', 'Gelombang Q atau QS di V1–V3/V4 dengan progresi R buruk, tanpa elevasi ST akut.'],
};

const GRID = [['I', 'aVR', 'V1', 'V4'], ['II', 'aVL', 'V2', 'V5'], ['III', 'aVF', 'V3', 'V6']];
const PAPER = { w: 262, h: 136, left: 10, col: 62.5, row0: 22, rowH: 32, speed: 25, gain: 10 };
const SESSION_TARGET = 5;

let DATA = null; // { fs, leads, src, cases: [{ id, cat, age, sex, mv: Float32Array[] }] }
let S = { cur: null, answered: null, opts: [], zoom: 1, done: 0, right: 0, recent: [] };

async function loadData() {
  if (DATA) return DATA;
  const res = await fetch('data/tebak-ekg.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  const cases = raw.cases.filter((c) => CATS[c.cat]).map((c) => ({
    ...c,
    mv: c.d.map((arr) => {
      const out = new Float32Array(arr.length);
      let acc = 0;
      for (let i = 0; i < arr.length; i++) { acc += arr[i]; out[i] = (acc * raw.q) / 1000; }
      // Buang ofset DC: median sadapan dijadikan garis dasar.
      const med = Float32Array.from(out).sort()[out.length >> 1];
      for (let i = 0; i < out.length; i++) out[i] -= med;
      return out;
    }),
  }));
  cases.forEach((c) => delete c.d);
  DATA = { fs: raw.fs, leads: raw.leads, src: raw.src, cases };
  return DATA;
}

// Kertas EKG standar: 25 mm/s, 10 mm/mV, 4 kolom × 2,5 detik + strip ritme II 10 detik.
function drawEcg(canvas, kase, pxmm, dpr = 1) {
  const P = PAPER;
  canvas.width = Math.round(P.w * pxmm * dpr);
  canvas.height = Math.round(P.h * pxmm * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#FFF8F6'; g.fillRect(0, 0, P.w * pxmm, P.h * pxmm);
  const line = (x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  for (let i = 0; i <= P.w; i++) { g.strokeStyle = i % 5 ? '#F6C9C4' : '#E58C84'; g.lineWidth = i % 5 ? 0.5 : 0.9; line(i * pxmm, 0, i * pxmm, P.h * pxmm); }
  for (let j = 0; j <= P.h; j++) { g.strokeStyle = j % 5 ? '#F6C9C4' : '#E58C84'; g.lineWidth = j % 5 ? 0.5 : 0.9; line(0, j * pxmm, P.w * pxmm, j * pxmm); }
  const idx = (lead) => DATA.leads.indexOf(lead);
  const fs = DATA.fs;
  g.strokeStyle = '#111'; g.lineJoin = 'round'; g.lineCap = 'round'; g.lineWidth = Math.max(1, pxmm * 0.28);
  g.fillStyle = '#111'; g.font = `700 ${Math.max(9, pxmm * 3)}px system-ui, sans-serif`;
  const trace = (sig, from, to, x0, y0) => {
    g.beginPath();
    for (let i = from; i < to; i++) {
      const x = x0 + ((i - from) / fs) * P.speed * pxmm;
      const y = y0 - sig[i] * P.gain * pxmm;
      if (i === from) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  };
  const calPulse = (y0) => {
    g.beginPath();
    g.moveTo(2 * pxmm, y0); g.lineTo(3 * pxmm, y0); g.lineTo(3 * pxmm, y0 - 10 * pxmm);
    g.lineTo(8 * pxmm, y0 - 10 * pxmm); g.lineTo(8 * pxmm, y0); g.lineTo(9 * pxmm, y0);
    g.stroke();
  };
  const seg = Math.round(2.5 * fs);
  GRID.forEach((row, r) => {
    const y0 = (P.row0 + r * P.rowH) * pxmm;
    calPulse(y0);
    row.forEach((lead, c) => {
      const x0 = (P.left + c * P.col) * pxmm;
      trace(kase.mv[idx(lead)], c * seg, (c + 1) * seg, x0, y0);
      g.fillText(lead, x0 + pxmm, y0 - 9 * pxmm);
      if (c) line(x0, y0 - 3 * pxmm, x0, y0 + 3 * pxmm);
    });
  });
  const yR = (P.row0 + 3 * P.rowH) * pxmm;
  calPulse(yR);
  trace(kase.mv[idx('II')], 0, kase.mv[idx('II')].length, P.left * pxmm, yR);
  g.fillText('II', (P.left + 1) * pxmm, yR - 9 * pxmm);
  g.font = `${Math.max(8, pxmm * 2.4)}px system-ui, sans-serif`;
  g.textAlign = 'right';
  g.fillText('25 mm/s  10 mm/mV', (P.w - 2) * pxmm, (P.h - 3) * pxmm);
  g.textAlign = 'left';
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Pilihan: jawaban + 2 pengecoh sekelompok + 1 dari kelompok lain.
function makeOptions(cat) {
  const group = CATS[cat][1];
  const same = shuffle(Object.keys(CATS).filter((k) => k !== cat && CATS[k][1] === group)).slice(0, 2);
  const other = shuffle(Object.keys(CATS).filter((k) => k !== cat && !same.includes(k) && CATS[k][1] !== group)).slice(0, 4 - 1 - same.length);
  return shuffle([cat, ...same, ...other]);
}

// Kasus berikutnya: pernah salah > belum pernah > pernah benar; tidak mengulang kategori yang sama berturut-turut.
function pickNext(stats) {
  const prevCat = S.cur?.cat;
  // Kasus yang baru muncul (15 terakhir) tidak diulang dulu, termasuk yang salah dijawab.
  let pool = DATA.cases.filter((c) => !S.recent.includes(c.id) && c.cat !== prevCat);
  if (!pool.length) pool = DATA.cases.filter((c) => c.id !== S.cur?.id);
  const w = (c) => { const s = stats[c.id]; return !s ? 3 : s.no > s.ok ? 4 : 1; };
  const total = pool.reduce((a, c) => a + w(c), 0);
  let r = Math.random() * total;
  for (const c of pool) { r -= w(c); if (r <= 0) return c; }
  return pool[0];
}

async function renderTebakEkg() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/latihan" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Tebak EKG</span><span class="tb-score" id="tb-score"></span></div>
    <div id="tb-body"><p class="hint tb-loading">Memuat EKG…</p></div>`;
  try { await loadData(); } catch (e) {
    $('#tb-body').innerHTML = `<div class="empty small"><p>Data EKG belum bisa dimuat (${esc(e.message || String(e))}). Buka sekali saat online; setelah itu tersedia offline.</p><button type="button" class="btn" id="tb-retry">Coba lagi</button></div>`;
    $('#tb-retry').onclick = renderTebakEkg;
    return;
  }
  if (!S.cur) await nextCase();
  else draw();
}

async function nextCase() {
  const stats = (await db.getMeta('tebakEkg')) || {};
  S.cur = pickNext(stats);
  S.recent = [...S.recent, S.cur.id].slice(-15);
  S.answered = null;
  S.opts = makeOptions(S.cur.cat);
  draw();
  window.scrollTo(0, 0);
}

function draw() {
  const body = $('#tb-body');
  if (!body) return;
  const c = S.cur;
  const ans = S.answered;
  $('#tb-score').textContent = S.done ? `${S.right}/${S.done} benar` : '';
  body.innerHTML = `
    <p class="tb-ctx">${c.sex === 'P' ? 'Perempuan' : 'Laki-laki'}, ${c.age} tahun. Apa interpretasi utama EKG ini?</p>
    <div class="tb-tools">
      <button type="button" class="iconbtn" id="tb-out" aria-label="Perkecil" ${S.zoom <= 1 ? 'disabled' : ''}>−</button>
      <span class="zoomv">${S.zoom}×</span>
      <button type="button" class="iconbtn" id="tb-in" aria-label="Perbesar" ${S.zoom >= 3 ? 'disabled' : ''}>+</button>
      <span class="grow"></span>
      <button type="button" class="btn ghost small" id="tb-ukur">${icon('heartpulse')} Ukur dengan kaliper</button>
    </div>
    <div class="tb-paper" id="tb-paper"><canvas id="tb-canvas" role="img" aria-label="EKG 12 sadapan, ${c.sex === 'P' ? 'perempuan' : 'laki-laki'} ${c.age} tahun"></canvas></div>
    <div class="tb-opts" role="group" aria-label="Pilihan jawaban">
      ${S.opts.map((k) => {
        const cls = !ans ? '' : k === c.cat ? 'right' : k === ans ? 'wrong' : 'dim';
        return `<button type="button" class="tb-opt ${cls}" data-k="${k}" ${ans ? 'disabled' : ''}>${ans && k === c.cat ? icon('check') : ans && k === ans ? icon('x') : ''}<span>${esc(CATS[k][0])}</span></button>`;
      }).join('')}
    </div>
    ${ans ? `
      <section class="tb-explain ${ans === c.cat ? 'ok' : 'no'}" aria-live="polite">
        <h3>${ans === c.cat ? 'Tepat' : `Jawabannya: ${esc(CATS[c.cat][0])}`}</h3>
        <p>${esc(CATS[c.cat][2])}</p>
        ${ans !== c.cat ? `<p class="tb-vs"><b>${esc(CATS[ans][0])}:</b> ${esc(CATS[ans][2])}</p>` : ''}
        <p class="tb-src">Rekaman PTB-XL #${c.id}, label dari anotasi kardiolog. Tidak semua rekaman menampilkan setiap ciri khas.</p>
      </section>
      <div class="tb-next"><button type="button" class="btn" id="tb-next">EKG berikutnya</button></div>` : ''}
    <p class="tb-credit">${esc(DATA.src)}</p>`;
  paint();
  body.querySelectorAll('.tb-opt').forEach((b) => b.addEventListener('click', () => answer(b.dataset.k)));
  $('#tb-in').onclick = () => { S.zoom = Math.min(3, S.zoom + 1); draw(); };
  $('#tb-out').onclick = () => { S.zoom = Math.max(1, S.zoom - 1); draw(); };
  $('#tb-next')?.addEventListener('click', nextCase);
  $('#tb-ukur').onclick = () => {
    const cv = document.createElement('canvas');
    drawEcg(cv, c, 8);
    openEkgCanvas(cv);
  };
}

function paint() {
  const wrap = $('#tb-paper');
  const cv = $('#tb-canvas');
  if (!wrap || !cv) return;
  const cssW = Math.max(320, wrap.clientWidth) * S.zoom;
  const pxmm = cssW / PAPER.w;
  drawEcg(cv, S.cur, pxmm, Math.min(2, window.devicePixelRatio || 1));
  cv.style.width = `${cssW}px`;
  cv.style.height = `${PAPER.h * pxmm}px`;
}

async function answer(k) {
  if (S.answered) return;
  S.answered = k;
  const ok = k === S.cur.cat;
  S.done++; if (ok) S.right++;
  const stats = (await db.getMeta('tebakEkg')) || {};
  const s = stats[S.cur.id] || { ok: 0, no: 0 };
  if (ok) s.ok++; else s.no++;
  s.last = Date.now();
  stats[S.cur.id] = s;
  db.setMeta('tebakEkg', stats).catch(() => {});
  if (S.done === SESSION_TARGET) { tandaiLatihan('ekg'); toast('5 EKG selesai: latihan hari ini tercatat'); }
  draw();
  $('.tb-explain')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

export { renderTebakEkg, CATS as TEBAK_CATS };
