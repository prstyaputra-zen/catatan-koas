// Jaga IGD: simulasi kasus dari catatan sendiri.
import { db } from './db.js';
import { normalize } from './search.js';
import { icon } from './icons.js';
import * as tanya from './tanya.js';
import { $, esc, releaseUrls, state, toast, typeIcon, view } from './core.js';
import { judulEYD, renderBody, sectionsOf, visibleBody } from './render.js';
import { judulPendek, loadKuis } from './kuis.js';
import { hitungBeruntun, tandaiLatihan } from './latihan.js';
import { tanyaKeys } from './tanyaui.js';

// ---------- Jaga IGD: simulasi kasus dari catatan sendiri ----------
// AI berperan sebagai dokter jaga senior: menyajikan pasien dari isi satu catatan, bertanya bertahap
// (anamnesis → pemeriksaan → diagnosis → tatalaksana → disposisi/KIE), menilai tiap jawaban, lalu memberi skor
// dan menunjuk bagian catatan yang perlu dibaca ulang.

const JAGA_SESI = 'ck-jaga-sesi';
const JAGA_LANGKAH = 5;
const JAGA_SISTEM = `Kamu dokter jaga senior di IGD rumah sakit Indonesia yang sedang membimbing koas lewat simulasi kasus.
Bahan kasus HANYA dari catatan yang diberikan. Jangan memakai fakta, angka, atau dosis yang tidak ada di catatan.
Alur ${JAGA_LANGKAH} langkah, SATU pertanyaan per giliran:
1. Sajikan pasien (usia, jenis kelamin, keluhan utama, sedikit konteks) tanpa menyebut diagnosis, lalu tanya: apa yang ditanyakan/digali dulu?
2. Beri hasil anamnesis dan tanda vital/pemeriksaan fisik, tanya pemeriksaan penunjang atau temuan kunci.
3. Beri hasil penunjang, minta diagnosis kerja (lengkap dengan derajat/etiologi bila ada di catatan).
4. Minta tatalaksana awal (obat, dosis, rute) atau tindakan pertama.
5. Minta disposisi (rawat inap/jalan/rujuk) atau KIE, sesuai catatan.
Setiap giliran setelah koas menjawab, mulai dengan baris "Nilai: ✅" (tepat), "Nilai: 🟡" (sebagian), atau "Nilai: ❌" (keliru), lalu 1-3 kalimat koreksi singkat dari catatan, lalu data berikutnya dan pertanyaan berikutnya.
Bila koas menjawab "tidak tahu" atau "lewati", beri nilai ❌, jelaskan jawabannya, dan lanjut.
Setelah jawaban langkah ${JAGA_LANGKAH} dinilai, tutup dengan tepat tiga baris ini:
SKOR: <jumlah ✅ ditambah setengah jumlah 🟡>/${JAGA_LANGKAH}
BACA: <judul bagian catatan yang paling perlu dibaca ulang; pisahkan dengan titik koma; tulis persis seperti judul di catatan>
PESAN: <satu kalimat penyemangat yang spesifik>
Gaya: bahasa Indonesia lisan yang ringkas seperti konsulen di IGD, maksimal 90 kata per giliran. Jangan pernah memberi identitas pasien.`;

function simpanJaga(s) { try { sessionStorage.setItem(JAGA_SESI, JSON.stringify(s)); } catch { /* diblokir */ } }
function ambilJaga() { try { return JSON.parse(sessionStorage.getItem(JAGA_SESI) || 'null'); } catch { return null; } }
function hapusJaga() { try { sessionStorage.removeItem(JAGA_SESI); } catch { /* diblokir */ } }

// Catatan yang cocok jadi kasus: punya bagian klinis dan cukup panjang. Yang kuisnya jatuh tempo didahulukan.
function kandidatJaga() {
  const data = loadKuis(), now = Date.now();
  return [...state.notes.values()]
    .filter((n) => !n.quick && visibleBody(n.body, n.type).length > 300 && /diagnosis|tatalaksana|terapi|penatalaksanaan/i.test(n.body))
    .map((n) => ({ n, s: (Object.entries(data).some(([id, v]) => id.startsWith(n.id + '|') && v.due <= now) ? 0 : 1) + Math.random() }))
    .sort((a, b) => a.s - b.s)
    .map((x) => x.n);
}

async function renderJaga() {
  releaseUrls();
  const sesi = ambilJaga();
  if (sesi && state.notes.has(sesi.noteId)) return jagaChat(sesi);
  const list = kandidatJaga();
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Jaga IGD</span></div>
    <div class="jaga">
      <div class="jaga-intro">
        <p><b>Kamu koas jaga. Satu pasien datang.</b> Jawab pertanyaan dokter jaga langkah demi langkah: anamnesis, pemeriksaan, diagnosis, tatalaksana, lalu disposisi. Kasusnya dibuat dari catatanmu sendiri, dan di akhir kamu dapat skor plus bagian catatan yang perlu dibaca ulang.</p>
        <button type="button" class="btn jaga-go" id="jg-acak" ${list.length ? '' : 'disabled'}>${icon('shuffle')} Pasien acak</button>
      </div>
      ${list.length ? `<h4 class="qpick-h">Atau pilih topik</h4><input type="search" id="jg-q" class="qpick-q" placeholder="Cari topik…" autocomplete="off"><div class="qpick-list" id="jg-list"></div>`
    : '<div class="empty small"><p>Belum ada catatan yang cukup lengkap (butuh bagian Diagnosis atau Tatalaksana). Tambah catatan materi dulu, misalnya lewat Tempel dari AI.</p></div>'}
    </div>`;
  if (!list.length) return;
  const show = () => {
    const t = normalize($('#jg-q').value || '');
    const rows = list.filter((n) => !t || normalize(`${n.title} ${n.stase} ${n.tags.join(' ')}`).includes(t)).slice(0, 40);
    $('#jg-list').innerHTML = rows.map((n) => `<button type="button" class="qpick-row" data-id="${esc(n.id)}"><span class="qpick-ic">${typeIcon(n.type)}</span><span class="grow">${esc(judulEYD(n.title))}${n.stase ? ` <small class="muted">· ${esc(n.stase)}</small>` : ''}</span></button>`).join('') || '<p class="muted">Tidak ada yang cocok.</p>';
  };
  $('#jg-q').addEventListener('input', show);
  $('#jg-list').addEventListener('click', (e) => { const b = e.target.closest('.qpick-row'); if (b) mulaiJaga(b.dataset.id); });
  $('#jg-acak').onclick = () => mulaiJaga(list[0].id);
  show();
}

function mulaiJaga(noteId) {
  const sesi = { noteId, msgs: [], langkah: 0, selesai: false, mulai: Date.now() };
  simpanJaga(sesi);
  jagaChat(sesi, true);
}

// Nilai dari dokter jaga (protokol AI memakai emoji) ditampilkan sebagai label teks + ikon.
const JAGA_NILAI = { '✅': ['ok', 'check', 'Tepat'], '🟡': ['mid', 'alert', 'Sebagian tepat'], '❌': ['x', 'x', 'Keliru'] };
function jagaMsgHtml(m) {
  if (m.role === 'user') return `<div class="jg-msg me"><div class="jg-bub">${esc(m.content).replace(/\n/g, '<br>')}</div></div>`;
  const txt = m.content.replace(/^(SKOR|BACA|PESAN):.*$/gm, '').trim();
  const nilai = txt.match(/^Nilai:\s*(✅|🟡|❌)/);
  const v = nilai && JAGA_NILAI[nilai[1]];
  return `<div class="jg-msg ai ${v ? 'n-' + v[0] : ''}"><span class="jg-av" aria-hidden="true">${icon('stethoscope')}</span><div class="jg-bub body">${v ? `<p class="jg-nilai">${icon(v[1])} ${v[2]}</p>` : ''}${renderBody(txt.replace(/^Nilai:\s*(✅|🟡|❌)?\s*/, ''), null, 'bebas')}</div></div>`;
}

async function jagaChat(sesi, kirimAwal = false) {
  const n = state.notes.get(sesi.noteId);
  view().innerHTML = `
    <div class="topbar"><button type="button" class="iconbtn" id="jg-back" aria-label="Keluar" title="Keluar">${icon('back')}</button><span class="grow crumb">${esc(judulPendek(n.title))}</span><span class="jg-step" id="jg-step"></span></div>
    <div class="jaga jaga-chat"><div class="jg-log" id="jg-log" aria-live="polite"></div><div id="jg-end"></div></div>
    <form class="jg-input" id="jg-form" onsubmit="return false">
      <textarea id="jg-text" rows="2" placeholder="Jawabanmu… (boleh singkat, atau ketik 'lewati')" aria-label="Jawaban"></textarea>
      <button type="submit" class="btn" id="jg-send">Kirim</button>
    </form>`;
  const log = $('#jg-log');
  const step = () => { $('#jg-step').textContent = sesi.selesai ? 'Selesai' : `Langkah ${Math.min(sesi.langkah + 1, JAGA_LANGKAH)}/${JAGA_LANGKAH}`; };
  const paint = () => { log.innerHTML = sesi.msgs.map(jagaMsgHtml).join(''); step(); };
  paint();
  $('#jg-back').onclick = () => {
    if (!sesi.selesai && sesi.msgs.length > 1 && !confirm('Keluar dari kasus ini? Kemajuannya hilang.')) return;
    hapusJaga();
    location.hash = '#/jaga';
  };
  const konteks = `Catatan: ${n.title}\n${tanya.pickSections(n.body, new Set(), 6000)}`;
  const tanyaAi = async () => {
    const status = document.createElement('div');
    status.className = 'jg-msg ai typing';
    status.innerHTML = `<span class="jg-av" aria-hidden="true">${icon('stethoscope')}</span><div class="jg-bub"><span class="dots"><i></i><i></i><i></i></span></div>`;
    log.appendChild(status);
    status.scrollIntoView({ block: 'end', behavior: 'smooth' });
    $('#jg-send').disabled = true;
    try {
      const msgs = [{ role: 'user', content: `${konteks}\n\nMulai kasusnya sekarang (langkah 1).` }, ...sesi.msgs];
      const r = await tanya.ask({ keys: await tanyaKeys(), available: (await db.getMeta('tanyaModels')) || {}, system: JAGA_SISTEM, messages: msgs });
      sesi.msgs.push({ role: 'assistant', content: r.text });
      if (/^SKOR:/m.test(r.text)) sesi.selesai = true;
      simpanJaga(sesi);
    } catch (e) {
      status.remove();
      const msg = String(e?.message || e);
      toast(/API key/i.test(msg) ? 'Isi API key Gemini atau Groq dulu di Tanya AI' : 'Gagal menghubungi AI. Coba kirim lagi.', 5000);
      if (/API key/i.test(msg)) log.insertAdjacentHTML('beforeend', '<p class="hint">Jaga IGD memakai API key gratis yang sama dengan Tanya AI. <a href="#/ai/tanya">Isi API key</a></p>');
      $('#jg-send').disabled = false;
      return;
    }
    paint();
    $('#jg-send').disabled = false;
    log.lastElementChild?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (sesi.selesai) akhir();
    else $('#jg-text').focus({ preventScroll: true });
  };
  const akhir = () => {
    tandaiLatihan('jaga');
    $('#jg-form').classList.add('hidden');
    const last = sesi.msgs[sesi.msgs.length - 1].content;
    const skor = last.match(/^SKOR:\s*([\d.,]+)\s*\/\s*(\d+)/m);
    const baca = (last.match(/^BACA:\s*(.+)$/m)?.[1] || '').split(/;\s*/).map((x) => x.trim().replace(/^["“]|["”]$/g, '')).filter(Boolean);
    const pesan = last.match(/^PESAN:\s*(.+)$/m)?.[1] || '';
    const secs = sectionsOf(n.body, n.type).filter((x) => x.title);
    const cari = (t) => secs.find((x) => x.title.replace(/\*\*/g, '').toLowerCase().includes(t.toLowerCase()) || t.toLowerCase().includes(x.title.replace(/\*\*/g, '').toLowerCase()));
    const nilai = skor ? parseFloat(skor[1].replace(',', '.')) : null;
    const streak = hitungBeruntun();
    $('#jg-end').innerHTML = `<div class="kuis-panel kuis-akhir jg-akhir">
      <div class="kuis-ikon">${icon(nilai == null ? 'stethoscope' : nilai >= 4 ? 'trophy' : nilai >= 2.5 ? 'trendup' : 'read')}</div>
      ${skor ? `<div class="kuis-skor-besar"><b>${esc(skor[1])}</b>/${esc(skor[2])}</div>` : ''}
      ${pesan ? `<p class="kuis-pesan">${esc(pesan)}</p>` : ''}
      <p class="kuis-streak">${icon('flame')} ${streak} hari beruntun</p>
      ${baca.length ? `<div class="kuis-ulang"><h3>Baca ulang 1 menit</h3>${baca.map((t) => { const s = cari(t); return `<button type="button" class="kuis-ulang-item" data-sec="${esc(s?.key || '')}"><span>${esc(judulEYD(s ? s.title.replace(/\*\*/g, '') : t))}</span><small>${esc(judulPendek(n.title))} ›</small></button>`; }).join('')}</div>` : ''}
      <div class="kuis-aksi"><button type="button" class="kuis-btn ghost" id="jg-lagi">Pasien berikutnya</button><a class="kuis-btn" href="#/" id="jg-done">Selesai</a></div></div>`;
    $('#jg-end').querySelectorAll('[data-sec]').forEach((b) => (b.onclick = () => { state.anchor = b.dataset.sec || null; location.hash = '#/catatan/' + n.id; }));
    $('#jg-lagi').onclick = () => { hapusJaga(); const next = kandidatJaga().find((x) => x.id !== n.id) || n; mulaiJaga(next.id); };
    $('#jg-done').onclick = hapusJaga;
    $('#jg-end').scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  $('#jg-form').addEventListener('submit', () => {
    const t = $('#jg-text').value.trim();
    if (!t || $('#jg-send').disabled) return;
    sesi.msgs.push({ role: 'user', content: t });
    sesi.langkah++;
    simpanJaga(sesi);
    $('#jg-text').value = '';
    paint();
    tanyaAi();
  });
  $('#jg-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); $('#jg-form').requestSubmit(); } });
  if (sesi.selesai) { $('#jg-form').classList.add('hidden'); akhir(); }
  else if (kirimAwal || !sesi.msgs.length || sesi.msgs[sesi.msgs.length - 1].role === 'user') tanyaAi();
}
export {
  renderJaga,
};
