// Pembaca foto toraks (CXR): foto, tutup identitas, baca sistematis RIPE + ABCDE dengan pengukur CTR,
// red flag, kesimpulan otomatis, dan draf AI (Gemini). Alat belajar dan second opinion, bukan dasar keputusan klinis.
import { db } from './db.js';
import * as tanya from './tanya.js';
import { icon } from './icons.js';
import { STASE, esc, releaseUrls, state, toast, view } from './core.js';
import { tanyaKeys } from './tanyaui.js';
import { burnRedactions, canvasToBlob, fileToCanvas, mountRedact, pdfToCanvas, thumbOf } from './imgtools.js';
import * as k from './cxrcalc.js';

const STEPS = ['Foto', 'Identitas', 'Baca'];
const FILTERS = [['n', 'Normal', ''], ['k', 'Kontras', 'contrast(1.6) brightness(.95)'], ['i', 'Negatif', 'invert(1)']];

let C = fresh();
function fresh() {
  return {
    step: 1, src: null, redact: [], zoom: 1, filter: 'n', ctrMode: false, ctrLines: null, source: null,
    tech: {}, trakea: '', finds: {}, zones: {}, med: '', batas: '', many: new Set(), lungChecked: false,
    danger: new Set(), ai: null, aiBusy: false, aiErr: '', showAi: true, kesimpulan: '', kesimpulanEdited: false,
  };
}
const fmt = (x) => String(x).replace('.', ',');

export function renderCxr() {
  releaseUrls();
  const started = !!C.src;
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali ke Alat" title="Kembali">${icon('back')}</a><span class="grow title">Pembaca CXR</span>${started ? '<button type="button" class="btn small ghost" id="cx-new">Mulai baru</button>' : ''}</div>
    <div class="ekg cxr">
      ${started ? stepperHtml() : ''}
      <div id="cx-body"></div>
    </div>`;
  view().querySelector('#cx-new')?.addEventListener('click', () => {
    if (!confirm('Hapus foto ini dan mulai dari awal?')) return;
    C = fresh();
    renderCxr();
  });
  view().querySelectorAll('.ekg-steps button[data-step]').forEach((b) => (b.onclick = () => { C.step = +b.dataset.step; renderCxr(); }));
  const body = view().querySelector('#cx-body');
  if (!started || C.step === 1) return renderStart(body);
  if (C.step === 2) return renderRedact(body);
  return renderBaca(body);
}

function stepperHtml() {
  return `<ol class="ekg-steps cx-steps" aria-label="Langkah">${STEPS.map((s, i) => {
    const n = i + 1;
    return `<li><button type="button" data-step="${n}" ${C.step === n ? 'aria-current="step"' : ''}><span class="n">${n}</span><span>${s}</span></button></li>`;
  }).join('')}</ol>`;
}

// ---------- Langkah 1: foto ----------
function renderStart(body) {
  body.innerHTML = `
    <section class="ekg-intro">
      <div class="ekg-hero cx-hero" aria-hidden="true">${icon('lungs')}</div>
      <h2>Baca foto toraks sistematis</h2>
      <p>Foto film atau layar PACS, tutup identitas, lalu baca urut RIPE dan ABCDE. Ukur CTR langsung di gambar dan minta draf AI sebagai pembanding.</p>
      <div class="ekg-pick">
        <label class="btn"><input type="file" accept="image/*" capture="environment" id="cx-cam" hidden>${icon('camera')} Foto CXR</label>
        <label class="btn ghost"><input type="file" accept="image/*,application/pdf" id="cx-file" hidden>Pilih gambar atau PDF</label>
      </div>
      <a class="linkbtn" href="#/tebak-cxr">Latihan baca: Tebak CXR</a>
      <ul class="ekg-tips">
        <li>Foto tegak lurus ke layar atau film di depan lampu baca, tanpa pantulan.</li>
        <li>Masukkan seluruh toraks: apeks, kedua sudut kostofrenikus, dan dinding dada.</li>
        <li>Identitas pasien ditutup di langkah 2 sebelum apa pun dikirim ke AI.</li>
      </ul>
      <p class="ekg-safe">Alat belajar dan second opinion. Bukan dasar keputusan klinis: konfirmasi ke senior atau ekspertise radiologi.</p>
    </section>`;
  const onFile = async (f) => {
    if (!f) return;
    try {
      toast('Memuat…', 1500);
      const canvas = f.type === 'application/pdf' ? await pdfToCanvas(f, 2400) : await fileToCanvas(f, 2400);
      C = { ...fresh(), src: canvas, step: 2 };
      renderCxr();
    } catch (e) {
      toast('Gambar tidak bisa dibaca: ' + (e?.message || e), 5000);
    }
  };
  body.querySelector('#cx-cam').onchange = (e) => onFile(e.target.files[0]);
  body.querySelector('#cx-file').onchange = (e) => onFile(e.target.files[0]);
}

// Dari Tebak CXR: gambar latihan tanpa identitas, langsung ke langkah baca.
export function openCxrCanvas(canvas, source) {
  C = { ...fresh(), src: canvas, step: 3, source };
  location.hash = '#/alat/cxr';
}

// ---------- Langkah 2: tutup identitas ----------
function renderRedact(body) {
  body.innerHTML = `
    <p class="ekg-help"><b>Tutup identitas pasien.</b> Seret di atas nama, No. RM, tanggal lahir, atau nama RS untuk menutupnya dengan kotak hitam. Ketuk kotak untuk menghapusnya.</p>
    <div class="ekg-quad cx-dark"><div class="ekg-stage drawing" id="r-stage"></div></div>
    <div class="ekg-actions">
      <button type="button" class="btn ghost small" id="r-top">Tutup pita atas</button>
      <button type="button" class="btn ghost small" id="r-bot">Tutup pita bawah</button>
      <span class="grow"></span>
      <button type="button" class="btn" id="r-go">Lanjut baca</button>
    </div>`;
  const c = C.src;
  c.className = 'ekg-canvas';
  const draw = mountRedact(body.querySelector('#r-stage'), c, C.redact);
  body.querySelector('#r-top').onclick = () => { C.redact.push({ x: 0, y: 0, w: c.width, h: c.height * 0.08 }); draw(); };
  body.querySelector('#r-bot').onclick = () => { C.redact.push({ x: 0, y: c.height * 0.92, w: c.width, h: c.height * 0.08 }); draw(); };
  body.querySelector('#r-go').onclick = () => { C.step = 3; renderCxr(); };
}

// ---------- Langkah 3: baca ----------
const seg = (g, label, opts, cur) => `<div class="cx-seg" role="group" aria-label="${esc(label)}">${opts.map(([v, l]) => `<button type="button" data-g="${g}" data-v="${v}" aria-pressed="${cur === v}">${esc(l)}</button>`).join('')}</div>`;
const SIDES = [['ka', 'Kanan'], ['ki', 'Kiri'], ['bi', 'Bilateral']];
const ZONES = [['atas', 'Atas'], ['tengah', 'Tengah'], ['bawah', 'Bawah']];
const chk = (attr, key, label, on, sub = '') => `<label class="kc-opt kc-chk"><input type="checkbox" ${attr}="${key}" ${on ? 'checked' : ''}><span class="grow">${esc(label)}${sub ? `<small class="cx-sub">${esc(sub)}</small>` : ''}</span></label>`;

function renderBaca(body) {
  body.innerHTML = `
    ${C.source ? `<p class="ekg-help">Gambar latihan: ${esc(C.source)}</p>` : ''}
    <div class="ekg-tools">
      <div class="seg" role="group" aria-label="Perbesar">
        <button type="button" class="iconbtn" data-zoom="-1" aria-label="Perkecil">−</button>
        <span class="zoomv">${C.zoom}×</span>
        <button type="button" class="iconbtn" data-zoom="1" aria-label="Perbesar">+</button>
      </div>
      ${seg('filter', 'Tampilan', FILTERS.map(([v, l]) => [v, l]), C.filter)}
      <label class="ekg-tog"><input type="checkbox" id="cx-ctr" ${C.ctrMode ? 'checked' : ''}> Ukur CTR</label>
      ${C.ai?.temuan.some((t) => t.box) ? `<label class="ekg-tog"><input type="checkbox" id="cx-showai" ${C.showAi ? 'checked' : ''}> Kotak AI</label>` : ''}
    </div>
    <p class="ekg-help cx-ctr-help ${C.ctrMode ? '' : 'hidden'}">Geser garis hijau ke batas jantung terlebar kanan-kiri, garis biru ke batas dalam iga terlebar kanan-kiri.</p>
    <div class="ekg-view cx-dark" id="v-view"><div class="ekg-stage" id="v-stage"></div></div>
    ${C.ctrMode ? `<div class="cx-nudge" role="group" aria-label="Geser garis CTR">
      <select id="cx-line" aria-label="Garis"><option value="t1">Toraks kanan</option><option value="j1">Jantung kanan</option><option value="j2">Jantung kiri</option><option value="t2">Toraks kiri</option></select>
      <button type="button" class="iconbtn" data-nudge="-1" aria-label="Geser ke kiri">${icon('back')}</button>
      <button type="button" class="iconbtn cx-flip" data-nudge="1" aria-label="Geser ke kanan">${icon('back')}</button>
      <span class="grow"></span><span id="cx-ctrval" class="cx-ctrval" aria-live="polite"></span>
    </div>` : ''}

    <section class="ekg-card"><h3><span class="n">1</span>Teknik (RIPE)</h3>
      ${k.TECH.map((t) => `<div class="cx-item"><div class="cx-lbl"><b>${t.label}</b>${t.hint ? `<small>${esc(t.hint)}</small>` : ''}</div>${seg('tech.' + t.key, t.label, t.opts, C.tech[t.key])}</div>`).join('')}
    </section>
    <section class="ekg-card"><h3><span class="n">A</span>Jalan napas</h3>
      <div class="cx-item"><div class="cx-lbl"><b>Trakea</b><small>Terdorong menjauh: tension pneumotoraks, efusi masif. Tertarik mendekat: kolaps, fibrosis, pneumonektomi.</small></div>${seg('trakea', 'Trakea', k.TRAKEA, C.trakea)}</div>
    </section>
    <section class="ekg-card"><h3><span class="n">B</span>Paru dan pleura</h3>
      <p class="ekg-help">Bandingkan kanan dan kiri per zona. Lihat juga apeks, di balik jantung, dan di bawah kubah diafragma.</p>
      ${k.FINDS.map((f) => `<div class="cx-item"><div class="cx-lbl"><b>${f.label}</b><small>${esc(f.hint)}</small></div>
        ${seg('find.' + f.key, f.label, SIDES, C.finds[f.key])}
        ${f.zone ? `<div class="cx-zone ${C.finds[f.key] ? '' : 'hidden'}" id="cx-zone-${f.key}">${seg('zone.' + f.key, 'Zona ' + f.label, ZONES, C.zones[f.key])}</div>` : ''}</div>`).join('')}
      ${chk('data-lung', 'ok', 'Paru dan pleura sudah kuperiksa', C.lungChecked, 'Centang bila tidak ada temuan, agar kesimpulan menyebut paru normal.')}
    </section>
    <section class="ekg-card"><h3><span class="n">C</span>Jantung dan mediastinum</h3>
      <div class="cx-item"><div class="cx-lbl"><b>CTR</b><small>Aktifkan "Ukur CTR" di atas gambar. Hanya sahih pada PA tegak.</small></div><div id="cx-ctrcard" class="cx-ctrcard"></div></div>
      <div class="cx-item"><div class="cx-lbl"><b>Mediastinum</b><small>Melebar > 8 cm pada PA: pikirkan diseksi aorta, trauma, massa.</small></div>${seg('med', 'Mediastinum', k.MEDIASTINUM, C.med)}</div>
      <div class="cx-item"><div class="cx-lbl"><b>Batas jantung</b><small>Kabur kanan: lobus tengah kanan. Kabur kiri: lingula.</small></div>${seg('batas', 'Batas jantung', k.BATAS, C.batas)}</div>
    </section>
    <section class="ekg-card"><h3><span class="n">D</span>Diafragma</h3>
      ${k.DIAF.map((d) => chk('data-many', d.key, d.label, C.many.has(d.key))).join('')}
    </section>
    <section class="ekg-card"><h3><span class="n">E</span>Lainnya: tulang, jaringan lunak, alat</h3>
      ${k.LAIN.map((d) => chk('data-many', d.key, d.label, C.many.has(d.key), d.check ? `Cek: ${d.check}.` : '')).join('')}
    </section>
    <section class="ekg-card" id="cx-danger"></section>
    <section class="ekg-card"><h3><span class="tile ch-ecg" aria-hidden="true">${icon('filetext')}</span>Kesimpulan</h3>
      <textarea class="ekg-kes" id="cx-kes" rows="5" aria-label="Kesimpulan"></textarea>
      <div class="ekg-actions"><button type="button" class="btn ghost small" id="cx-reset-kes">Susun ulang dari isian</button><span class="grow"></span><button type="button" class="btn" id="cx-save">${icon('filetext')} Simpan sebagai catatan</button></div>
    </section>
    <section class="ekg-card" id="cx-ai"></section>`;

  bindViewer(body);
  body.querySelectorAll('[data-zoom]').forEach((b) => (b.onclick = () => { C.zoom = Math.max(1, Math.min(4, C.zoom + +b.dataset.zoom)); keepScroll(renderCxr); }));
  body.querySelector('#cx-ctr').onchange = (e) => {
    C.ctrMode = e.target.checked;
    if (C.ctrMode && !C.ctrLines) { const w = C.src.width; C.ctrLines = { t1: w * 0.1, j1: w * 0.36, j2: w * 0.68, t2: w * 0.9 }; }
    keepScroll(renderCxr);
  };
  body.querySelector('#cx-showai')?.addEventListener('change', (e) => { C.showAi = e.target.checked; keepScroll(renderCxr); });

  body.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-g]');
    if (!b) return;
    const g = b.dataset.g, v = b.dataset.v;
    const cur = b.getAttribute('aria-pressed') === 'true';
    const nv = cur ? '' : v;
    if (g === 'filter') { C.filter = nv || 'n'; applyFilter(body); }
    else if (g.startsWith('tech.')) C.tech[g.slice(5)] = nv;
    else if (g.startsWith('find.')) {
      const key = g.slice(5);
      if (nv) C.finds[key] = nv; else { delete C.finds[key]; delete C.zones[key]; }
      body.querySelector(`#cx-zone-${key}`)?.classList.toggle('hidden', !nv);
    } else if (g.startsWith('zone.')) { if (nv) C.zones[g.slice(5)] = nv; else delete C.zones[g.slice(5)]; }
    else C[g] = nv;
    b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(g === 'filter' ? x.dataset.v === C.filter : x === b && !!nv)));
    refresh(body);
  });
  body.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.many) { t.checked ? C.many.add(t.dataset.many) : C.many.delete(t.dataset.many); refresh(body); }
    else if (t.dataset.lung) { C.lungChecked = t.checked; refresh(body); }
    else if (t.dataset.danger) { t.checked ? C.danger.add(t.dataset.danger) : C.danger.delete(t.dataset.danger); }
  });
  const kes = body.querySelector('#cx-kes');
  kes.addEventListener('input', () => { C.kesimpulan = kes.value; C.kesimpulanEdited = true; });
  body.querySelector('#cx-reset-kes').onclick = () => { C.kesimpulanEdited = false; refresh(body); };
  body.querySelector('#cx-save').onclick = () => saveAsNote().catch((e) => toast('Gagal menyimpan: ' + (e?.message || e), 5000));
  refresh(body);
  renderAiCard(body);
}

function keepScroll(fn) { const y = window.scrollY; fn(); window.scrollTo(0, y); }

function applyFilter(root) {
  const f = (FILTERS.find(([v]) => v === C.filter) || FILTERS[0])[2];
  const cv = root.querySelector('#v-stage canvas');
  if (cv) cv.style.filter = f;
}

function snapshot() {
  return { tech: C.tech, trakea: C.trakea, finds: C.finds, zones: C.zones, med: C.med, batas: C.batas, many: C.many, lungChecked: C.lungChecked || Object.keys(C.finds).length > 0, ctrLines: C.ctrMode ? C.ctrLines : null };
}

function refresh(root) {
  const s = snapshot();
  const r = k.ctr(s.ctrLines);
  const ctrTxt = r == null ? (C.ctrMode ? 'Garis belum pas: batas jantung harus di antara batas toraks.' : 'Belum diukur.') : `<b>${fmt(r)}</b> ${esc(k.ctrLabel(r, C.tech.proj))}`;
  const card = root.querySelector('#cx-ctrcard'); if (card) card.innerHTML = ctrTxt;
  const val = root.querySelector('#cx-ctrval'); if (val) val.innerHTML = C.ctrMode ? `CTR ${r == null ? '–' : `<b>${fmt(r)}</b>`}` : '';
  const sug = k.suggestedDanger(s);
  root.querySelector('#cx-danger').innerHTML = `<h3><span class="tile ch-alarm" aria-hidden="true">${icon('alert')}</span>Red flag</h3>
    <p class="ekg-help">Yang ditandai "disarankan" muncul dari isianmu. Centang yang memang kamu temukan.</p>
    ${k.DANGER.map((d) => `<label class="kc-opt kc-chk ${sug.has(d.key) ? 'cx-sug' : ''}"><input type="checkbox" data-danger="${d.key}" ${C.danger.has(d.key) ? 'checked' : ''}><span class="grow"><b>${esc(d.label)}</b>${sug.has(d.key) ? ' <span class="kc-badge bad">disarankan</span>' : ''}<small class="cx-sub">${esc(d.act)}</small></span></label>`).join('')}`;
  if (!C.kesimpulanEdited) {
    C.kesimpulan = k.composeKesimpulan(s);
    const kes = root.querySelector('#cx-kes'); if (kes) kes.value = C.kesimpulan;
  }
}

function bindViewer(root) {
  const stage = root.querySelector('#v-stage');
  const c = C.src;
  c.className = 'ekg-canvas';
  stage.style.width = `${C.zoom * 100}%`;
  stage.append(c);
  applyFilter(root);
  stage.insertAdjacentHTML('beforeend', `<svg class="ekg-ov" viewBox="0 0 ${c.width} ${c.height}" preserveAspectRatio="none"></svg>`);
  const svg = stage.querySelector('svg');
  const sw = Math.max(c.width, c.height) / 700;
  const draw = () => {
    let s = C.redact.map((r) => `<rect class="redact" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
    if (C.showAi && C.ai) {
      s += C.ai.temuan.filter((t) => t.box).map((t) => {
        const [y0, x0, y1, x1] = t.box.map((v, i) => v / 1000 * (i % 2 ? c.width : c.height));
        return `<g class="ai-box ${t.penting ? 'penting' : ''}"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" stroke-width="${sw * 1.6}"/><text x="${x0}" y="${Math.max(sw * 10, y0 - sw * 3)}" font-size="${sw * 11}" stroke-width="${sw * 3}">${esc(t.label)}</text></g>`;
      }).join('');
    }
    if (C.ctrMode && C.ctrLines) {
      const L = C.ctrLines;
      const y = c.height * 0.62;
      s += [['t1', 'cx-t'], ['j1', 'cx-j'], ['j2', 'cx-j'], ['t2', 'cx-t']].map(([key, cls]) => `<g class="cx-line ${cls}" data-key="${key}"><line x1="${L[key]}" y1="0" x2="${L[key]}" y2="${c.height}" stroke-width="${sw * 1.6}"/><rect class="knob" x="${L[key] - sw * 14}" y="${y - sw * 20}" width="${sw * 28}" height="${sw * 40}" rx="${sw * 8}"/><rect class="hit" x="${L[key] - sw * 18}" y="0" width="${sw * 36}" height="${c.height}"/></g>`).join('');
      s += `<line class="cx-span cx-t" x1="${L.t1}" y1="${y + sw * 40}" x2="${L.t2}" y2="${y + sw * 40}" stroke-width="${sw * 1.2}"/><line class="cx-span cx-j" x1="${L.j1}" y1="${y - sw * 40}" x2="${L.j2}" y2="${y - sw * 40}" stroke-width="${sw * 1.2}"/>`;
    }
    svg.innerHTML = s;
  };
  draw();
  if (!C.ctrMode) return;
  svg.style.touchAction = 'none';
  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.cx-line');
    if (!g) return;
    drag = g.dataset.key; svg.setPointerCapture(e.pointerId); e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const b = svg.getBoundingClientRect();
    C.ctrLines[drag] = Math.max(0, Math.min(c.width, (e.clientX - b.left) / b.width * c.width));
    draw(); refresh(root);
  });
  const end = () => { drag = null; };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  root.querySelectorAll('[data-nudge]').forEach((b) => (b.onclick = () => {
    const key = root.querySelector('#cx-line').value;
    C.ctrLines[key] = Math.max(0, Math.min(c.width, C.ctrLines[key] + +b.dataset.nudge * c.width * 0.005));
    draw(); refresh(root);
  }));
}

// ---------- AI ----------
function renderAiCard(root) {
  const box = root.querySelector('#cx-ai');
  const a = C.ai;
  box.innerHTML = `<h3><span class="tile ch-ai" aria-hidden="true">${icon('sparkles')}</span>Draf pembacaan AI</h3>
    ${a ? `
      <p class="ekg-ai-kes">${esc(a.kesimpulan || 'AI tidak memberi kesimpulan.')}</p>
      <p class="ekg-ai-meta">Keyakinan AI: <b>${esc(a.keyakinan || '–')}</b> · Kualitas gambar: ${esc(a.kualitas || '–')}</p>
      <dl class="cx-ai-dl">
        ${[['Teknik', a.teknik], ['Trakea', a.trakea], ['Paru dan pleura', a.paru_pleura], ['Jantung dan mediastinum', a.jantung_mediastinum + (a.ctr ? ` (CTR ±${fmt(a.ctr)})` : '')], ['Diafragma', a.diafragma], ['Lainnya', [a.lain, a.alat.join(', ')].filter(Boolean).join('; ')]].filter(([, v]) => v && v.trim()).map(([l, v]) => `<div><dt>${l}</dt><dd>${esc(v)}</dd></div>`).join('')}
      </dl>
      ${a.pola_bahaya.length ? `<p><b>Red flag menurut AI:</b> ${a.pola_bahaya.map(esc).join(', ')}</p>` : ''}
      ${a.diferensial.length ? `<p><b>Diferensial:</b> ${a.diferensial.map(esc).join('; ')}</p>` : ''}
      ${a.saran ? `<p><b>Saran:</b> ${esc(a.saran)}</p>` : ''}
      <button type="button" class="btn ghost small" id="ai-go">Minta ulang</button>`
    : `<p class="ekg-help">AI (Gemini) membaca gambar yang sudah ditutup identitasnya, ditambah pembacaanmu, lalu memberi draf sistematis dan kotak penanda di gambar. Hasilnya pembanding, bukan jawaban akhir.</p>
      <p class="ekg-help">Gambar dikirim ke Google. Pastikan identitas pasien tertutup. Layanan API gratis Google dapat memakai data kiriman untuk pengembangan produknya.</p>
      ${C.aiErr ? `<p class="ekg-err">${esc(C.aiErr)}</p>` : ''}
      <button type="button" class="btn" id="ai-go" ${C.aiBusy ? 'disabled' : ''}>${C.aiBusy ? 'Membaca…' : 'Minta pembacaan AI'}</button>`}`;
  box.querySelector('#ai-go')?.addEventListener('click', askAi);
}

async function askAi() {
  if (C.aiBusy) return;
  if (!navigator.onLine) { toast('Butuh internet untuk pembacaan AI'); return; }
  const keys = await tanyaKeys();
  if (!(keys.gemini || []).some(Boolean)) { C.aiErr = 'Butuh API key Gemini (Tab AI › Tanya AI › kunci). Hanya Gemini yang bisa membaca gambar.'; keepScroll(renderCxr); return; }
  C.aiBusy = true; C.aiErr = '';
  renderAiCard(view());
  try {
    const img = burnRedactions(C.src, C.redact, 1800).canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
    const mine = k.composeKesimpulan(snapshot());
    const r = await tanya.ask({
      keys: { gemini: keys.gemini, groq: [] },
      available: (await db.getMeta('tanyaModels')) || {},
      system: k.CXR_AI_SYSTEM,
      messages: [{ role: 'user', content: `Baca foto toraks ini secara sistematis.\nPembacaan koas: ${mine || 'belum ada'}.` }],
      images: [img],
    });
    if (r.imagesDropped) throw new Error('Model yang menjawab tidak bisa membaca gambar');
    C.ai = k.parseCxrAi(r.text);
    C.showAi = true;
  } catch (e) {
    C.aiErr = 'Pembacaan AI gagal: ' + (e?.message || e);
  } finally {
    C.aiBusy = false;
  }
  keepScroll(renderCxr);
}

// ---------- Simpan ----------
function annotated() {
  const { canvas: o } = burnRedactions(C.src, C.redact, 2400);
  const ctx = o.getContext('2d');
  const lw = Math.max(2, o.width / 500);
  ctx.font = `700 ${Math.round(lw * 7)}px sans-serif`;
  C.ai.temuan.filter((t) => t.box).forEach((t) => {
    const [y0, x0, y1, x1] = t.box.map((v, i) => v / 1000 * (i % 2 ? o.width : o.height));
    ctx.strokeStyle = t.penting ? '#EF4444' : '#22D3EE';
    ctx.lineWidth = lw;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.lineWidth = lw * 2; ctx.strokeStyle = '#000'; ctx.strokeText(t.label, x0, Math.max(lw * 7, y0 - lw));
    ctx.fillStyle = t.penting ? '#EF4444' : '#22D3EE'; ctx.fillText(t.label, x0, Math.max(lw * 7, y0 - lw));
  });
  return o;
}

async function saveAsNote() {
  const s = snapshot();
  const lines = ['## Kesimpulan', C.kesimpulan || k.composeKesimpulan(s), ''];
  const r = k.ctr(s.ctrLines);
  if (r != null) lines.push('## Pengukuran', `- CTR ${fmt(r)}: ${k.ctrLabel(r, C.tech.proj)}`, '');
  const dz = k.DANGER.filter((d) => C.danger.has(d.key));
  if (dz.length) { lines.push('## Red flag'); dz.forEach((d) => lines.push(`- **${d.label}**: ${d.act}`)); lines.push(''); }
  const alat = k.LAIN.filter((d) => d.check && C.many.has(d.key));
  if (alat.length) { lines.push('## Cek posisi alat'); alat.forEach((d) => lines.push(`- ${d.label}: ${d.check}`)); lines.push(''); }
  if (C.ai) {
    lines.push('## Draf AI (pembanding)', `- ${C.ai.kesimpulan}`);
    if (C.ai.diferensial.length) lines.push(`- Diferensial: ${C.ai.diferensial.join('; ')}`);
  }
  if (C.source) lines.push('', `Sumber gambar: ${C.source}`);
  const plain = burnRedactions(C.src, C.redact, 2400).canvas;
  const images = [{ caption: 'CXR' }];
  const media = [{ blob: await canvasToBlob(plain), thumb: await thumbOf(plain), name: 'cxr.jpg' }];
  let body = `![CXR](svg:0)\n\n${lines.join('\n')}`;
  if (C.ai?.temuan.some((t) => t.box)) {
    const ann = annotated();
    images.push({ caption: 'CXR dengan temuan AI' });
    media.push({ blob: await canvasToBlob(ann), thumb: await thumbOf(ann), name: 'cxr-temuan-ai.jpg' });
    body = body.replace('## Draf AI (pembanding)', '## Draf AI (pembanding)\n![CXR dengan temuan AI](svg:1)');
  }
  const judul = dz.length ? `CXR: ${dz.map((d) => d.label).join(', ')}` : `CXR ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  state.draft = { type: 'kasus', title: judul, body, tags: ['cxr'], stase: STASE.includes('Radiologi') ? 'Radiologi' : '', sources: [], images, inlineMedia: media };
  location.hash = '#/baru/kasus';
}
