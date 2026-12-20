// Pembaca EKG (tahap 1): foto, luruskan, tutup identitas, kalibrasi grid, kaliper digital, pembacaan sistematis,
// checklist pola berbahaya, dan draf pembacaan AI (Gemini) dengan kotak penanda di gambar.
// Alat belajar dan second opinion, bukan dasar keputusan klinis.
import { db } from './db.js';
import * as tanya from './tanya.js';
import { icon } from './icons.js';
import { esc, releaseUrls, state, toast, view } from './core.js';
import { tanyaKeys } from './tanyaui.js';
import { openPdf, renderPdfPageToBlob, closePdf } from './docs.js';
import * as k from './ekgcalc.js';

const MAX_SRC = 3000; // sisi terpanjang foto sumber (px)
const STEPS = ['Foto', 'Rapikan', 'Ukur', 'Baca'];

// Sesi EKG disimpan di memori selama aplikasi terbuka (berpindah halaman tidak menghapusnya).
let E = fresh();
function fresh() {
  return {
    step: 1, src: null, quad: null, phase: 'quad', warped: null, redact: [],
    grid: null, pxPerMm: 0, manualCal: false, speed: 25, gain: 10,
    zoom: 1, mode: 'h', cal: null, calV: null, calN: 1, calibrating: false,
    meas: { rr: null, pr: null, qrs: null, qt: null }, ampI: '', ampAVF: '', sex: '',
    ans: {}, st: {}, danger: new Set(), ai: null, aiBusy: false, aiErr: '', showAi: true, showGrid: false,
    kesimpulan: '', kesimpulanEdited: false,
  };
}

const W = () => E.warped?.width || 0;
const Hh = () => E.warped?.height || 0;
const fmt = (v, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d).replace('.', ','));
const numIn = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };

// ---------- Nilai turunan ----------
function derived() {
  const m = E.meas;
  const bpm = k.bpmFromRR(m.rr);
  const q = k.qtc(m.qt, m.rr);
  const axis = k.axisDeg(numIn(E.ampI), numIn(E.ampAVF));
  return { bpm, qtc: q?.bazett ?? null, q, axis, st: k.stTerritories(E.st) };
}

// Pola berbahaya yang disarankan dari isian (koas tetap yang memutuskan).
function suggestedDanger(d) {
  const s = new Set();
  if (d.st.territories.length) s.add('stemi');
  if (d.st.posterior) s.add('posterior');
  if (d.st.avrPattern) s.add('avr');
  if (d.qtc != null && d.qtc >= 500) s.add('longqt');
  if (E.meas.pr != null && E.meas.pr < 120 && E.meas.qrs != null && E.meas.qrs > 110) s.add('wpw');
  if (d.bpm != null && d.bpm > 100 && E.meas.qrs != null && E.meas.qrs >= 120) s.add('vt');
  if (E.ans.t === 'runcing') s.add('hyperk');
  if (E.ans.qrsMorf === 'lbbb' && d.st.territories.length) s.add('sgarbossa');
  return s;
}

// ---------- Tampilan utama ----------
export function renderEkg() {
  releaseUrls();
  const started = !!E.src;
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali ke Alat" title="Kembali">${icon('back')}</a><span class="grow title">Pembaca EKG</span>${started ? '<button type="button" class="btn small ghost" id="ekg-new">Mulai baru</button>' : ''}</div>
    <div class="ekg">
      ${started ? stepperHtml() : ''}
      <div id="ekg-body"></div>
    </div>`;
  view().querySelector('#ekg-new')?.addEventListener('click', () => {
    if (!confirm('Hapus EKG ini dan mulai dari awal?')) return;
    E = fresh();
    renderEkg();
  });
  view().querySelectorAll('.ekg-steps button[data-step]').forEach((b) => (b.onclick = () => { E.step = +b.dataset.step; renderEkg(); }));
  const body = view().querySelector('#ekg-body');
  if (!started) return renderStart(body);
  if (E.step === 2) return renderRapikan(body);
  if (E.step === 3) return renderUkur(body);
  if (E.step === 4) return renderBaca(body);
  return renderStart(body);
}

function stepperHtml() {
  const reach = (n) => n === 1 || (n === 2 && E.src) || (n >= 3 && E.warped);
  return `<ol class="ekg-steps" aria-label="Langkah">${STEPS.map((s, i) => {
    const n = i + 1;
    return `<li><button type="button" data-step="${n}" ${reach(n) ? '' : 'disabled'} ${E.step === n ? 'aria-current="step"' : ''}><span class="n">${n}</span><span>${s}</span></button></li>`;
  }).join('')}</ol>`;
}

// ---------- Langkah 1: foto ----------
function renderStart(body) {
  body.innerHTML = `
    <section class="ekg-intro">
      <div class="ekg-hero" aria-hidden="true">${icon('heartpulse')}</div>
      <h2>Baca EKG 12 sadapan dari foto</h2>
      <p>Luruskan foto, ukur interval dengan kaliper digital, lalu baca sistematis langkah demi langkah. Bisa minta draf pembacaan AI sebagai pembanding.</p>
      <div class="ekg-pick">
        <label class="btn"><input type="file" accept="image/*" capture="environment" id="ekg-cam" hidden>${icon('stethoscope')} Foto EKG</label>
        <label class="btn ghost"><input type="file" accept="image/*,application/pdf" id="ekg-file" hidden>Pilih gambar atau PDF</label>
      </div>
      <button type="button" class="linkbtn" id="ekg-sample">Coba dengan contoh EKG</button>
      <a class="linkbtn" href="#/tebak-ekg">Latihan baca: Tebak EKG asli</a>
      <ul class="ekg-tips">
        <li>Foto tegak lurus dari atas, cahaya rata, tanpa bayangan HP.</li>
        <li>Masukkan seluruh 12 sadapan dan strip ritme (biasanya lead II di bawah).</li>
        <li>Identitas pasien ditutup di langkah 2 sebelum apa pun dikirim ke AI.</li>
      </ul>
      <p class="ekg-safe">Alat belajar dan second opinion. Bukan dasar keputusan klinis: konfirmasi ke senior atau pembacaan resmi.</p>
    </section>`;
  const onFile = async (f) => {
    if (!f) return;
    try {
      toast('Memuat…', 1500);
      const canvas = f.type === 'application/pdf' ? await pdfToCanvas(f) : await fileToCanvas(f);
      loadSource(canvas);
      renderEkg();
    } catch (e) {
      toast('Gambar tidak bisa dibaca: ' + (e?.message || e), 5000);
    }
  };
  body.querySelector('#ekg-cam').onchange = (e) => onFile(e.target.files[0]);
  body.querySelector('#ekg-file').onchange = (e) => onFile(e.target.files[0]);
  body.querySelector('#ekg-sample').onclick = () => { loadSource(sampleEcg()); E.sample = true; renderEkg(); };
}

function loadSource(canvas) {
  const keep = { speed: E.speed, gain: E.gain };
  E = { ...fresh(), ...keep, src: canvas, step: 2 };
  const m = Math.round(Math.min(canvas.width, canvas.height) * 0.03);
  E.quad = [[m, m], [canvas.width - m, m], [canvas.width - m, canvas.height - m], [m, canvas.height - m]];
}

// Dari Tebak EKG: gambar sudah lurus dan bersih, langsung ke langkah pelurusan dengan sudut di tepi gambar.
export function openEkgCanvas(canvas) {
  loadSource(canvas);
  E.quad = [[0, 0], [canvas.width, 0], [canvas.width, canvas.height], [0, canvas.height]];
  E.sample = true;
  location.hash = '#/alat/ekg';
}

async function fileToCanvas(file) {
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    const url = URL.createObjectURL(file);
    im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('format tidak didukung')); };
    im.src = url;
  });
  const s = Math.min(1, MAX_SRC / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * s);
  c.height = Math.round(img.naturalHeight * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

async function pdfToCanvas(file) {
  const pdf = await openPdf(file);
  try {
    const blob = await renderPdfPageToBlob(pdf, 1, 2600, 0.92);
    return await fileToCanvas(new File([blob], 'ekg.jpg', { type: 'image/jpeg' }));
  } finally { closePdf(pdf); }
}

// ---------- Langkah 2: luruskan & tutup identitas ----------
function renderRapikan(body) {
  if (E.phase === 'redact' && E.warped) return renderRedact(body);
  const c = E.src;
  body.innerHTML = `
    <p class="ekg-help">Geser keempat titik ke sudut kertas EKG (area grid), lalu luruskan. Foto layar atau PDF yang sudah lurus bisa dilewati.</p>
    <div class="ekg-quad"><div class="ekg-stage" id="q-stage"></div></div>
    <div class="ekg-actions">
      <button type="button" class="btn ghost small" id="q-rot">Putar 90°</button>
      <button type="button" class="btn ghost small" id="q-reset">Atur ulang titik</button>
      <span class="grow"></span>
      <button type="button" class="btn ghost" id="q-skip">Sudah lurus</button>
      <button type="button" class="btn" id="q-go">Luruskan</button>
    </div>`;
  const stage = body.querySelector('#q-stage');
  c.className = 'ekg-canvas';
  stage.append(c);
  stage.insertAdjacentHTML('beforeend', `<svg class="ekg-ov" viewBox="0 0 ${c.width} ${c.height}" preserveAspectRatio="none"><polygon class="q-poly"/>${[0, 1, 2, 3].map((i) => `<circle class="q-h" data-i="${i}" r="${Math.max(c.width, c.height) * 0.018}"/>`).join('')}</svg>`);
  const svg = stage.querySelector('svg');
  const draw = () => {
    svg.querySelector('.q-poly').setAttribute('points', E.quad.map((p) => p.join(',')).join(' '));
    svg.querySelectorAll('.q-h').forEach((h) => { const p = E.quad[+h.dataset.i]; h.setAttribute('cx', p[0]); h.setAttribute('cy', p[1]); });
  };
  draw();
  svg.querySelectorAll('.q-h').forEach((h) => dragPoint(h, svg, c.width, c.height, (x, y) => { E.quad[+h.dataset.i] = [x, y]; draw(); }));
  body.querySelector('#q-rot').onclick = () => { E.src = rotate90(E.src); loadQuadDefault(); renderEkg(); };
  body.querySelector('#q-reset').onclick = () => { loadQuadDefault(); draw(); };
  body.querySelector('#q-skip').onclick = () => finishWarp(true);
  body.querySelector('#q-go').onclick = () => finishWarp(false);
}

function loadQuadDefault() {
  const c = E.src;
  const m = Math.round(Math.min(c.width, c.height) * 0.03);
  E.quad = [[m, m], [c.width - m, m], [c.width - m, c.height - m], [m, c.height - m]];
}

function rotate90(c) {
  const o = document.createElement('canvas');
  o.width = c.height; o.height = c.width;
  const ctx = o.getContext('2d');
  ctx.translate(o.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(c, 0, 0);
  return o;
}

function finishWarp(skip) {
  const c = E.src;
  let out;
  if (skip) {
    out = document.createElement('canvas');
    out.width = c.width; out.height = c.height;
    out.getContext('2d').drawImage(c, 0, 0);
  } else {
    // Urutkan titik: kiri-atas, kanan-atas, kanan-bawah, kiri-bawah (pengguna bisa menyilangkan titik).
    const q = orderQuad(E.quad);
    const { w, h } = k.warpSize(q, 2400);
    const src = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const px = k.warpImage(src, q, w, h);
    out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
  }
  E.warped = out;
  E.redact = [];
  E.phase = 'redact';
  E.ai = null;
  detectAndSetGrid();
  renderEkg();
}

function orderQuad(q) {
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
  const ang = (p) => Math.atan2(p[1] - cy, p[0] - cx);
  const s = [...q].sort((a, b) => ang(a) - ang(b)); // mulai dari kiri-atas (sudut ~ -135°) searah jarum jam
  const tl = s.reduce((best, p, i) => (p[0] + p[1] < s[best][0] + s[best][1] ? i : best), 0);
  return [0, 1, 2, 3].map((i) => s[(tl + i) % 4]);
}

function detectAndSetGrid() {
  const c = E.warped;
  try {
    const g = k.detectGrid(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    E.grid = g;
    if (g && !E.manualCal) E.pxPerMm = g.pxPerMm;
  } catch { E.grid = null; }
  if (!E.pxPerMm) E.pxPerMm = c.width / 250; // tebakan awal: lebar kertas EKG ± 250 mm
  const w = c.width, h = c.height;
  E.cal = E.cal || [w * 0.3, w * 0.3 + E.pxPerMm * 20];
  E.calV = E.calV || [h * 0.3, h * 0.3 + E.pxPerMm * 10];
}

function renderRedact(body) {
  body.innerHTML = `
    <p class="ekg-help"><b>Tutup identitas pasien.</b> Seret di atas nama, No. RM, tanggal lahir, atau nama RS untuk menutupnya dengan kotak hitam. Ketuk kotak untuk menghapusnya.</p>
    <div class="ekg-quad"><div class="ekg-stage drawing" id="r-stage"></div></div>
    <div class="ekg-actions">
      <button type="button" class="btn ghost small" id="r-top">Tutup pita atas</button>
      <button type="button" class="btn ghost small" id="r-back">Ulangi pelurusan</button>
      <span class="grow"></span>
      <button type="button" class="btn" id="r-go">Lanjut ukur</button>
    </div>`;
  const stage = body.querySelector('#r-stage');
  const c = E.warped;
  c.className = 'ekg-canvas';
  stage.append(c);
  stage.insertAdjacentHTML('beforeend', `<svg class="ekg-ov" viewBox="0 0 ${c.width} ${c.height}" preserveAspectRatio="none"></svg>`);
  const svg = stage.querySelector('svg');
  const draw = (tmp) => {
    svg.innerHTML = [...E.redact, ...(tmp ? [tmp] : [])].map((r, i) => `<rect class="redact" data-i="${i}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
  };
  draw();
  let start = null;
  const toImg = (e) => {
    const b = svg.getBoundingClientRect();
    return [(e.clientX - b.left) / b.width * c.width, (e.clientY - b.top) / b.height * c.height];
  };
  svg.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('redact') && e.target.dataset.i < E.redact.length) {
      E.redact.splice(+e.target.dataset.i, 1); draw(); return;
    }
    start = toImg(e); svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!start) return;
    const p = toImg(e);
    draw({ x: Math.min(start[0], p[0]), y: Math.min(start[1], p[1]), w: Math.abs(p[0] - start[0]), h: Math.abs(p[1] - start[1]) });
  });
  svg.addEventListener('pointerup', (e) => {
    if (!start) return;
    const p = toImg(e);
    const r = { x: Math.min(start[0], p[0]), y: Math.min(start[1], p[1]), w: Math.abs(p[0] - start[0]), h: Math.abs(p[1] - start[1]) };
    start = null;
    if (r.w > c.width * 0.01 && r.h > c.height * 0.01) E.redact.push(r);
    draw();
  });
  body.querySelector('#r-top').onclick = () => { E.redact.push({ x: 0, y: 0, w: c.width, h: c.height * 0.1 }); draw(); };
  body.querySelector('#r-back').onclick = () => { E.phase = 'quad'; renderEkg(); };
  body.querySelector('#r-go').onclick = () => { E.step = 3; renderEkg(); };
}

// ---------- Penampil bersama (langkah 3 & 4): zoom, grid kalibrasi, kaliper, kotak temuan AI ----------
function viewerHtml(withCalipers) {
  return `<div class="ekg-tools">
      <div class="seg" role="group" aria-label="Perbesar">
        <button type="button" class="iconbtn" data-zoom="-1" aria-label="Perkecil">−</button>
        <span class="zoomv">${E.zoom}×</span>
        <button type="button" class="iconbtn" data-zoom="1" aria-label="Perbesar">+</button>
      </div>
      ${withCalipers ? `<div class="seg" role="group" aria-label="Arah kaliper">
        <button type="button" class="chip ${E.mode === 'h' ? 'on' : ''}" data-mode="h">Waktu</button>
        <button type="button" class="chip ${E.mode === 'v' ? 'on' : ''}" data-mode="v">Amplitudo</button>
      </div>` : ''}
      <label class="ekg-tog"><input type="checkbox" id="v-grid" ${E.showGrid ? 'checked' : ''}> Grid kalibrasi</label>
      ${E.ai?.temuan?.some((t) => t.box) ? `<label class="ekg-tog"><input type="checkbox" id="v-ai" ${E.showAi ? 'checked' : ''}> Temuan AI</label>` : ''}
    </div>
    <div class="ekg-view" id="v-view"><div class="ekg-stage" id="v-stage"></div></div>
    ${withCalipers ? '<div class="ekg-read" id="v-read" aria-live="polite"></div>' : ''}`;
}

function bindViewer(root, withCalipers, onChange) {
  const stage = root.querySelector('#v-stage');
  const viewEl = root.querySelector('#v-view');
  const c = E.warped;
  c.className = 'ekg-canvas';
  stage.style.width = `${E.zoom * 100}%`;
  stage.append(c);
  stage.insertAdjacentHTML('beforeend', `<svg class="ekg-ov" viewBox="0 0 ${c.width} ${c.height}" preserveAspectRatio="none"></svg>`);
  const svg = stage.querySelector('svg');
  const sw = Math.max(c.width, c.height) / 700; // tebal garis kira-kira 1,5 px layar pada zoom 1
  const draw = () => {
    const mm = E.pxPerMm;
    let s = `<defs><pattern id="g5" width="${mm * 5}" height="${mm * 5}" patternUnits="userSpaceOnUse"><path d="M ${mm * 5} 0 L 0 0 0 ${mm * 5}" fill="none" stroke="#0E7490" stroke-width="${sw * 0.8}" opacity=".7"/></pattern></defs>`;
    if (E.showGrid && mm) s += `<rect width="${c.width}" height="${c.height}" fill="url(#g5)"/>`;
    s += E.redact.map((r) => `<rect class="redact" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
    if (E.showAi && E.ai) {
      s += E.ai.temuan.filter((t) => t.box).map((t) => {
        const [y0, x0, y1, x1] = t.box.map((v, i) => v / 1000 * (i % 2 ? c.width : c.height));
        return `<g class="ai-box ${t.penting ? 'penting' : ''}"><rect x="${x0}" y="${y0}" width="${Math.max(1, x1 - x0)}" height="${Math.max(1, y1 - y0)}" stroke-width="${sw * 1.6}"/><text x="${x0}" y="${Math.max(sw * 10, y0 - sw * 3)}" font-size="${sw * 11}" stroke-width="${sw * 3}">${esc((t.lead ? t.lead + ': ' : '') + t.label)}</text></g>`;
      }).join('');
    }
    if (withCalipers) {
      if (E.mode === 'h') {
        s += E.cal.map((x, i) => `<g class="cal" data-i="${i}"><line x1="${x}" y1="0" x2="${x}" y2="${c.height}" stroke-width="${sw * 1.4}"/><rect class="knob" x="${x - sw * 14}" y="0" width="${sw * 28}" height="${sw * 34}" rx="${sw * 6}"/></g>`).join('');
        s += `<line class="cal-span" x1="${E.cal[0]}" y1="${sw * 17}" x2="${E.cal[1]}" y2="${sw * 17}" stroke-width="${sw * 1.4}"/>`;
      } else {
        s += E.calV.map((y, i) => `<g class="cal" data-i="${i}"><line x1="0" y1="${y}" x2="${c.width}" y2="${y}" stroke-width="${sw * 1.4}"/><rect class="knob" x="0" y="${y - sw * 14}" width="${sw * 34}" height="${sw * 28}" rx="${sw * 6}"/></g>`).join('');
      }
    }
    svg.innerHTML = s;
    if (withCalipers) {
      svg.querySelectorAll('.cal .knob').forEach((kn) => {
        const i = +kn.parentNode.dataset.i;
        dragPoint(kn, svg, c.width, c.height, (x, y) => {
          if (E.mode === 'h') E.cal[i] = x; else E.calV[i] = y;
          draw(); readout();
        }, true);
      });
    }
  };
  const readout = () => {
    const el = root.querySelector('#v-read');
    if (!el) return;
    const mm = E.pxPerMm;
    if (E.mode === 'h') {
      const px = Math.abs(E.cal[1] - E.cal[0]);
      const ms = k.msFromPx(px, mm, E.speed);
      el.innerHTML = `<b>${fmt(px / mm, 1)} mm</b><span>${fmt(ms)} ms</span><span>${fmt(60000 / ms)}/menit bila RR</span>`;
    } else {
      const px = Math.abs(E.calV[1] - E.calV[0]);
      el.innerHTML = `<b>${fmt(px / mm, 1)} mm</b><span>${fmt(px / mm / E.gain, 2)} mV</span>`;
    }
    onChange?.();
  };
  draw(); readout();
  // Ketuk di gambar: pindahkan garis kaliper terdekat ke titik itu.
  if (withCalipers) {
    svg.addEventListener('click', (e) => {
      if (e.target.classList.contains('knob')) return;
      const b = svg.getBoundingClientRect();
      const x = (e.clientX - b.left) / b.width * c.width, y = (e.clientY - b.top) / b.height * c.height;
      if (E.mode === 'h') { const i = Math.abs(E.cal[0] - x) <= Math.abs(E.cal[1] - x) ? 0 : 1; E.cal[i] = x; }
      else { const i = Math.abs(E.calV[0] - y) <= Math.abs(E.calV[1] - y) ? 0 : 1; E.calV[i] = y; }
      draw(); readout();
    });
  }
  root.querySelectorAll('[data-zoom]').forEach((b) => (b.onclick = () => {
    const cx = (viewEl.scrollLeft + viewEl.clientWidth / 2) / viewEl.scrollWidth;
    const cy = (viewEl.scrollTop + viewEl.clientHeight / 2) / viewEl.scrollHeight;
    E.zoom = Math.max(1, Math.min(6, E.zoom + +b.dataset.zoom));
    stage.style.width = `${E.zoom * 100}%`;
    root.querySelector('.zoomv').textContent = `${E.zoom}×`;
    viewEl.scrollLeft = cx * viewEl.scrollWidth - viewEl.clientWidth / 2;
    viewEl.scrollTop = cy * viewEl.scrollHeight - viewEl.clientHeight / 2;
  }));
  root.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => {
    E.mode = b.dataset.mode;
    root.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
    draw(); readout();
  }));
  root.querySelector('#v-grid')?.addEventListener('change', (e) => { E.showGrid = e.target.checked; draw(); });
  root.querySelector('#v-ai')?.addEventListener('change', (e) => { E.showAi = e.target.checked; draw(); });
  return { draw, readout };
}

// Seret titik/pegangan di SVG; koordinat dikonversi ke piksel gambar.
function dragPoint(el, svg, w, h, onMove, stopClick) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const b = svg.getBoundingClientRect();
      onMove(Math.max(0, Math.min(w, (ev.clientX - b.left) / b.width * w)), Math.max(0, Math.min(h, (ev.clientY - b.top) / b.height * h)));
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  if (stopClick) el.addEventListener('click', (e) => e.stopPropagation());
}

// ---------- Langkah 3: kalibrasi & ukur ----------
function renderUkur(body) {
  const g = E.grid;
  body.innerHTML = `
    <section class="ekg-card">
      <h3>Kalibrasi</h3>
      <p class="ekg-cal-status">${E.manualCal ? `Kalibrasi manual: 1 mm = ${fmt(E.pxPerMm, 1)} px.` : g ? `Grid terdeteksi otomatis: 1 mm = ${fmt(E.pxPerMm, 1)} px. Nyalakan <i>Grid kalibrasi</i> dan pastikan kotak birunya pas dengan kotak besar kertas.` : '<b>Grid tidak terdeteksi.</b> Lakukan kalibrasi manual di bawah agar hasil ukur benar.'}</p>
      <div class="ekg-row">
        <label class="field compact"><span>Kecepatan kertas</span><select id="u-speed"><option value="25" ${E.speed === 25 ? 'selected' : ''}>25 mm/s</option><option value="50" ${E.speed === 50 ? 'selected' : ''}>50 mm/s</option></select></label>
        <label class="field compact"><span>Kalibrasi voltase</span><select id="u-gain">${[5, 10, 20].map((v) => `<option value="${v}" ${E.gain === v ? 'selected' : ''}>${v} mm/mV</option>`).join('')}</select></label>
      </div>
      <details class="ekg-manual" ${g ? '' : 'open'}><summary>Kalibrasi manual</summary>
        <p>Pilih <b>Waktu</b>, geser kedua garis kaliper tepat selebar beberapa kotak besar (1 kotak besar = 5 mm), lalu ketuk Pakai.</p>
        <div class="ekg-row"><label class="field compact"><span>Lebar kaliper</span><select id="u-n">${[1, 2, 5, 10].map((n) => `<option value="${n}" ${E.calN === n ? 'selected' : ''}>${n} kotak besar (${n * 5} mm)</option>`).join('')}</select></label>
        <button type="button" class="btn ghost small" id="u-cal">Pakai</button>${E.manualCal && g ? '<button type="button" class="btn ghost small" id="u-auto">Kembali ke otomatis</button>' : ''}</div>
      </details>
    </section>
    ${viewerHtml(true)}
    <div class="ekg-assign" role="group" aria-label="Simpan ukuran kaliper">
      <span>Simpan ukuran sebagai</span>
      ${['rr', 'pr', 'qrs', 'qt'].map((x) => `<button type="button" class="chip" data-as="${x}">${x.toUpperCase()}</button>`).join('')}
    </div>
    <section class="ekg-card" id="u-meas"></section>
    <section class="ekg-card">
      <h3>Aksis</h3>
      <p class="ekg-help">Isi amplitudo bersih QRS (R dikurangi S, mm; negatif bila dominan ke bawah). Pakai kaliper <i>Amplitudo</i> untuk mengukurnya.</p>
      <div class="ekg-row">
        <label class="field compact"><span>Sadapan I (mm)</span><input id="u-ai" inputmode="decimal" value="${esc(E.ampI)}" placeholder="mis. 6"></label>
        <label class="field compact"><span>Sadapan aVF (mm)</span><input id="u-avf" inputmode="decimal" value="${esc(E.ampAVF)}" placeholder="mis. -3"></label>
      </div>
      <p class="ekg-axis" id="u-axis"></p>
    </section>
    <div class="ekg-next"><button type="button" class="btn" id="u-next">Lanjut baca sistematis</button></div>`;
  const v = bindViewer(body, true);
  const measHtml = () => {
    const d = derived();
    const row = (key, label, val, interp) => `<div class="ekg-m"><label for="m-${key}">${label}</label><span class="unit"><input id="m-${key}" data-m="${key}" inputmode="decimal" value="${E.meas[key] == null ? '' : Math.round(E.meas[key])}" placeholder="–"><i>ms</i></span><small>${interp || ''}</small></div>`;
    body.querySelector('#u-meas').innerHTML = `<h3>Hasil ukur</h3>
      ${row('rr', 'RR', E.meas.rr, d.bpm ? `Laju <b>${fmt(d.bpm)}/menit</b>. ${k.rateLabel(d.bpm)}` : 'Ukur jarak dua puncak R berurutan.')}
      ${row('pr', 'PR', E.meas.pr, k.prLabel(E.meas.pr))}
      ${row('qrs', 'QRS', E.meas.qrs, k.qrsLabel(E.meas.qrs))}
      ${row('qt', 'QT', E.meas.qt, d.q ? `QTc Bazett <b>${fmt(d.q.bazett)} ms</b>, Fridericia ${fmt(d.q.fridericia)} ms, Framingham ${fmt(d.q.framingham)} ms. ${k.qtcLabel(d.q.bazett, E.sex)}` : 'QTc dihitung bila RR dan QT terisi.')}`;
    body.querySelectorAll('[data-m]').forEach((inp) => (inp.onchange = () => { E.meas[inp.dataset.m] = numIn(inp.value); measHtml(); }));
  };
  const axisHtml = () => {
    const d = derived();
    body.querySelector('#u-axis').innerHTML = d.axis == null ? 'Aksis dihitung bila kedua sadapan terisi.' : `Aksis <b>${d.axis > 0 ? '+' : ''}${d.axis}°</b>: ${k.axisLabel(d.axis)}`;
  };
  measHtml(); axisHtml();
  body.querySelectorAll('[data-as]').forEach((b) => (b.onclick = () => {
    const px = Math.abs(E.cal[1] - E.cal[0]);
    if (E.mode !== 'h') { toast('Pilih kaliper Waktu untuk interval'); return; }
    E.meas[b.dataset.as] = k.msFromPx(px, E.pxPerMm, E.speed);
    measHtml();
    toast(`${b.dataset.as.toUpperCase()} = ${fmt(E.meas[b.dataset.as])} ms`);
  }));
  body.querySelector('#u-speed').onchange = (e) => { E.speed = +e.target.value; v.readout(); measHtml(); };
  body.querySelector('#u-gain').onchange = (e) => { E.gain = +e.target.value; v.readout(); };
  body.querySelector('#u-n').onchange = (e) => { E.calN = +e.target.value; };
  body.querySelector('#u-cal').onclick = () => {
    if (E.mode !== 'h') { toast('Pilih kaliper Waktu dulu'); return; }
    const px = Math.abs(E.cal[1] - E.cal[0]);
    if (px < 5) { toast('Lebarkan kaliper dulu'); return; }
    E.pxPerMm = px / (E.calN * 5);
    E.manualCal = true;
    renderEkg();
  };
  body.querySelector('#u-auto')?.addEventListener('click', () => { E.manualCal = false; E.pxPerMm = E.grid.pxPerMm; renderEkg(); });
  body.querySelector('#u-ai').oninput = (e) => { E.ampI = e.target.value; axisHtml(); };
  body.querySelector('#u-avf').oninput = (e) => { E.ampAVF = e.target.value; axisHtml(); };
  body.querySelector('#u-next').onclick = () => { E.step = 4; renderEkg(); window.scrollTo(0, 0); };
}

// ---------- Langkah 4: baca sistematis ----------
const OPT = {
  ritme: [['sinus', 'Sinus'], ['af', 'Fibrilasi atrium'], ['flutter', 'Flutter atrium'], ['svt', 'SVT'], ['junctional', 'Junctional'], ['ventrikel', 'Ventrikel'], ['pacu', 'Pacu (pacemaker)'], ['lain', 'Lainnya']],
  p: [['normal', 'Normal'], ['mitral', 'P mitral (lebar, bertakik)'], ['pulmonal', 'P pulmonal (tinggi ≥ 2,5 mm)'], ['tidak', 'Tidak ada / tidak jelas'], ['f', 'Gelombang f/F']],
  qrsMorf: [['normal', 'Normal'], ['rbbb', 'RBBB'], ['lbbb', 'LBBB'], ['qpat', 'Q patologis'], ['lvh', 'LVH (voltase)'], ['rvh', 'RVH'], ['low', 'Voltase rendah']],
  t: [['normal', 'Normal'], ['inversi', 'Inversi'], ['hiperakut', 'Hiperakut'], ['runcing', 'Runcing (peaked)'], ['datar', 'Datar']],
};
const optLabel = (key, val) => (OPT[key].find(([v]) => v === val) || [])[1] || '';

function renderBaca(body) {
  const d = derived();
  const sug = suggestedDanger(d);
  const yesno = (key, q) => `<div class="ekg-q"><span>${q}</span><div class="seg">${[['ya', 'Ya'], ['tidak', 'Tidak']].map(([v, l]) => `<button type="button" class="chip ${E.ans[key] === v ? 'on' : ''}" data-ans="${key}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
  const chips = (key) => `<div class="ekg-chips">${OPT[key].map(([v, l]) => `<button type="button" class="chip ${E.ans[key] === v ? 'on' : ''}" data-ans="${key}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const val = (v, interp, empty) => (v == null ? `<p class="ekg-empty">${empty}</p>` : `<p class="ekg-val"><b>${v}</b>${interp ? ` <span>${interp}</span>` : ''}</p>`);
  const card = (n, title, inner, aiKey) => `<section class="ekg-card ekg-step"><h3><span class="n">${n}</span>${title}</h3>${inner}${aiNote(aiKey)}</section>`;
  const stLead = (l) => `<button type="button" class="lead ${E.st[l] || ''}" data-lead="${l}" aria-label="${l}${E.st[l] === 'up' ? ', elevasi' : E.st[l] === 'down' ? ', depresi' : ''}">${l}${E.st[l] === 'up' ? ' ↑' : E.st[l] === 'down' ? ' ↓' : ''}</button>`;
  const stSummary = () => {
    const t = d.st;
    const parts = [];
    if (t.territories.length) parts.push(`Elevasi ST bermakna: <b>${t.name || t.territories.map((x) => x.label).join(' + ')}</b> (${t.territories.map((x) => `${x.label}: ${x.hit.join(', ')}, ${x.artery}`).join('; ')})`);
    if (t.posterior) parts.push('Depresi ST V1–V3: pikirkan infark posterior, rekam V7–V9');
    if (t.avrPattern) parts.push('Elevasi aVR + depresi difus: iskemia subendokardial difus/LMCA');
    if (!parts.length && t.downs.length) parts.push(`Depresi ST di ${t.downs.join(', ')}`);
    return parts.length ? `<p class="ekg-val">${parts.join('<br>')}</p>` : '<p class="ekg-empty">Ketuk sadapan: sekali = elevasi ↑, dua kali = depresi ↓, tiga kali = normal.</p>';
  };
  body.innerHTML = `
    ${viewerHtml(false)}
    ${card(1, 'Laju', val(d.bpm != null ? `${fmt(d.bpm)}/menit` : null, k.rateLabel(d.bpm), 'Belum diukur. Ukur RR di langkah 3, atau hitung: 300 ÷ jumlah kotak besar antar-R.'), 'laju')}
    ${card(2, 'Ritme', `${yesno('teratur', 'RR teratur?')}${yesno('pqrs', 'Ada P sebelum setiap QRS?')}${yesno('p2', 'P positif di II?')}${chips('ritme')}`, 'ritme')}
    ${card(3, 'Aksis', val(d.axis != null ? `${d.axis > 0 ? '+' : ''}${d.axis}°` : null, k.axisLabel(d.axis), 'Isi amplitudo QRS di I dan aVF pada langkah 3. Cepat: I dan aVF positif = normal; I positif, aVF negatif = cek II (positif normal, negatif LAD); I negatif, aVF positif = RAD.'), 'aksis')}
    ${card(4, 'Gelombang P', chips('p'), 'p')}
    ${card(5, 'Interval PR', val(E.meas.pr != null ? `${fmt(E.meas.pr)} ms` : null, k.prLabel(E.meas.pr), 'Belum diukur (langkah 3). Normal 120–200 ms = 3–5 kotak kecil.'), 'pr')}
    ${card(6, 'Kompleks QRS', `${val(E.meas.qrs != null ? `${fmt(E.meas.qrs)} ms` : null, k.qrsLabel(E.meas.qrs), 'Durasi belum diukur. Normal < 120 ms = < 3 kotak kecil.')}${chips('qrsMorf')}`, 'qrs')}
    ${card(7, 'Segmen ST', `<div class="ekg-leads">${k.LEADS.map(stLead).join('')}</div>${stSummary()}`, 'st')}
    ${card(8, 'Gelombang T', chips('t'), 't')}
    ${card(9, 'QT dan QTc', `${val(d.qtc != null ? `QTc ${fmt(d.qtc)} ms` : null, k.qtcLabel(d.qtc, E.sex), 'Ukur RR dan QT di langkah 3. Cepat: QT normal < setengah RR.')}<div class="ekg-q"><span>Jenis kelamin (batas QTc)</span><div class="seg">${[['L', 'Laki-laki'], ['P', 'Perempuan']].map(([v, l]) => `<button type="button" class="chip ${E.sex === v ? 'on' : ''}" data-sex="${v}">${l}</button>`).join('')}</div></div>`, 'qt')}
    <section class="ekg-card">
      <h3>Pola berbahaya</h3>
      <p class="ekg-help">Centang yang ada. Tanda <b>disarankan</b> muncul dari isianmu di atas.</p>
      <div class="ekg-danger">${k.DANGER.map((x) => `<details class="dz ${E.danger.has(x.key) ? 'on' : ''}"><summary><label><input type="checkbox" data-dz="${x.key}" ${E.danger.has(x.key) ? 'checked' : ''}> ${x.label}</label>${sug.has(x.key) && !E.danger.has(x.key) ? '<span class="dz-sug">disarankan</span>' : ''}</summary><p>${x.crit}</p><p class="dz-act">${x.act}</p></details>`).join('')}</div>
    </section>
    <section class="ekg-card ekg-ai" id="b-ai"></section>
    <section class="ekg-card">
      <h3>Kesimpulan</h3>
      <textarea id="b-kes" rows="5" class="ekg-kes">${esc(E.kesimpulanEdited ? E.kesimpulan : composeKesimpulan())}</textarea>
      <div class="ekg-actions"><button type="button" class="btn ghost small" id="b-recompose">Susun ulang dari isian</button><span class="grow"></span><button type="button" class="btn ghost" id="b-copy">Salin</button><button type="button" class="btn" id="b-save">Simpan sebagai catatan</button></div>
      <p class="ekg-safe">Alat belajar dan second opinion, bukan dasar keputusan klinis.</p>
    </section>`;
  bindViewer(body, false);
  renderAiCard(body);
  const rerender = () => { const y = window.scrollY; renderEkg(); window.scrollTo(0, y); };
  body.querySelectorAll('[data-ans]').forEach((b) => (b.onclick = () => {
    E.ans[b.dataset.ans] = E.ans[b.dataset.ans] === b.dataset.v ? undefined : b.dataset.v;
    if (['teratur', 'pqrs', 'p2'].includes(b.dataset.ans) && E.ans.teratur === 'ya' && E.ans.pqrs === 'ya' && E.ans.p2 === 'ya' && !E.ans.ritme) E.ans.ritme = 'sinus';
    rerender();
  }));
  body.querySelectorAll('[data-sex]').forEach((b) => (b.onclick = () => { E.sex = E.sex === b.dataset.sex ? '' : b.dataset.sex; rerender(); }));
  body.querySelectorAll('[data-lead]').forEach((b) => (b.onclick = () => {
    const l = b.dataset.lead;
    E.st[l] = E.st[l] === 'up' ? 'down' : E.st[l] === 'down' ? undefined : 'up';
    if (!E.st[l]) delete E.st[l];
    rerender();
  }));
  body.querySelectorAll('[data-dz]').forEach((cb) => (cb.onchange = () => {
    if (cb.checked) E.danger.add(cb.dataset.dz); else E.danger.delete(cb.dataset.dz);
    rerender();
  }));
  const kes = body.querySelector('#b-kes');
  kes.oninput = () => { E.kesimpulan = kes.value; E.kesimpulanEdited = true; };
  body.querySelector('#b-recompose').onclick = () => { E.kesimpulanEdited = false; kes.value = composeKesimpulan(); E.kesimpulan = kes.value; };
  body.querySelector('#b-copy').onclick = async () => { try { await navigator.clipboard.writeText(kes.value); toast('Disalin'); } catch { toast('Gagal menyalin'); } };
  body.querySelector('#b-save').onclick = () => saveAsNote(kes.value);
}

function aiNote(key) {
  const a = E.ai;
  if (!a) return '';
  const map = {
    laju: a.laju_bpm != null ? `${Math.round(a.laju_bpm)}/menit` : '',
    ritme: a.ritme, aksis: [a.aksis_derajat != null ? `${a.aksis_derajat > 0 ? '+' : ''}${Math.round(a.aksis_derajat)}°` : '', a.aksis].filter(Boolean).join(', '),
    p: a.gelombang_p, pr: a.pr_ms != null ? `${Math.round(a.pr_ms)} ms` : '', qrs: [a.qrs_ms != null ? `${Math.round(a.qrs_ms)} ms` : '', a.qrs].filter(Boolean).join(', '),
    st: a.st, t: a.gelombang_t, qt: [a.qt_ms != null ? `QT ${Math.round(a.qt_ms)} ms` : '', a.qtc_ms != null ? `QTc ${Math.round(a.qtc_ms)} ms` : ''].filter(Boolean).join(', '),
  };
  const txt = map[key];
  if (!txt) return '';
  const mm = mismatchKeys();
  const flag = { laju: 'bpm', pr: 'pr', qrs: 'qrs', qt: 'qtc' }[key];
  return `<p class="ekg-ainote ${flag && mm.has(flag) ? 'beda' : ''}"><span class="tag-ai">AI</span>${esc(txt)}${flag && mm.has(flag) ? ' <b>Berbeda dengan ukuranmu: cek ulang kaliper.</b>' : ''}</p>`;
}

function mismatchKeys() {
  if (!E.ai) return new Set();
  const d = derived();
  return new Set(k.mismatches(E.ai, { bpm: d.bpm, pr: E.meas.pr, qrs: E.meas.qrs, qtc: d.qtc }).map((x) => x.key));
}

function composeKesimpulan() {
  const d = derived();
  const bits = [];
  const ritme = E.ans.ritme ? optLabel('ritme', E.ans.ritme) : '';
  bits.push(`${ritme ? `Irama ${ritme.toLowerCase()}` : 'Irama belum ditentukan'}${d.bpm != null ? `, ${fmt(d.bpm)}/menit` : ''}${E.ans.teratur === 'tidak' ? ', tidak teratur' : ''}.`);
  if (d.axis != null) bits.push(`Aksis ${d.axis > 0 ? '+' : ''}${d.axis}° (${k.axisLabel(d.axis).replace(/ \(.*\)$/, '').toLowerCase()}).`);
  if (E.ans.p && E.ans.p !== 'normal') bits.push(`Gelombang P: ${optLabel('p', E.ans.p).toLowerCase()}.`);
  if (E.meas.pr != null) bits.push(`PR ${fmt(E.meas.pr)} ms.`);
  if (E.meas.qrs != null || E.ans.qrsMorf) bits.push(`QRS${E.meas.qrs != null ? ` ${fmt(E.meas.qrs)} ms` : ''}${E.ans.qrsMorf && E.ans.qrsMorf !== 'normal' ? `, ${optLabel('qrsMorf', E.ans.qrsMorf)}` : ''}.`);
  const ups = k.LEADS.filter((l) => E.st[l] === 'up'), downs = k.LEADS.filter((l) => E.st[l] === 'down');
  if (ups.length) bits.push(`Elevasi ST di ${ups.join(', ')}${d.st.name ? ` (${d.st.name.toLowerCase()})` : d.st.territories.length ? ` (${d.st.territories.map((t) => t.label.toLowerCase()).join(', ')})` : ''}.`);
  if (downs.length) bits.push(`Depresi ST di ${downs.join(', ')}.`);
  if (E.ans.t && E.ans.t !== 'normal') bits.push(`Gelombang T ${optLabel('t', E.ans.t).toLowerCase()}.`);
  if (d.qtc != null) bits.push(`QTc ${fmt(d.qtc)} ms (Bazett).`);
  const dz = k.DANGER.filter((x) => E.danger.has(x.key)).map((x) => x.label);
  bits.push(dz.length ? `Kesan: ${dz.join(', ')}.` : 'Kesan: ');
  return bits.join(' ');
}

// ---------- Draf AI ----------
function renderAiCard(root) {
  const box = root.querySelector('#b-ai');
  const a = E.ai;
  const d = derived();
  const mm = a ? k.mismatches(a, { bpm: d.bpm, pr: E.meas.pr, qrs: E.meas.qrs, qtc: d.qtc }) : [];
  box.innerHTML = `<h3><span class="tile ch-ai" aria-hidden="true">${icon('sparkles')}</span>Draf pembacaan AI</h3>
    ${a ? `
      <p class="ekg-ai-kes">${esc(a.kesimpulan || 'AI tidak memberi kesimpulan.')}</p>
      <p class="ekg-ai-meta">Keyakinan AI: <b>${esc(a.keyakinan || '–')}</b> · Kualitas gambar: ${esc(a.kualitas || '–')}${a.catatan_kualitas ? ` (${esc(a.catatan_kualitas)})` : ''}</p>
      ${mm.length ? `<div class="ekg-mm"><b>Berbeda dengan ukuranmu:</b><ul>${mm.map((x) => `<li>${x.label}: AI ${x.ai}, kamu ${x.kamu}</li>`).join('')}</ul><p>Ukuran kaliper biasanya lebih akurat daripada perkiraan AI dari foto. Cek ulang keduanya.</p></div>` : ''}
      ${a.pola_bahaya.length ? `<p><b>Pola berbahaya menurut AI:</b> ${a.pola_bahaya.map(esc).join(', ')}</p>` : ''}
      ${a.temuan.length ? `<ul class="ekg-ai-list">${a.temuan.map((t) => `<li class="${t.penting ? 'penting' : ''}">${t.lead ? `<b>${esc(t.lead)}</b> ` : ''}${esc(t.label)}</li>`).join('')}</ul>` : ''}
      ${a.diferensial.length ? `<p><b>Diferensial:</b> ${a.diferensial.map(esc).join('; ')}</p>` : ''}
      ${a.saran ? `<p><b>Saran:</b> ${esc(a.saran)}</p>` : ''}
      <button type="button" class="btn ghost small" id="ai-go">Minta ulang</button>`
    : `<p class="ekg-help">AI (Gemini) membaca gambar yang sudah ditutup identitasnya, ditambah ukuran kalipermu, lalu memberi draf per langkah dan kotak penanda di gambar. Hasilnya pembanding, bukan jawaban akhir.</p>
      <p class="ekg-help">Gambar dikirim ke Google. Pastikan identitas pasien tertutup. Layanan API gratis Google dapat memakai data kiriman untuk pengembangan produknya.</p>
      ${E.aiErr ? `<p class="ekg-err">${esc(E.aiErr)}</p>` : ''}
      <button type="button" class="btn" id="ai-go" ${E.aiBusy ? 'disabled' : ''}>${E.aiBusy ? 'Membaca…' : 'Minta pembacaan AI'}</button>`}`;
  box.querySelector('#ai-go')?.addEventListener('click', askAi);
}

async function askAi() {
  if (E.aiBusy) return;
  if (!navigator.onLine) { toast('Butuh internet untuk pembacaan AI'); return; }
  const keys = await tanyaKeys();
  if (!(keys.gemini || []).some(Boolean)) { E.aiErr = 'Butuh API key Gemini (Tab AI › Tanya AI › kunci). Hanya Gemini yang bisa membaca gambar.'; renderEkg(); return; }
  E.aiBusy = true; E.aiErr = '';
  renderAiCard(view());
  try {
    const img = exportCanvas({ maxSide: 2000 }).toDataURL('image/jpeg', 0.88).split(',')[1];
    const d = derived();
    const ukur = [
      `Kalibrasi kertas ${E.speed} mm/s, ${E.gain} mm/mV.`,
      E.meas.rr != null ? `RR ${Math.round(E.meas.rr)} ms (laju ${fmt(d.bpm)}/menit)` : '',
      E.meas.pr != null ? `PR ${Math.round(E.meas.pr)} ms` : '',
      E.meas.qrs != null ? `QRS ${Math.round(E.meas.qrs)} ms` : '',
      E.meas.qt != null ? `QT ${Math.round(E.meas.qt)} ms, QTc Bazett ${fmt(d.qtc)} ms` : '',
      d.axis != null ? `Aksis ${d.axis}°` : '',
    ].filter(Boolean).join('; ');
    const r = await tanya.ask({
      keys: { gemini: keys.gemini, groq: [] },
      available: (await db.getMeta('tanyaModels')) || {},
      system: k.EKG_AI_SYSTEM,
      messages: [{ role: 'user', content: `Baca EKG 12 sadapan ini secara sistematis.\nUkuran kaliper koas: ${ukur || 'belum ada'}.` }],
      images: [img],
    });
    if (r.imagesDropped) throw new Error('Model yang menjawab tidak bisa membaca gambar');
    E.ai = k.parseAiReading(r.text);
    E.showAi = true;
  } catch (e) {
    E.aiErr = 'Pembacaan AI gagal: ' + (e?.message || e);
  } finally {
    E.aiBusy = false;
  }
  const y = window.scrollY;
  renderEkg();
  window.scrollTo(0, y);
}

// Gambar hasil: EKG lurus + kotak hitam identitas (dibakar ke piksel), opsional kotak temuan AI.
function exportCanvas({ maxSide = 2400, withAi = false } = {}) {
  const c = E.warped;
  const s = Math.min(1, maxSide / Math.max(c.width, c.height));
  const o = document.createElement('canvas');
  o.width = Math.round(c.width * s); o.height = Math.round(c.height * s);
  const ctx = o.getContext('2d');
  ctx.drawImage(c, 0, 0, o.width, o.height);
  ctx.fillStyle = '#000';
  E.redact.forEach((r) => ctx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s));
  if (withAi && E.ai) {
    const lw = Math.max(2, o.width / 500);
    ctx.font = `700 ${Math.round(lw * 7)}px sans-serif`;
    E.ai.temuan.filter((t) => t.box).forEach((t) => {
      const [y0, x0, y1, x1] = t.box.map((v, i) => v / 1000 * (i % 2 ? o.width : o.height));
      ctx.strokeStyle = t.penting ? '#C62828' : '#0E7490';
      ctx.lineWidth = lw;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      const label = (t.lead ? t.lead + ': ' : '') + t.label;
      ctx.lineWidth = lw * 2; ctx.strokeStyle = '#fff'; ctx.strokeText(label, x0, Math.max(lw * 7, y0 - lw));
      ctx.fillStyle = t.penting ? '#C62828' : '#0E7490'; ctx.fillText(label, x0, Math.max(lw * 7, y0 - lw));
    });
  }
  return o;
}

const toBlob = (c, q = 0.88) => new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', q));
async function thumbOf(c) {
  const s = 360 / Math.max(c.width, c.height);
  const t = document.createElement('canvas');
  t.width = Math.round(c.width * s); t.height = Math.round(c.height * s);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return toBlob(t, 0.7);
}

async function saveAsNote(kesimpulan) {
  const d = derived();
  const lines = [];
  lines.push('## Kesimpulan', kesimpulan || composeKesimpulan(), '');
  lines.push('## Pengukuran');
  lines.push(`- Kalibrasi: ${E.speed} mm/s, ${E.gain} mm/mV, 1 mm = ${fmt(E.pxPerMm, 1)} px (${E.manualCal ? 'manual' : E.grid ? 'otomatis' : 'perkiraan'})`);
  if (E.meas.rr != null) lines.push(`- RR ${fmt(E.meas.rr)} ms, laju ${fmt(d.bpm)}/menit`);
  if (E.meas.pr != null) lines.push(`- PR ${fmt(E.meas.pr)} ms: ${k.prLabel(E.meas.pr)}`);
  if (E.meas.qrs != null) lines.push(`- QRS ${fmt(E.meas.qrs)} ms: ${k.qrsLabel(E.meas.qrs)}`);
  if (d.q) lines.push(`- QT ${fmt(E.meas.qt)} ms; QTc Bazett ${fmt(d.q.bazett)}, Fridericia ${fmt(d.q.fridericia)}, Framingham ${fmt(d.q.framingham)} ms`);
  if (d.axis != null) lines.push(`- Aksis ${d.axis}°: ${k.axisLabel(d.axis)}`);
  const dz = k.DANGER.filter((x) => E.danger.has(x.key));
  if (dz.length) { lines.push('', '## Red flag'); dz.forEach((x) => lines.push(`- **${x.label}**: ${x.act}`)); }
  if (E.ai) {
    lines.push('', '## Draf AI (pembanding)', `- ${E.ai.kesimpulan}`);
    E.ai.temuan.forEach((t) => lines.push(`- ${t.lead ? t.lead + ': ' : ''}${t.label}`));
    if (E.ai.diferensial.length) lines.push(`- Diferensial: ${E.ai.diferensial.join('; ')}`);
  }
  const plain = exportCanvas();
  const images = [{ caption: 'EKG' }];
  const media = [{ blob: await toBlob(plain), thumb: await thumbOf(plain), name: 'ekg.jpg' }];
  let body = `![EKG](svg:0)\n\n${lines.join('\n')}`;
  if (E.ai?.temuan.some((t) => t.box)) {
    const ann = exportCanvas({ withAi: true });
    images.push({ caption: 'EKG dengan temuan AI' });
    media.push({ blob: await toBlob(ann), thumb: await thumbOf(ann), name: 'ekg-temuan-ai.jpg' });
    body = body.replace('## Draf AI (pembanding)', '## Draf AI (pembanding)\n![EKG dengan temuan AI](svg:1)');
  }
  const judul = dz.length ? `EKG: ${dz.map((x) => x.label).join(', ')}` : `EKG ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  state.draft = { type: 'kasus', title: judul, body, tags: ['ekg'], stase: 'Kardiologi', sources: [], images, inlineMedia: media };
  location.hash = '#/baru/kasus';
}

// ---------- Contoh EKG (sintetis) untuk mencoba alat ----------
// Irama sinus 75/menit, elevasi ST V1–V4 dengan depresi resiprokal inferior. Hanya ilustrasi, bukan rekaman pasien.
function sampleEcg() {
  const pxmm = 8;
  const wMm = 260, hMm = 190;
  const c = document.createElement('canvas');
  c.width = wMm * pxmm; c.height = hMm * pxmm;
  const g = c.getContext('2d');
  g.fillStyle = '#FFF8F6'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i <= wMm; i++) { g.strokeStyle = i % 5 ? '#F6C9C4' : '#E58C84'; g.lineWidth = i % 5 ? 1 : 1.6; g.beginPath(); g.moveTo(i * pxmm + .5, 0); g.lineTo(i * pxmm + .5, c.height); g.stroke(); }
  for (let j = 0; j <= hMm; j++) { g.strokeStyle = j % 5 ? '#F6C9C4' : '#E58C84'; g.lineWidth = j % 5 ? 1 : 1.6; g.beginPath(); g.moveTo(0, j * pxmm + .5); g.lineTo(c.width, j * pxmm + .5); g.stroke(); }
  g.fillStyle = '#222'; g.font = `${pxmm * 3.2}px sans-serif`;
  g.fillText('Nama: CONTOH SINTETIS   No. RM: 000000   25 mm/s  10 mm/mV', pxmm * 6, pxmm * 6);
  // Amplitudo (mm): [P, Q, R, S, ST, T]
  const L = {
    I: [1, -0.5, 7, -1, 0, 2], II: [1.5, -0.5, 10, -1.5, -1, 1.5], III: [0.5, -0.5, 5, -2, -1.5, -1], aVR: [-1, 0, -1, -7, 0.5, -1.5],
    aVL: [0.5, -0.5, 4, -1, 0.5, 1], aVF: [1, -0.5, 7, -1.5, -1.2, 0.5], V1: [0.5, 0, 2, -9, 3, 4], V2: [1, 0, 3, -12, 4, 6],
    V3: [1, 0, 6, -8, 3.5, 6], V4: [1, -1, 12, -4, 2.5, 5], V5: [1, -1, 13, -2, 0.5, 3], V6: [1, -1, 10, -1, 0, 2],
  };
  const beat = (x0, y0, a) => {
    // waktu dalam mm (25 mm/s): P 0–2.5, PR 4, QRS 4–6.25, ST –9.5, T 9.5–14
    const pts = [[0, 0], [0.4, 0], [1.25, a[0]], [2.5, 0], [4, 0], [4.4, a[1]], [5, a[2]], [5.7, a[3]], [6.25, a[4]], [9.5, a[4] + (a[5] - a[4]) * 0.15], [11.75, a[5]], [14, 0], [20, 0]];
    pts.forEach(([t, v], i) => { const x = x0 + t * pxmm, y = y0 - v * pxmm; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  };
  g.strokeStyle = '#111'; g.lineWidth = 2.2; g.lineJoin = 'round';
  const grid = [['I', 'aVR', 'V1', 'V4'], ['II', 'aVL', 'V2', 'V5'], ['III', 'aVF', 'V3', 'V6']];
  grid.forEach((row, r) => row.forEach((lead, col) => {
    const x0 = 10 * pxmm + col * 62.5 * pxmm, y0 = (36 + r * 38) * pxmm;
    g.beginPath(); g.moveTo(x0, y0);
    for (let b = 0; b < 3; b++) beat(x0 + b * 20 * pxmm, y0, L[lead]);
    g.stroke();
    g.fillStyle = '#111'; g.font = `700 ${pxmm * 3}px sans-serif`; g.fillText(lead, x0, y0 - 12 * pxmm);
  }));
  // Strip ritme lead II
  const y0 = 160 * pxmm, x0 = 10 * pxmm;
  g.beginPath(); g.moveTo(x0, y0);
  for (let b = 0; b < 12; b++) beat(x0 + b * 20 * pxmm, y0, L.II);
  g.stroke();
  g.fillText('II', x0, y0 - 12 * pxmm);
  // Pulsa kalibrasi 10 mm
  g.beginPath(); g.moveTo(3 * pxmm, y0); g.lineTo(4 * pxmm, y0); g.lineTo(4 * pxmm, y0 - 10 * pxmm); g.lineTo(9 * pxmm, y0 - 10 * pxmm); g.lineTo(9 * pxmm, y0); g.stroke();
  return c;
}
