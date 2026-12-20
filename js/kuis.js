// Kuis harian (pengulangan berjarak).
import { db } from './db.js';
import { icon } from './icons.js';
import * as tanya from './tanya.js';
import { $, esc, releaseUrls, state, view } from './core.js';
import { inlineHtml, judulEYD, kalimatPertama, pointLine, sectionsOf, visibleBody } from './render.js';
import { tandaiLatihan } from './latihan.js';
import { tanyaKeys } from './tanyaui.js';

// ---------- Kuis harian (0.22.0) ----------
// Kartu soal dibuat dari isi catatan tanpa internet: tiap baris bertanda tanya di bagian Pertanyaan penguji
// menjadi satu kartu (jawabannya baris sesudahnya), dan bagian penting lain ditanyakan sebagai
// "Apa <bagian> pada <judul>?". Jadwal ulang ala Leitner: Ingat naik kotak, Lupa kembali ke kotak 1.
const KUIS_KEY = 'ck-kuis';
const KUIS_JEDA = [1, 3, 7, 14, 30]; // hari per kotak
const KUIS_PER_SESI = 3;
const KUIS_BAGIAN = /^(definisi|pengertian|etiologi|faktor risiko|patofisiologi|gejala|manifestasi|diagnosis|kriteria|pemeriksaan penunjang|tatalaksana|terapi|penatalaksanaan|komplikasi|red flag|tanda bahaya|dosis|indikasi|kontraindikasi|efek samping|klasifikasi|prognosis)/i;
const HARI = 86400000;
function loadKuis() { try { return JSON.parse(localStorage.getItem(KUIS_KEY) || '{}'); } catch { return {}; } }
function saveKuis(d) { try { localStorage.setItem(KUIS_KEY, JSON.stringify(d)); } catch { /* penyimpanan diblokir */ } }

// Jawaban pendek: satu poin, dipotong di batas kata agar muat sebagai pilihan ganda.
const pendek = (t, max = 80) => (t.length <= max ? t : t.slice(0, t.lastIndexOf(' ', max) > 40 ? t.lastIndexOf(' ', max) : max) + '…');
// Topik singkat dari judul panjang: bagian sebelum titik dua, kurung, atau tanda pisah.
const judulPendek = (t) => judulEYD((t || 'catatan ini').split(/\s*[:(–—]\s*|\s+-\s+/)[0].trim() || t);
// Pilihan jawaban bersih: tanpa label "Sesuatu:" di depan dan tanpa sitasi "(Penulis 2018)".
const besarAwal = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const bersihPilihan = (t) => {
  let x = t.replace(/\s*\((?=[^()]*\b(?:19|20)\d\d\b)[^()]*\)/g, '').replace(/\*\*/g, '').trim();
  const m = x.match(/^([^:]{2,40}?):\s+(\S.{19,})$/);
  if (m && !/^(langkah|tahap|step|fase)\b|\d/i.test(m[1])) x = m[2];
  x = kalimatPertama(x);
  return x.length > 160 ? '' : besarAwal(x);
};
function kartuDari(n) {
  const out = [];
  const judul = judulPendek(n.title);
  for (const sec of sectionsOf(n.body, n.type)) {
    const t = sec.title.replace(/\*\*/g, '');
    const baris = sec.lines.map(pointLine).filter(Boolean);
    if (!t || !baris.length) continue;
    if (/pertanyaan penguji/i.test(t)) {
      baris.forEach((l, i) => {
        const j = baris[i + 1];
        if (/\?\s*$/.test(l) && j && !/\?\s*$/.test(j) && bersihPilihan(j)) out.push({ id: `${n.id}|${sec.key}|${l.slice(0, 40)}`, note: n.id, key: sec.key, grup: 'penguji', stase: n.stase, judul, tanya: l, jawab: bersihPilihan(j), jelas: j });
      });
    } else if (KUIS_BAGIAN.test(t)) {
      const grup = t.toLowerCase().match(KUIS_BAGIAN)[1];
      const jawab = bersihPilihan(baris[0]);
      if (jawab.length >= 8) out.push({ id: `${n.id}|${sec.key}`, note: n.id, key: sec.key, grup, stase: n.stase, judul, tanya: `${judulEYD(grup)} ${judul}?`, jawab, jelas: baris.slice(0, 3).join(' ') });
    }
  }
  return out;
}
const acak = (a) => a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((x) => x[1]);
// Pilihan pengecoh: jawaban kartu sejenis dari catatan lain, lalu bagian lain dari catatan yang sama.
function pilihanUntuk(k, semua) {
  const beda = (x) => x.jawab !== k.jawab;
  // Hanya bagian sejenis dari catatan lain; yang satu stase didahulukan agar tidak mudah dicoret.
  const sejenis = semua.filter((x) => x.grup === k.grup && x.note !== k.note && beda(x));
  const pool = [...acak(sejenis.filter((x) => k.stase && x.stase === k.stase)), ...acak(sejenis.filter((x) => !k.stase || x.stase !== k.stase))];
  const cecoh = [...new Set(pool.map((x) => x.jawab))].slice(0, 3);
  return cecoh.length >= 2 ? acak([k.jawab, ...cecoh]) : null;
}
function sesiKuis() {
  const data = loadKuis(), now = Date.now();
  const semua = [...state.notes.values()].filter((n) => !n.quick).flatMap(kartuDari);
  const jatuh = semua.filter((k) => data[k.id] && data[k.id].due <= now).sort((a, b) => data[a.id].due - data[b.id].due);
  const baru = acak(semua.filter((k) => !data[k.id]));
  const kartu = [];
  for (const k of [...jatuh, ...baru]) {
    if (kartu.length >= KUIS_PER_SESI) break;
    const pilihan = pilihanUntuk(k, semua);
    if (pilihan) kartu.push({ ...k, pilihan, benarIdx: pilihan.indexOf(k.jawab), alasan: [] });
  }
  return { kartu, jatuh: jatuh.length };
}
function nilaiKartu(id, ingat) {
  const data = loadKuis();
  const box = ingat ? Math.min((data[id]?.box || 0) + 1, KUIS_JEDA.length) : 1;
  data[id] = { box, due: Date.now() + KUIS_JEDA[box - 1] * HARI - HARI / 4 };
  saveKuis(data);
}

// Soal pilihan ganda buatan Tanya AI dari catatan sendiri: kasus singkat, 4 pilihan utuh, penjelasan per pilihan.
const KUIS_AI_SISTEM = `Kamu penyusun soal UKMPPD untuk koas di Indonesia. Buat soal HANYA dari isi catatan yang diberikan; jangan menambah fakta yang tidak ada di catatan.
Balas HANYA JSON valid tanpa teks lain, bentuk: {"soal":[{"id":"<id catatan>","bagian":"<judul bagian sumber persis>","tanya":"<kasus singkat 1-2 kalimat lalu pertanyaan, maks 260 karakter>","pilihan":["A","B","C","D"],"benar":<0-3>,"jelas":"<kenapa jawaban benar, 1-2 kalimat>","alasan":["<1 kalimat kenapa pilihan ini benar/salah>","…","…","…"]}]}
Aturan: tepat 4 pilihan, masing-masing kalimat utuh maks 90 karakter, sejenis dan masuk akal (pengecoh = kesalahan umum koas), tanpa "semua benar". Posisi jawaban benar diacak. Bahasa Indonesia baku.`;
function kuisAiId(note, bagian) {
  const sec = sectionsOf(note.body, note.type).find((x) => x.title && x.title.replace(/\*\*/g, '').toLowerCase().trim() === String(bagian || '').toLowerCase().trim());
  return { key: sec?.key || '', id: `${note.id}|${sec?.key || 'ai'}` };
}
async function soalAi() {
  if (!navigator.onLine) return null;
  const keys = await tanyaKeys();
  if (![...(keys.gemini || []), ...(keys.groq || [])].some(Boolean)) return null;
  const data = loadKuis(), now = Date.now();
  const notes = [...state.notes.values()].filter((n) => !n.quick && visibleBody(n.body, n.type).length > 300);
  if (!notes.length) return null;
  const skor = (n) => Object.entries(data).some(([id, v]) => id.startsWith(n.id + '|') && v.due <= now) ? 0 : 1 + Math.random();
  const pilih = notes.sort((a, b) => skor(a) - skor(b)).slice(0, KUIS_PER_SESI);
  const isi = pilih.map((n) => `### id: ${n.id}\nJudul: ${n.title}\n${visibleBody(n.body, n.type).slice(0, 3500)}`).join('\n\n');
  const r = await tanya.ask({ keys, available: (await db.getMeta('tanyaModels')) || {}, system: KUIS_AI_SISTEM,
    messages: [{ role: 'user', content: `Buat ${pilih.length} soal, satu per catatan, dari bagian klinis yang paling penting (diagnosis, tatalaksana, red flag, dosis).\n\n${isi}` }] });
  const m = r.text.match(/\{[\s\S]*\}/);
  const arr = JSON.parse(m ? m[0] : r.text).soal || [];
  const out = [];
  for (const q of arr) {
    const n = state.notes.get(q.id);
    if (!n || !Array.isArray(q.pilihan) || q.pilihan.length !== 4 || !(q.benar >= 0 && q.benar < 4) || !q.tanya) continue;
    const { key, id } = kuisAiId(n, q.bagian);
    out.push({ id, note: n.id, key, judul: judulPendek(n.title), tanya: String(q.tanya), pilihan: q.pilihan.map(String), benarIdx: q.benar,
      jelas: String(q.jelas || ''), alasan: Array.isArray(q.alasan) ? q.alasan.map(String) : [], ai: true });
  }
  return out.length ? out : null;
}

// Sesi disimpan di memori dan sessionStorage agar tidak hilang saat membuka catatan lalu kembali.
const KUIS_SESI = 'ck-kuis-sesi';
function simpanSesi(sesi) { state.kuisSesi = sesi; try { sessionStorage.setItem(KUIS_SESI, JSON.stringify(sesi)); } catch { /* diblokir */ } }
function ambilSesi() {
  if (state.kuisSesi) return state.kuisSesi;
  try { return JSON.parse(sessionStorage.getItem(KUIS_SESI) || 'null'); } catch { return null; }
}
function hapusSesi() { state.kuisSesi = null; try { sessionStorage.removeItem(KUIS_SESI); } catch { /* diblokir */ } }

async function renderKuis(baru = false) {
  releaseUrls();
  view().innerHTML = `<div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Kuis</span></div><div id="kuis" class="kuis"></div>`;
  let sesi = ambilSesi();
  if (sesi && baru && sesi.selesai) sesi = null;
  if (!sesi) {
    $('#kuis').innerHTML = `<div class="kuis-panel kuis-muat"><div class="kuis-ikon">${icon('brain')}</div><p>Menyusun soal dari catatanmu…</p></div>`;
    let kartu = null, sumber = 'ai', galat = '';
    try { kartu = await soalAi(); } catch (e) { galat = e.message; }
    if (!kartu) { kartu = sesiKuis().kartu; sumber = 'offline'; }
    sesi = { kartu, sumber, galat, i: 0, benar: 0, beruntun: 0, terbaik: 0, hasil: [], dijawab: null };
    simpanSesi(sesi);
  }
  if (!$('#kuis')) return;
  const HURUF = 'ABCD';
  const getar = (ms) => { try { navigator.vibrate?.(ms); } catch { /* tidak didukung */ } };
  const keCatatan = (note, key) => { simpanSesi(sesi); state.anchor = key; location.hash = '#/catatan/' + note; };
  const { kartu } = sesi;
  const peta = () => `<div class="peta" aria-label="Kemajuan">${kartu.map((_, j) => `<span class="${sesi.hasil[j] === true ? 'ok' : sesi.hasil[j] === false ? 'x' : j === sesi.i ? 'aktif' : ''}">${j + 1}</span>`).join('')}</div>`;
  const tampil = () => {
    const el = $('#kuis');
    if (!el) return;
    if (!kartu.length) {
      hapusSesi();
      el.innerHTML = `<div class="kuis-panel kuis-kosong"><div class="kuis-ikon">${icon('folder')}</div><h2>Belum ada soal</h2><p>Tambah beberapa catatan dengan bagian Definisi, Tatalaksana, atau Red flag. Dengan API key Tanya AI, soal kasus dibuat otomatis dari catatanmu.</p><a class="kuis-btn" href="#/">Kembali</a></div>`;
      return;
    }
    if (sesi.i >= kartu.length) {
      if (!sesi.selesai) tandaiLatihan('kuis');
      sesi.selesai = true; simpanSesi(sesi);
      const { benar } = sesi, sempurna = benar === kartu.length;
      const salah = kartu.filter((_, j) => sesi.hasil[j] === false);
      el.innerHTML = `<div class="kuis-panel kuis-akhir">
        <div class="kuis-ikon">${icon(sempurna ? 'trophy' : benar ? 'trendup' : 'read')}</div>
        <div class="kuis-skor-besar"><b>${benar}</b>/${kartu.length}</div>
        <p class="kuis-pesan">${sempurna ? 'Sempurna! Siap ditanya dokter pembimbing.' : benar ? 'Lumayan. Yang salah muncul lagi besok.' : 'Tidak apa-apa, ini justru bagian yang perlu dibaca.'}</p>
        ${sesi.terbaik > 1 ? `<p class="kuis-streak">${icon('flame')} Beruntun terbaik: ${sesi.terbaik}</p>` : ''}
        ${salah.length ? `<div class="kuis-ulang"><h3>Baca ulang 1 menit</h3>${salah.map((k) => `<button type="button" class="kuis-ulang-item" data-note="${esc(k.note)}" data-sec="${esc(k.key)}"><span>${inlineHtml(k.pilihan[k.benarIdx])}</span><small>${esc(k.judul)} ›</small></button>`).join('')}</div>` : ''}
        <div class="kuis-aksi"><button type="button" class="kuis-btn ghost" id="k-lagi">Sesi baru</button><a class="kuis-btn" href="#/" id="k-done">Selesai</a></div></div>`;
      el.querySelectorAll('[data-note]').forEach((b) => (b.onclick = () => keCatatan(b.dataset.note, b.dataset.sec)));
      $('#k-lagi').onclick = () => { hapusSesi(); renderKuis(true); };
      $('#k-done').onclick = hapusSesi;
      return;
    }
    const k = kartu[sesi.i];
    el.innerHTML = `<div class="kuis-panel">
      <div class="kuis-atas"><span class="kuis-no">Soal ${sesi.i + 1} dari ${kartu.length}${sesi.sumber === 'ai' ? ', dibuat AI' : ''}</span><span class="kuis-api${sesi.beruntun > 1 ? '' : ' hidden'}">${icon('flame')} ${sesi.beruntun}</span></div>
      ${peta()}
      <div class="kuis-asal">${esc(k.judul)}</div>
      <h2 class="kuis-tanya${k.ai ? ' kasus' : ''}">${inlineHtml(k.tanya)}</h2>
      <div class="kuis-pilih" role="group" aria-label="Pilihan jawaban">${k.pilihan.map((p, j) => `<button type="button" class="opsi" data-i="${j}"><span class="huruf">${HURUF[j]}</span><span class="isi-opsi"><span class="nama">${inlineHtml(p)}</span><span class="alasan-opsi hidden">${inlineHtml(k.alasan[j] || '')}</span></span></button>`).join('')}</div>
      <div class="kuis-umpan" aria-live="polite"></div>
      <p class="kuis-petunjuk">Ketuk jawaban, atau tekan A–D di papan ketik.</p></div>`;
    const tandai = (pilihanIdx) => {
      const ok = pilihanIdx === k.benarIdx;
      el.querySelectorAll('.opsi').forEach((x, j) => {
        x.disabled = true;
        if (j === k.benarIdx) x.classList.add('benar');
        else if (j === pilihanIdx) x.classList.add('salah');
        else x.classList.add('redup');
        const al = x.querySelector('.alasan-opsi');
        if (al.textContent.trim() && (j === k.benarIdx || j === pilihanIdx)) al.classList.remove('hidden');
      });
      el.querySelector('.kuis-petunjuk')?.remove();
      el.querySelector('.kuis-umpan').innerHTML = `<div class="umpan ${ok ? 'ok' : 'x'}"><b>${ok ? ['Tepat!', 'Benar!', 'Mantap!'][sesi.i % 3] : 'Belum tepat.'}</b>${ok ? (sesi.beruntun > 1 ? ` ${sesi.beruntun} kali beruntun.` : '') : ` Jawabannya <b>${HURUF[k.benarIdx]}</b>.`}
        ${k.jelas ? `<p class="umpan-jelas">${inlineHtml(k.jelas)}</p>` : ''}</div>
        <div class="kuis-aksi"><button type="button" class="kuis-btn ghost" id="k-buka">Lihat catatan</button><button type="button" class="kuis-btn" id="k-next">${sesi.i + 1 < kartu.length ? 'Lanjut' : 'Lihat hasil'}</button></div>`;
      $('#k-buka').onclick = () => keCatatan(k.note, k.key);
      $('#k-next').onclick = () => { sesi.i++; sesi.dijawab = null; simpanSesi(sesi); tampil(); };
      $('#k-next').focus({ preventScroll: true });
      el.querySelector('.kuis-umpan').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    const pilih = (b) => {
      if (!b || b.disabled) return;
      const j = Number(b.dataset.i), ok = j === k.benarIdx;
      sesi.hasil[sesi.i] = ok; sesi.dijawab = j;
      nilaiKartu(k.id, ok);
      if (ok) { sesi.benar++; sesi.beruntun++; sesi.terbaik = Math.max(sesi.terbaik, sesi.beruntun); getar(15); }
      else { sesi.beruntun = 0; getar([30, 40, 30]); }
      el.querySelectorAll('.peta span')[sesi.i].className = ok ? 'ok' : 'x';
      simpanSesi(sesi);
      tandai(j);
    };
    if (sesi.dijawab != null) tandai(sesi.dijawab);
    else el.querySelectorAll('.opsi').forEach((b) => (b.onclick = () => pilih(b)));
    document.onkeydown = (e) => {
      if (!$('#kuis')) { document.onkeydown = null; return; }
      if (e.key === 'Enter' && $('#k-next')) { e.preventDefault(); $('#k-next').click(); return; }
      const j = 'abcd1234'.indexOf(e.key.toLowerCase()) % 4;
      if (e.key.length === 1 && j >= 0 && !e.metaKey && !e.ctrlKey) pilih(el.querySelectorAll('.opsi')[j]);
    };
  };
  tampil();
}
export {
  judulPendek,
  loadKuis,
  pendek,
  renderKuis,
  sesiKuis,
};
