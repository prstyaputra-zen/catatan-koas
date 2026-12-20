// Mode Tutor: presentasi slide dengan dr. Tara.
import { db } from './db.js';
import { icon } from './icons.js';
import * as tanya from './tanya.js';
import { $, esc, releaseUrls, state, toast, view } from './core.js';
import { inlineHtml, judulEYD, renderBody, sectionsOf } from './render.js';
import { hydrateInlineImages } from './note.js';
import { judulPendek } from './kuis.js';
import { tanyaKeys } from './tanyaui.js';

// ---------- Mode Tutor (0.28.0) ----------
// Catatan dipresentasikan slide demi slide oleh karakter tutor (dr. Tara). Interaktif: poin dibuka satu per satu
// dengan ketukan, tiap slide ditutup kuis pilihan ganda yang harus dijawab sebelum lanjut, dan tutor bisa ditanya.
// Penjelasan bisa dibacakan (suara perangkat). Tampilan baca biasa tidak berubah.
const TUTOR_SISTEM = `Kamu dr. Tara, kakak senior yang sedang menjelaskan ke adik koas di ruang jaga. Kamu membahas SATU slide dari catatan belajar.
Cara bicara:
- Tulis 2 sampai 3 kalimat pendek, masing-masing di baris sendiri. Tiap kalimat paling banyak 15 kata.
- Pakai kata sehari-hari yang sederhana, seperti orang ngobrol. Sapa dengan "kamu".
- Langsung ke intinya: kenapa hal di slide ini penting, atau apa yang sering bikin salah saat jaga dan ujian.
- Jangan mengulang isi slide kata per kata.
- DILARANG: tanda pisah atau tanda hubung panjang (— atau –), titik dua di tengah kalimat, tanda kurung, markdown, daftar, emoji, kata "Bayangkan", "Mari kita", "Yuk", "Nah", "Intinya", istilah bahasa Inggris yang tidak perlu.
- Hanya pakai fakta dan angka yang ada di slide atau catatan. Jangan menambah dosis, angka, atau kriteria baru.
Lalu buat satu soal pilihan ganda singkat yang jawabannya ada di slide, dengan pengecoh yang masuk akal dan sejenis. Format persis, tiap baris terpisah:
SOAL: <pertanyaan pendek>
A: <pilihan singkat>
B: <pilihan singkat>
C: <pilihan singkat>
BENAR: <A/B/C>
ALASAN: <satu kalimat pendek, paling banyak 15 kata>`;
const TUTOR_TANYA = `Kamu dr. Tara, kakak senior yang menjawab pertanyaan adik koas di ruang jaga. Jawab dalam 2 sampai 4 kalimat pendek (tiap kalimat paling banyak 15 kata), masing-masing di baris sendiri, dengan kata sehari-hari. Tanpa markdown, tanpa daftar, tanpa emoji, tanpa tanda pisah (— atau –), tanpa tanda kurung. Utamakan isi slide dan catatan. Bila pertanyaannya di luar isi catatan, jawab hati-hati dan sarankan mengecek guideline. Jangan mengarang dosis.`;
// Rapikan keluaran AI: tanda pisah dan sisa format yang terasa "AI" dibuang.
function tutorRapi(t) {
  return String(t || '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+-\s+/g, ', ')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
// Kalimat-kalimat pendek untuk gelembung bicara.
const tutorKalimat = (t) => tutorRapi(t).split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9"“])/).map((x) => x.trim()).filter(Boolean);
// Teks untuk suara: simbol dibaca sebagai kata, singkatan dieja, emoji dan kurung dibuang.
function tutorUcap(t) {
  return tutorRapi(t)
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/[()[\]]/g, ', ')
    .replace(/(\d),(\d)/g, '$1 koma $2')
    .replace(/(\d)\s*%/g, '$1 persen')
    .replace(/≥/g, ' lebih dari atau sama dengan ').replace(/≤/g, ' kurang dari atau sama dengan ')
    .replace(/>/g, ' lebih dari ').replace(/</g, ' kurang dari ').replace(/±/g, ' kurang lebih ')
    .replace(/(\d)\s*\/\s*(\d)/g, '$1 per $2')
    .replace(/(\d)\s*-\s*(\d)/g, '$1 sampai $2')
    .replace(/(\d)\s*mg\b/g, '$1 miligram').replace(/(\d)\s*mL\b/gi, '$1 mililiter').replace(/(\d)\s*kg\b/g, '$1 kilogram').replace(/\/\s*(kgBB|kg)\b/g, ' per kilogram berat badan')
    .replace(/\bdll\b\.?/gi, 'dan lain-lain').replace(/\bmis\.\s*/gi, 'misalnya ').replace(/\byg\b/gi, 'yang')
    .replace(/\b(?=[A-Za-z]*[A-Z][A-Za-z]*[A-Z])[A-Za-z]{2,6}\b/g, (w) => w.toUpperCase().split('').join(' '))
    .replace(/\s*,\s*,+/g, ', ').replace(/\s{2,}/g, ' ').trim();
}
const TUTOR_MAX = 650;
const TUTOR_POS = 'ck-tutor-pos';
const TUTOR_SUARA = 'ck-tutor-suara';
const TUTOR_TEMA = [
  [/definisi|pengertian|inti|ringkasan/i, 'read', 'teal'],
  [/anatomi|fisiologi/i, 'heartpulse', 'rose'],
  [/patofisiologi|mekanisme|patogenesis/i, 'activity', 'violet'],
  [/etiologi|faktor risiko|penyebab/i, 'dna', 'violet'],
  [/diagnosis|manifestasi|anamnesis|pemeriksaan|temuan|kriteria|skor/i, 'search', 'blue'],
  [/tatalaksana|terapi|obat|dosis|penatalaksanaan/i, 'pill', 'green'],
  [/red flag|tanda bahaya|komplikasi|igd|rujuk|rawat/i, 'siren', 'red'],
  [/kenapa|mengapa/i, 'quiz', 'amber'],
  [/edukasi|kie/i, 'chat', 'teal'],
  [/analogi|mnemonik|poin|penguji|ujian/i, 'bulb', 'amber'],
];
const tutorTema = (title) => (TUTOR_TEMA.find(([re]) => re.test(title)) || [null, 'pin', 'teal']).slice(1);

// Karakter tutor buatan sendiri (SVG). Ekspresi diatur lewat data-mood: idle, talk, think, happy, oops.
const TUTOR_SVG = `<svg viewBox="0 0 120 120" class="tc-svg" aria-hidden="true">
  <circle cx="60" cy="60" r="58" class="tc-bg"/>
  <path d="M22 120c2-22 18-34 38-34s36 12 38 34z" fill="#fff" stroke="#d6dde3" stroke-width="2"/>
  <path d="M50 87l10 14 10-14" fill="#8fd3c7"/>
  <path d="M44 90c-6 8-6 18 0 22" fill="none" stroke="#334155" stroke-width="3" stroke-linecap="round"/>
  <circle cx="45" cy="113" r="4" fill="#94a3b8"/>
  <rect x="52" y="74" width="16" height="16" rx="6" fill="#e9b08c"/>
  <ellipse cx="60" cy="54" rx="27" ry="29" fill="#f3c4a3"/>
  <path d="M31 52c-2-22 12-34 29-34s32 10 30 34c-4-10-10-15-16-16-8 6-24 8-37 6-2 3-4 6-6 10z" fill="#3b2a24"/>
  <path d="M33 50c-4 14-2 26 2 32" fill="none" stroke="#3b2a24" stroke-width="6" stroke-linecap="round"/>
  <path d="M87 50c4 14 2 26-2 32" fill="none" stroke="#3b2a24" stroke-width="6" stroke-linecap="round"/>
  <g class="tc-eyes"><ellipse cx="49" cy="56" rx="3.2" ry="4" fill="#1f2937"/><ellipse cx="71" cy="56" rx="3.2" ry="4" fill="#1f2937"/></g>
  <g fill="none" stroke="#475569" stroke-width="2"><circle cx="49" cy="56" r="8"/><circle cx="71" cy="56" r="8"/><path d="M57 56h6"/></g>
  <g class="tc-brow" fill="none" stroke="#3b2a24" stroke-width="2.5" stroke-linecap="round"><path d="M42 44q7-4 13 0"/><path d="M65 44q6-4 13 0"/></g>
  <circle cx="41" cy="67" r="4" fill="#f59e9e" opacity=".5"/><circle cx="79" cy="67" r="4" fill="#f59e9e" opacity=".5"/>
  <path class="tc-m tc-m-idle" d="M52 70q8 6 16 0" fill="none" stroke="#7c2d12" stroke-width="2.5" stroke-linecap="round"/>
  <ellipse class="tc-m tc-m-talk" cx="60" cy="71" rx="5" ry="4" fill="#7c2d12"/>
  <path class="tc-m tc-m-happy" d="M50 68q10 12 20 0z" fill="#7c2d12"/>
  <path class="tc-m tc-m-oops" d="M53 73q7-5 14 0" fill="none" stroke="#7c2d12" stroke-width="2.5" stroke-linecap="round"/>
  <path class="tc-m tc-m-think" d="M54 71h12" stroke="#7c2d12" stroke-width="2.5" stroke-linecap="round"/>
</svg>`;
const tutorFace = (mood = 'idle') => `<div class="tc" data-mood="${mood}">${TUTOR_SVG}<span class="tc-think" aria-hidden="true">${icon('chat')}</span></div>`;

function tutorSlides(n) {
  const slides = [];
  for (const s of sectionsOf(n.body, n.type)) {
    if (!s.lines.length) continue;
    // Baris tabel yang berurutan satu kesatuan; tidak dipotong di tengah.
    const units = [];
    for (const l of s.lines) {
      const tbl = /^\s*\|/.test(l);
      if (tbl && units.length && /^\s*\|/.test(units[units.length - 1])) units[units.length - 1] += '\n' + l;
      else units.push(l);
    }
    const parts = [];
    let cur = [], len = 0;
    for (const u of units) {
      if (len && len + u.length > TUTOR_MAX) { parts.push(cur); cur = []; len = 0; }
      cur.push(u);
      len += u.length;
    }
    if (cur.length) parts.push(cur);
    parts.forEach((p, i) => slides.push({ key: s.key, title: s.title ? judulEYD(s.title) : 'Pembuka', text: p.join('\n'), part: i + 1, parts: parts.length }));
  }
  return slides;
}

const tutorHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
function tutorPisah(raw) {
  const t = String(raw || '').replace(/\*\*/g, '').trim();
  const get = (k) => t.match(new RegExp(`^\\s*${k}\\s*[:.)]\\s*(.+)$`, 'mi'))?.[1]?.trim() || '';
  const soal = get('SOAL') || get('CEK');
  const opsi = ['A', 'B', 'C', 'D'].map((k) => ({ k, t: get(k) })).filter((o) => o.t);
  const benar = (get('BENAR').match(/[A-D]/i)?.[0] || '').toUpperCase();
  const alasan = get('ALASAN') || get('JAWAB');
  const narasi = t.split('\n').filter((l) => !/^\s*(SOAL|CEK|JAWAB|BENAR|ALASAN|[A-D])\s*[:.)]/i.test(l)).join('\n').trim();
  return { narasi, soal, opsi: opsi.length >= 2 && opsi.some((o) => o.k === benar) ? opsi : [], benar, alasan };
}
function tutorPosLoad() { try { return JSON.parse(localStorage.getItem(TUTOR_POS) || '{}'); } catch { return {}; } }
function tutorPosSave(id, i) { try { const m = tutorPosLoad(); m[id] = i; localStorage.setItem(TUTOR_POS, JSON.stringify(m)); } catch {} }
function tutorVoice() {
  const vs = window.speechSynthesis?.getVoices?.() || [];
  const id = vs.filter((v) => /^id([-_]|$)/i.test(v.lang));
  return id.find((v) => /google|natural|online|premium|enhanced/i.test(v.name)) || id.find((v) => v.localService) || id[0] || null;
}
// Daftar suara dimuat terlambat di banyak peramban: tunggu sebentar sebelum memutuskan.
function tutorVoiceReady() {
  const synth = window.speechSynthesis;
  if (!synth) return Promise.resolve(null);
  if (synth.getVoices().length) return Promise.resolve(tutorVoice());
  return new Promise((res) => {
    const done = () => { synth.removeEventListener?.('voiceschanged', done); res(tutorVoice()); };
    synth.addEventListener?.('voiceschanged', done);
    setTimeout(done, 1500);
  });
}
// Suara natural dari Gemini TTS (API key Gemini yang sama dengan Tanya AI). Audio disimpan agar diputar ulang tanpa kuota.
const TTS_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
const TTS_SUARA = 'Sulafat';
const TTS_GAYA = 'hangat, santai, dan jelas, seperti kakak senior dokter yang menjelaskan ke adik koas di ruang jaga; bahasa Indonesia yang natural; tempo sedang, tidak terburu-buru';
const TTS_MAKS = 120;
// Elemen audio tunggal; "dibuka" saat pengguna mengetuk agar iPhone mengizinkan putar setelah menunggu jaringan.
const ttsAudioEl = typeof Audio !== 'undefined' ? new Audio() : null;
const TTS_SUNYI = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
function ttsBuka() { if (!ttsAudioEl || ttsAudioEl.dataset.buka) return; ttsAudioEl.src = TTS_SUNYI; ttsAudioEl.play().then(() => { ttsAudioEl.dataset.buka = '1'; }).catch(() => {}); }
function cariAudio(o) {
  if (!o || typeof o !== 'object') return null;
  const mime = String(o.mime_type || o.mimeType || '');
  if (typeof o.data === 'string' && o.data.length > 100 && (/audio/i.test(mime) || o.type === 'audio')) return o;
  for (const v of Object.values(o)) { const r = cariAudio(v); if (r) return r; }
  return null;
}
function pcmKeWav(pcm, rate) {
  const h = new DataView(new ArrayBuffer(44));
  const w = (o, t) => [...t].forEach((c, k) => h.setUint8(o + k, c.charCodeAt(0)));
  w(0, 'RIFF'); h.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE'); w(12, 'fmt ');
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, rate, true);
  h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, pcm.length, true);
  return new Blob([h.buffer, pcm], { type: 'audio/wav' });
}
async function ttsGemini(text) {
  const kunci = `tts:${TTS_SUARA}:${tutorHash(text)}`;
  const ada = await db.getMeta(kunci);
  if (ada instanceof Blob) return ada;
  const keys = ((await tanyaKeys()).gemini || []).filter(Boolean);
  if (!keys.length) throw new Error('API key Gemini belum diisi');
  let gagal = null;
  for (const model of TTS_MODELS) for (const key of keys) {
    let r;
    try {
      r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          model,
          input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: TTS_GAYA }] }] }],
          response_format: { type: 'audio' },
          generation_config: { speech_config: [{ voice: TTS_SUARA }] },
        }),
      });
    } catch (e) { gagal = e; continue; }
    if (!r.ok) { gagal = new Error(`HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`); gagal.status = r.status; continue; }
    const a = cariAudio(await r.json().catch(() => null));
    if (!a) { gagal = new Error('Jawaban tanpa audio'); continue; }
    const mime = String(a.mime_type || a.mimeType || 'audio/wav').toLowerCase();
    const bytes = Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0));
    const isWav = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    const blob = isWav ? new Blob([bytes], { type: 'audio/wav' })
      : /l16|pcm/.test(mime) || !/mp3|mpeg|ogg|aac|webm/.test(mime) ? pcmKeWav(bytes, +(mime.match(/rate=(\d+)/)?.[1] || 24000))
      : new Blob([bytes], { type: mime });
    db.setMeta(kunci, blob);
    const idx = ((await db.getMeta('ttsIdx')) || []).filter((x) => x !== kunci);
    idx.push(kunci);
    while (idx.length > TTS_MAKS) db.setMeta(idx.shift(), null);
    db.setMeta('ttsIdx', idx);
    return blob;
  }
  throw gagal || new Error('Suara Gemini gagal');
}

// Poin slide yang dibuka satu per satu: paragraf, butir daftar tingkat atas, tabel, gambar.
function tutorPoin(root) {
  const out = [];
  for (const el of root.children) {
    if (el.tagName === 'UL') out.push(...[...el.children].filter((li) => li.tagName === 'LI'));
    else if (!el.classList.contains('gap')) out.push(el);
  }
  return out;
}

async function renderTutor(id) {
  releaseUrls();
  const n = state.notes.get(id);
  if (!n) { location.hash = '#/'; return; }
  const slides = tutorSlides(n);
  if (!slides.length) { toast('Catatan ini belum punya isi untuk dipresentasikan'); location.replace('#/catatan/' + id); return; }
  let i = Math.min(tutorPosLoad()[id] || 0, slides.length - 1);
  const cacheKey = 'tutor:' + id;
  const cache = (await db.getMeta(cacheKey)) || {};
  const pending = new Map();
  const synth = window.speechSynthesis || null;
  let suara = false, auto = false, noKey = false, skor = 0, dijawab = 0;
  try { suara = localStorage.getItem(TUTOR_SUARA) === '1'; } catch {}

  view().innerHTML = `
    <div class="topbar">
      <a href="#/catatan/${esc(id)}" class="iconbtn" id="tt-back" aria-label="Kembali ke catatan" title="Kembali ke catatan">${icon('back')}</a>
      <span class="grow crumb">${esc(judulPendek(n.title))}</span>
      <span class="tt-score" id="tt-score" title="Kuis benar"></span>
    </div>
    <div class="tt-dots" id="tt-dots" role="tablist" aria-label="Slide"></div>
    <div class="tutor" id="tt">
      <section class="tt-slide" id="tt-slide" aria-live="polite"></section>
      <section class="tt-host" id="tt-host"></section>
      <section class="tt-quiz" id="tt-quiz"></section>
      <form class="tt-ask" id="tt-ask" onsubmit="return false">
        <input id="tt-q" type="text" placeholder="Tanya dr. Tara soal slide ini…" aria-label="Tanya tutor" autocomplete="off" enterkeyhint="send">
        <button type="submit" class="btn small" id="tt-qsend">Tanya</button>
      </form>
      <div id="tt-qa"></div>
    </div>
    <nav class="tt-ctrl" aria-label="Kendali presentasi">
      <button type="button" class="btn ghost" id="tt-prev" aria-label="Slide sebelumnya">${icon('back')}</button>
      <button type="button" class="btn ghost" id="tt-voice" aria-pressed="false" aria-label="Bacakan penjelasan tutor" title="Bacakan penjelasan tutor">${icon('volumex')}</button>
      <button type="button" class="btn ghost" id="tt-auto" aria-pressed="false" title="Putar otomatis: dibacakan, poin terbuka sendiri, berhenti di kuis">${icon('play')} Putar</button>
      <button type="button" class="btn tt-next" id="tt-next">Lanjut</button>
    </nav>`;
  const dots = $('#tt-dots');
  dots.innerHTML = slides.map((s, k) => `<button type="button" role="tab" data-k="${k}" class="tm-${tutorTema(s.title)[1]}" aria-label="Slide ${k + 1}: ${esc(s.title)}"></button>`).join('');

  const stopSpeech = () => { try { synth?.cancel(); } catch {} if (ttsAudioEl && !ttsAudioEl.paused) { ttsAudioEl.pause(); ttsAudioEl.onended?.(); } };
  const leave = () => { auto = false; stopSpeech(); };
  window.addEventListener('hashchange', leave, { once: true });
  const mood = (m) => view().querySelectorAll('.tc').forEach((el) => (el.dataset.mood = m));

  const konteks = (s) => `Catatan: ${n.title}\nBagian: ${s.title}${s.parts > 1 ? ` (bagian ${s.part} dari ${s.parts})` : ''}\n\nISI SLIDE:\n${s.text}`;
  const ambil = (s) => {
    const h = 'v3' + tutorHash(n.title + '|' + s.title + '|' + s.text);
    if (cache[h]) return Promise.resolve(cache[h]);
    if (pending.has(h)) return pending.get(h);
    const p = (async () => {
      const r = await tanya.ask({ keys: await tanyaKeys(), available: (await db.getMeta('tanyaModels')) || {}, system: TUTOR_SISTEM, messages: [{ role: 'user', content: konteks(s) }] });
      cache[h] = r.text;
      db.setMeta(cacheKey, cache);
      return r.text;
    })().finally(() => pending.delete(h));
    pending.set(h, p);
    return p;
  };
  // Utamakan suara Gemini (natural). Bila gagal (kuota/kunci), pakai suara perangkat bahasa Indonesia, dibacakan per kalimat.
  let tanpaSuaraId = false, geminiMati = false;
  const putar = (blob, my) => new Promise((res) => {
    if (!ttsAudioEl || my !== token) { res(); return; }
    const url = URL.createObjectURL(blob);
    const akhir = () => { ttsAudioEl.onended = ttsAudioEl.onerror = null; URL.revokeObjectURL(url); mood('idle'); res(); };
    ttsAudioEl.onended = ttsAudioEl.onerror = akhir;
    ttsAudioEl.src = url;
    mood('talk');
    ttsAudioEl.play().catch(() => akhir());
  });
  const speak = async (text) => {
    if (!text) return;
    stopSpeech();
    const my = token;
    if (!geminiMati) {
      try {
        mood('think');
        const blob = await ttsGemini(tutorRapi(text));
        if (my !== token || (!suara && !auto)) { mood('idle'); return; }
        await putar(blob, my);
        return;
      } catch (e) {
        mood('idle');
        geminiMati = true;
        const st = e?.status;
        toast(/API key/i.test(String(e?.message)) ? 'Suara natural butuh API key Gemini. Sementara pakai suara HP.'
          : st === 429 ? 'Kuota suara Gemini habis untuk hari ini. Sementara pakai suara HP.'
          : 'Suara Gemini belum bisa dipakai. Sementara pakai suara HP.', 5000);
        console.warn('Gemini TTS', e);
      }
    }
    if (!synth || my !== token) return;
    const v = await tutorVoiceReady();
    if (!v) {
      if (!tanpaSuaraId) { tanpaSuaraId = true; toast('HP-mu belum punya suara bahasa Indonesia. Pasang lewat Pengaturan > Text-to-speech (Android) atau Aksesibilitas > Konten Lisan (iPhone).', 7000); }
      return;
    }
    for (const k of tutorKalimat(text)) {
      if (my !== token || (!suara && !auto)) break;
      await new Promise((res) => {
        const u = new SpeechSynthesisUtterance(tutorUcap(k));
        u.lang = v.lang;
        u.voice = v;
        u.rate = 0.95;
        u.pitch = 1.05;
        u.onstart = () => mood('talk');
        u.onend = u.onerror = () => res();
        synth.speak(u);
      });
    }
    mood('idle');
  };

  // Status slide: poin yang sudah dibuka, dan apakah kuisnya sudah dijawab (atau tidak ada kuis).
  let poin = [], buka = 0, kuisBeres = false, adaKuis = false, token = 0;
  const lengkap = () => buka >= poin.length;
  const setBtn = () => {
    $('#tt-voice').setAttribute('aria-pressed', String(suara));
    $('#tt-voice').innerHTML = icon(suara ? 'volume' : 'volumex');
    $('#tt-auto').setAttribute('aria-pressed', String(auto));
    $('#tt-auto').innerHTML = auto ? `${icon('pause')} Jeda` : `${icon('play')} Putar`;
    $('#tt-prev').disabled = i === 0;
    const nx = $('#tt-next');
    if (!lengkap()) { nx.textContent = `Buka poin (${buka}/${poin.length})`; nx.disabled = false; }
    else if (adaKuis && !kuisBeres) { nx.textContent = 'Jawab kuis dulu'; nx.disabled = true; }
    else { nx.textContent = i === slides.length - 1 ? 'Selesai' : 'Lanjut'; nx.disabled = false; }
    $('#tt-score').innerHTML = dijawab ? `${icon('star')} ${skor}/${dijawab}` : '';
    dots.querySelectorAll('button').forEach((b, k) => { b.classList.toggle('now', k === i); b.classList.toggle('done', k < i); });
  };
  const bukaPoin = () => {
    if (lengkap()) return;
    poin[buka].classList.remove('rv-hide');
    poin[buka].classList.add('rv-in');
    buka++;
    if (lengkap()) { const q = $('#tt-quiz'); q.classList.add('siap'); if (adaKuis) q.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    setBtn();
  };

  const kuisHtml = ({ soal, opsi }) => `
    <div class="tq-card">
      <div class="tq-head">${icon('target')} Kuis cepat</div>
      <p class="tq-soal">${inlineHtml(soal)}</p>
      <div class="tq-opsi">${opsi.map((o) => `<button type="button" class="tq-op" data-k="${o.k}"><b>${o.k}</b><span>${inlineHtml(o.t)}</span></button>`).join('')}</div>
      <p class="tq-fb hidden" id="tq-fb"></p>
    </div>`;

  const show = async () => {
    const my = ++token;
    stopSpeech();
    const s = slides[i];
    const [ikon, warna] = tutorTema(s.title);
    tutorPosSave(id, i);
    $('#tt-slide').className = 'tt-slide tm-' + warna;
    $('#tt-slide').innerHTML = `
      <div class="tt-band"><span class="tt-emo" aria-hidden="true">${icon(ikon)}</span><div class="grow"><div class="tt-kicker">Slide ${i + 1} dari ${slides.length}${s.parts > 1 ? ` · bagian ${s.part}/${s.parts}` : ''}</div><h2>${inlineHtml(s.title)}</h2></div></div>
      <div class="note tt-note"><div class="body">${renderBody(s.text, null, 'bebas')}</div></div>
      <div class="tt-tap" id="tt-tap">Ketuk kartu untuk membuka poin berikutnya</div>
      <a class="tt-open" href="#/catatan/${esc(id)}">Buka di catatan ›</a>`;
    $('#tt-slide').querySelector('.tt-open').onclick = () => { state.anchor = s.key; };
    hydrateInlineImages($('#tt-slide'), n);
    poin = tutorPoin($('#tt-slide .tt-note .body'));
    poin.forEach((el) => el.classList.add('rv-hide'));
    buka = 0; kuisBeres = false; adaKuis = false;
    $('#tt-quiz').className = 'tt-quiz';
    $('#tt-quiz').innerHTML = '';
    $('#tt-qa').innerHTML = '';
    bukaPoin();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setBtn();
    const host = $('#tt-host');
    if (noKey) { host.innerHTML = tutorNoKeyHtml(); setBtn(); return; }
    host.innerHTML = `<div class="tt-bub">${tutorFace('think')}<div class="tt-say"><span class="dots"><i></i><i></i><i></i></span></div></div>`;
    let raw;
    try { raw = await ambil(s); }
    catch (e) {
      if (my !== token) return;
      const msg = String(e?.message || e);
      if (/API key/i.test(msg)) { noKey = true; auto = false; host.innerHTML = tutorNoKeyHtml(); setBtn(); return; }
      host.innerHTML = `<div class="tt-bub">${tutorFace('oops')}<div class="tt-say"><p>Aduh, sinyalku putus. <button type="button" class="btn small ghost" id="tt-retry">Coba lagi</button></p></div></div>`;
      $('#tt-retry').onclick = show;
      auto = false; setBtn();
      return;
    }
    if (my !== token) return;
    const d = tutorPisah(raw);
    host.innerHTML = `<div class="tt-bub">${tutorFace('idle')}<div class="tt-chat">${tutorKalimat(d.narasi).map((p, k) => `<p class="tt-say" style="animation-delay:${k * 0.7}s">${inlineHtml(p)}</p>`).join('')}</div></div>`;
    if (d.opsi.length) {
      adaKuis = true;
      const q = $('#tt-quiz');
      q.innerHTML = kuisHtml(d);
      q.querySelectorAll('.tq-op').forEach((b) => (b.onclick = () => {
        if (kuisBeres) return;
        kuisBeres = true;
        const ok = b.dataset.k === d.benar;
        dijawab++;
        if (ok) skor++;
        q.querySelectorAll('.tq-op').forEach((x) => { x.disabled = true; if (x.dataset.k === d.benar) x.classList.add('benar'); });
        if (!ok) b.classList.add('salah');
        const fb = $('#tq-fb');
        fb.classList.remove('hidden');
        fb.innerHTML = `${ok ? `<b class="ok">${icon('check')} Tepat!</b>` : `<b class="x">${icon('x')} Belum tepat,</b> jawabannya ${d.benar}.`} ${inlineHtml(tutorRapi(d.alasan || ''))}`;
        mood(ok ? 'happy' : 'oops');
        if (ok) q.querySelector('.tq-card').classList.add('pop');
        setBtn();
        if (suara || auto) speak((ok ? 'Tepat! ' : 'Belum tepat. ') + (d.alasan || ''));
        if (auto) setTimeout(() => { if (my === token && auto) go(1); }, 2600);
      }));
      if (lengkap()) q.classList.add('siap');
    }
    setBtn();
    if (i + 1 < slides.length) ambil(slides[i + 1]).catch(() => {});
    if (suara || auto) {
      await speak(d.narasi);
      if (my !== token || !auto) return;
      // Putar otomatis: poin dibuka bergiliran, lalu berhenti menunggu jawaban kuis.
      while (my === token && auto && !lengkap()) { await new Promise((r) => setTimeout(r, 900)); if (my === token && auto) bukaPoin(); }
      if (my === token && auto && !adaKuis) { await new Promise((r) => setTimeout(r, 900)); if (my === token && auto) go(1); }
    }
  };

  const selesai = () => {
    leave();
    const persen = dijawab ? Math.round((skor / dijawab) * 100) : null;
    view().querySelector('.tutor').innerHTML = `
      <section class="tt-end">${tutorFace(persen === null || persen >= 60 ? 'happy' : 'oops')}
        <h2>Presentasi selesai!</h2>
        ${persen !== null ? `<p class="tt-big">${icon('star')} ${skor}/${dijawab}</p><p>${persen >= 80 ? 'Mantap, kamu sudah menguasai catatan ini.' : persen >= 60 ? 'Bagus! Ulangi slide yang salah sekali lagi.' : 'Tidak apa-apa, ulangi pelan-pelan ya. Itu gunanya latihan.'}</p>` : ''}
        <div class="row wrap center"><button type="button" class="btn ghost" id="tt-ulang">${icon('refresh')} Ulangi dari awal</button><a class="btn" href="#/catatan/${esc(id)}">Kembali ke catatan</a></div>
      </section>`;
    view().querySelector('.tt-ctrl').remove();
    $('#tt-ulang').onclick = () => { tutorPosSave(id, 0); renderTutor(id); };
    tutorPosSave(id, 0);
  };
  const go = (d) => {
    if (d > 0) {
      if (!lengkap()) { bukaPoin(); return; }
      if (adaKuis && !kuisBeres) { $('#tt-quiz').classList.add('goyang'); setTimeout(() => $('#tt-quiz')?.classList.remove('goyang'), 500); return; }
      if (i === slides.length - 1) { selesai(); return; }
    }
    const j = Math.max(0, Math.min(slides.length - 1, i + d));
    if (j === i) return;
    i = j;
    show();
  };
  $('#tt-prev').onclick = () => go(-1);
  $('#tt-next').onclick = () => { ttsBuka(); go(1); };
  $('#tt-slide').onclick = (e) => { if (!e.target.closest('a, button, .table-wrap, table, figure')) bukaPoin(); };
  dots.onclick = (e) => { const b = e.target.closest('[data-k]'); if (!b) return; const k = +b.dataset.k; if (k <= i || k === i + 1 && lengkap() && (!adaKuis || kuisBeres)) { i = k; show(); } else toast('Selesaikan slide ini dulu'); };
  $('#tt-voice').onclick = () => {
    ttsBuka();
    suara = !suara;
    try { localStorage.setItem(TUTOR_SUARA, suara ? '1' : '0'); } catch {}
    setBtn();
    if (!suara) { stopSpeech(); mood('idle'); }
    else { const say = $('#tt-host .tt-chat'); if (say) speak([...say.children].map((x) => x.textContent).join('\n')); }
  };
  $('#tt-auto').onclick = () => {
    if (noKey) { toast('Putar otomatis butuh API key Tanya AI'); return; }
    ttsBuka();
    auto = !auto;
    setBtn();
    if (!auto) { stopSpeech(); mood('idle'); return; }
    show();
  };
  $('#tt-ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#tt-q').value.trim();
    if (!q) return;
    $('#tt-q').value = '';
    const qa = $('#tt-qa');
    const me = document.createElement('div');
    me.className = 'tt-me';
    me.textContent = q;
    qa.appendChild(me);
    const ans = document.createElement('div');
    ans.className = 'tt-bub';
    ans.innerHTML = `${tutorFace('think')}<div class="tt-say"><span class="dots"><i></i><i></i><i></i></span></div>`;
    qa.appendChild(ans);
    ans.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    try {
      const r = await tanya.ask({ keys: await tanyaKeys(), available: (await db.getMeta('tanyaModels')) || {}, system: TUTOR_TANYA,
        messages: [{ role: 'user', content: `${konteks(slides[i])}\n\nPertanyaanku: ${q}` }] });
      ans.innerHTML = `${tutorFace('idle')}<div class="tt-chat">${tutorKalimat(r.text).map((p, k) => `<p class="tt-say" style="animation-delay:${k * 0.5}s">${inlineHtml(p)}</p>`).join('')}</div>`;
      if (suara) speak(r.text);
    } catch (err) {
      ans.innerHTML = `${tutorFace('oops')}<div class="tt-say"><p>${/API key/i.test(String(err?.message || err)) ? 'Aku butuh API key Tanya AI dulu. <a href="#/ai/tanya">Isi API key</a>' : 'Gagal menghubungi AI. Coba lagi.'}</p></div>`;
    }
  });
  // Geser kiri/kanan dan tombol panah.
  const tt = $('#tt');
  let sx = null, sy = 0;
  tt.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  tt.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5 && !e.target.closest('.table-wrap, table, input')) go(dx < 0 ? 1 : -1);
  }, { passive: true });
  const key = (e) => {
    if (!tt.isConnected) { document.removeEventListener('keydown', key); return; }
    if (e.target.closest('input, textarea')) return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); if (i < slides.length - 1 || !lengkap()) go(1); }
    else if (e.key === 'ArrowLeft') go(-1);
  };
  document.addEventListener('keydown', key);
  synth?.getVoices?.();
  show();
}

function tutorNoKeyHtml() {
  return `<div class="tt-bub">${tutorFace('oops')}<div class="tt-say"><p>Halo, aku dr. Tara! Aku bisa menjelaskan tiap slide dan memberi kuis kalau API key gratis Tanya AI (Gemini atau Groq) sudah diisi. Sementara itu, poinnya tetap bisa kamu buka satu per satu.</p><p><a href="#/ai/tanya">Isi API key</a></p></div></div>`;
}
export {
  renderTutor,
};
