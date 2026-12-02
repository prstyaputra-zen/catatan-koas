import { db } from './db.js';
import { SearchIndex, normalize, tokenize } from './search.js';
import { createZip, readZip, entryBlob } from './zip.js';
import * as sync from './sync.js';
import { parseClaude, CLAUDE_PROMPT } from './paste.js';
import { BMI_SYSTEMS, parseNum, computeBmi, brocaStatus, fmtKg, bmiSummaryText, fmtNum, fmtTablets, PUYER_DRUGS, computePuyer, puyerRecipe, puyerSummaryText, computeFluid, fluidSummaryText, FLUID_CAP_DAY } from './tools.js';
import { splitBlocks, toMarkdown, tableAt, fromCsv, fromDelimited, looksTabular, tablesFromHtml, readXlsx, convertTabRuns } from './table.js';
import { icon } from './icons.js';
import * as github from './github.js';
import * as tanya from './tanya.js';
import { DOC_ACCEPT, DOC_LABEL, docTypeOf, extractDocument, openPdf, closePdf, pageMatchRects, renderPdfPageToBlob, extractDocImages } from './docs.js';

const APP_VERSION = '0.28.3';

const TYPES = {
  kasus: { label: 'Kasus', icon: '🩺', template: 'Identitas (inisial/usia/JK, tanpa nama & No. RM):\nKeluhan utama:\nRPS:\nRPD / RPK / sosial:\nPemeriksaan fisik:\nPemeriksaan penunjang:\nDiagnosis:\nTatalaksana:\nPembelajaran:\n' },
  topik: { label: 'Topik', icon: '📚', template: 'Definisi:\nEtiologi & faktor risiko:\nPatofisiologi:\nGejala & tanda:\nDiagnosis:\nTatalaksana:\nKomplikasi:\nSumber:\n' },
  obat: { label: 'Obat', icon: '💊', template: 'Golongan:\nIndikasi:\nDosis dewasa:\nDosis anak:\nKontraindikasi:\nEfek samping:\nCatatan:\n' },
  prosedur: { label: 'Prosedur', icon: '🛠️', template: 'Indikasi:\nKontraindikasi:\nAlat & bahan:\nLangkah-langkah:\nKomplikasi:\nTips:\n' },
  bebas: { label: 'Bebas', icon: '📝', template: '' },
};

const STASE = ['IPD', 'Bedah', 'Anak', 'Obgyn', 'Saraf', 'Jiwa', 'Kulit', 'Mata', 'THT', 'Anestesi', 'Radiologi', 'Forensik', 'IKM', 'Kardiologi', 'Pulmonologi', 'Rehab Medik', 'Lainnya'];

// Jenis dan stase bisa diatur di tab AI. TYPES dan STASE diisi ulang di tempat (bukan diganti) agar semua pemakai ikut berubah.
// Jenis bawaan tidak bisa dihapus (catatan dan rutin AI memakai kuncinya), hanya disembunyikan.
const BUILTIN_TYPES = structuredClone(TYPES);
const DEFAULT_STASE = [...STASE];
// Giliran rutin AI sebelum bisa diatur (lihat feed/PANDUAN-RUTIN.md).
const DEFAULT_RUTIN = ['IPD', 'Bedah', 'Anak', 'Obgyn', 'Saraf', 'Jiwa', 'Kulit', 'Mata', 'THT', 'Anestesi', 'Kardiologi', 'Pulmonologi', 'Radiologi', 'Forensik', 'IKM'];

function defaultTaxonomy() {
  return {
    updated: 0,
    types: Object.entries(BUILTIN_TYPES).map(([key, t]) => ({ key, label: t.label, icon: t.icon, template: t.template, hidden: false })),
    stase: DEFAULT_STASE.map((name) => ({ name, rutin: DEFAULT_RUTIN.includes(name), fokus: false })),
  };
}

function applyTaxonomy(cfg) {
  Object.keys(TYPES).forEach((k) => delete TYPES[k]);
  for (const t of cfg.types || []) {
    if (!t || !/^[a-z0-9-]{1,30}$/.test(t.key)) continue;
    // Label dan ikon ditampilkan tanpa di-escape di banyak tempat; buang karakter HTML (data bisa datang dari repo).
    const clean = (x, max) => String(x || '').replace(/[<>&"'`]/g, '').trim().slice(0, max);
    TYPES[t.key] = { label: clean(t.label, 40) || t.key, icon: clean(t.icon, 8) || '📝', template: String(t.template || '').slice(0, 2000), hidden: !!t.hidden };
  }
  for (const [k, t] of Object.entries(BUILTIN_TYPES)) if (!TYPES[k]) TYPES[k] = { ...t, hidden: false };
  STASE.splice(0, STASE.length, ...(cfg.stase || []).map((x) => String(x?.name || '').replace(/[<>&"'`]/g, '').trim().slice(0, 40)).filter(Boolean));
  if (!STASE.length) STASE.push(...DEFAULT_STASE);
  state.taxonomy = cfg;
}

// Jenis yang ditampilkan di pilihan; jenis tersembunyi tetap muncul bila sedang dipakai catatan itu.
const visibleTypes = (current) => Object.entries(TYPES).filter(([k, t]) => !t.hidden || k === current);

const state = {
  notes: new Map(),
  mediaMeta: new Map(), // id -> meta (tanpa blob)
  index: new SearchIndex(),
  query: '',
  filterType: '',
  filterStase: '',
  objectUrls: [],
  editor: null,
  draft: null,
  appendDraft: null, // { noteId, draft }: hasil "Tempel dari AI" yang ditambahkan ke catatan yang ada
  anchor: null,           // kunci judul bagian yang dibawa saat berpindah mode Baca/Ubah
  noteNav: null,          // fungsi penyegar daftar isi & rujukan catatan yang sedang dibuka
  filterFresh: false,     // hanya tampilkan catatan "auto updates"
  feedPending: new Map(), // id catatan -> item feed revisi yang menunggu persetujuan (catatannya sudah kamu ubah)
  feedUnread: new Set(),  // id catatan auto updates yang belum dibuka di perangkat ini // catatan hasil "Tempel dari Claude" yang menunggu dibuka di editor
};

const $ = (sel, root = document) => root.querySelector(sel);
const view = () => $('#view');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Waktu ubah selalu maju. Sinkron memakai "yang terbaru menang"; bila jam perangkat lebih lambat dari waktu
// ubah sebelumnya (mis. catatan feed bertanggal di depan), perubahan seperti sematan tidak boleh kalah.
function touch(note) {
  note.updated = Math.max(Date.now(), (note.updated || 0) + 1);
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 ** 2) return (b / 1024).toFixed(0) + ' KB';
  if (b < 1024 ** 3) return (b / 1024 ** 2).toFixed(1) + ' MB';
  return (b / 1024 ** 3).toFixed(2) + ' GB';
}

function objUrl(blob) {
  const u = URL.createObjectURL(blob);
  state.objectUrls.push(u);
  return u;
}

function releaseUrls() {
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls = [];
}

function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- Indeks ----------

// Lampiran aktif (versi lama dokumen yang sudah diganti tidak ikut ditampilkan atau dicari).
function currentMedia(note) {
  return note.mediaIds.map((id) => state.mediaMeta.get(id)).filter((m) => m && !m.supersededBy);
}

function indexNote(note) {
  const media = currentMedia(note);
  state.index.add(note.id, {
    title: note.title,
    tags: note.tags.join(' '),
    stase: note.stase + ' ' + (TYPES[note.type]?.label || ''),
    media: media.map((m) => `${m.caption || ''} ${m.name || ''} ${m.ocrText || ''} ${m.transcript || ''}`).join(' '),
    body: plainBody(note.body),
    doc: media.filter((m) => m.kind === 'doc').map((m) => (m.docPages || []).join('\n')).join('\n'),
  });
}

const KIND_ICON = { image: '🖼️', video: '🎬', audio: '🎙️', doc: '📄' };

// Gambar di dalam teks catatan ditulis sebagai ![keterangan](img:<id lampiran>) pada barisnya sendiri.
const IMG_LINE = /^\s*!\[([^\]]*)\]\(img:([\w-]+)\)\s*$/;
const IMG_REF_G = /!\[([^\]]*)\]\(img:([\w-]+)\)/g;
const inlineImageIds = (body) => new Set([...(body || '').matchAll(IMG_REF_G)].map((x) => x[2]));
const plainBody = (body) => (body || '').replace(IMG_REF_G, '$1');

function hasTerm(text, terms) {
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) if (terms.has(normalize(m[0]))) return true;
  return false;
}

// Halaman dokumen pertama yang memuat kata yang dicari.
function docHit(media, terms) {
  for (const m of media) {
    if (m.kind !== 'doc' || !m.docPages) continue;
    for (let i = 0; i < m.docPages.length; i++) {
      if (hasTerm(m.docPages[i], terms)) return { m, page: i };
    }
  }
  return null;
}

function pagesWithTerms(m, terms) {
  if (!terms || !terms.size || !m.docPages) return [];
  const out = [];
  m.docPages.forEach((t, i) => hasTerm(t, terms) && out.push(i));
  return out;
}

async function loadAll() {
  const [notes, media] = await Promise.all([db.allNotes(), db.allMediaMeta()]);
  media.forEach((m) => state.mediaMeta.set(m.id, m));
  notes.forEach((n) => {
    n.mediaIds = media.filter((m) => m.noteId === n.id).sort((a, b) => a.created - b.created).map((m) => m.id);
    if (migrateFeedTag(n)) { const { mediaIds, ...stored } = n; db.saveNote(stored); }
    state.notes.set(n.id, n);
    indexNote(n);
  });
  state.feedUnread = new Set(((await db.getMeta('feedUnread')) || []).filter((id) => state.notes.has(id)));
  state.feedPending = new Map(Object.entries((await db.getMeta('feedPending')) || {}));
}

// ---------- Teks & sorotan ----------

function highlight(text, terms) {
  if (!terms || !terms.size) return esc(text);
  let out = '';
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const n = normalize(m[0]);
    if (terms.has(n)) {
      out += esc(text.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
  }
  return out + esc(text.slice(last));
}

function snippet(body, terms, len = 160) {
  // Tabel Markdown diringkas menjadi "sel · sel" agar cuplikan tetap terbaca.
  const text = stripFormat(plainBody(body)).replace(/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/gm, '').replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/gm, '').replace(/[ \t]*(?<!\\)\|[ \t]*/g, ' · ').replace(/(\s*·)+\s/g, ' · ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  let pos = -1;
  if (terms && terms.size) {
    for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (terms.has(normalize(m[0]))) { pos = m.index; break; }
    }
  }
  if (pos < 0) return highlight(text.slice(0, len) + (text.length > len ? '…' : ''), terms);
  const start = Math.max(0, pos - 50);
  const piece = (start > 0 ? '…' : '') + text.slice(start, start + len) + (start + len < text.length ? '…' : '');
  return highlight(piece, terms);
}

// Penanda format (**tebal**, *miring*, ~~coret~~, # judul) dibuang untuk cuplikan daftar.
const stripFormat = (t) => t.replace(/^#{1,3}\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/~~(.+?)~~/g, '$1').replace(/(^|[^*\w])\*(?![\s*])(.+?)(?<![\s*])\*(?![*\w])/g, '$1$2');

// Markdown ringan: baris "Label:" ditebalkan, **tebal**, daftar, dan tautan [[Judul catatan]].
// Isi catatan tanpa label template yang belum diisi.
function visibleBody(body, type) {
  const labels = new Set((TYPES[type]?.template || '').split('\n').map((l) => l.trim()).filter(Boolean));
  const lines = body.split('\n');
  // Label template disembunyikan hanya bila bagiannya kosong (isi di baris bawahnya tetap dianggap isi).
  const isHeading = (l) => labels.has(l.trim()) || /^[^:\-•*]{1,60}:$/.test(l.trim());
  return lines.filter((l, i) => {
    if (!labels.has(l.trim())) return true;
    const next = lines.slice(i + 1).find((x) => x.trim());
    return next !== undefined && !isHeading(next);
  }).join('\n');
}

function inlineHtml(text, terms) {
  let h = highlight(text, terms);
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/~~(.+?)~~/g, '<s>$1</s>');
  h = h.replace(/(^|[^*\w])\*(?![\s*])(.+?)(?<![\s*])\*(?![*\w])/g, '$1<em>$2</em>');
  h = h.replace(/https?:\/\/[^\s<>"]+[^\s<>".,;:)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener" class="extlink">${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48)}${u.length > 56 ? '…' : ''}</a>`);
  h = h.replace(/\[\[(.+?)\]\]/g, (_, t) => `<a href="#/cari/${encodeURIComponent(t.replace(/<[^>]+>/g, ''))}" class="wikilink">${t}</a>`);
  return h;
}

function tableHtml(rows, header, terms) {
  const cell = (c, tag) => `<${tag}>${inlineHtml(c, terms)}</${tag}>`;
  const head = header ? `<thead><tr>${rows[0].map((c) => cell(c, 'th')).join('')}</tr></thead>` : '';
  const bodyRows = (header ? rows.slice(1) : rows).map((r) => `<tr>${r.map((c) => cell(c, 'td')).join('')}</tr>`).join('');
  return `<div class="tbl-wrap"><table class="note-table">${head}<tbody>${bodyRows}</tbody></table></div>`;
}

// Judul bagian yang bisa dilipat: "# Judul" (1), "## Judul" (2), "### Judul" (3),
// atau baris label tanpa isi seperti "Tatalaksana:" (2). Label yang langsung berisi ("Dosis: 500 mg") bukan judul.
function headingOf(line) {
  const t = line.trim();
  const md = t.match(/^(#{1,3})\s+(.+?)\s*#*$/);
  if (md) return { level: md[1].length, text: md[2].replace(/:$/, '').trim() };
  if (/^[^:\-•*|#!\[]{1,60}:$/.test(t)) return { level: 2, text: t.slice(0, -1).trim() };
  return null;
}
const headingKey = (h) => h.text.toLowerCase().replace(/\*\*/g, '').replace(/\s+/g, ' ');

// Judul ditampilkan sesuai EYD: huruf pertama setiap kata kapital, kecuali kata tugas yang tidak di awal.
// Hanya kata yang seluruhnya huruf kecil yang diubah, jadi singkatan (eGFR, pH, MgSO4, kgBB) tetap utuh.
// Teks aslinya tidak diubah; ini hanya tampilan.
const KATA_TUGAS = new Set(('di ke dari dan yang untuk pada dengan atau dalam oleh bagi tentang sebagai terhadap antara '
  + 'tanpa serta per kepada daripada akan agar karena sejak hingga sampai menurut melalui bila jika apabila maupun '
  + 'namun tetapi atas demi para si sang setelah sebelum saat ketika seperti secara pun').split(' '));
const KATA_INGGRIS = new Set('of the and or in on for to with by at vs'.split(' '));
const KATA_TETAP = new Set('dll dsb dkk et al sp spp mg mcg kg ml dl cm mm'.split(' ')); // singkatan/satuan huruf kecil
function judulEYD(text) {
  return String(text).split(/(https?:\/\/\S+)/).map((part, i) => {
    if (i % 2) return part; // tautan dibiarkan apa adanya
    let start = i === 0;
    return part.replace(/(:\s*)|([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’]*)/g, (m, colon, w, off, s) => {
      if (colon) { start = true; return m; }
      const first = start;
      start = false;
      const prev = s[off - 1];
      if (prev && /[\p{N}.]/u.test(prev)) return w; // 2x, i.v.
      const low = w.toLowerCase();
      if (!first && KATA_TUGAS.has(low) && (w === low || w === low[0].toUpperCase() + low.slice(1))) return low;
      if (w !== low || w.length < 2 || KATA_TETAP.has(w) || (!first && KATA_INGGRIS.has(w))) return w;
      return w[0].toUpperCase() + w.slice(1);
    });
  }).join('');
}

// Bagian khusus tampil sebagai kertas tempel berwarna, dikenali dari judulnya.
const TEMPEL = [
  ['bahaya', /red flag|tanda bahaya|kegawatan|gawat darurat|kapan (harus )?rujuk|rujukan segera/i],
  ['cerita', /analogi|cerita|ibarat|perumpamaan/i],
  ['tebak', /mnemonik|jembatan keledai|tips|pertanyaan penguji|jebakan|kenapa/i],
  ['klinis', /\bkie\b|edukasi|korelasi klinis|contoh kasus|kasus klinis/i],
];
function jenisTempel(text) {
  const t = String(text).replace(/\*\*/g, '');
  return TEMPEL.find(([, re]) => re.test(t))?.[0] || '';
}

// Isi catatan dipecah per bagian dengan kunci yang sama seperti tampilan baca (renderBody),
// dipakai untuk cuplikan hasil pencarian per bagian dan kotak Inti 30 Detik.
function sectionsOf(body, type) {
  const out = [{ key: '', title: '', lines: [] }];
  const seen = new Map();
  for (const raw of visibleBody(body || '', type).split('\n')) {
    const hd = headingOf(raw);
    if (hd) {
      let key = headingKey(hd);
      const k = (seen.get(key) || 0) + 1;
      seen.set(key, k);
      if (k > 1) key += '#' + k;
      out.push({ key, title: hd.text, lines: [] });
    } else if (raw.trim()) out[out.length - 1].lines.push(raw);
  }
  return out;
}
// Baris isi yang layak jadi poin ringkas: bukan gambar, bukan baris tabel, penanda daftar dibuang.
const pointLine = (l) => (IMG_LINE.test(l) || /^\s*\|/.test(l) ? '' : l.replace(/^\s*[-*•]\s+/, '').trim());

// Kotak "Inti 30 Detik": bagian Inti/Ringkasan bila ada; bila tidak, dirangkai dari Definisi, Red flag,
// dan Pertanyaan penguji. Tampil bila ada minimal dua poin.
const INTI_SENDIRI = /^(inti|ringkasan|poin penting|take home( message)?|kesimpulan|summary)\b/i;
const INTI_SUMBER = [
  ['Definisi', /^(definisi|pengertian)\b/i, 1],
  ['Red flag', /red flag|tanda bahaya/i, 2],
  ['Ditanya penguji', /pertanyaan penguji/i, 1],
];
// Kalimat pertama saja (titik diikuti spasi dan huruf besar/angka), agar Inti tetap 30 detik.
const kalimatPertama = (t) => { const m = t.match(/^.+?[.!?](?=\s+["“(]?[A-Z0-9])/); return m ? m[0] : t; };
function intiItems(n) {
  const secs = sectionsOf(n.body, n.type);
  const plain = (t) => t.replace(/\*\*/g, '');
  const own = secs.find((x) => INTI_SENDIRI.test(plain(x.title)));
  if (own) return own.lines.map(pointLine).filter(Boolean).slice(0, 5).map((text) => ({ label: '', text, key: own.key }));
  const items = [];
  for (const [label, re, max] of INTI_SUMBER) {
    const sec = secs.find((x) => re.test(plain(x.title)));
    if (!sec) continue;
    sec.lines.map(pointLine).filter(Boolean).slice(0, max).forEach((text) => items.push({ label, text, key: sec.key }));
  }
  items.forEach((it) => { it.text = pendek(kalimatPertama(it.text), 150); });
  return items.length >= 2 ? items : [];
}
function intiHtml(n, terms) {
  const items = intiItems(n);
  if (!items.length) return '';
  return `<section class="inti-card" aria-labelledby="inti-title"><h2 id="inti-title">Inti 30 Detik</h2><ul>${items.map((it) => `<li><button type="button" class="inti-item" data-sec="${esc(it.key)}">${it.label ? `<span class="inti-label">${esc(it.label)}</span>` : ''}<span>${inlineHtml(it.text, terms)}</span></button></li>`).join('')}</ul></section>`;
}
// "Sudah paham" per bagian utama dan mode tutup jawaban (0.21.0). Disimpan per catatan di perangkat ini.
const pahamKey = (id) => 'ck-paham:' + id;
function loadPaham(id) {
  try { return new Set(JSON.parse(localStorage.getItem(pahamKey(id)) || '[]')); } catch { return new Set(); }
}
function savePaham(id, set) {
  try { set.size ? localStorage.setItem(pahamKey(id), JSON.stringify([...set])) : localStorage.removeItem(pahamKey(id)); } catch { /* penyimpanan diblokir */ }
}
// Pasang tombol "Sudah paham" di akhir tiap bagian utama dan perbarui batang progres. Dipanggil ulang tiap isi dirender.
function decoratePaham(n) {
  const body = view().querySelector('.note .body');
  const bar = $('#paham-bar');
  if (!body || !bar) return;
  const done = loadPaham(n.id);
  const secs = [...body.children].filter((el) => el.matches('details.sec'));
  bar.classList.toggle('hidden', secs.length < 2);
  const chips = $('#bab-chips');
  if (chips) {
    chips.classList.toggle('hidden', secs.length < 2);
    chips.innerHTML = secs.map((d) => `<button type="button" data-sec="${esc(d.dataset.key)}"><i class="titik" aria-hidden="true"></i>${esc(d.querySelector(':scope > summary .sec-title')?.textContent.trim() || '')}</button>`).join('');
    chips.onclick = (e) => { const b = e.target.closest('[data-sec]'); if (b) jumpToSection(b.dataset.sec); };
  }
  const update = () => {
    const keys = secs.map((d) => d.dataset.key);
    chips?.querySelectorAll('[data-sec]').forEach((b) => b.querySelector('.titik').classList.toggle('ok', done.has(b.dataset.sec)));
    const count = keys.filter((k) => done.has(k)).length;
    bar.querySelector('span').textContent = `${count} dari ${keys.length} bagian dipahami`;
    bar.querySelector('i').style.width = keys.length ? `${(count / keys.length) * 100}%` : '0';
  };
  secs.forEach((d, i) => {
    const key = d.dataset.key;
    d.classList.add('utama');
    const sum = d.querySelector(':scope > summary');
    if (!sum.querySelector('.label-bagian')) sum.querySelector('.sec-title').insertAdjacentHTML('beforebegin', `<span class="label-bagian">Bagian ${i + 1}</span>`);
    sum.querySelector('.paham')?.remove();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'paham';
    btn.innerHTML = '<span class="kotak" aria-hidden="true"></span>Sudah paham';
    btn.setAttribute('aria-pressed', String(done.has(key)));
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      done.has(key) ? done.delete(key) : done.add(key);
      btn.setAttribute('aria-pressed', String(done.has(key)));
      savePaham(n.id, done);
      update();
    };
    sum.appendChild(btn);
  });
  update();
}

// Bagian yang dilipat diingat per catatan di perangkat ini.
const foldKey = (id) => 'ck-fold:' + id;
function loadFolds(id) {
  try { return new Set(JSON.parse(localStorage.getItem(foldKey(id)) || '[]')); } catch { return new Set(); }
}
function saveFolds(id, set) {
  try { set.size ? localStorage.setItem(foldKey(id), JSON.stringify([...set])) : localStorage.removeItem(foldKey(id)); } catch { /* penyimpanan diblokir */ }
}

// Lebar indentasi awal baris; tab dihitung 2 spasi, sama dengan satu langkah indentasi di editor.
const listIndent = (ws) => ws.replace(/\t/g, '  ').length;

function renderBody(body, terms, type, folds = null) {
  let html = '';
  const stack = [];
  const seen = new Map();
  const close = (level) => { while (stack.length && stack[stack.length - 1] >= level) { html += '</div></details>'; stack.pop(); } };
  for (const block of splitBlocks(visibleBody(body, type))) {
    if (block.type === 'table') { html += tableHtml(block.rows, block.header, terms); continue; }
    // Daftar bertingkat: indentasi (spasi atau tab) lebih dalam dari poin sebelumnya menjadi sub-poin.
    const lists = [];
    const endLists = () => { while (lists.length) { html += '</li></ul>'; lists.pop(); } };
    for (const raw of block.lines) {
      const hd = headingOf(raw);
      if (hd) {
        endLists();
        close(hd.level);
        let key = headingKey(hd);
        const n = (seen.get(key) || 0) + 1;
        seen.set(key, n);
        if (n > 1) key += '#' + n;
        const open = !(folds && folds.has(key));
        const tempel = jenisTempel(hd.text);
        html += `<details class="sec lv-${hd.level}${tempel ? ' tempel t-' + tempel : ''}" data-key="${esc(key)}"${open ? ' open' : ''}><summary><span class="chev" aria-hidden="true">${icon('chevron')}</span><span class="sec-title" role="heading" aria-level="${hd.level + 1}">${inlineHtml(judulEYD(hd.text), terms)}</span></summary><div class="sec-body">`;
        stack.push(hd.level);
        continue;
      }
      const img = raw.match(IMG_LINE);
      if (img) {
        endLists();
        html += `<figure class="inline-img" data-mid="${esc(img[2])}"><span class="img-ph">🖼️</span>${img[1].trim() ? `<figcaption>${inlineHtml(img[1], terms)}</figcaption>` : ''}</figure>`;
        continue;
      }
      const listItem = raw.match(/^([ \t]*)[-*•]\s+(.*)$/);
      if (listItem) {
        const indent = listIndent(listItem[1]);
        while (lists.length > 1 && indent < lists[lists.length - 1]) {
          // Indentasi di antara dua tingkat (tidak rata) dianggap setingkat dengan poin terdalam.
          if (indent > lists[lists.length - 2]) { lists[lists.length - 1] = indent; break; }
          html += '</li></ul>';
          lists.pop();
        }
        if (!lists.length || indent > lists[lists.length - 1]) { html += `<ul class="lv-${Math.min(lists.length, 2)}"><li>`; lists.push(indent); }
        else html += '</li><li>';
        html += inlineHtml(listItem[2], terms);
        continue;
      }
      endLists();
      let h = inlineHtml(raw, terms);
      const label = h.match(/^([^:<]{1,60}):(.*)$/);
      if (label) h = `<span class="label">${label[1]}:</span>${label[2]}`;
      html += h.trim() ? `<p>${h}</p>` : '<div class="gap"></div>';
    }
    endLists();
  }
  close(0);
  return html;
}

// Teks dokumen (pratinjau Word/Excel/teks): paragraf biasa, tabel Markdown tampil sebagai tabel.
function docTextHtml(text, terms) {
  return splitBlocks(text).map((b) => (b.type === 'table'
    ? tableHtml(b.rows, b.header, terms)
    : b.lines.map((l) => (l.trim() ? `<p>${highlight(l, terms)}</p>` : '')).join(''))).join('');
}

// Satuan halaman dokumen untuk label.
function pageUnit(m, cap = false) {
  const u = m.docType === 'pptx' ? 'slide' : m.docType === 'xlsx' ? 'sheet' : 'hal';
  return cap ? { slide: 'Slide', sheet: 'Sheet', hal: 'Halaman' }[u] : u;
}

// ---------- Tampilan: beranda & pencarian ----------

function renderHome() {
  releaseUrls();
  view().innerHTML = `
    <div class="searchbar">
      <div class="searchbox">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2a8 8 0 0 1 6.32 12.9l5.39 5.4-1.41 1.4-5.4-5.39A8 8 0 1 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"/></svg>
        <input id="q" type="search" placeholder="Cari: dm, nyeri dada, metformin…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" value="${esc(state.query)}">
        <button id="clearq" class="iconbtn ${state.query ? '' : 'hidden'}" aria-label="Hapus pencarian">✕</button>
      </div>
      <div class="filters">
        ${hasFreshNotes() ? `<button class="chip fresh-chip ${state.filterFresh ? 'on' : ''}" data-fresh>✨ Auto updates${state.feedUnread.size ? ` <b class="dot-count">${state.feedUnread.size}</b>` : ''}</button>` : ''}
        <button class="chip ${state.filterType === '' ? 'on' : ''}" data-type="">Semua</button>
        ${visibleTypes(state.filterType).map(([k, t]) => `<button class="chip ${state.filterType === k ? 'on' : ''}" data-type="${k}">${t.icon} ${esc(t.label)}</button>`).join('')}
        <select id="stasefilter" class="chip ${state.filterStase ? 'on' : ''}" aria-label="Filter stase">
          <option value="">Semua stase</option>
          ${allStase().map((s) => `<option ${s === state.filterStase ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="results" class="results"></div>
    <a href="#/cepat/baru" class="fab quick-fab" aria-label="Catatan cepat" title="Catatan cepat">⚡</a>
    <a href="#/baru" class="fab" aria-label="Catatan baru" title="Catatan baru">${icon('plus')}</a>`;
  const q = $('#q');
  let t;
  q.addEventListener('input', () => {
    state.query = q.value;
    $('#clearq').classList.toggle('hidden', !q.value);
    clearTimeout(t);
    t = setTimeout(renderResults, 40);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('#results .card');
      if (first && !matchMedia('(pointer: coarse)').matches) location.hash = first.getAttribute('href');
      else q.blur();
    }
  });
  $('#clearq').onclick = () => { state.query = ''; q.value = ''; q.focus(); $('#clearq').classList.add('hidden'); renderResults(); };
  const freshChip = view().querySelector('[data-fresh]');
  if (freshChip) freshChip.onclick = () => { state.filterFresh = !state.filterFresh; freshChip.classList.toggle('on', state.filterFresh); renderResults(); };
  view().querySelectorAll('.chip[data-type]').forEach((b) => (b.onclick = () => {
    state.filterType = b.dataset.type;
    view().querySelectorAll('.chip[data-type]').forEach((x) => x.classList.toggle('on', x === b));
    renderResults();
  }));
  $('#stasefilter').onchange = (e) => { state.filterStase = e.target.value; e.target.classList.toggle('on', !!e.target.value); renderResults(); };
  if (!matchMedia('(pointer: coarse)').matches) q.focus();
  renderResults();
}

function allStase() {
  const set = new Set(STASE);
  state.notes.forEach((n) => n.stase && set.add(n.stase));
  return [...set];
}

function renderResults() {
  const box = $('#results');
  if (!box) return;
  const started = performance.now();
  let items;
  let terms = null;
  if (state.query.trim()) {
    const r = state.index.search(state.query);
    terms = r.terms;
    items = r.results.map((x) => state.notes.get(x.id)).filter(Boolean);
  } else {
    items = [...state.notes.values()].filter((n) => !n.quick).sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
  }
  if (state.filterFresh) items = items.filter(isFreshNote).sort((a, b) => b.created - a.created);
  if (state.filterType) items = items.filter((n) => n.type === state.filterType);
  if (state.filterStase) items = items.filter((n) => n.stase === state.filterStase);
  const ms = performance.now() - started;

  if (!state.query.trim() && ![...state.notes.values()].some((n) => !n.quick)) {
    box.innerHTML = quickBannerHtml() + `
      <div class="empty">
        <div class="big">🩺</div>
        <h2>Belum Ada Catatan</h2>
        <p>Tekan <b>＋</b> untuk menulis catatan kasus, topik, obat, atau prosedur. Foto, video, dan rekaman suara bisa dilampirkan. Semua tersimpan di perangkat ini dan bisa dicari tanpa internet.</p>
        <button class="btn ghost" id="demo">Coba dengan contoh catatan</button>
      </div>`;
    $('#demo').onclick = loadDemo;
    return;
  }
  const head = state.query.trim()
    ? `<div class="meta-line">${items.length} hasil · ${ms < 1 ? '<1' : ms.toFixed(0)} ms</div>`
    : `<div class="meta-line">${items.length} catatan · terbaru</div>`;
  if (!items.length) {
    box.innerHTML = head + `<div class="empty small"><p>Tidak ada catatan yang cocok dengan “${esc(state.query)}”.</p></div>`;
    return;
  }
  box.innerHTML = quickBannerHtml() + harianBannerHtml() + head + items.slice(0, 150).map((n) => cardHtml(n, terms)).join('');
  box.onclick = (e) => {
    const hit = e.target.closest('.sec-hit');
    if (hit) state.jumpSec = hit.dataset.sec;
  };
  // Muat thumbnail gambar pertama setelah daftar tampil.
  box.querySelectorAll('[data-thumb]').forEach(async (img) => {
    const m = await db.getMedia(img.dataset.thumb);
    if (m && (m.thumb || m.blob) && img.isConnected) img.src = objUrl(m.thumb || m.blob);
  });
}

// Hingga dua bagian catatan yang memuat kata dicari, masing-masing dengan nama bagian; ketuk untuk langsung ke bagian itu.
function secHitsHtml(n, terms) {
  if (!terms || !terms.size) return '';
  const hits = sectionsOf(n.body, n.type).filter((x) => x.title && (hasTerm(x.title, terms) || x.lines.some((l) => hasTerm(l, terms)))).slice(0, 2);
  return hits.map((x) => `<p class="snip sec-hit" data-sec="${esc(x.key)}"><b>${highlight(judulEYD(x.title.replace(/\*\*/g, '')), terms)} ›</b> ${snippet(x.lines.join('\n'), terms, 130)}</p>`).join('');
}

function cardHtml(n, terms) {
  const t = TYPES[n.type] || TYPES.bebas;
  const media = currentMedia(n);
  const counts = { image: 0, video: 0, audio: 0, doc: 0 };
  media.forEach((m) => counts[m.kind]++);
  const firstImg = media.find((m) => m.kind === 'image') || media.find((m) => m.kind === 'doc' && m.hasThumb);
  const matchedMedia = terms && media.find((m) => hasTerm(`${m.caption || ''} ${m.name || ''}`, terms));
  const bodyHit = terms && (hasTerm(n.title, terms) || hasTerm(n.body, terms));
  const dh = terms && !bodyHit && !matchedMedia ? docHit(media, terms) : null;
  return `
    <a class="card ${state.feedUnread.has(n.id) ? 'unread' : ''}" href="#/${n.quick ? 'cepat' : 'catatan'}/${n.id}">
      <div class="card-main">
        <div class="card-top">${n.quick ? '<span class="badge t-cepat">⚡ Catatan cepat</span>' : `<span class="badge t-${n.type}">${t.icon} ${t.label}</span>`}${n.stase ? `<span class="badge">${esc(n.stase)}</span>` : ''}${n.pinned ? '<span class="pin">📌</span>' : ''}</div>
        <h3>${highlight(n.title ? judulEYD(n.title) : '(tanpa judul)', terms)}</h3>
        ${secHitsHtml(n, terms) || `<p class="snip">${snippet(visibleBody(n.body, n.type), terms)}</p>`}
        ${matchedMedia ? `<p class="snip media-hit">${KIND_ICON[matchedMedia.kind]} ${highlight(matchedMedia.caption || matchedMedia.name, terms)}</p>` : ''}
        ${dh ? `<p class="snip media-hit doc-hit"><b>📄 ${esc(dh.m.name)}${dh.m.pageCount ? ` · hal. ${dh.page + 1}` : ''}</b> ${snippet(dh.m.docPages[dh.page], terms, 120)}</p>` : ''}
        <div class="card-foot">
          ${n.tags.slice(0, 4).map((x) => `<span class="tag">#${highlight(x, terms)}</span>`).join('')}
          <span class="spacer"></span>
          ${counts.image ? `<span>🖼️ ${counts.image}</span>` : ''}${counts.video ? `<span>🎬 ${counts.video}</span>` : ''}${counts.audio ? `<span>🎙️ ${counts.audio}</span>` : ''}${counts.doc ? `<span>📄 ${counts.doc}</span>` : ''}
          <span>${fmtDate(n.updated)}</span>
        </div>
      </div>
      ${firstImg ? `<img class="thumb" alt="" data-thumb="${firstImg.id}">` : ''}
    </a>`;
}

// ---------- Tampilan: detail catatan ----------

async function renderNote(id) {
  releaseUrls();
  const n = state.notes.get(id);
  if (!n) { location.hash = '#/'; return; }
  if (n.quick) { location.replace('#/cepat/' + id); return; }
  if (state.feedUnread.delete(id)) db.setMeta('feedUnread', [...state.feedUnread]);
  const t = TYPES[n.type] || TYPES.bebas;
  const terms = state.query.trim() ? state.index.search(state.query).terms : null;
  const folds = loadFolds(n.id);
  view().innerHTML = `
    <div class="topbar">
      <a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a>
      <span class="grow crumb">${t.icon} ${esc(n.title ? judulEYD(n.title) : '(tanpa judul)')}</span>
      <button class="iconbtn" id="tutupbtn" aria-label="Mode tutup jawaban" aria-pressed="false" title="Tutup jawaban: isi disamarkan, ketuk untuk membuka">${icon('eyeoff')}</button>
      <button class="iconbtn" id="foldall" aria-label="Lipat semua bagian" title="Lipat / buka semua bagian">${icon('collapse')}</button>
      <button class="iconbtn pinbtn ${n.pinned ? 'on' : ''}" id="pin" aria-label="Sematkan di atas daftar" aria-pressed="${!!n.pinned}" title="Sematkan">${icon('pin')}</button>
    </div>
    <div class="note-find hidden" id="nf">
      <input id="nf-q" type="search" placeholder="Cari di catatan ini" aria-label="Cari di catatan ini" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      <span class="dv-count" id="nf-count"></span>
      <button class="iconbtn" data-nf="prev" aria-label="Hasil sebelumnya">${icon('up')}</button>
      <button class="iconbtn" data-nf="next" aria-label="Hasil berikutnya">${icon('down')}</button>
      <button class="iconbtn" data-nf="close" aria-label="Tutup pencarian">${icon('x')}</button>
    </div>
    <article class="note">
      <header class="note-head">
      <div class="page-icon" aria-hidden="true">${t.icon}</div>
      <div class="note-head-isi">
      ${n.stase ? `<span class="stase-pil">${esc(n.stase)} · ${t.label}</span>` : ''}
      <h1>${highlight(n.title ? judulEYD(n.title) : '(tanpa judul)', terms)}</h1>
      <dl class="props">
        <div><dt>Jenis</dt><dd><span class="badge t-${n.type}">${t.label}</span></dd></div>
        ${n.stase ? `<div><dt>Stase</dt><dd>${esc(n.stase)}</dd></div>` : ''}
        ${n.tags.length ? `<div><dt>Tag</dt><dd class="tags">${n.tags.map((x) => `<a class="tag" href="#/cari/${encodeURIComponent(x)}">#${esc(x)}</a>`).join('')}</dd></div>` : ''}
        <div><dt>Diubah</dt><dd>${fmtDate(n.updated)} <span class="muted">· dibuat ${fmtDate(n.created)}</span></dd></div>
      </dl>
      </div>
      </header>
      ${n.id.startsWith('ilmu-') ? '<p class="fresh-note">✨ Dirangkum otomatis oleh Claude dari sumber di kartu Rujukan. Cocokkan dengan sumber aslinya sebelum dipakai untuk pasien.</p>' : ''}
      ${revisionBannerHtml(n)}
      ${intiHtml(n, terms)}
      <nav class="bab-chips hidden" id="bab-chips" aria-label="Lompat ke bagian"></nav>
      <div class="paham-bar hidden" id="paham-bar"><span></span><div class="batang" aria-hidden="true"><i></i></div></div>
      <button type="button" class="saklar" id="saklar" aria-pressed="false">${icon('eyeoff')}<span class="grow">Mode tutup jawaban</span><span class="pil">MATI</span></button>
      <nav class="toc-card hidden" id="toc-inline" aria-label="Daftar isi"></nav>
      <section class="ref-card hidden" id="refs" aria-labelledby="refs-title"></section>
      <div class="body">${renderBody(n.body, terms, n.type, folds)}</div>
      <div id="gallery" class="gallery"></div>
      ${relatedHtml(n)}
      <button class="btn danger ghost" id="del">${icon('trash')} Hapus catatan</button>
      <div class="note-fabs">
        <button class="mini-fab hidden" id="totop" aria-label="Kembali ke atas" title="Ke atas">${icon('up')}</button>
        <button class="mini-fab hidden" id="tocbtn" aria-label="Daftar Isi" title="Daftar Isi" aria-haspopup="dialog">${icon('toc')}</button>
        <button class="mini-fab" id="findbtn" aria-label="Cari di catatan ini" title="Cari di catatan ini">${icon('search')}</button>
      </div>
    </article>
    <dialog class="sheet" id="sheet" aria-labelledby="sheet-title">
      <div class="sheet-head"><h2 id="sheet-title"></h2><button type="button" class="iconbtn" data-close aria-label="Tutup">${icon('x')}</button></div>
      <div class="sheet-body"></div>
    </dialog>
    ${modeBarHtml('read')}`;
  $('#pin').onclick = async () => {
    n.pinned = !n.pinned;
    touch(n);
    const { mediaIds, ...stored } = n;
    await db.saveNote(stored);
    scheduleSync();
    $('#pin').classList.toggle('on', n.pinned);
    $('#pin').setAttribute('aria-pressed', String(n.pinned));
    toast(n.pinned ? 'Disematkan di atas daftar' : 'Sematan dilepas');
  };
  bindFolds(n, folds);
  decoratePaham(n);
  bindTutup();
  view().querySelectorAll('.inti-item').forEach((b) => (b.onclick = () => {
    if (document.body.classList.contains('tutup') && !b.classList.contains('buka')) { b.classList.add('buka'); return; }
    jumpToSection(b.dataset.sec);
  }));
  state.noteNav = setupNoteNav(n);
  bindModeBar('read', n.id);
  restoreReadAnchor();
  $('#del').onclick = async () => {
    if (!confirm('Hapus catatan ini beserta semua medianya? Tidak bisa dibatalkan.')) return;
    await db.deleteNote(n.id);
    await addTombstone(n.id);
    scheduleSync();
    n.mediaIds.forEach((m) => state.mediaMeta.delete(m));
    state.index.remove(n.id);
    state.notes.delete(n.id);
    toast('Catatan dihapus');
    location.hash = '#/';
  };
  hydrateInlineImages(view(), n);
  bindRevisionBanner(n);
  if (state.openRevPreview === n.id) { state.openRevPreview = null; if (state.feedPending.has(n.id)) showRevisionPreview(n); }
  bindNoteFind(n, terms);
  const gallery = $('#gallery');
  const inline = inlineImageIds(n.body);
  for (const meta of currentMedia(n)) {
    if (inline.has(meta.id)) continue;
    if (meta.kind === 'doc') {
      if (!gallery.isConnected) return;
      gallery.appendChild(docFigure(n, meta, terms));
      continue;
    }
    const m = await db.getMedia(meta.id);
    if (!m || !gallery.isConnected) continue;
    const url = objUrl(m.blob);
    const cap = m.caption ? `<figcaption>${highlight(m.caption, terms)}</figcaption>` : '';
    const el = document.createElement('figure');
    el.className = 'm-' + m.kind;
    if (m.kind === 'image') { el.innerHTML = cap; el.prepend(annotatedImage(url, m, m.caption, n)); }
    else if (m.kind === 'video') el.innerHTML = `<video src="${url}" controls playsinline preload="metadata"></video>${cap}`;
    else el.innerHTML = `<div class="audio-row"><span>🎙️</span><audio src="${url}" controls preload="metadata"></audio></div>${cap}`;
    gallery.appendChild(el);
  }
}

// Mode tutup jawaban: berlaku selama sesi ini, untuk semua catatan yang dibuka.
function bindTutup() {
  const btn = $('#tutupbtn');
  const sync = () => {
    const on = document.body.classList.contains('tutup');
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    const sk = $('#saklar');
    if (sk) { sk.setAttribute('aria-pressed', String(on)); sk.querySelector('.pil').textContent = on ? 'NYALA' : 'MATI'; }
  };
  const sk = $('#saklar');
  if (sk) sk.onclick = () => btn.click();
  btn.onclick = () => {
    const on = document.body.classList.toggle('tutup');
    view().querySelectorAll('.note .body .buka').forEach((el) => el.classList.remove('buka'));
    sync();
    toast(on ? 'Tutup jawaban: ketuk isi untuk membuka' : 'Semua isi terlihat lagi');
  };
  view().querySelector('.note .body').addEventListener('click', (e) => {
    if (!document.body.classList.contains('tutup')) return;
    const el = e.target.closest('p, li, td');
    if (!el || el.classList.contains('buka') || el.closest('summary')) return;
    e.preventDefault();
    el.classList.add('buka');
  });
  sync();
}

// Cari kata di dalam catatan yang sedang dibuka: sorot semua, lompat antar hasil.
function bindNoteFind(n, initialTerms) {
  const bar = $('#nf');
  const input = $('#nf-q');
  const countEl = $('#nf-count');
  const bodyEl = view().querySelector('.note .body');
  const titleEl = view().querySelector('.note h1');
  let marks = [];
  let cur = -1;
  const show = (i) => {
    if (!marks.length) { cur = -1; countEl.textContent = input.value.trim() ? 'Tidak ada' : ''; return; }
    cur = (i + marks.length) % marks.length;
    openAncestors(marks[cur]);
    marks.forEach((el, k) => el.classList.toggle('cur', k === cur));
    countEl.textContent = `${cur + 1}/${marks.length}`;
    marks[cur].scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const apply = (terms, jump = true) => {
    titleEl.innerHTML = highlight(n.title ? judulEYD(n.title) : '(tanpa judul)', terms);
    bodyEl.innerHTML = renderBody(n.body, terms, n.type, loadFolds(n.id));
    hydrateInlineImages(bodyEl, n);
    decoratePaham(n);
    state.noteNav?.();
    marks = [...view().querySelectorAll('.note h1 mark, .note .body mark')];
    if (jump) show(0); else { cur = -1; countEl.textContent = marks.length ? `${marks.length} hasil` : ''; }
  };
  const open = () => { bar.classList.remove('hidden'); input.focus(); };
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => apply(termsForQuery(input.value)), 150); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); show(cur + (e.shiftKey ? -1 : 1)); }
    if (e.key === 'Escape') bar.querySelector('[data-nf="close"]').click();
  });
  bar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-nf]')?.dataset.nf;
    if (act === 'next') show(cur + 1);
    else if (act === 'prev') show(cur - 1);
    else if (act === 'close') { bar.classList.add('hidden'); input.value = ''; apply(new Set(), false); }
  });
  $('#findbtn').onclick = () => (bar.classList.contains('hidden') ? open() : input.focus());
  // Tombol ke atas muncul setelah layar digulir cukup jauh.
  const topBtn = $('#totop');
  topBtn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  const onScroll = () => {
    if (!document.body.contains(topBtn)) { window.removeEventListener('scroll', onScroll); return; }
    topBtn.classList.toggle('hidden', window.scrollY < 400);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  // Dibuka dari hasil pencarian: kata yang dicari sudah disorot, langsung tampilkan bilah cari.
  if (initialTerms && initialTerms.size && state.query.trim()) {
    bar.classList.remove('hidden');
    input.value = state.query;
    marks = [...view().querySelectorAll('.note h1 mark, .note .body mark')];
    countEl.textContent = marks.length ? `${marks.length} hasil` : '';
    const sec = state.jumpSec;
    state.jumpSec = null;
    const inSec = sec ? marks.findIndex((m) => m.closest('details.sec')?.closest(`details.sec[data-key="${CSS.escape(sec)}"]`)) : -1;
    if (marks.length) requestAnimationFrame(() => show(Math.max(0, inSec)));
  }
}

// ---------- Daftar isi dan rujukan ----------
// Bagian rujukan dikeluarkan dari alur baca dan dikumpulkan di kartu Rujukan di bawah Daftar Isi;
// tiap barisnya membuka lembar (show/hide).
const REF_SECTION = /^(daftar singkatan|singkatan|sumber|referensi|rujukan|daftar pustaka|guideline( terkait)?|pedoman terkait)$/i;
const TOC_MIN = 3;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const tocOpenKey = 'ck-toc-open';

function openSheet(title, content) {
  const dlg = $('#sheet');
  if (!dlg) return;
  $('#sheet-title').textContent = title;
  const body = dlg.querySelector('.sheet-body');
  body.replaceChildren(...(typeof content === 'string' ? [] : [content]));
  if (typeof content === 'string') body.innerHTML = content;
  body.scrollTop = 0;
  if (!dlg.open) dlg.showModal();
  return dlg;
}

function closeSheet() {
  const dlg = $('#sheet');
  if (dlg?.open) dlg.close();
}

// Lompat ke judul bagian: buka bagian induk yang terlipat, gulir dengan memperhitungkan bilah yang menempel.
function jumpToSection(key) {
  const sec = [...view().querySelectorAll('.note .body details.sec')].find((d) => d.dataset.key === key);
  if (!sec) return;
  openAncestors(sec);
  const sum = sec.firstElementChild;
  const getTop = () => sum.getBoundingClientRect().top + window.scrollY - stickyBottom() - 8;
  sum.focus({ preventScroll: true });
  // Gambar yang baru termuat saat melintas menggeser posisi; setelah gulir halus selesai, sejajarkan ulang.
  if (reducedMotion()) { scrollToAnchor(getTop); return; }
  window.scrollTo({ top: Math.max(0, getTop()), behavior: 'smooth' });
  let settled = false;
  const settle = () => { if (!settled) { settled = true; scrollToAnchor(getTop); } };
  window.addEventListener('scrollend', settle, { once: true });
  setTimeout(settle, 900);
}

const refIcon = (title) => (/singkatan/i.test(title) ? 'abbr' : /guideline|pedoman/i.test(title) ? 'guide' : 'library');

function tocHtml(items, current) {
  return `<ol class="toc-list">${items.map((it) => `<li class="toc-l${it.level}"><button type="button" class="toc-link" data-key="${esc(it.key)}"${it.key === current ? ' aria-current="location"' : ''}>${esc(it.title)}</button></li>`).join('')}</ol>`;
}

// Dipanggil setiap kali isi catatan dirender ulang (mis. oleh pencarian di catatan).
function setupNoteNav(n) {
  const bodyEl = view().querySelector('.note .body');
  const refsEl = $('#refs');
  const inline = $('#toc-inline');
  const fab = $('#tocbtn');
  const dlg = $('#sheet');
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) { closeSheet(); return; }
    const link = e.target.closest('.toc-link');
    if (link) { closeSheet(); jumpToSection(link.dataset.key); }
  });
  inline.addEventListener('click', (e) => { const link = e.target.closest('.toc-link'); if (link) jumpToSection(link.dataset.key); });
  inline.addEventListener('toggle', (e) => { try { localStorage.setItem(tocOpenKey, e.target.open ? '1' : '0'); } catch { /* diblokir */ } }, true);
  let refs = [];
  refsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ref]');
    if (b) openSheet(refs[+b.dataset.ref].title, refs[+b.dataset.ref].node.cloneNode(true));
  });
  let items = [];
  fab.onclick = () => openSheet('Daftar Isi', tocHtml(items, readAnchor()));
  const refresh = () => {
    refs = [];
    for (const d of [...bodyEl.querySelectorAll('details.sec')]) {
      if (!d.isConnected) continue;
      const title = d.querySelector(':scope > summary .sec-title')?.textContent.trim() || '';
      if (!REF_SECTION.test(title)) continue;
      const node = d.querySelector(':scope > .sec-body');
      refs.push({ title, node, count: node.querySelectorAll(':scope > ul > li').length });
      d.remove();
    }
    refsEl.classList.toggle('hidden', !refs.length);
    refsEl.innerHTML = `<h2 class="ref-head" id="refs-title"><span class="toc-ic" aria-hidden="true">${icon('library')}</span>Rujukan</h2>`
      + '<ul class="ref-list">' + refs.map((r, i) => `<li><button type="button" class="ref-row" data-ref="${i}" aria-haspopup="dialog">`
      + `<span class="ref-ic" aria-hidden="true">${icon(refIcon(r.title))}</span>`
      + `<span class="ref-text"><span class="ref-name">${esc(r.title)}</span>${r.count ? `<span class="ref-sub">${r.count} butir</span>` : ''}</span>`
      + `<span class="ref-go" aria-hidden="true">${icon('chevron')}</span></button></li>`).join('') + '</ul>';
    items = [...bodyEl.querySelectorAll('details.sec')].map((d) => ({
      key: d.dataset.key,
      level: +(d.className.match(/lv-(\d)/)?.[1] || 2),
      title: d.querySelector(':scope > summary .sec-title').textContent.trim(),
    }));
    const show = items.length >= TOC_MIN;
    fab.classList.toggle('hidden', !show);
    inline.classList.toggle('hidden', !show);
    if (show) {
      let open = true;
      try { open = localStorage.getItem(tocOpenKey) !== '0'; } catch { /* diblokir */ }
      inline.innerHTML = `<details${open ? ' open' : ''}><summary><span class="toc-ic" aria-hidden="true">${icon('toc')}</span>Daftar Isi <span class="muted">· ${items.length} bagian</span></summary>${tocHtml(items)}</details>`;
    } else inline.innerHTML = '';
  };
  refresh();
  return refresh;
}

// ---------- Bagian yang bisa dilipat ----------

function openAncestors(el) {
  for (let d = el?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
}

function bindFolds(n, folds) {
  const body = view().querySelector('.note .body');
  const btn = $('#foldall');
  const secs = () => [...body.querySelectorAll('details.sec')];
  const sync = () => {
    const all = secs();
    btn.classList.toggle('hidden', !all.length);
    const anyOpen = all.some((d) => d.open);
    btn.innerHTML = icon(anyOpen ? 'collapse' : 'expand');
    btn.setAttribute('aria-label', anyOpen ? 'Lipat semua bagian' : 'Buka semua bagian');
  };
  // Hanya ketukan pengguna yang diingat; bagian yang dibuka otomatis oleh pencarian tidak mengubah simpanan.
  body.addEventListener('click', (e) => {
    const sum = e.target.closest('summary');
    if (!sum || e.target.closest('a')) return;
    const d = sum.parentElement;
    setTimeout(() => {
      d.open ? folds.delete(d.dataset.key) : folds.add(d.dataset.key);
      saveFolds(n.id, folds);
      sync();
    }, 0);
  });
  btn.onclick = () => {
    const all = secs();
    const close = all.some((d) => d.open);
    all.forEach((d) => { d.open = !close; close ? folds.add(d.dataset.key) : folds.delete(d.dataset.key); });
    saveFolds(n.id, folds);
    sync();
  };
  sync();
}

// ---------- Mode Baca / Ubah ----------
// Tombol mode selalu mengambang di bawah layar. Saat berpindah, posisi bagian yang sedang dibaca/ditulis dibawa ikut.

function modeBarHtml(mode) {
  const b = (m, ic, label) => `<button type="button" data-mode="${m}" aria-pressed="${mode === m}" title="${label} (Ctrl/⌘+E)">${icon(ic)}<span>${label}</span></button>`;
  const tutor = mode === 'read' ? `<button type="button" data-mode="tutor" aria-pressed="false" title="Mode Tutor: presentasi slide dengan penjelasan tutor">${icon('tutor')}<span>Tutor</span></button>` : '';
  return `<nav class="modebar" aria-label="Mode catatan">${b('read', 'read', 'Baca')}${b('edit', 'edit', 'Ubah')}${tutor}</nav>`;
}

// Saat tidak dipakai, bilah menciut menjadi ikon mode aktif; ketuk, arahkan kursor, atau fokus keyboard untuk membukanya.
const MODEBAR_IDLE = 2500;
function bindModeBar(mode, id) {
  const bar = view().querySelector('.modebar');
  let timer;
  const collapse = () => { clearTimeout(timer); if (!bar.matches(':hover, :focus-within')) bar.classList.add('compact'); };
  let expandedAt = 0;
  const expand = () => { bar.classList.remove('compact'); expandedAt = Date.now(); clearTimeout(timer); timer = setTimeout(collapse, MODEBAR_IDLE); };
  bar.onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    if (bar.classList.contains('compact')) { expand(); return; }
    if (b.dataset.mode === 'tutor') { location.hash = '#/tutor/' + id; return; }
    if (b.dataset.mode !== mode) switchMode();
    else expand();
  };
  bar.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') expand(); });
  bar.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') timer = setTimeout(collapse, 600); });
  bar.addEventListener('focusin', expand);
  bar.addEventListener('focusout', () => { timer = setTimeout(collapse, 600); });
  // Menggulir atau mengetik berarti pengguna sedang membaca/menulis: ciutkan agar tidak menutupi isi.
  const busy = () => {
    if (!bar.isConnected) { window.removeEventListener('scroll', busy); return; }
    // Gulir sisa (momentum) tepat setelah bilah diketuk tidak langsung menciutkannya lagi.
    if (!bar.classList.contains('compact') && Date.now() - expandedAt > 800) collapse();
  };
  window.addEventListener('scroll', busy, { passive: true });
  $('#e-body')?.addEventListener('input', busy);
  timer = setTimeout(collapse, MODEBAR_IDLE);
}

async function switchMode() {
  const editing = !!state.editor && !!$('#e-body');
  if (!editing) {
    const id = location.hash.split('/')[2];
    if (!id || !state.notes.has(id)) return;
    state.anchor = readAnchor();
    location.replace('#/ubah/' + id);
    return;
  }
  const ed = state.editor;
  const id = ed.note.id;
  const anchor = editAnchor();
  if (ed.dirty || ed.isNew) {
    if (!(await saveEditor(false))) { toast(ed.isNew ? 'Tulis sesuatu dulu sebelum membaca' : 'Belum bisa disimpan'); return; }
  } else {
    state.editor = null;
  }
  state.anchor = anchor;
  location.replace('#/catatan/' + id);
}

// Batas bawah bilah yang menempel di atas layar, untuk menghitung posisi baca.
function stickyBottom() {
  return Math.max(0, ...['.appbar', '#view .topbar', '#view .body-tools', '#nf:not(.hidden)'].map((sel) => $(sel)?.getBoundingClientRect().bottom || 0));
}

// Judul bagian terakhir yang sudah lewat di bagian atas layar (null = masih di awal catatan).
function readAnchor() {
  const limit = stickyBottom() + 24;
  let key = null;
  for (const d of view().querySelectorAll('.note .body details.sec')) {
    const r = d.firstElementChild.getBoundingClientRect();
    if (!r.height) continue; // di dalam bagian yang terlipat
    if (r.top <= limit) key = d.dataset.key; else break;
  }
  return key;
}

function scrollToAnchor(getTop) {
  let done = false;
  const stop = () => { done = true; };
  const align = () => { if (!done) { const y = getTop(); if (y != null) window.scrollTo(0, Math.max(0, y)); } };
  requestAnimationFrame(align);
  // Gambar yang termuat belakangan menggeser isi; sejajarkan lagi sampai pengguna mulai menggulir.
  ['touchstart', 'wheel', 'keydown'].forEach((ev) => window.addEventListener(ev, stop, { once: true, passive: true }));
  setTimeout(stop, 2000);
  view().addEventListener('load', align, true);
  setTimeout(() => view().removeEventListener('load', align, true), 2100);
}

function restoreReadAnchor() {
  const key = state.anchor;
  state.anchor = null;
  if (!key) return;
  const sec = [...view().querySelectorAll('.note .body details.sec')].find((d) => d.dataset.key === key);
  if (!sec) return;
  openAncestors(sec.parentElement);
  scrollToAnchor(() => sec.getBoundingClientRect().top + window.scrollY - stickyBottom() - 8);
}

// Judul bagian dari setiap baris teks editor, dengan kunci yang sama seperti tampilan baca.
function headingLines(text) {
  const seen = new Map();
  const out = [];
  text.split('\n').forEach((line, i) => {
    const h = headingOf(line);
    if (!h) return;
    let key = headingKey(h);
    const c = (seen.get(key) || 0) + 1;
    seen.set(key, c);
    if (c > 1) key += '#' + c;
    out.push({ i, key });
  });
  return out;
}

// Posisi atas setiap baris di dalam textarea (memperhitungkan baris yang terbungkus).
function textareaLineTops(ta) {
  const cs = getComputedStyle(ta);
  const m = document.createElement('div');
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'tabSize']) m.style[p] = cs[p];
  Object.assign(m.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', width: ta.offsetWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', borderStyle: 'solid' });
  for (const line of ta.value.split('\n')) {
    const d = document.createElement('div');
    d.textContent = line || '​';
    m.appendChild(d);
  }
  document.body.appendChild(m);
  const tops = [...m.children].map((d) => d.offsetTop);
  m.remove();
  return tops;
}

function editAnchor() {
  const ta = $('#e-body');
  if (!ta) return null;
  let idx;
  if (document.activeElement === ta) {
    idx = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
  } else {
    const y = stickyBottom() + 12 - ta.getBoundingClientRect().top;
    if (y < 0) return null;
    const tops = textareaLineTops(ta);
    idx = 0;
    while (idx + 1 < tops.length && tops[idx + 1] <= y) idx++;
  }
  let key = null;
  for (const h of headingLines(ta.value)) { if (h.i <= idx) key = h.key; else break; }
  return key;
}

function restoreEditAnchor() {
  const key = state.anchor;
  state.anchor = null;
  const ta = $('#e-body');
  const h = key && ta && headingLines(ta.value).find((x) => x.key === key);
  if (!h) return;
  const tops = textareaLineTops(ta);
  scrollToAnchor(() => ta.getBoundingClientRect().top + window.scrollY + tops[h.i] - stickyBottom() - 8);
  // Di laptop kursor langsung ditaruh di bagian itu; di iPhone tidak, agar keyboard tidak muncul tiba-tiba.
  if (matchMedia('(pointer: fine)').matches) {
    const pos = ta.value.split('\n').slice(0, h.i + 1).join('\n').length;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(pos, pos);
  }
}

// Mengisi gambar di dalam teks catatan dari penyimpanan perangkat.
async function hydrateInlineImages(root, note) {
  for (const fig of root.querySelectorAll('figure.inline-img[data-mid]')) {
    const m = note.mediaIds.includes(fig.dataset.mid) ? await db.getMedia(fig.dataset.mid) : null;
    if (!fig.isConnected) return;
    const ph = fig.querySelector('.img-ph');
    if (!m || m.kind !== 'image') { ph.textContent = 'Gambar belum tersedia di perangkat ini'; ph.classList.add('missing'); continue; }
    const url = objUrl(m.blob);
    const cap = fig.querySelector('figcaption')?.textContent || m.caption || '';
    ph.replaceWith(annotatedImage(url, m, cap, note));
  }
}

// Menyimpan gambar baru langsung ke catatan (dipakai dari penampil dokumen) dan menaruhnya di akhir teks.
async function saveImagesToNote(note, items) {
  const add = [];
  const refs = [];
  for (const it of items) {
    const { blob, thumb } = await processImage(it.blob);
    const id = uid();
    add.push({ id, noteId: note.id, kind: 'image', name: it.name || 'gambar.jpg', mime: blob.type || 'image/jpeg', size: blob.size, caption: it.caption || '', blob, thumb, created: Date.now() });
    refs.push(`![${(it.caption || '').replace(/[\[\]]/g, '')}](img:${id})`);
  }
  if (!add.length) return;
  // Dikumpulkan di bawah label "Gambar:" agar tidak terbaca sebagai isi bagian terakhir (mis. Sumber).
  const head = /^Gambar:\s*$/m.test(note.body) ? '' : 'Gambar:\n';
  note.body = (note.body.replace(/\s+$/, '') + '\n\n' + head + refs.join('\n\n')).replace(/^\s+/, '');
  touch(note);
  const { mediaIds, ...stored } = note;
  try {
    await db.saveNote(stored, add);
  } catch (e) {
    toast('Gagal menyimpan gambar: ' + (e?.name === 'QuotaExceededError' ? 'memori penuh' : e?.message || e), 6000);
    return;
  }
  add.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
  note.mediaIds = [...note.mediaIds, ...add.map((m) => m.id)];
  state.notes.set(note.id, note);
  indexNote(note);
  scheduleSync();
  toast(add.length > 1 ? `${add.length} gambar disimpan ke catatan` : 'Gambar disimpan ke catatan');
}

// Memotong gambar: seret untuk memilih bagian. Mengembalikan Blob JPEG atau null bila batal.
function cropImage(blob, title = 'Pilih bagian gambar') {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const ov = document.createElement('div');
    ov.className = 'cropper';
    ov.innerHTML = `
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">✕</button><span class="grow title">${esc(title)}</span><button class="btn small" data-act="ok">Simpan</button></div>
      <p class="hint">Seret di gambar untuk memilih bagian yang ingin disimpan.</p>
      <div class="crop-stage"><img src="${url}" alt="" draggable="false"><div class="crop-box"></div></div>
      <div class="row"><button type="button" class="btn small ghost" data-act="all">Seluruh halaman</button></div>`;
    document.body.appendChild(ov);
    const img = ov.querySelector('img');
    const box = ov.querySelector('.crop-box');
    let sel = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }; // pecahan ukuran gambar
    const draw = () => { box.style.cssText = `left:${sel.x * 100}%;top:${sel.y * 100}%;width:${sel.w * 100}%;height:${sel.h * 100}%`; };
    draw();
    const stage = ov.querySelector('.crop-stage');
    let start = null;
    const pt = (e) => {
      const r = img.getBoundingClientRect();
      return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    };
    stage.addEventListener('pointerdown', (e) => { e.preventDefault(); stage.setPointerCapture(e.pointerId); start = pt(e); });
    stage.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = pt(e);
      sel = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      draw();
    });
    stage.addEventListener('pointerup', () => {
      start = null;
      if (sel.w < 0.02 || sel.h < 0.02) { sel = { x: 0, y: 0, w: 1, h: 1 }; draw(); }
    });
    const done = (v) => { URL.revokeObjectURL(url); ov.remove(); resolve(v); };
    ov.addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (act === 'cancel') done(null);
      else if (act === 'all') { sel = { x: 0, y: 0, w: 1, h: 1 }; draw(); }
      else if (act === 'ok') {
        const W = img.naturalWidth; const H = img.naturalHeight;
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sel.w * W));
        c.height = Math.max(1, Math.round(sel.h * H));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, sel.x * W, sel.y * H, c.width, c.height, 0, 0, c.width, c.height);
        c.toBlob((b) => done(b), 'image/jpeg', 0.9);
      }
    });
  });
}

// Memilih beberapa gambar dari daftar (gambar yang tertanam di dokumen).
function pickImages(items, title) {
  return new Promise((resolve) => {
    const urls = items.map((it) => URL.createObjectURL(it.blob));
    const ov = document.createElement('div');
    ov.className = 'cropper';
    ov.innerHTML = `
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">✕</button><span class="grow title">${esc(title)}</span><button class="btn small" data-act="ok">Simpan</button></div>
      <div class="row"><span class="hint grow">Ketuk gambar untuk memilih.</span><button type="button" class="btn small ghost" data-act="all">Pilih semua</button></div>
      <div class="img-pick">${items.map((it, i) => `<button type="button" class="pick-img" data-i="${i}"><img src="${urls[i]}" alt="${esc(it.name)}"><span class="check">✓</span></button>`).join('')}</div>`;
    document.body.appendChild(ov);
    const chosen = new Set();
    const sync = () => {
      ov.querySelectorAll('.pick-img').forEach((b) => b.classList.toggle('on', chosen.has(+b.dataset.i)));
      ov.querySelector('[data-act="ok"]').textContent = chosen.size ? `Simpan (${chosen.size})` : 'Simpan';
    };
    const done = (v) => { urls.forEach((u) => URL.revokeObjectURL(u)); ov.remove(); resolve(v); };
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.i) { const i = +b.dataset.i; chosen.has(i) ? chosen.delete(i) : chosen.add(i); sync(); return; }
      const act = b.dataset.act;
      if (act === 'cancel') done([]);
      else if (act === 'all') { items.forEach((_, i) => chosen.add(i)); sync(); }
      else if (act === 'ok') {
        if (!chosen.size) { toast('Pilih minimal satu gambar'); return; }
        done([...chosen].sort((a, b2) => a - b2).map((i) => items[i]));
      }
    });
  });
}

function relatedHtml(n) {
  if (!n.tags.length && !n.stase) return '';
  const tags = new Set(n.tags.map((x) => x.toLowerCase()));
  const scored = [];
  state.notes.forEach((o) => {
    if (o.id === n.id || o.quick) return;
    const shared = o.tags.filter((x) => tags.has(x.toLowerCase())).length;
    if (shared) scored.push([o, shared]);
  });
  scored.sort((a, b) => b[1] - a[1] || b[0].updated - a[0].updated);
  if (!scored.length) return '';
  return `<h4 class="section">Catatan Terkait</h4><div class="related">${scored.slice(0, 6).map(([o]) => `<a href="#/catatan/${o.id}">${TYPES[o.type]?.icon || ''} ${esc(o.title)}</a>`).join('')}</div>`;
}

// ---------- Dokumen: kartu di catatan & penampil ----------

function docFigure(note, m, terms) {
  const el = document.createElement('figure');
  el.className = 'm-doc';
  const hits = pagesWithTerms(m, terms);
  const versions = olderVersions(m.id).length;
  el.innerHTML = `
    <button type="button" class="doc-card">
      <span class="doc-thumb">${m.hasThumb ? '<img alt="">' : `<span class="doc-icon d-${m.docType}">${DOC_LABEL[m.docType] || 'Dok'}</span>`}</span>
      <span class="doc-info">
        <b>${highlight(m.name, terms)}</b>
        <small>${DOC_LABEL[m.docType] || 'Dokumen'}${m.pageCount ? ` · ${m.pageCount} ${pageUnit(m)}` : ''} · ${fmtSize(m.size)}${versions ? ` · ${versions + 1} versi` : ''}${(m.docPages || []).join('').trim() ? '' : ' · <span class="warn-text">isi tidak bisa dicari</span>'}</small>
        ${m.caption ? `<small class="cap">${highlight(m.caption, terms)}</small>` : ''}
        ${hits.length ? `<small class="hits">Ditemukan di ${m.pageCount ? 'hal. ' + hits.slice(0, 8).map((i) => i + 1).join(', ') + (hits.length > 8 ? '…' : '') : 'isi dokumen'}</small>` : ''}
      </span>
    </button>`;
  el.querySelector('.doc-card').onclick = () => openDocViewer(note, m.id, hits[0] ?? 0, terms);
  if (m.hasThumb) {
    db.getMedia(m.id).then((full) => {
      const img = el.querySelector('img');
      if (full?.thumb && img) img.src = objUrl(full.thumb);
    });
  }
  return el;
}

async function shareOrDownload(m) {
  const file = new File([m.blob], m.name, { type: m.mime || 'application/octet-stream' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = m.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

function countTerms(text, terms) {
  let n = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) if (terms.has(normalize(m[0]))) n++;
  return n;
}

// Kata yang disorot untuk kueri: hasil perluasan indeks (sinonim, awalan, salah ketik) plus kata kueri itu sendiri.
function termsForQuery(q) {
  if (!q.trim()) return new Set();
  return new Set([...state.index.search(q).terms, ...tokenize(q)]);
}

// Penjelasan mengapa dokumen tidak bisa dicari.
function noTextReason(m) {
  if (m.docType === 'other') return '🔍 Format ini (misalnya .doc, .ppt, .xls lama, atau Pages) tidak bisa dibaca aplikasi, jadi isinya tidak bisa dicari. Simpan ulang sebagai .docx, .pptx, .xlsx, atau PDF, lalu pakai “Simpan versi baru”.';
  if (m.docType === 'pdf') return '🔍 PDF ini tidak memiliki teks yang bisa dibaca, biasanya karena hasil scan atau foto halaman, jadi isinya belum bisa dicari.';
  return '🔍 Teks dokumen ini tidak terbaca, jadi isinya belum bisa dicari.';
}

// Membaca ulang teks dokumen (mis. file lama atau pembacaan sebelumnya gagal) lalu menyimpannya.
async function rereadDocText(note, m) {
  const file = new File([m.blob], m.name || 'dokumen', { type: m.mime || m.blob.type || '' });
  const ex = await extractDocument(file, m.docType);
  const pages = ex.pages || [];
  if (!pages.join('').trim()) {
    toast(m.docType === 'pdf' ? 'Tetap tidak ada teks. PDF ini kemungkinan hasil scan.' : 'Teks tetap tidak terbaca.', 5000);
    return false;
  }
  const patch = { id: m.id, docPages: pages, pageCount: ex.pageCount ?? m.pageCount ?? null };
  touch(note);
  const { mediaIds, ...stored } = note;
  await db.saveNote(stored, [], [patch]);
  state.mediaMeta.set(m.id, { ...state.mediaMeta.get(m.id), ...patch });
  indexNote(note);
  scheduleSync();
  toast('Teks berhasil dibaca. Sekarang bisa dicari.');
  return true;
}

async function openDocViewer(note, mediaId, startPage = 0, terms = null) {
  const m = await db.getMedia(mediaId);
  if (!m) return;
  const isCurrent = !m.supersededBy;
  const older = isCurrent ? olderVersions(m.id) : [];
  const hasText = (m.docPages || []).join('').trim().length > 0;
  let query = terms && terms.size ? state.query : '';
  terms = terms || new Set();
  const ov = document.createElement('div');
  ov.className = 'docviewer';
  ov.dataset.media = m.id; // dibaca Tanya AI untuk teks halaman PDF yang tampil
  if (note?.id) ov.dataset.note = note.id; // dan untuk mengenali catatan yang sedang dibuka
  ov.innerHTML = `
    <div class="dv-bar">
      <button class="iconbtn" data-act="close" aria-label="Tutup">✕</button>
      <div class="dv-title"><b>${esc(m.name)}</b><small>${DOC_LABEL[m.docType] || 'Dokumen'}${m.pageCount ? ` · ${m.pageCount} ${pageUnit(m)}` : ''} · ${fmtSize(m.size)}${isCurrent ? '' : ` · versi lama, ${fmtDate(m.created)}`}</small></div>
      ${m.docType === 'pdf' ? '<button class="iconbtn" data-act="zoomout" aria-label="Perkecil">−</button><button class="iconbtn" data-act="zoomin" aria-label="Perbesar">＋</button>' : ''}
    </div>
    <div class="dv-actions">
      <button class="btn small" data-act="open">${m.docType === 'docx' ? 'Edit di Word / Pages' : 'Buka di…'}</button>
      ${isCurrent ? '<label class="btn small ghost">Simpan versi baru<input type="file" hidden data-act="newver"></label>' : ''}
      ${hasText ? '<button class="btn small ghost" data-act="tonote">Jadikan catatan</button>' : ''}
      ${m.docType === 'pdf' ? '<button class="btn small ghost" data-act="grab">✂️ Ambil gambar</button>' : ''}
      ${['docx', 'pptx', 'xlsx'].includes(m.docType) ? '<button class="btn small ghost" data-act="docimgs">🖼️ Gambar di dokumen</button>' : ''}
    </div>
    ${hasText ? '' : `<div class="dv-notext">${noTextReason(m)}${m.docType !== 'other' ? ' <button class="btn small ghost" data-act="reread">Baca ulang teks</button>' : ''}</div>`}
    ${hasText ? `<div class="dv-find">
      <input id="dv-q" type="search" placeholder="Cari di dokumen ini" value="${esc(query)}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      <span class="dv-count" id="dv-count"></span>
      <button class="iconbtn" data-act="prev" aria-label="Hasil sebelumnya">⌃</button>
      <button class="iconbtn" data-act="next" aria-label="Hasil berikutnya">⌄</button>
    </div>` : ''}
    <div class="dv-body"></div>
    ${older.length ? `<div class="dv-versions"><h4 class="section">Versi Sebelumnya</h4>${older.map((v) => `<div class="dv-ver"><span>${fmtDate(v.created)} · ${fmtSize(v.size)}</span><button class="btn small ghost" data-ver="${v.id}">Buka</button></div>`).join('')}</div>` : ''}`;
  document.body.appendChild(ov);
  document.body.classList.add('noscroll');
  const body = ov.querySelector('.dv-body');
  const countEl = ov.querySelector('#dv-count');
  const newVerInput = ov.querySelector('[data-act="newver"]');
  if (newVerInput) newVerInput.accept = DOC_ACCEPT;
  let pdf = null;
  let observer = null;
  let zoom = 1;
  let matches = []; // { page, k }: kemunculan ke-k di halaman itu
  let cur = -1;
  // Diisi oleh mode PDF atau mode teks di bawah.
  let applyTerms = () => {};
  let showMatch = () => {};
  let setZoom = () => {};

  const close = () => {
    observer?.disconnect();
    closePdf(pdf);
    ov.remove();
    document.body.classList.remove('noscroll');
    window.removeEventListener('hashchange', close);
  };
  window.addEventListener('hashchange', close);

  const updateCount = () => {
    if (!countEl) return;
    countEl.textContent = !query.trim() ? '' : matches.length ? `${cur + 1}/${matches.length}` : 'Tidak ada';
  };
  const goTo = (i) => {
    if (!matches.length) { updateCount(); return; }
    cur = (i + matches.length) % matches.length;
    updateCount();
    showMatch(matches[cur]);
  };
  const recompute = () => {
    matches = [];
    if (terms.size) (m.docPages || []).forEach((t, page) => {
      const n = countTerms(t, terms);
      for (let k = 0; k < n; k++) matches.push({ page, k });
    });
    cur = -1;
    applyTerms();
  };

  ov.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act],[data-ver]');
    if (!t) return;
    if (t.dataset.ver) { close(); return openDocViewer(note, t.dataset.ver, 0, terms); }
    const act = t.dataset.act;
    if (act === 'close') close();
    else if (act === 'open') shareOrDownload(m);
    else if (act === 'tonote') { close(); docToNote(note, m); }
    else if (act === 'grab') grabPdfImage();
    else if (act === 'reread') {
      t.disabled = true;
      t.textContent = 'Membaca…';
      const ok = await rereadDocText(note, m);
      if (ok) { close(); openDocViewer(note, m.id, 0, terms); }
      else { t.disabled = false; t.textContent = 'Baca ulang teks'; }
    }
    else if (act === 'docimgs') grabDocImages();
    else if (act === 'zoomin' || act === 'zoomout') setZoom(act === 'zoomin' ? 1.5 : 1 / 1.5);
    else if (act === 'next') goTo(cur + 1);
    else if (act === 'prev') goTo(cur - 1);
  });
  newVerInput?.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    close();
    await saveNewVersion(note, m, f);
  });
  const qInput = ov.querySelector('#dv-q');
  let qTimer;
  qInput?.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      query = qInput.value;
      terms = termsForQuery(query);
      recompute();
      goTo(0);
    }, 200);
  });
  qInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); goTo(cur + (e.shiftKey ? -1 : 1)); qInput.blur(); }
  });

  // Ambil gambar dari halaman PDF yang sedang terlihat, lalu simpan ke catatan.
  const grabPdfImage = async () => {
    if (!pdf) return;
    const pageEls = [...body.querySelectorAll('.pdfpage')];
    const mid = window.innerHeight * 0.45;
    const el = pageEls.find((d) => d.getBoundingClientRect().bottom > mid) || pageEls[0];
    const no = +(el?.dataset.no || 1);
    toast('Menyiapkan halaman…');
    const pageBlob = await renderPdfPageToBlob(pdf, no, 2000, 0.92);
    const cropped = await cropImage(pageBlob, `Halaman ${no}`);
    if (!cropped) return;
    await saveImagesToNote(note, [{ blob: cropped, name: `${m.name} hal ${no}.jpg`, caption: `${m.name.replace(/\.[a-z0-9]+$/i, '')}, hal. ${no}` }]);
    close();
    if (location.hash === '#/catatan/' + note.id) renderNote(note.id);
  };
  const grabDocImages = async () => {
    let imgs = [];
    try { imgs = await extractDocImages(m.blob); } catch (e) { console.warn(e); }
    if (!imgs.length) { toast('Tidak ada gambar yang bisa diambil dari dokumen ini'); return; }
    const chosen = await pickImages(imgs, `${imgs.length} gambar di dokumen`);
    if (!chosen.length) return;
    const base = m.name.replace(/\.[a-z0-9]+$/i, '');
    await saveImagesToNote(note, chosen.map((it) => ({ blob: it.blob, name: it.name, caption: base })));
    close();
    if (location.hash === '#/catatan/' + note.id) renderNote(note.id);
  };

  if (m.docType === 'pdf') {
    body.innerHTML = '<p class="dv-loading">Membuka PDF…</p>';
    try {
      pdf = await openPdf(m.blob);
    } catch (err) {
      body.innerHTML = `<p class="dv-loading">PDF tidak bisa ditampilkan (${esc(err?.message || err)}). Gunakan “Buka di…”.</p>`;
      return;
    }
    if (!ov.isConnected) { closePdf(pdf); return; }
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    body.innerHTML = '';
    body.classList.add('pdf');
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const d = document.createElement('div');
      d.className = 'pdfpage';
      d.dataset.no = i;
      d.style.aspectRatio = `${first.width} / ${first.height}`;
      d.innerHTML = `<span class="pno">${i}</span>`;
      body.appendChild(d);
      pages.push(d);
    }
    const rendering = new Map();
    const rectCache = new Map(); // nomor halaman -> posisi sorotan untuk kata yang sedang dicari
    let pending = null; // hasil yang ingin disorot setelah halamannya selesai digambar

    const focusPending = (d) => {
      if (!pending || pending.page + 1 !== +d.dataset.no) return;
      const els = d.querySelectorAll('.hl');
      if (!els.length) return;
      body.querySelectorAll('.hl.cur').forEach((x) => x.classList.remove('cur'));
      const el = els[Math.min(pending.k, els.length - 1)];
      el.classList.add('cur');
      el.scrollIntoView({ block: 'center', inline: 'center' });
      pending = null;
    };
    const drawHighlights = async (d) => {
      const no = +d.dataset.no;
      d.querySelectorAll('.hl').forEach((x) => x.remove());
      if (!terms.size || !matches.some((mt) => mt.page === no - 1)) return;
      const termsAtStart = terms;
      let rects = rectCache.get(no);
      if (!rects) {
        const page = await pdf.getPage(no);
        rects = await pageMatchRects(page, (w) => termsAtStart.has(normalize(w)));
        if (termsAtStart !== terms) return; // kueri berubah saat menghitung
        rectCache.set(no, rects);
      }
      d.querySelectorAll('.hl').forEach((x) => x.remove());
      for (const r of rects) {
        const hl = document.createElement('span');
        hl.className = 'hl';
        hl.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
        d.appendChild(hl);
      }
      focusPending(d);
    };
    const render = async (d) => {
      const no = +d.dataset.no;
      if (rendering.has(no)) return;
      const task = (async () => {
        const page = await pdf.getPage(no);
        const base = page.getViewport({ scale: 1 });
        d.style.aspectRatio = `${base.width} / ${base.height}`;
        const scale = (d.clientWidth / base.width) * Math.min(2, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width);
        c.height = Math.round(vp.height);
        await page.render({ canvasContext: c.getContext('2d'), canvas: c, viewport: vp }).promise;
        if (!rendering.has(no)) return;
        d.querySelector('canvas')?.remove();
        d.prepend(c);
        if (!d.querySelector('.hl')) await drawHighlights(d);
        else focusPending(d);
      })().catch(() => {});
      rendering.set(no, task);
    };
    const unrender = (d) => {
      rendering.delete(+d.dataset.no);
      const c = d.querySelector('canvas');
      if (c) { c.width = 0; c.height = 0; c.remove(); }
    };
    observer = new IntersectionObserver((entries) => {
      entries.forEach((en) => (en.isIntersecting ? render(en.target) : unrender(en.target)));
    }, { root: body, rootMargin: '1200px 0px' });
    pages.forEach((d) => observer.observe(d));

    applyTerms = () => {
      rectCache.clear();
      pages.forEach((d) => (rendering.has(+d.dataset.no) ? drawHighlights(d) : d.querySelectorAll('.hl').forEach((x) => x.remove())));
    };
    showMatch = (mt) => {
      pending = mt;
      const d = pages[mt.page];
      if (!d) return;
      d.scrollIntoView({ block: 'start' });
      focusPending(d);
    };
    setZoom = (f) => {
      zoom = Math.min(4, Math.max(1, zoom * f));
      body.style.setProperty('--zoom', zoom);
      pages.forEach((d) => { if (rendering.has(+d.dataset.no)) { unrender(d); render(d); } });
    };
    recompute();
    const firstOnPage = matches.findIndex((mt) => mt.page >= startPage);
    if (firstOnPage >= 0) requestAnimationFrame(() => goTo(firstOnPage));
    else requestAnimationFrame(() => pages[startPage]?.scrollIntoView({ block: 'start' }));
  } else {
    const parts = m.docPages || [];
    if (!hasText) {
      body.innerHTML = `<p class="dv-loading">Pratinjau tidak tersedia untuk file ini. File asli tersimpan utuh. Gunakan “Buka di…” untuk membukanya di aplikasi lain.</p>`;
      return;
    }
    applyTerms = () => {
      body.innerHTML = `<p class="dv-note">Pratinjau teks. Format asli (tabel, gambar, gaya) tetap utuh di file.</p>` +
        parts.map((t, i) => `<section class="dv-page" data-no="${i}">${parts.length > 1 ? `<h4 class="section">${m.docType === 'pptx' ? 'Slide' : m.docType === 'xlsx' ? 'Sheet' : 'Bagian'} ${i + 1}</h4>` : ''}${docTextHtml(t, terms)}</section>`).join('');
      // Di mode teks, setiap <mark> adalah satu hasil, urut sesuai dokumen.
      matches = [...body.querySelectorAll('mark')].map((el, k) => ({ page: 0, k, el }));
    };
    showMatch = (mt) => {
      body.querySelectorAll('mark.cur').forEach((x) => x.classList.remove('cur'));
      mt.el.classList.add('cur');
      mt.el.scrollIntoView({ block: 'center' });
    };
    recompute();
    if (matches.length) requestAnimationFrame(() => goTo(0));
  }
  updateCount();
}

async function saveNewVersion(note, old, file) {
  const docType = docTypeOf(file) || old.docType;
  const nm = await buildDocMedia(file, docType, note.id);
  nm.caption = old.caption || '';
  const { isNew, dirty, ...stored } = nm;
  touch(note);
  const { mediaIds, ...storedNote } = note;
  try {
    await db.saveNote(storedNote, [stored], [{ id: old.id, supersededBy: nm.id }]);
  } catch (e) {
    toast('Gagal menyimpan versi baru: ' + (e?.message || e), 6000);
    return;
  }
  const { blob, thumb, ...meta } = stored;
  state.mediaMeta.set(nm.id, meta);
  const oldMeta = state.mediaMeta.get(old.id);
  if (oldMeta) oldMeta.supersededBy = nm.id;
  note.mediaIds.push(nm.id);
  indexNote(note);
  toast('Versi baru disimpan. Versi lama tetap bisa dibuka.', 4000);
  scheduleSync();
  renderNote(note.id);
}

async function docToNote(parent, m) {
  const pages = m.docPages || [];
  const text = pages.length > 1
    ? pages.map((t, i) => `[${pageUnit(m, true)} ${i + 1}]\n${t}`).join('\n\n')
    : pages[0] || '';
  const now = Date.now();
  const n = {
    id: uid(), type: 'bebas', title: m.name.replace(/\.[a-z0-9]+$/i, ''),
    body: `Sumber: [[${parent.title}]] (${m.name})\n\n${text}`,
    tags: [...parent.tags], stase: parent.stase, pinned: false, created: now, updated: now,
  };
  await db.saveNote(n);
  n.mediaIds = [];
  state.notes.set(n.id, n);
  indexNote(n);
  toast('Catatan baru dibuat dari dokumen. Silakan edit.', 4000);
  scheduleSync();
  location.hash = '#/ubah/' + n.id;
}

// Bila note dan mid diisi, gambar bisa dicoret dan diberi catatan kecil langsung dari sini.
function openLightbox(url, caption, note = null, mid = null) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  const annot = mid ? state.mediaMeta.get(mid)?.annot : null;
  lb.innerHTML = `<span class="annot-wrap"><img src="${url}" alt="">${annotSvg(annot)}</span>${caption ? `<p>${esc(caption)}</p>` : ''}
    ${mid ? '<button type="button" class="btn small" data-act="annot">✏️ Coret & catatan</button>' : ''}<button class="iconbtn" aria-label="Tutup">✕</button>`;
  fitImage(lb.querySelector('img'), '80vh');
  lb.onclick = async (e) => {
    lb.remove();
    if (e.target.closest('[data-act="annot"]')) await editAnnotation(note, mid);
  };
  document.body.appendChild(lb);
}

// ---------- Coretan & catatan kecil di gambar ----------
// Disimpan terpisah dari foto sebagai m.annot = { w: 1000, h, s: [{ c, z, p: [x, y, ...] }], t: [{ x, y, c, f, v }] }
// dalam satuan gambar selebar 1000. Foto asli tidak diubah, dan annot ikut sinkron/backup sebagai metadata media.
const ANNOT_COLORS = ['#e53935', '#1e88e5', '#2e7d32', '#f9a825', '#111111'];

function annotSvg(a, editing = false) {
  if (!a || (!a.s?.length && !a.t?.length)) return editing && a ? `<svg class="annot" viewBox="0 0 ${a.w} ${a.h}" preserveAspectRatio="xMidYMid slice"></svg>` : '';
  const paths = (a.s || []).map((st) => {
    const p = st.p;
    const d = p.length === 2 ? `M${p[0]} ${p[1]}h0.1` : 'M' + p.reduce((acc, v, i) => acc + (i % 2 ? ' ' + v : (i ? ' L' : '') + v), '');
    return `<path d="${d}" stroke="${st.c}" stroke-width="${st.z}"/>`;
  }).join('');
  const texts = (a.t || []).map((t) => `<text x="${t.x}" y="${t.y}" fill="${t.c}" font-size="${t.f}" stroke-width="${(t.f * 0.22).toFixed(1)}">${
    String(t.v).split('\n').map((line, i) => `<tspan x="${t.x}" dy="${i ? '1.2em' : '0.9em'}">${esc(line)}</tspan>`).join('')}</text>`).join('');
  return `<svg class="annot" viewBox="0 0 ${a.w} ${a.h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${paths}${texts}</svg>`;
}

// Lebar eksplisit agar gambar tanpa ukuran bawaan (mis. SVG yang hanya punya viewBox) tidak menciut di dalam
// pembungkus coretan, dengan batas tinggi maxH tanpa mengubah rasio (lapisan coretan harus pas menutupi gambar).
function fitImage(img, maxH) {
  const set = () => {
    const w = img.naturalWidth; const h = img.naturalHeight;
    img.style.width = w && h ? `min(${w}px, 100%, calc(${maxH} * ${(w / h).toFixed(4)}))` : '100%';
  };
  if (img.complete && img.naturalWidth) set(); else img.addEventListener('load', set, { once: true });
}

// Gambar dengan lapisan coretannya; ketuk untuk memperbesar (dan mencoret).
function annotatedImage(url, m, caption, note) {
  const wrap = document.createElement('span');
  wrap.className = 'annot-wrap';
  wrap.dataset.annotMid = m.id;
  wrap.innerHTML = `<img src="${url}" alt="${esc(caption || m.name || 'Gambar')}" loading="lazy">${annotSvg(m.annot)}`;
  fitImage(wrap.querySelector('img'), '70vh');
  wrap.onclick = () => openLightbox(url, caption, note, m.id);
  return wrap;
}

async function editAnnotation(note, mid) {
  const m = await db.getMedia(mid);
  if (!m?.blob) { toast('Gambar belum tersedia di perangkat ini'); return; }
  const annot = await annotateImage(m.blob, m.annot);
  if (annot === undefined) return; // batal
  const patch = { id: mid, annot };
  touch(note);
  const { mediaIds, ...stored } = note;
  try {
    await db.saveNote(stored, [], [patch]);
  } catch (e) {
    toast('Gagal menyimpan coretan: ' + (e?.message || e), 6000);
    return;
  }
  state.mediaMeta.set(mid, { ...state.mediaMeta.get(mid), ...patch });
  state.notes.set(note.id, note);
  document.querySelectorAll(`.annot-wrap[data-annot-mid="${mid}"]`).forEach((w) => {
    w.querySelector('svg.annot')?.remove();
    w.insertAdjacentHTML('beforeend', annotSvg(annot));
  });
  scheduleSync();
  toast(annot ? 'Coretan disimpan' : 'Coretan dihapus');
}

// Editor coretan. Mengembalikan annot baru, null bila semua coretan dihapus, atau undefined bila batal.
function annotateImage(blob, initial) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const ov = document.createElement('div');
    ov.className = 'cropper annotator';
    ov.innerHTML = `
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">✕</button><span class="grow title">Coret & catatan</span><button class="btn small" data-act="ok">Simpan</button></div>
      <div class="annot-tools">
        <div class="seg"><button type="button" data-tool="pen" class="on">✏️ Pena</button><button type="button" data-tool="text">🔤 Catatan</button><button type="button" data-tool="erase">🧽 Hapus</button></div>
        <div class="swatches">${ANNOT_COLORS.map((c, i) => `<button type="button" data-color="${c}" class="${i ? '' : 'on'}" style="background:${c}" aria-label="Warna ${i + 1}"></button>`).join('')}</div>
        <div class="seg"><button type="button" data-size="1" class="on">Tipis</button><button type="button" data-size="2">Tebal</button></div>
        <div class="seg"><button type="button" data-act="undo" aria-label="Urungkan">↶ Urungkan</button><button type="button" data-act="clear">Hapus semua</button></div>
      </div>
      <p class="hint" data-hint>Gambar dengan jari/mouse di atas foto.</p>
      <div class="crop-stage annot-stage"><img src="${url}" alt="" draggable="false"></div>`;
    document.body.appendChild(ov);
    const img = ov.querySelector('img');
    const stage = ov.querySelector('.annot-stage');
    const hint = ov.querySelector('[data-hint]');
    const HINTS = { pen: 'Gambar dengan jari/mouse di atas foto.', text: 'Ketuk tempat catatan, ketik, lalu tekan Enter.', erase: 'Ketuk atau sapu coretan/catatan yang ingin dihapus.' };
    let a = null;
    let tool = 'pen'; let color = ANNOT_COLORS[0]; let size = 1;
    const history = [];
    const snap = () => history.push(JSON.stringify(a));
    const draw = () => { stage.querySelector('svg')?.remove(); stage.insertAdjacentHTML('beforeend', annotSvg(a, true)); };
    const ready = () => {
      const h = Math.max(1, Math.round(1000 * img.naturalHeight / img.naturalWidth));
      a = initial?.w ? structuredClone(initial) : { w: 1000, h, s: [], t: [] };
      a.s ||= []; a.t ||= [];
      draw();
    };
    fitImage(img, 'calc(100vh - 210px)');
    if (img.complete && img.naturalWidth) ready(); else img.addEventListener('load', ready, { once: true });
    const pt = (e) => {
      const r = img.getBoundingClientRect();
      return [Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * a.w), Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * a.h)];
    };
    const eraseAt = ([x, y]) => {
      const before = a.s.length + a.t.length;
      a.s = a.s.filter((st) => {
        const tol = Math.max(st.z, 14) ** 2;
        for (let i = 0; i < st.p.length; i += 2) if ((st.p[i] - x) ** 2 + (st.p[i + 1] - y) ** 2 <= tol) return false;
        return true;
      });
      const texts = [...stage.querySelectorAll('svg text')];
      a.t = a.t.filter((t, i) => {
        const b = texts[i]?.getBBox();
        return !b || !(x >= b.x - 6 && x <= b.x + b.width + 6 && y >= b.y - 6 && y <= b.y + b.height + 6);
      });
      if (a.s.length + a.t.length !== before) draw();
    };
    let cur = null; let erasing = false;
    stage.addEventListener('pointerdown', (e) => {
      if (!a || e.target.closest('input')) return;
      e.preventDefault();
      const p = pt(e);
      if (tool === 'text') { askText(p); return; }
      stage.setPointerCapture(e.pointerId);
      snap();
      if (tool === 'erase') { erasing = true; eraseAt(p); return; }
      cur = { c: color, z: size === 1 ? 6 : 14, p: [...p] };
      a.s.push(cur);
      draw();
    });
    stage.addEventListener('pointermove', (e) => {
      if (erasing) { eraseAt(pt(e)); return; }
      if (!cur) return;
      const [x, y] = pt(e);
      const n = cur.p.length;
      if ((cur.p[n - 2] - x) ** 2 + (cur.p[n - 1] - y) ** 2 < 9) return;
      cur.p.push(x, y);
      draw();
    });
    const end = () => {
      if (erasing && history.at(-1) === JSON.stringify(a)) history.pop();
      cur = null; erasing = false;
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    const askText = ([x, y]) => {
      stage.querySelector('input')?.blur();
      const inp = document.createElement('input');
      inp.className = 'annot-input';
      inp.placeholder = 'Catatan…';
      inp.style.cssText = `left:${(x / a.w) * 100}%;top:${(y / a.h) * 100}%;color:${color}`;
      stage.appendChild(inp);
      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        const v = inp.value.trim();
        inp.remove();
        if (!v) return;
        snap();
        a.t.push({ x, y, c: color, f: size === 1 ? 30 : 46, v });
        draw();
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') { inp.value = ''; commit(); } });
      inp.addEventListener('blur', commit);
      inp.focus(); // harus sinkron di dalam ketukan agar keyboard iPhone muncul
    };
    const done = (v) => { URL.revokeObjectURL(url); ov.remove(); resolve(v); };
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !a) { if (b?.dataset.act === 'cancel') done(undefined); return; }
      const sel = (attr) => { b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); return b.dataset[attr]; };
      if (b.dataset.tool) { tool = sel('tool'); hint.textContent = HINTS[tool]; stage.classList.toggle('erase', tool === 'erase'); }
      else if (b.dataset.color) color = sel('color');
      else if (b.dataset.size) size = +sel('size');
      else if (b.dataset.act === 'undo') { if (history.length) { a = JSON.parse(history.pop()); draw(); } }
      else if (b.dataset.act === 'clear') { if (a.s.length || a.t.length) { snap(); a.s = []; a.t = []; draw(); } }
      else if (b.dataset.act === 'cancel') done(undefined);
      else if (b.dataset.act === 'ok') { stage.querySelector('input')?.blur(); done(a.s.length || a.t.length ? a : null); }
    });
  });
}

// ---------- Tampilan: pilih jenis & editor ----------

function renderNewPicker() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Catatan baru</span></div>
    <div class="picker">
      ${visibleTypes().map(([k, t]) => `<a class="pick" href="#/baru/${k}"><span class="big">${t.icon}</span><b>${esc(t.label)}</b><small>${esc(pickHint(k))}</small></a>`).join('')}
      <a class="pick pick-claude" href="#/tempel"><span class="big">✨</span><b>Tempel dari AI</b><small>Jawaban Claude, ChatGPT, atau Gemini jadi catatan baru atau tambahan catatan</small></a>
    </div>`;
}

function pickHint(k) {
  return { kasus: 'Pasien yang kamu temui', topik: 'Penyakit atau materi', obat: 'Dosis, indikasi, efek samping', prosedur: 'Langkah tindakan', bebas: 'Tanpa template' }[k]
    || (TYPES[k]?.template || '').split('\n').filter((l) => l.trim()).slice(0, 3).join(' · ').replace(/:/g, '') || 'Jenis buatanmu';
}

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
    $('#kuis').innerHTML = '<div class="kuis-panel kuis-muat"><div class="kuis-emoji">🧠</div><p>Menyusun soal dari catatanmu…</p></div>';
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
      el.innerHTML = '<div class="kuis-panel kuis-kosong"><div class="kuis-emoji">🗂️</div><h2>Belum Ada Soal</h2><p>Tambah beberapa catatan dengan bagian Definisi, Tatalaksana, atau Red flag. Dengan API key Tanya AI, soal kasus dibuat otomatis dari catatanmu.</p><a class="kuis-btn" href="#/">Kembali</a></div>';
      return;
    }
    if (sesi.i >= kartu.length) {
      if (!sesi.selesai) tandaiLatihan('kuis');
      sesi.selesai = true; simpanSesi(sesi);
      const { benar } = sesi, sempurna = benar === kartu.length;
      const salah = kartu.filter((_, j) => sesi.hasil[j] === false);
      el.innerHTML = `<div class="kuis-panel kuis-akhir">
        <div class="kuis-emoji">${sempurna ? '🏆' : benar ? '💪' : '📖'}</div>
        <div class="kuis-skor-besar"><b>${benar}</b>/${kartu.length}</div>
        <p class="kuis-pesan">${sempurna ? 'Sempurna! Siap ditanya dokter pembimbing.' : benar ? 'Lumayan. Yang salah muncul lagi besok.' : 'Tidak apa-apa, ini justru bagian yang perlu dibaca.'}</p>
        ${sesi.terbaik > 1 ? `<p class="kuis-streak">🔥 Beruntun terbaik: ${sesi.terbaik}</p>` : ''}
        ${salah.length ? `<div class="kuis-ulang"><h3>Baca ulang 1 menit</h3>${salah.map((k) => `<button type="button" class="kuis-ulang-item" data-note="${esc(k.note)}" data-sec="${esc(k.key)}"><span>${inlineHtml(k.pilihan[k.benarIdx])}</span><small>${esc(k.judul)} ›</small></button>`).join('')}</div>` : ''}
        <div class="kuis-aksi"><button type="button" class="kuis-btn ghost" id="k-lagi">Sesi baru</button><a class="kuis-btn" href="#/" id="k-done">Selesai</a></div></div>`;
      el.querySelectorAll('[data-note]').forEach((b) => (b.onclick = () => keCatatan(b.dataset.note, b.dataset.sec)));
      $('#k-lagi').onclick = () => { hapusSesi(); renderKuis(true); };
      $('#k-done').onclick = hapusSesi;
      return;
    }
    const k = kartu[sesi.i];
    el.innerHTML = `<div class="kuis-panel">
      <div class="kuis-atas"><span class="kuis-no">Soal ${sesi.i + 1} dari ${kartu.length}${sesi.sumber === 'ai' ? ' · ✨ AI' : ''}</span><span class="kuis-api${sesi.beruntun > 1 ? '' : ' hidden'}">🔥 ${sesi.beruntun}</span></div>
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
      el.querySelector('.kuis-umpan').innerHTML = `<div class="umpan ${ok ? 'ok' : 'x'}"><b>${ok ? ['Tepat!', 'Benar!', 'Mantap!'][sesi.i % 3] : 'Belum tepat.'}</b>${ok ? (sesi.beruntun > 1 ? ` 🔥 ${sesi.beruntun} beruntun` : '') : ` Jawabannya <b>${HURUF[k.benarIdx]}</b>.`}
        ${k.jelas ? `<p class="umpan-jelas">${inlineHtml(k.jelas)}</p>` : ''}</div>
        <div class="kuis-aksi"><button type="button" class="kuis-btn ghost" id="k-buka">Lihat catatan</button><button type="button" class="kuis-btn" id="k-next">${sesi.i + 1 < kartu.length ? 'Lanjut →' : 'Lihat hasil'}</button></div>`;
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
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">🚑 Jaga IGD</span></div>
    <div class="jaga">
      <div class="jaga-intro">
        <p><b>Kamu koas jaga. Satu pasien datang.</b> Jawab pertanyaan dokter jaga langkah demi langkah: anamnesis, pemeriksaan, diagnosis, tatalaksana, lalu disposisi. Kasusnya dibuat dari catatanmu sendiri, dan di akhir kamu dapat skor plus bagian catatan yang perlu dibaca ulang.</p>
        <button type="button" class="btn jaga-go" id="jg-acak" ${list.length ? '' : 'disabled'}>🎲 Pasien acak</button>
      </div>
      ${list.length ? `<h4 class="qpick-h">Atau pilih topik</h4><input type="search" id="jg-q" class="qpick-q" placeholder="Cari topik…" autocomplete="off"><div class="qpick-list" id="jg-list"></div>`
    : '<div class="empty small"><p>Belum ada catatan yang cukup lengkap (butuh bagian Diagnosis atau Tatalaksana). Tambah catatan materi dulu, misalnya lewat Tempel dari AI.</p></div>'}
    </div>`;
  if (!list.length) return;
  const show = () => {
    const t = normalize($('#jg-q').value || '');
    const rows = list.filter((n) => !t || normalize(`${n.title} ${n.stase} ${n.tags.join(' ')}`).includes(t)).slice(0, 40);
    $('#jg-list').innerHTML = rows.map((n) => `<button type="button" class="qpick-row" data-id="${esc(n.id)}"><span>${(TYPES[n.type] || TYPES.bebas).icon}</span><span class="grow">${esc(judulEYD(n.title))}${n.stase ? ` <small class="muted">· ${esc(n.stase)}</small>` : ''}</span></button>`).join('') || '<p class="muted">Tidak ada yang cocok.</p>';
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

function jagaMsgHtml(m) {
  if (m.role === 'user') return `<div class="jg-msg me"><div class="jg-bub">${esc(m.content).replace(/\n/g, '<br>')}</div></div>`;
  const txt = m.content.replace(/^(SKOR|BACA|PESAN):.*$/gm, '').trim();
  const nilai = txt.match(/^Nilai:\s*(✅|🟡|❌)/);
  return `<div class="jg-msg ai ${nilai ? 'n-' + { '✅': 'ok', '🟡': 'mid', '❌': 'x' }[nilai[1]] : ''}"><span class="jg-av" aria-hidden="true">🩺</span><div class="jg-bub body">${renderBody(txt.replace(/^Nilai:\s*/, ''), null, 'bebas')}</div></div>`;
}

async function jagaChat(sesi, kirimAwal = false) {
  const n = state.notes.get(sesi.noteId);
  view().innerHTML = `
    <div class="topbar"><button type="button" class="iconbtn" id="jg-back" aria-label="Keluar" title="Keluar">${icon('back')}</button><span class="grow crumb">🚑 ${esc(judulPendek(n.title))}</span><span class="jg-step" id="jg-step"></span></div>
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
    status.innerHTML = '<span class="jg-av" aria-hidden="true">🩺</span><div class="jg-bub"><span class="dots"><i></i><i></i><i></i></span></div>';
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
      <div class="kuis-emoji">${nilai == null ? '🩺' : nilai >= 4 ? '🏆' : nilai >= 2.5 ? '💪' : '📖'}</div>
      ${skor ? `<div class="kuis-skor-besar"><b>${esc(skor[1])}</b>/${esc(skor[2])}</div>` : ''}
      ${pesan ? `<p class="kuis-pesan">${esc(pesan)}</p>` : ''}
      <p class="kuis-streak">🔥 ${streak} hari beruntun</p>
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
  [/definisi|pengertian|inti|ringkasan/i, '📖', 'teal'],
  [/anatomi|fisiologi/i, '🫀', 'rose'],
  [/patofisiologi|mekanisme|patogenesis/i, '⚙️', 'violet'],
  [/etiologi|faktor risiko|penyebab/i, '🧬', 'violet'],
  [/diagnosis|manifestasi|anamnesis|pemeriksaan|temuan|kriteria|skor/i, '🔍', 'blue'],
  [/tatalaksana|terapi|obat|dosis|penatalaksanaan/i, '💊', 'green'],
  [/red flag|tanda bahaya|komplikasi|igd|rujuk|rawat/i, '🚨', 'red'],
  [/kenapa|mengapa/i, '❓', 'amber'],
  [/edukasi|kie/i, '🗣️', 'teal'],
  [/analogi|mnemonik|poin|penguji|ujian/i, '🧠', 'amber'],
];
const tutorTema = (title) => (TUTOR_TEMA.find(([re]) => re.test(title)) || [null, '📌', 'teal']).slice(1);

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
const tutorFace = (mood = 'idle') => `<div class="tc" data-mood="${mood}">${TUTOR_SVG}<span class="tc-think" aria-hidden="true">💭</span></div>`;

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
      <button type="button" class="btn ghost" id="tt-prev" aria-label="Slide sebelumnya">◀</button>
      <button type="button" class="btn ghost" id="tt-voice" aria-pressed="false" title="Bacakan penjelasan tutor">🔈</button>
      <button type="button" class="btn ghost" id="tt-auto" aria-pressed="false" title="Putar otomatis: dibacakan, poin terbuka sendiri, berhenti di kuis">▶ Putar</button>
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
    $('#tt-voice').textContent = suara ? '🔊' : '🔈';
    $('#tt-auto').setAttribute('aria-pressed', String(auto));
    $('#tt-auto').textContent = auto ? '⏸ Jeda' : '▶ Putar';
    $('#tt-prev').disabled = i === 0;
    const nx = $('#tt-next');
    if (!lengkap()) { nx.textContent = `Buka poin (${buka}/${poin.length})`; nx.disabled = false; }
    else if (adaKuis && !kuisBeres) { nx.textContent = 'Jawab kuis ⤴'; nx.disabled = true; }
    else { nx.textContent = i === slides.length - 1 ? 'Selesai 🎉' : 'Lanjut ▶'; nx.disabled = false; }
    $('#tt-score').textContent = dijawab ? `⭐ ${skor}/${dijawab}` : '';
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
      <div class="tq-head">🎯 Kuis cepat</div>
      <p class="tq-soal">${inlineHtml(soal)}</p>
      <div class="tq-opsi">${opsi.map((o) => `<button type="button" class="tq-op" data-k="${o.k}"><b>${o.k}</b><span>${inlineHtml(o.t)}</span></button>`).join('')}</div>
      <p class="tq-fb hidden" id="tq-fb"></p>
    </div>`;

  const show = async () => {
    const my = ++token;
    stopSpeech();
    const s = slides[i];
    const [emo, warna] = tutorTema(s.title);
    tutorPosSave(id, i);
    $('#tt-slide').className = 'tt-slide tm-' + warna;
    $('#tt-slide').innerHTML = `
      <div class="tt-band"><span class="tt-emo" aria-hidden="true">${emo}</span><div class="grow"><div class="tt-kicker">Slide ${i + 1} dari ${slides.length}${s.parts > 1 ? ` · bagian ${s.part}/${s.parts}` : ''}</div><h2>${inlineHtml(s.title)}</h2></div></div>
      <div class="note tt-note"><div class="body">${renderBody(s.text, null, 'bebas')}</div></div>
      <div class="tt-tap" id="tt-tap">👆 Ketuk kartu untuk membuka poin berikutnya</div>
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
        fb.innerHTML = `${ok ? '✅ Tepat!' : `❌ Belum tepat, jawabannya ${d.benar}.`} ${inlineHtml(tutorRapi(d.alasan || ''))}`;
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
        ${persen !== null ? `<p class="tt-big">⭐ ${skor}/${dijawab}</p><p>${persen >= 80 ? 'Mantap, kamu sudah menguasai catatan ini.' : persen >= 60 ? 'Bagus! Ulangi slide yang salah sekali lagi.' : 'Tidak apa-apa, ulangi pelan-pelan ya. Itu gunanya latihan.'}</p>` : ''}
        <div class="row wrap center"><button type="button" class="btn ghost" id="tt-ulang">↺ Ulangi dari awal</button><a class="btn" href="#/catatan/${esc(id)}">Kembali ke catatan</a></div>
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

// ---------- Alat: kalkulator klinis ----------

function renderTools() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Alat</span></div>
    <div class="picker">
      <a class="pick" href="#/alat/bmi"><span class="big">⚖️</span><b>Kalkulator IMT / BMI</b><small>Interpretasi Asia-Pasifik, WHO, Kemenkes, BB ideal</small></a>
      <a class="pick" href="#/alat/puyer"><span class="big">💊</span><b>Dosis puyer</b><small>Racikan anak per BB: mg per bungkus, jumlah tablet, resep d.t.d.</small></a>
      <a class="pick" href="#/alat/cairan"><span class="big">💧</span><b>Cairan Holliday-Segar</b><small>Rumatan mL/hari & mL/jam, tetesan per menit, defisit dehidrasi</small></a>
    </div>`;
}

// Tombol salin & jadikan catatan untuk hasil kalkulator.
function bindCalcActions(text, title, tags) {
  $('#c-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('Hasil disalin'); } catch { toast('Gagal menyalin'); }
  };
  $('#c-note').onclick = () => {
    state.draft = { type: 'bebas', title, body: text, tags, stase: '', sources: [] };
    location.hash = '#/baru/bebas';
  };
}
const calcActionsHtml = '<div class="row"><button type="button" class="btn ghost" id="c-copy">📋 Salin hasil</button><button type="button" class="btn ghost" id="c-note">📝 Jadikan catatan</button></div>';
const unitInput = (id, label, unit, ph, val = '') => `<label class="field"><span>${label}</span><span class="unit"><input id="${id}" inputmode="decimal" placeholder="${ph}" value="${val}" autocomplete="off"><i>${unit}</i></span></label>`;

// ---------- Kalkulator puyer ----------
function renderPuyer() {
  releaseUrls();
  const rows = [{ ...PUYER_DRUGS[0], preset: PUYER_DRUGS[0].id }];
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Dosis puyer</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        ${unitInput('p-w', 'Berat badan', 'kg', '12')}
        <label class="field"><span>Frekuensi</span><select id="p-freq">${[2, 3, 4].map((f) => `<option value="${f}" ${f === 3 ? 'selected' : ''}>${f}× sehari</option>`).join('')}</select></label>
      </div>
      <div class="row">
        ${unitInput('p-days', 'Lama pemberian', 'hari', '3', '3')}
        ${unitInput('p-n', 'Jumlah bungkus', 'bks', 'otomatis')}
      </div>
      <label class="field"><span>Pembulatan jumlah tablet</span><select id="p-round"><option value="0.25">¼ tablet</option><option value="0.5">½ tablet</option><option value="0">Tanpa pembulatan</option></select></label>
      <h4 class="section">Obat dalam Racikan</h4>
      <div id="p-rows" class="drug-rows"></div>
      <button type="button" class="btn ghost" id="p-add">${icon('plus')} Tambah obat</button>
    </form>
    <div id="p-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Dosis Acuan & Catatan</summary>
      <table>${PUYER_DRUGS.map((d) => `<tr><td>${esc(d.name)}</td><td>${fmtNum(d.range[0], 2)}${d.range[1] !== d.range[0] ? `–${fmtNum(d.range[1], 2)}` : ''} mg/kg/${d.mode === 'day' ? 'hari' : 'dosis'}${d.maxDose ? `; maks ${fmtNum(d.maxDose)} mg/kali` : ''}${d.maxDayKg ? `; maks ${fmtNum(d.maxDayKg, 2)} mg/kg/hari` : ''}${d.maxDay ? `; maks ${fmtNum(d.maxDay)} mg/hari` : ''}${d.note ? `<br><span class="hint">${esc(d.note)}</span>` : ''}</td></tr>`).join('')}</table>
      <h4>Catatan</h4>
      <ul>
        <li>Angka di atas adalah dosis acuan umum dan bisa diubah. Selalu cocokkan dengan formularium, rekomendasi IDAI, usia, dan fungsi ginjal/hati pasien.</li>
        <li>Jumlah tablet dihitung untuk seluruh bungkus lalu dibulatkan; dosis per bungkus yang tertulis sudah memakai hasil pembulatan.</li>
        <li>d.t.d. (<i>da tales doses</i>): dosis yang ditulis adalah isi tiap bungkus.</li>
      </ul>
    </details>`;

  const rowHtml = (r, i) => `
    <div class="drug-row" data-i="${i}">
      <div class="row">
        <label class="field grow2"><span>Obat</span><select data-k="preset">${PUYER_DRUGS.map((d) => `<option value="${d.id}" ${r.preset === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="" ${!r.preset ? 'selected' : ''}>Lainnya…</option></select></label>
        ${rows.length > 1 ? `<button type="button" class="iconbtn" data-k="del" aria-label="Hapus obat ini" title="Hapus">${icon('x')}</button>` : ''}
      </div>
      ${!r.preset ? `<label class="field"><span>Nama obat</span><input data-k="name" value="${esc(r.name || '')}" placeholder="Nama obat" autocomplete="off"></label>` : ''}
      <div class="row">
        <label class="field"><span>Dosis</span><span class="unit"><input data-k="dose" inputmode="decimal" value="${Number.isFinite(r.dose) ? r.dose : ''}" autocomplete="off"><i>mg/kg</i></span></label>
        <label class="field"><span>Per</span><select data-k="mode"><option value="dose" ${r.mode === 'dose' ? 'selected' : ''}>dosis (kali)</option><option value="day" ${r.mode === 'day' ? 'selected' : ''}>hari</option></select></label>
        <label class="field"><span>Sediaan</span><span class="unit"><input data-k="strength" inputmode="decimal" value="${Number.isFinite(r.strength) ? r.strength : ''}" autocomplete="off"><i>mg/tab</i></span></label>
      </div>
    </div>`;
  const drawRows = () => { $('#p-rows').innerHTML = rows.map(rowHtml).join(''); };

  const calc = () => {
    const out = $('#p-out');
    const w = parseNum($('#p-w').value);
    const freq = +$('#p-freq').value;
    const days = parseNum($('#p-days').value);
    const nIn = parseNum($('#p-n').value);
    const packets = Number.isFinite(nIn) ? Math.round(nIn) : Math.round(freq * days);
    $('#p-n').placeholder = Number.isFinite(days) ? String(Math.round(freq * days)) : 'otomatis';
    if (!$('#p-w').value.trim()) { out.innerHTML = '<p class="hint">Isi berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computePuyer({ weightKg: w, freq, packets, rounding: +$('#p-round').value, rows });
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi angkanya (BB 0–150 kg, jumlah bungkus 1–200, dosis dan sediaan terisi).</p>'; return; }
    out.innerHTML = `
      ${r.items.map((it) => `
        <div class="dose-card ${it.warn.length ? 'has-warn' : ''}">
          <div class="dose-name">${esc(it.name)}</div>
          <div class="dose-big">${fmtNum(it.actual, 2)} <small>mg / bungkus</small></div>
          <div class="dose-take">Ambil <b>${fmtTablets(it.tablets)} tablet</b> ${fmtNum(it.strength)} mg untuk ${r.packets} bungkus${r.rounding ? ` <span class="hint">(tepatnya ${fmtNum(it.exact, 2)})</span>` : ''}</div>
          <dl class="bmi-list">
            <div><dt>Dosis aktual</dt><dd>${fmtNum(it.perKgDose, 2)} mg/kg/dosis · ${fmtNum(it.perKgDay, 2)} mg/kg/hari · ${fmtNum(it.daily, 1)} mg/hari</dd></div>
            <div><dt>Target sebelum pembulatan</dt><dd>${fmtNum(it.target, 2)} mg/bungkus${Math.abs(it.deviation) >= 0.5 ? ` (selisih ${it.deviation > 0 ? '+' : ''}${fmtNum(it.deviation, 1)}%)` : ''}</dd></div>
          </dl>
          ${it.warn.map((x) => `<p class="warn-line">⚠️ ${esc(x)}</p>`).join('')}
          ${it.note ? `<p class="hint">${esc(it.note)}</p>` : ''}
        </div>`).join('')}
      <pre class="recipe">${esc(puyerRecipe(r))}</pre>
      ${calcActionsHtml}`;
    bindCalcActions(puyerSummaryText(r), `Puyer ${r.items.map((x) => x.name).join(' + ')} BB ${fmtNum(w)} kg`, ['puyer', 'dosis-anak']);
  };

  $('#p-rows').addEventListener('input', (e) => {
    const i = +e.target.closest('.drug-row').dataset.i;
    const k = e.target.dataset.k;
    if (k === 'dose' || k === 'strength') rows[i][k] = parseNum(e.target.value);
    else if (k === 'name') rows[i].name = e.target.value;
    else if (k === 'mode') rows[i].mode = e.target.value;
    else return;
    calc();
  });
  $('#p-rows').addEventListener('change', (e) => {
    if (e.target.dataset.k !== 'preset') return;
    const i = +e.target.closest('.drug-row').dataset.i;
    const d = PUYER_DRUGS.find((x) => x.id === e.target.value);
    rows[i] = d ? { ...d, preset: d.id } : { preset: '', name: '', mode: 'dose', dose: NaN, strength: NaN };
    drawRows();
    calc();
  });
  $('#p-rows').addEventListener('click', (e) => {
    if (e.target.closest('[data-k="del"]')) { rows.splice(+e.target.closest('.drug-row').dataset.i, 1); drawRows(); calc(); }
  });
  $('#p-add').onclick = () => {
    const d = PUYER_DRUGS.find((x) => !rows.some((r) => r.preset === x.id)) || PUYER_DRUGS[0];
    rows.push({ ...d, preset: d.id });
    drawRows();
    calc();
  };
  ['#p-w', '#p-freq', '#p-days', '#p-n', '#p-round'].forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  drawRows();
  calc();
  if (!matchMedia('(pointer: coarse)').matches) $('#p-w').focus();
}

// ---------- Cairan rumatan Holliday-Segar ----------
function renderFluid() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Cairan Holliday-Segar</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        ${unitInput('f-w', 'Berat badan', 'kg', '15')}
        <label class="field"><span>Set infus</span><select id="f-drop"><option value="20">Makro 20 tetes/mL</option><option value="15">Makro 15 tetes/mL</option><option value="60">Mikro 60 tetes/mL</option></select></label>
      </div>
      <label class="field"><span>Defisit dehidrasi (opsional)</span><select id="f-def"><option value="0">Tidak ada (rumatan saja)</option><option value="3">3% (ringan)</option><option value="5">5% (ringan-sedang)</option><option value="7">7%</option><option value="10">10% (berat, setelah syok teratasi)</option></select></label>
    </form>
    <div id="f-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Rumus & Catatan</summary>
      <table>
        <tr><td>BB ≤ 10 kg</td><td>100 mL/kg/hari · 4 mL/kg/jam</td></tr>
        <tr><td>BB 10–20 kg</td><td>1.000 mL + 50 mL/kg di atas 10 kg · 40 mL/jam + 2 mL/kg</td></tr>
        <tr><td>BB &gt; 20 kg</td><td>1.500 mL + 20 mL/kg di atas 20 kg · 60 mL/jam + 1 mL/kg</td></tr>
        <tr><td>Tetes/menit</td><td>mL/jam × faktor tetes ÷ 60</td></tr>
        <tr><td>Defisit</td><td>BB × % dehidrasi × 10 mL; ½ dalam 8 jam pertama, ½ dalam 16 jam berikutnya, ditambah rumatan</td></tr>
      </table>
      <h4>Catatan</h4>
      <ul>
        <li>Dibatasi ${fmtNum(FLUID_CAP_DAY, 0)} mL/hari (±100 mL/jam) untuk BB besar.</li>
        <li>Syok/dehidrasi berat: resusitasi dulu (bolus kristaloid 10–20 mL/kg atau Rencana C WHO), bukan rumus ini. Diare akut dehidrasi ringan-sedang: utamakan oralit (Rencana B).</li>
        <li>Untuk rumatan anak, cairan isotonik (mis. RL atau NaCl 0,9% + dekstrosa) dianjurkan untuk mencegah hiponatremia (AAP 2018, NICE NG29).</li>
        <li>Kurangi bila ada risiko retensi cairan (gagal jantung, gagal ginjal, SIADH pada meningitis/pneumonia); tidak untuk neonatus &lt; 28 hari.</li>
      </ul>
    </details>`;
  const calc = () => {
    const out = $('#f-out');
    if (!$('#f-w').value.trim()) { out.innerHTML = '<p class="hint">Isi berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computeFluid({ weightKg: parseNum($('#f-w').value), deficitPct: +$('#f-def').value, dropFactor: +$('#f-drop').value });
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi berat badannya (0–200 kg).</p>'; return; }
    const tpm = r.dropFactor === 60 ? r.tpmMicro : r.tpmMacro;
    const d = r.deficit;
    out.innerHTML = `
      <div class="dose-card">
        <div class="dose-name">Rumatan</div>
        <div class="dose-big">${fmtNum(r.hour)} <small>mL/jam</small></div>
        <div class="dose-take"><b>${fmtNum(tpm)} tetes/menit</b> (${r.dropFactor} tetes/mL) · ${fmtNum(r.day, 0)} mL/hari${r.capped ? ` <span class="hint">(dibatasi dari ${fmtNum(r.dayRaw, 0)} mL)</span>` : ''}</div>
        <dl class="bmi-list">
          ${r.steps.map((s) => `<div><dt>${s.label}</dt><dd>${fmtNum(s.kg)} kg × ${s.perKg} mL = ${fmtNum(s.kg * s.perKg, 0)} mL</dd></div>`).join('')}
          ${r.dropFactor !== 60 ? `<div><dt>Set mikro (60 tetes/mL)</dt><dd>${fmtNum(r.tpmMicro)} tetes/menit</dd></div>` : ''}
        </dl>
      </div>
      ${d ? `
      <div class="dose-card">
        <div class="dose-name">Rumatan + defisit ${fmtNum(d.pct)}% (${fmtNum(d.ml, 0)} mL)</div>
        <dl class="bmi-list">
          <div><dt>8 jam pertama</dt><dd><b>${fmtNum(d.first)} mL/jam</b> · ${fmtNum(r.dropFactor === 60 ? d.first : d.tpmFirst)} tetes/menit</dd></div>
          <div><dt>16 jam berikutnya</dt><dd><b>${fmtNum(d.next)} mL/jam</b> · ${fmtNum(r.dropFactor === 60 ? d.next : d.tpmNext)} tetes/menit</dd></div>
          <div><dt>Total 24 jam</dt><dd>${fmtNum(d.total, 0)} mL</dd></div>
        </dl>
        ${d.pct >= 10 ? '<p class="warn-line">⚠️ Dehidrasi berat/syok: lakukan resusitasi cairan dulu, lalu nilai ulang sebelum memakai rencana ini.</p>' : ''}
      </div>` : ''}
      ${calcActionsHtml}`;
    bindCalcActions(fluidSummaryText(r), `Cairan Holliday-Segar BB ${fmtNum(r.weightKg)} kg`, ['cairan', 'holliday-segar']);
  };
  ['#f-w', '#f-def', '#f-drop'].forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  calc();
  if (!matchMedia('(pointer: coarse)').matches) $('#f-w').focus();
}

// Skala warna IMT Asia-Pasifik untuk penanda posisi.
const BMI_SCALE = { min: 14, max: 36, stops: [[18.5, 'under'], [23, 'ok'], [25, 'warn'], [30, 'high'], [36, 'severe']] };

function bmiScaleHtml(bmi) {
  const span = BMI_SCALE.max - BMI_SCALE.min;
  let prev = BMI_SCALE.min;
  const segs = BMI_SCALE.stops.map(([to, tone]) => {
    const w = ((to - prev) / span) * 100; prev = to;
    return `<span class="seg tone-${tone}" style="width:${w}%"></span>`;
  }).join('');
  const pos = Math.min(100, Math.max(0, ((bmi - BMI_SCALE.min) / span) * 100));
  const ticks = [18.5, 23, 25, 30].map((t) => `<span class="tick" style="left:${((t - BMI_SCALE.min) / span) * 100}%">${String(t).replace('.', ',')}</span>`).join('');
  return `<div class="bmi-scale"><div class="bar">${segs}<span class="marker" style="left:${pos}%"></span></div><div class="ticks">${ticks}</div></div>`;
}

function renderBmi() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Kalkulator IMT</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        <label class="field"><span>Tinggi badan</span><span class="unit"><input id="b-h" inputmode="decimal" placeholder="165" autocomplete="off"><i>cm</i></span></label>
        <label class="field"><span>Berat badan</span><span class="unit"><input id="b-w" inputmode="decimal" placeholder="60" autocomplete="off"><i>kg</i></span></label>
      </div>
      <div class="row">
        <label class="field"><span>Jenis kelamin (opsional)</span><select id="b-sex"><option value="">–</option><option value="L">Laki-laki</option><option value="P">Perempuan</option></select></label>
        <label class="field"><span>Lingkar perut (opsional)</span><span class="unit"><input id="b-waist" inputmode="decimal" placeholder="85" autocomplete="off"><i>cm</i></span></label>
      </div>
    </form>
    <div id="b-out" class="calc-out"><p class="hint">Isi tinggi dan berat badan untuk melihat hasilnya.</p></div>
    <details class="calc-ref">
      <summary>Tabel Kategori dan Catatan</summary>
      ${Object.values(BMI_SYSTEMS).map((sys) => {
        let lo = null;
        const rows = sys.cats.map((c) => {
          const f = (x) => x.toFixed(1).replace('.', ',');
          const range = lo === null ? `< ${f(round1Next(c.max))}` : c.max === Infinity ? `≥ ${f(lo)}` : `${f(lo)} – ${f(c.max)}`;
          lo = round1Next(c.max);
          return `<tr><td>${range}</td><td>${esc(c.name)}</td></tr>`;
        }).join('');
        return `<h4>${esc(sys.label)}</h4><table>${rows}</table>`;
      }).join('')}
      <h4>Catatan</h4>
      <ul>
        <li>Tidak untuk anak dan remaja &lt; 18 tahun (pakai kurva IMT/U WHO atau CDC), ibu hamil, atlet berotot, serta pasien dengan edema atau asites.</li>
        <li>BB ideal Broca modifikasi = (TB − 100) − 10%. Tanpa pengurangan 10% pada pria &lt; 160 cm dan wanita &lt; 150 cm.</li>
        <li>Obesitas sentral (kriteria Asia/IDF): lingkar perut ≥ 90 cm pada pria dan ≥ 80 cm pada wanita.</li>
      </ul>
    </details>`;
  const ids = ['#b-h', '#b-w', '#b-sex', '#b-waist'];
  const calc = () => {
    const input = { heightCm: parseNum($('#b-h').value), weightKg: parseNum($('#b-w').value), sex: $('#b-sex').value, waistCm: parseNum($('#b-waist').value) };
    const out = $('#b-out');
    if (!$('#b-h').value.trim() || !$('#b-w').value.trim()) { out.innerHTML = '<p class="hint">Isi tinggi dan berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computeBmi(input);
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi angkanya (tinggi 50–250 cm, berat 2–400 kg).</p>'; return; }
    const a = r.cats.asia;
    out.innerHTML = `
      <div class="bmi-main tone-${a.tone}-soft">
        <div class="bmi-num">${r.bmiText}<small> kg/m²</small></div>
        <div class="bmi-cat">${esc(a.name)}</div>
        <div class="hint">Kategori Asia-Pasifik</div>
      </div>
      ${bmiScaleHtml(r.bmi)}
      <dl class="bmi-list">
        <div><dt>WHO</dt><dd>${esc(r.cats.who.name)}</dd></div>
        <div><dt>Kemenkes</dt><dd>${esc(r.cats.kemenkes.name)}</dd></div>
        <div><dt>BB normal untuk TB ini</dt><dd>${fmtKg(r.normalRange[0])} – ${fmtKg(r.normalRange[1])} kg${r.toNormal ? ` <span class="hint">(${r.toNormal > 0 ? 'kurang' : 'lebih'} ${fmtKg(Math.abs(r.toNormal))} kg)</span>` : ''}</dd></div>
        ${r.broca ? `<div><dt>BB ideal (Broca)</dt><dd>${fmtKg(r.broca)} kg · ${Math.round(r.brocaPct)}% BBI, ${esc(brocaStatus(r.brocaPct))}</dd></div>` : ''}
        ${r.waist ? `<div><dt>Lingkar perut</dt><dd>${r.waist.central ? '<b>Obesitas sentral</b>' : 'Normal'} (batas ${r.waist.cut} cm)</dd></div>` : ''}
      </dl>
      <p class="advice">${esc(r.advice)}</p>
      <div class="row"><button type="button" class="btn ghost" id="b-copy">📋 Salin hasil</button><button type="button" class="btn ghost" id="b-note">📝 Jadikan catatan</button></div>`;
    const text = bmiSummaryText(input, r);
    $('#b-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(text); toast('Hasil disalin'); } catch { toast('Gagal menyalin'); }
    };
    $('#b-note').onclick = () => {
      state.draft = { type: 'bebas', title: `IMT ${r.bmiText} (${a.name})`, body: text + '\n\nInterpretasi:\n' + r.advice, tags: ['imt', 'bmi'], stase: '', sources: [] };
      location.hash = '#/baru/bebas';
    };
  };
  ids.forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  if (!matchMedia('(pointer: coarse)').matches) $('#b-h').focus();
}

// Batas bawah kategori berikutnya (mis. 18.4 -> 18.5) untuk tabel.
function round1Next(max) {
  return Math.round((max + 0.1) * 10) / 10;
}

// ---------- Gambar di dalam teks (editor) ----------

async function addInlineImages(files) {
  files = files.filter((f) => f && f.type.startsWith('image/'));
  if (!files.length || !state.editor) return;
  toast('Memproses gambar…', 10000);
  const refs = [];
  for (const f of files) {
    const { blob, thumb } = await processImage(f);
    const id = uid();
    state.editor.media.push({ id, noteId: state.editor.note.id, kind: 'image', name: f.name || 'gambar.jpg', mime: blob.type || f.type, size: blob.size, caption: '', blob, thumb, created: Date.now(), isNew: true });
    refs.push(`![](img:${id})`);
  }
  if (!state.editor) return;
  insertIntoBody(refs.join('\n\n'));
  state.editor.dirty = true;
  renderEditorMedia();
  toast('Gambar disisipkan. Tulis keterangan di dalam [ ] bila perlu, lalu Simpan.', 4000);
}

// ---------- Tabel di editor ----------

// Menyisipkan teks di posisi kursor (atau mengganti rentang), dengan baris kosong di sekitar tabel.
function insertIntoBody(text, start, end, block = true) {
  const body = $('#e-body');
  if (start == null) [start, end] = bodyCaret();
  const before = body.value.slice(0, start);
  const after = body.value.slice(end);
  const pre = block && before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const post = block && after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
  body.value = before + pre + text + post + after;
  const caret = (before + pre + text).length;
  body.setSelectionRange(caret, caret);
  if (state.editor) state.editor.caret = [caret, caret];
  body.dispatchEvent(new Event('input', { bubbles: true }));
}

function bodyCaret() {
  const body = $('#e-body');
  const c = state.editor?.caret;
  if (c && c[0] != null && c[0] <= body.value.length) return [c[0], Math.min(c[1] ?? c[0], body.value.length)];
  return [body.value.length, body.value.length];
}

function editTableAtCursor() {
  const body = $('#e-body');
  const [caretStart] = bodyCaret();
  const found = tableAt(body.value, caretStart);
  if (found) {
    openTableEditor(found.rows, {
      editing: true,
      onSave: (md) => insertIntoBody(md, found.start, found.end, false),
      onDelete: () => insertIntoBody('', found.start, found.end, false),
    });
  } else {
    const [start, end] = bodyCaret();
    openTableEditor([['Kolom 1', 'Kolom 2', 'Kolom 3'], ['', '', ''], ['', '', '']], { onSave: (md) => insertIntoBody(md, start, end) });
  }
}

const GRID_LIMIT = 3000; // sel; tabel lebih besar langsung disisipkan tanpa editor kisi

async function importTableFile(file) {
  const [start, end] = bodyCaret();
  let sheets;
  try {
    sheets = /\.xls[xm]$/i.test(file.name) || file.type.includes('spreadsheetml')
      ? await readXlsx(file)
      : [{ name: file.name, rows: fromCsv(await file.text()) }];
  } catch (e) {
    console.warn(e);
    toast('File tidak bisa dibaca. Simpan sebagai .xlsx atau .csv lalu coba lagi.', 5000);
    return;
  }
  sheets = sheets.filter((sh) => sh.rows.length);
  if (!sheets.length) { toast('Tidak ada tabel di file ini'); return; }
  const big = sheets[0].rows.length * sheets[0].rows[0].length > GRID_LIMIT;
  if (big && sheets.length === 1) {
    insertIntoBody(toMarkdown(sheets[0].rows), start, end);
    toast(`Tabel ${sheets[0].rows.length} baris disisipkan`);
    return;
  }
  openTableEditor(sheets[0].rows, { sheets, onSave: (md) => insertIntoBody(md, start, end) });
}

function onBodyPaste(e) {
  const cd = e.clipboardData;
  if (!cd) return;
  // Gambar yang disalin (screenshot, gambar dari web atau aplikasi lain) langsung disisipkan.
  const imgs = [...(cd.files || [])].filter((f) => f.type.startsWith('image/'));
  if (imgs.length) { e.preventDefault(); addInlineImages(imgs); return; }
  const text = cd.getData('text/plain') || '';
  const html = cd.getData('text/html') || '';
  let out = null;
  let count = 0;
  if (looksTabular(text)) {
    out = toMarkdown(fromDelimited(text.replace(/\n+$/, ''), '\t'));
    count = 1;
  } else if (text.includes('\t')) {
    ({ text: out, count } = convertTabRuns(text));
  }
  if (!count && /<table/i.test(html)) {
    // Tabel dari halaman web yang teks biasanya tidak memakai tab.
    const tables = tablesFromHtml(html);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('table').forEach((t) => t.remove());
    if (tables.length && !doc.body.textContent.trim()) { out = tables.map(toMarkdown).join('\n\n'); count = tables.length; }
  }
  if (!count || !out) return;
  e.preventDefault();
  insertIntoBody(out, undefined, undefined, true);
  toast(count > 1 ? `${count} tabel dikonversi` : 'Tabel dikonversi. Ketuk tabel lalu ▦ Tabel untuk mengedit.', 3500);
}

// Editor kisi: baris pertama adalah judul kolom.
function openTableEditor(initialRows, { editing = false, sheets = null, onSave, onDelete } = {}) {
  let rows = initialRows.map((r) => [...r]);
  const ov = document.createElement('div');
  ov.className = 'tbl-editor';
  ov.innerHTML = `
    <div class="tbl-panel" role="dialog" aria-label="Edit tabel">
      <div class="topbar">
        <button class="iconbtn" data-act="cancel" aria-label="Batal">✕</button>
        <span class="grow title">${editing ? 'Edit tabel' : 'Tabel baru'}</span>
        <button class="btn small" data-act="save">${editing ? 'Simpan' : 'Sisipkan'}</button>
      </div>
      ${sheets && sheets.length > 1 ? `<select class="tbl-sheet" aria-label="Pilih sheet">${sheets.map((sh, i) => `<option value="${i}">${esc(sh.name)} (${sh.rows.length} baris)</option>`).join('')}</select>` : ''}
      <p class="hint">Baris pertama menjadi judul kolom. Tempel sel dari Excel atau Numbers ke kotak mana pun untuk mengisi banyak sel sekaligus.</p>
      <div class="tbl-scroll"><table class="tbl-grid"></table></div>
      <div class="row tbl-actions">
        <button type="button" class="btn small ghost" data-act="addrow">＋ Baris</button>
        <button type="button" class="btn small ghost" data-act="addcol">＋ Kolom</button>
        ${editing ? '<button type="button" class="btn small ghost danger-text" data-act="delete">Hapus tabel</button>' : ''}
      </div>
    </div>`;
  document.body.appendChild(ov);
  document.body.classList.add('modal-open');
  const grid = ov.querySelector('.tbl-grid');

  const readGrid = () => {
    grid.querySelectorAll('input').forEach((inp) => { rows[+inp.dataset.r][+inp.dataset.c] = inp.value; });
  };
  const draw = (focus) => {
    const cols = Math.max(1, ...rows.map((r) => r.length));
    rows = rows.map((r) => Array.from({ length: cols }, (_, k) => r[k] ?? ''));
    grid.innerHTML = `<thead><tr><th></th>${rows[0].map((_, c) => `<th><button type="button" class="tbl-x" data-delcol="${c}" aria-label="Hapus kolom ${c + 1}" ${cols < 2 ? 'disabled' : ''}>✕</button></th>`).join('')}</tr></thead>
      <tbody>${rows.map((r, ri) => `<tr class="${ri === 0 ? 'tbl-head' : ''}"><th><button type="button" class="tbl-x" data-delrow="${ri}" aria-label="Hapus baris ${ri + 1}" ${rows.length < 2 ? 'disabled' : ''}>✕</button></th>${r.map((c, ci) => `<td><input data-r="${ri}" data-c="${ci}" value="${esc(c)}" ${ri === 0 ? 'placeholder="Judul"' : ''} autocomplete="off"></td>`).join('')}</tr>`).join('')}</tbody>`;
    if (focus) grid.querySelector(`input[data-r="${focus[0]}"][data-c="${focus[1]}"]`)?.focus();
  };
  draw();

  const close = () => { ov.remove(); document.body.classList.remove('modal-open'); };
  ov.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    readGrid();
    if (t.dataset.delrow) { rows.splice(+t.dataset.delrow, 1); draw(); return; }
    if (t.dataset.delcol) { rows.forEach((r) => r.splice(+t.dataset.delcol, 1)); draw(); return; }
    const act = t.dataset.act;
    if (act === 'addrow') { rows.push(rows[0].map(() => '')); draw([rows.length - 1, 0]); }
    else if (act === 'addcol') { rows.forEach((r, i) => r.push(i === 0 ? `Kolom ${r.length + 1}` : '')); draw([1, rows[0].length - 1]); }
    else if (act === 'cancel') close();
    else if (act === 'delete') { if (confirm('Hapus tabel ini dari catatan?')) { close(); onDelete?.(); } }
    else if (act === 'save') {
      const md = toMarkdown(rows);
      if (!md) { toast('Tabel masih kosong'); return; }
      close();
      onSave(md);
    }
  });
  ov.querySelector('.tbl-sheet')?.addEventListener('change', (e) => { rows = sheets[+e.target.value].rows.map((r) => [...r]); draw(); });
  // Enter pindah ke baris berikutnya (menambah baris bila perlu), seperti di spreadsheet.
  grid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.dataset.r) return;
    e.preventDefault();
    readGrid();
    const r = +e.target.dataset.r + 1;
    if (r >= rows.length) rows.push(rows[0].map(() => ''));
    draw([r, +e.target.dataset.c]);
  });
  // Tempel blok sel dari spreadsheet: mengisi mulai dari sel yang sedang aktif.
  grid.addEventListener('paste', (e) => {
    const inp = e.target;
    if (!inp.dataset?.r) return;
    const text = e.clipboardData?.getData('text/plain') || '';
    const html = e.clipboardData?.getData('text/html') || '';
    let block = null;
    if (/[\t\n]/.test(text.replace(/\n+$/, ''))) block = fromDelimited(text.replace(/\n+$/, ''), text.includes('\t') ? '\t' : '\u0000');
    else if (/<table/i.test(html)) block = tablesFromHtml(html)[0];
    if (!block || (block.length < 2 && (block[0]?.length || 0) < 2)) return;
    e.preventDefault();
    readGrid();
    const r0 = +inp.dataset.r; const c0 = +inp.dataset.c;
    block.forEach((br, i) => {
      while (rows.length <= r0 + i) rows.push(rows[0].map(() => ''));
      br.forEach((v, j) => { rows[r0 + i][c0 + j] = v; });
    });
    draw([r0, c0]);
    toast(`${block.length} baris ditempel`);
  });
}

// ---------- Tempel dari AI (Claude, ChatGPT, Gemini) ----------

// Isi tempelan ditambahkan ke catatan yang ada. Catatan Auto updates: masuk ke bagian "## Catatanku" agar tetap ada
// saat catatan itu direvisi; judul di dalam tempelan diturunkan ke ### supaya tidak memotong bagian itu.
function appendPasteBody(n, d) {
  const when = new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  const content = d.body.trim().replace(/^#{1,3}\s+/gm, (m) => (n.feed ? '#### ' : m));
  const head = `${n.feed ? '###' : '##'} Dari AI: ${d.title || 'tanpa judul'} (${when})`;
  const block = `${head}\n\n${content}`;
  const body = (n.body || '').replace(/\s+$/, '');
  if (!n.feed) return `${body}\n\n${block}\n`;
  const lines = body.split('\n');
  const h = lines.findIndex((l) => MINE_HEAD.test(l.trim()));
  if (h < 0) return `${body}\n\n## Catatanku\n\n${block}\n`;
  let end = lines.findIndex((l, i) => i > h && /^#{1,2}\s+\S/.test(l));
  if (end < 0) end = lines.length;
  const before = lines.slice(0, end).join('\n').replace(/\s+$/, '');
  const after = lines.slice(end).join('\n');
  return `${before}\n\n${block}\n${after ? '\n' + after : ''}`;
}

function renderPaste(targetId) {
  releaseUrls();
  const notes = [...state.notes.values()].filter((n) => !n.quick).sort((a, b) => b.updated - a.updated);
  const opt = (n) => `<option value="${esc(n.id)}" ${n.id === targetId ? 'selected' : ''}>${esc((n.title || '(tanpa judul)').slice(0, 70))}</option>`;
  view().innerHTML = `
    <div class="topbar"><a href="#/baru" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Tempel dari AI</span></div>
    <div class="paste">
      <ol class="steps">
        <li>Di Claude, ChatGPT, atau Gemini, ketuk <b>Salin</b> (Copy) di bawah jawaban yang ingin disimpan.</li>
        <li>Kembali ke sini dan tempel. Jawaban biasa tanpa format juga bisa; ulangi untuk jawaban berikutnya.</li>
        <li>Khusus Claude: kirim prompt ini di akhir obrolan supaya materinya tersalin utuh, rapi, dan gambarnya ikut. <button type="button" class="btn small ghost" id="copyprompt">📋 Salin prompt</button></li>
      </ol>
      <label class="field"><span>Simpan ke</span>
        <select id="p-target">
          <option value="">📄 Catatan baru</option>
          <optgroup label="Tambahkan ke catatan yang ada">${notes.map(opt).join('')}</optgroup>
        </select>
      </label>
      <p class="hint" id="p-target-hint"></p>
      <div class="row"><button type="button" class="btn" id="pastebtn">📥 Tempel</button><span class="hint grow">atau tahan lalu pilih Tempel di kotak bawah</span></div>
      <textarea id="p-text" class="paste-box" placeholder="Tempel jawaban AI di sini…"></textarea>
      <div id="p-preview" class="paste-preview hidden"></div>
      <p class="hint">🔒 Periksa lagi isinya. Jawaban AI bisa keliru, cocokkan dengan guideline atau buku sebelum dipakai.</p>
      <button type="button" class="btn" id="p-next" disabled>Lanjut ke editor</button>
    </div>`;
  const box = $('#p-text');
  let parsed = null;
  const target = () => state.notes.get($('#p-target').value) || null;
  const targetHint = () => {
    const n = target();
    $('#p-target-hint').textContent = !n ? 'Judul, jenis, stase, dan tag diambil dari isi tempelan; bisa diubah di editor.'
      : n.feed ? 'Ditambahkan ke bagian "Catatanku" di catatan Auto updates ini, jadi tetap ada saat catatannya direvisi.'
      : 'Ditambahkan di akhir catatan ini. Periksa di editor sebelum disimpan.';
    $('#p-next').textContent = n ? 'Lanjut ke editor catatan ini' : 'Lanjut ke editor';
  };
  $('#p-target').addEventListener('change', targetHint);
  const update = () => {
    const raw = box.value;
    parsed = raw.trim() ? parseClaude(raw, { knownStase: allStase() }) : null;
    $('#p-next').disabled = !parsed;
    const pv = $('#p-preview');
    pv.classList.toggle('hidden', !parsed);
    if (!parsed) return;
    const t = TYPES[parsed.type] || TYPES.bebas;
    pv.innerHTML = `<div class="pv-title">${t.icon} ${esc(parsed.title || '(tanpa judul)')}</div>
      <div class="pv-meta">${esc(t.label)}${parsed.stase ? ' · ' + esc(parsed.stase) : ''} · ${parsed.tags.map((x) => '#' + esc(x)).join(' ')}</div>
      <div class="pv-meta">${parsed.body.split('\n').filter((l) => /:$/.test(l.trim())).length} bagian · ${parsed.sources.length} sumber${parsed.images.length ? ` · ${parsed.images.length} gambar` : ''}</div>`;
  };
  box.addEventListener('input', update);
  $('#pastebtn').onclick = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt.trim()) { toast('Clipboard kosong. Salin jawaban AI dulu.'); return; }
      box.value = txt;
      update();
    } catch {
      box.focus();
      toast('Tahan di kotak teks lalu pilih Tempel', 3500);
    }
  };
  $('#copyprompt').onclick = async () => {
    try { await navigator.clipboard.writeText(CLAUDE_PROMPT); toast('Prompt disalin. Tempel di obrolan Claude.'); }
    catch { box.value = CLAUDE_PROMPT; box.select(); toast('Salin teks prompt dari kotak, lalu hapus'); }
  };
  $('#p-next').onclick = async () => {
    if (!parsed) return;
    const draft = parsed;
    if (draft.images.length) {
      $('#p-next').disabled = true;
      toast('Membuat gambar…', 10000);
      draft.inlineMedia = await svgDraftMedia(draft);
      const failed = draft.images.length - draft.inlineMedia.filter(Boolean).length;
      if (failed) toast(`${failed} gambar tidak bisa dibuat (kode SVG rusak atau terpotong). Keterangannya tetap ada di teks.`, 5000);
    }
    const n = target();
    if (n) {
      state.appendDraft = { noteId: n.id, draft };
      location.hash = '#/ubah/' + n.id;
      return;
    }
    state.draft = draft;
    location.hash = '#/baru/' + draft.type;
  };
  targetHint();
}

// Kode SVG dari Claude diubah jadi PNG berlatar putih agar tampil, tersinkron, dan terbackup seperti foto biasa.
async function svgToPng(svg) {
  const img = await loadImage(new Blob([svg], { type: 'image/svg+xml' }));
  const w = img.naturalWidth || 900;
  const h = img.naturalHeight || 600;
  const scale = Math.min(3, Math.max(1, 1800 / w), 4000 / h);
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Gambar tidak bisa dibuat');
  return blob;
}

async function svgDraftMedia(draft) {
  const out = [];
  for (const [n, im] of draft.images.entries()) {
    try {
      const png = await svgToPng(im.svg);
      const file = new File([png], `gambar-${n + 1}.png`, { type: 'image/png' });
      const { blob, thumb } = await processImage(file);
      out.push({ blob, thumb, caption: im.caption, name: file.name });
    } catch {
      out.push(null);
    }
  }
  return out;
}

async function renderEditor(id, type, quickNew = false) {
  releaseUrls();
  const existing = id ? state.notes.get(id) : null;
  if (id && !existing) { location.hash = '#/'; return; }
  const draft = !existing && state.draft;
  state.draft = null;
  // Tempel dari AI ke catatan yang ada: isi tempelan ditambahkan, gambar SVG-nya diproses seperti catatan baru.
  const append = existing && state.appendDraft?.noteId === id ? state.appendDraft.draft : null;
  state.appendDraft = null;
  const paste = draft || append;
  const note = existing
    ? { ...existing, tags: [...existing.tags] }
    : draft ? { id: uid(), type: draft.type, title: draft.title, body: draft.body, tags: draft.tags, stase: draft.stase, pinned: false, created: Date.now(), updated: Date.now() }
    : quickNew ? { id: uid(), type: 'bebas', quick: true, title: '', body: '', tags: [], stase: '', pinned: false, created: Date.now(), updated: Date.now() }
    : { id: uid(), type: type || 'bebas', title: '', body: TYPES[type || 'bebas'].template, tags: [], stase: state.filterStase || '', pinned: false, created: Date.now(), updated: Date.now() };
  const quick = !!note.quick;
  // Blob tidak dimuat di sini agar membuka editor tetap cepat walau lampirannya besar.
  const all = existing ? currentAndArchived(existing) : { current: [], archived: [] };
  const media = all.current.map((m) => ({ ...m, isNew: false, dirty: false }));
  if (append) {
    note.body = appendPasteBody(existing, append);
    note.tags = [...new Set([...note.tags, ...append.tags])];
  }
  state.editor = { note, media, archived: all.archived.map((m) => m.id), removed: [], dirty: !!paste, isNew: !existing };
  if (paste && paste.images && paste.images.length) {
    // Penanda "![..](svg:N)" dari hasil tempel diganti gambar sungguhan; yang gagal dibuat menjadi teks keterangan.
    note.body = note.body.replace(/^!\[([^\]]*)\]\(svg:(\d+)\)$/gm, (m, cap, n) => {
      const im = (paste.inlineMedia || [])[+n];
      if (!im) return cap ? `[Gambar tidak terbaca: ${cap}]` : '[Gambar tidak terbaca]';
      const mid = uid();
      media.push({ id: mid, noteId: note.id, kind: 'image', name: im.name, mime: im.blob.type || 'image/png', size: im.blob.size, caption: '', blob: im.blob, thumb: im.thumb, created: Date.now(), isNew: true });
      return `![${cap}](img:${mid})`;
    });
  }

  view().innerHTML = `
    <div class="topbar">
      <button class="iconbtn" id="cancel" aria-label="Batal" title="Batal">${icon('x')}</button>
      <span class="grow title">${quick ? '⚡ Catatan cepat' : existing ? 'Ubah catatan' : draft ? 'Periksa hasil tempel' : 'Catatan baru'}</span>
      ${quick ? '<span class="autosave muted" id="autosave" aria-live="polite"></span>' : ''}
      <button class="btn small" id="save">${quick ? 'Selesai' : 'Simpan'}</button>
    </div>
    <form class="editor ${quick ? 'quick-editor' : ''}" onsubmit="return false">
      <div class="row ${quick ? 'hidden' : ''}">
        <select id="e-type" aria-label="Jenis">${visibleTypes(note.type).map(([k, t]) => `<option value="${k}" ${k === note.type ? 'selected' : ''}>${t.icon} ${esc(t.label)}</option>`).join('')}</select>
        <input id="e-stase" list="stase-list" placeholder="Stase" value="${esc(note.stase)}" aria-label="Stase">
        <datalist id="stase-list">${allStase().map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
      </div>
      <input id="e-title" class="title-input ${quick ? 'hidden' : ''}" placeholder="Judul (mis. STEMI anterior, Metformin)" value="${esc(note.title)}">
      <input id="e-tags" class="${quick ? 'hidden' : ''}" placeholder="Tag, pisahkan dengan koma (mis. kardio, ugd)" value="${esc(note.tags.join(', '))}" autocapitalize="off">
      <div class="body-tools">
        ${quick ? '<label class="btn small">📷 Kamera<input type="file" id="f-camera" accept="image/*" capture="environment" hidden></label>' : ''}
        <div class="fmt" role="group" aria-label="Format teks">
          <button type="button" class="fmtbtn" data-fmt="bold" aria-label="Tebal" title="Tebal (Ctrl/⌘+B)"><b>B</b></button>
          <button type="button" class="fmtbtn" data-fmt="italic" aria-label="Miring" title="Miring (Ctrl/⌘+I)"><i>I</i></button>
          <button type="button" class="fmtbtn" data-fmt="strike" aria-label="Coret" title="Coret (Ctrl/⌘+Shift+X)"><s>S</s></button>
          <button type="button" class="fmtbtn" data-fmt="bullet" aria-label="Poin" title="Jadikan poin / teks biasa">•</button>
          <button type="button" class="fmtbtn" data-fmt="outdent" aria-label="Naikkan tingkat poin" title="Naikkan tingkat (Shift+Tab)">⇤</button>
          <button type="button" class="fmtbtn" data-fmt="indent" aria-label="Jadikan sub-poin" title="Jadikan sub-poin (Tab)">⇥</button>
          <select id="t-size" class="fmtsel" aria-label="Ukuran teks" title="Ukuran teks baris ini (Ctrl/⌘+Alt+0–3)">
            <option value="0">Teks</option><option value="1">Judul 1</option><option value="2">Judul 2</option><option value="3">Judul 3</option>
          </select>
        </div>
        <button type="button" class="btn small ghost" id="t-table">▦ Tabel</button>
        <label class="btn small ghost">🖼️ Gambar<input type="file" id="f-inline" accept="image/*" multiple hidden></label>
        <label class="btn small ghost">📊 Impor tabel Excel / CSV<input type="file" id="f-table" accept=".csv,.tsv,.xlsx,.xlsm,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label>
      </div>
      <textarea id="e-body" aria-label="Isi catatan" placeholder="${quick ? 'Tulis cepat apa saja… Nanti bisa dipindahkan atau ditambahkan ke catatan yang sudah ada.' : 'Tulis catatan… Baris &#39;## Judul&#39; atau &#39;Label:&#39; menjadi bagian yang bisa dilipat. [[Judul catatan lain]] untuk menautkan.'}">${esc(note.body)}</textarea>
      ${note.type === 'kasus' ? '<p class="hint">🔒 Jangan tulis nama, No. RM, NIK, atau alamat pasien. Gunakan inisial dan usia.</p>' : ''}
      ${note.feed ? '<p class="hint">✨ Tulis tambahanmu di bagian <b>## Catatanku</b> agar tetap ada saat catatan ini direvisi. Editan di luar bagian itu akan ditanyakan dulu sebelum revisi dipasang. <button type="button" class="linkbtn" id="e-mine">＋ Bagian Catatanku</button></p>' : ''}
      <h4 class="section">Lampiran</h4>
      <div class="attach-actions">
        <label class="btn ghost">📷 Foto / video<input type="file" id="f-visual" accept="image/*,video/*" multiple hidden></label>
        <button type="button" class="btn ghost" id="rec">🎙️ Rekam suara</button>
        <label class="btn ghost">📎 File audio<input type="file" id="f-audio" accept="audio/*" multiple hidden></label>
        <label class="btn ghost">📄 PDF / Word<input type="file" id="f-doc" accept="${DOC_ACCEPT}" multiple hidden></label>
      </div>
      <div id="recorder" class="recorder hidden"><span class="dot"></span><span id="rec-time">00:00</span><button type="button" class="btn small danger" id="rec-stop">Selesai</button></div>
      <div id="e-media" class="e-media"></div>
    </form>
    ${quick ? '' : modeBarHtml('edit')}`;

  const body = $('#e-body');
  const autoGrow = () => { body.style.height = 'auto'; body.style.height = Math.max(220, body.scrollHeight + 4) + 'px'; };
  body.addEventListener('input', autoGrow);
  requestAnimationFrame(() => { autoGrow(); restoreEditAnchor(); });
  if (!quick) bindModeBar('edit', note.id);
  view().querySelectorAll('input, textarea, select').forEach((el) => el.addEventListener('input', () => (state.editor.dirty = true)));

  $('#e-type').onchange = (e) => {
    const nt = e.target.value;
    const cur = body.value.trim();
    const oldTpl = TYPES[state.editor.note.type].template.trim();
    if (!cur || cur === oldTpl) { body.value = TYPES[nt].template; autoGrow(); }
    state.editor.note.type = nt;
  };
  $('#cancel').onclick = () => {
    if (state.editor.dirty && !confirm('Buang perubahan yang belum disimpan?')) return;
    state.editor = null;  // dibuang, jadi tidak disimpan otomatis saat pindah halaman
    if (existing) location.replace(`#/${quick ? 'cepat' : 'catatan'}/${existing.id}`);
    else history.length > 1 ? history.back() : (location.hash = '#/');
  };
  $('#save').onclick = () => saveEditor();
  $('#f-visual').onchange = (e) => addFiles(e.target.files);
  $('#f-audio').onchange = (e) => addFiles(e.target.files);
  $('#f-doc').onchange = (e) => addFiles(e.target.files);
  $('#rec').onclick = startRecording;
  $('#t-table').onclick = () => editTableAtCursor();
  const mineBtn = $('#e-mine');
  if (mineBtn) mineBtn.onclick = () => {
    const ta = $('#e-body');
    if (!/^##\s+Catatanku\s*$/im.test(ta.value)) ta.value = ta.value.replace(/\s+$/, '') + '\n\n## Catatanku\n';
    const lines = ta.value.split('\n');
    const h = lines.findIndex((l) => /^##\s+Catatanku\s*$/i.test(l.trim()));
    let end = lines.findIndex((l, i) => i > h && /^#{1,2}\s+\S/.test(l));
    if (end < 0) end = lines.length;
    const pos = lines.slice(0, end).join('\n').replace(/\s+$/, '').length + (end < lines.length ? 0 : 1);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    ta.setSelectionRange(Math.min(pos, ta.value.length), Math.min(pos, ta.value.length));
  };
  const fmtBar = view().querySelector('.fmt');
  // Di laptop fokus & seleksi tetap di kotak teks saat tombol format diklik.
  fmtBar.addEventListener('mousedown', (e) => { if (e.target.closest('.fmtbtn')) e.preventDefault(); });
  fmtBar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fmt]');
    if (!b) return;
    const f = b.dataset.fmt;
    if (f === 'bullet') toggleBullet();
    else if (f === 'indent') indentLines(1);
    else if (f === 'outdent') indentLines(-1);
    else wrapSelection(FMT[f]);
  });
  const size = $('#t-size');
  const syncSize = () => { size.value = String(lineLevel()); };
  ['click', 'keyup', 'input'].forEach((ev) => body.addEventListener(ev, syncSize));
  size.onchange = () => setLineLevel(+size.value);
  body.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    // Tab hanya ditangkap di baris poin, agar navigasi keyboard di luar daftar tetap normal.
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const { ta, start, end } = selectedLines();
      if (ta.value.slice(start, end).split('\n').some((l) => LIST_LINE.test(l))) { e.preventDefault(); indentLines(e.shiftKey ? -1 : 1); }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { continueList(e); return; }
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    let f = null;
    if (!e.shiftKey && !e.altKey && k === 'b') f = 'bold';
    else if (!e.shiftKey && !e.altKey && k === 'i') f = 'italic';
    else if (e.shiftKey && k === 'x') f = 'strike';
    if (f) { e.preventDefault(); wrapSelection(FMT[f]); return; }
    if (e.altKey && /^Digit[0-3]$/.test(e.code)) { e.preventDefault(); setLineLevel(+e.code.slice(5)); syncSize(); }
  });
  $('#f-table').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importTableFile(f); };
  body.addEventListener('paste', onBodyPaste);
  $('#f-inline').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; addInlineImages(fs); };
  body.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  body.addEventListener('drop', (e) => {
    const fs = [...(e.dataTransfer?.files || [])];
    if (!fs.length) return;
    e.preventDefault();
    const imgs = fs.filter((f) => f.type.startsWith('image/'));
    const others = fs.filter((f) => !f.type.startsWith('image/'));
    if (imgs.length) addInlineImages(imgs);
    if (others.length) addFiles(others);
  });
  // Posisi kursor terakhir diingat, karena membuka pemilih file atau editor tabel membuat kotak teks kehilangan fokus.
  const remember = () => { if (state.editor) state.editor.caret = [body.selectionStart, body.selectionEnd]; };
  ['input', 'select', 'click', 'keyup', 'blur'].forEach((ev) => body.addEventListener(ev, remember));
  if (draft) toast('Periksa dan rapikan dulu, lalu ketuk Simpan', 3500);
  else if (quick) body.focus();
  else if (state.editor.isNew) $('#e-title').focus();
  renderEditorMedia();
  if (quick) {
    $('#f-camera').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; addInlineImages(fs); };
    bindQuickAutosave();
  }
}

// ---------- Format teks di editor (Markdown, kompatibel Obsidian) ----------
const FMT = { bold: '**', italic: '*', strike: '~~' };

function editorSel() {
  const ta = $('#e-body');
  // Di iPhone tombol membuat kotak teks kehilangan fokus; pakai posisi kursor terakhir.
  const [a, b] = document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : (state.editor?.caret || [ta.value.length, ta.value.length]);
  return { ta, a, b };
}

// Membungkus/membuka seleksi dengan penanda. Tanpa seleksi: kata di kursor, atau penanda kosong siap diketik.
function wrapSelection(mk) {
  const { ta, a: a0, b: b0 } = editorSel();
  let a = a0, b = b0;
  const v = ta.value;
  if (a === b) {
    const left = v.slice(0, a).match(/[\p{L}\p{N}_-]*$/u)[0].length;
    const right = v.slice(a).match(/^[\p{L}\p{N}_-]*/u)[0].length;
    if (left + right) { a -= left; b += right; }
  }
  // Hindari menyertakan spasi di tepi seleksi (penanda Markdown tidak boleh menempel spasi).
  while (a < b && /\s/.test(v[a])) a++;
  while (b > a && /\s/.test(v[b - 1])) b--;
  const sel = v.slice(a, b);
  // "*" (miring) tidak boleh tertukar dengan "**" (tebal).
  const solo = (x, y) => mk !== '*' || (x !== '*' && y !== '*');
  const inside = sel.length >= 2 * mk.length && sel.startsWith(mk) && sel.endsWith(mk) && solo(sel[1], sel[sel.length - 2]);
  const outside = v.slice(a - mk.length, a) === mk && v.slice(b, b + mk.length) === mk && solo(v[a - 2], v[b + 1]);
  let text, s0, s1;
  if (inside) { text = sel.slice(mk.length, sel.length - mk.length); s0 = a; s1 = a + text.length; }
  else if (outside) { a -= mk.length; b += mk.length; text = sel; s0 = a; s1 = a + sel.length; }
  else { text = mk + sel + mk; s0 = a + mk.length; s1 = s0 + sel.length; }
  ta.focus({ preventScroll: true });
  ta.setRangeText(text, a, b, 'preserve');
  ta.setSelectionRange(s0, s1);
  ta.dispatchEvent(new Event('input'));
  if (state.editor) state.editor.caret = [s0, s1];
}

function currentLine() {
  const { ta, a } = editorSel();
  const start = ta.value.lastIndexOf('\n', a - 1) + 1;
  const nl = ta.value.indexOf('\n', start);
  return { ta, start, end: nl === -1 ? ta.value.length : nl };
}

function lineLevel() {
  const { ta, start, end } = currentLine();
  const m = ta.value.slice(start, end).match(/^(#{1,3})\s/);
  return m ? m[1].length : 0;
}

// Ukuran teks baris di kursor: 0 = teks biasa, 1-3 = judul (bagian yang bisa dilipat).
function setLineLevel(level) {
  const { ta, start, end } = currentLine();
  const line = ta.value.slice(start, end);
  const bare = line.replace(/^#{1,3}\s+/, '');
  const next = level ? '#'.repeat(level) + ' ' + bare.replace(/:\s*$/, '') : bare;
  if (next === line) return;
  ta.focus({ preventScroll: true });
  ta.setRangeText(next, start, end, 'end');
  ta.dispatchEvent(new Event('input'));
  if (state.editor) state.editor.caret = [ta.selectionStart, ta.selectionEnd];
}

// ---------- Daftar bertingkat di editor ----------
const LIST_STEP = '  ';
const LIST_LINE = /^([ \t]*)([-*•])\s+/;

// Baris-baris yang tersentuh seleksi (atau baris kursor).
function selectedLines() {
  const { ta, a, b } = editorSel();
  const start = ta.value.lastIndexOf('\n', a - 1) + 1;
  const nl = ta.value.indexOf('\n', Math.max(b - (b > a && ta.value[b - 1] === '\n' ? 1 : 0), a));
  return { ta, a, b, start, end: nl === -1 ? ta.value.length : nl };
}

function replaceLines(ta, start, end, next, a, b) {
  ta.focus({ preventScroll: true });
  ta.setRangeText(next, start, end, 'preserve');
  ta.setSelectionRange(a, b);
  ta.dispatchEvent(new Event('input'));
  if (state.editor) state.editor.caret = [a, b];
}

// dir +1 = jadikan sub-poin (geser ke kanan), -1 = naikkan satu tingkat. Baris biasa ikut dijadikan poin.
function indentLines(dir) {
  const { ta, a, b, start, end } = selectedLines();
  const lines = ta.value.slice(start, end).split('\n');
  let shiftA = 0, shiftTotal = 0;
  const out = lines.map((line, k) => {
    let next = line;
    if (dir > 0) next = LIST_LINE.test(line) ? LIST_STEP + line : line.trim() ? line.replace(/^([ \t]*)/, '$1- ') : line;
    else next = line.replace(/^(\t| {1,2})/, '');
    if (k === 0) shiftA = next.length - line.length;
    shiftTotal += next.length - line.length;
    return next;
  });
  replaceLines(ta, start, end, out.join('\n'), Math.max(start, a + shiftA), b + shiftTotal);
}

// Jadikan baris poin, atau kembalikan poin menjadi teks biasa.
function toggleBullet() {
  const { ta, a, b, start, end } = selectedLines();
  const lines = ta.value.slice(start, end).split('\n');
  const allList = lines.filter((l) => l.trim()).every((l) => LIST_LINE.test(l));
  let shiftA = 0, shiftTotal = 0;
  const out = lines.map((line, k) => {
    const next = allList ? line.replace(LIST_LINE, '$1') : LIST_LINE.test(line) || !line.trim() ? line : line.replace(/^([ \t]*)/, '$1- ');
    if (k === 0) shiftA = next.length - line.length;
    shiftTotal += next.length - line.length;
    return next;
  });
  replaceLines(ta, start, end, out.join('\n'), Math.max(start, a + shiftA), b + shiftTotal);
}

// Enter di baris poin: buat poin baru setingkat. Enter di poin kosong: naik satu tingkat, atau keluar dari daftar.
function continueList(e) {
  const ta = e.target;
  if (ta.selectionStart !== ta.selectionEnd) return;
  const pos = ta.selectionStart;
  const start = ta.value.lastIndexOf('\n', pos - 1) + 1;
  const line = ta.value.slice(start, pos);
  const m = line.match(LIST_LINE);
  if (!m) return;
  e.preventDefault();
  const nl = ta.value.indexOf('\n', pos);
  const end = nl === -1 ? ta.value.length : nl;
  if (!line.slice(m[0].length).trim() && !ta.value.slice(pos, end).trim()) {
    const up = m[1] ? m[1].replace(/(\t| {1,2})$/, '') + '- ' : '';
    replaceLines(ta, start, end, up, start + up.length, start + up.length);
    return;
  }
  const ins = '\n' + m[1] + '- ';
  ta.setRangeText(ins, pos, pos, 'end');
  ta.dispatchEvent(new Event('input'));
  if (state.editor) state.editor.caret = [ta.selectionStart, ta.selectionEnd];
}

function renderEditorMedia() {
  const box = $('#e-media');
  if (!box) return;
  box.innerHTML = '';
  const inTextIds = inlineImageIds($('#e-body')?.value);
  state.editor.media.forEach((m, i) => {
    const row = document.createElement('div');
    row.className = 'e-item';
    let preview;
    if (m.kind === 'doc') preview = `<span class="doc-icon d-${m.docType}">${DOC_LABEL[m.docType] || 'Dok'}</span>`;
    else if (m.blob || m.thumb) {
      if (m.kind === 'image') preview = `<img src="${objUrl(m.thumb || m.blob)}" alt="">`;
      else if (m.kind === 'video') preview = `<video src="${objUrl(m.blob)}" muted playsinline preload="metadata"></video>`;
      else preview = `<audio src="${objUrl(m.blob)}" controls preload="metadata"></audio>`;
    } else {
      preview = `<span class="e-load" data-id="${m.id}">${KIND_ICON[m.kind]}</span>`;
    }
    row.innerHTML = `
      <div class="e-prev ${m.kind}">${preview}</div>
      <div class="e-info">
        <input placeholder="Keterangan (ikut dicari), mis. EKG ST elevasi V1-V4" value="${esc(m.caption || '')}">
        <small>${m.kind === 'doc' ? `${esc(m.name)} · ${m.pageCount ? m.pageCount + ' ' + pageUnit(m) + ' · ' : ''}` : m.kind === 'image' ? 'Foto · ' : m.kind === 'video' ? 'Video · ' : 'Audio · '}${fmtSize(m.size)}${m.kind === 'doc' && m.docType !== 'other' && !(m.docPages || []).join('').trim() ? ' · isi tidak terbaca' : ''}${m.kind === 'image' && inTextIds.has(m.id) ? ' · di dalam teks' : ''}</small>
        ${m.kind === 'image' && !inTextIds.has(m.id) ? '<button type="button" class="linkbtn e-inline">↩︎ Sisipkan ke teks</button>' : ''}
      </div>
      <button type="button" class="iconbtn e-del" aria-label="Hapus lampiran">🗑️</button>`;
    row.querySelector('input').oninput = (e) => { m.caption = e.target.value; m.dirty = true; state.editor.dirty = true; };
    const ins = row.querySelector('.e-inline');
    if (ins) ins.onclick = () => { insertIntoBody(`![${(m.caption || '').replace(/[\[\]]/g, '')}](img:${m.id})`); renderEditorMedia(); };
    row.querySelector('.e-del').onclick = () => {
      const bodyEl = $('#e-body');
      if (bodyEl && inTextIds.has(m.id)) {
        bodyEl.value = bodyEl.value.replace(new RegExp(`\\n*!\\[[^\\]]*\\]\\(img:${m.id}\\)[ \\t]*`, 'g'), '');
        bodyEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (!m.isNew) {
        state.editor.removed.push(m.id, ...olderVersions(m.id).map((v) => v.id));
        state.editor.archived = state.editor.archived.filter((id) => !state.editor.removed.includes(id));
      }
      state.editor.media.splice(i, 1);
      state.editor.dirty = true;
      renderEditorMedia();
    };
    box.appendChild(row);
  });
  box.querySelectorAll('.e-load').forEach(async (el) => {
    const m = await db.getMedia(el.dataset.id);
    if (!m || !el.isConnected) return;
    if (m.kind === 'image') el.outerHTML = `<img src="${objUrl(m.thumb || m.blob)}" alt="">`;
    else if (m.kind === 'video') el.outerHTML = `<video src="${objUrl(m.blob)}" muted playsinline preload="metadata"></video>`;
    else el.outerHTML = `<audio src="${objUrl(m.blob)}" controls preload="metadata"></audio>`;
  });
}

function currentAndArchived(note) {
  const all = note.mediaIds.map((id) => state.mediaMeta.get(id)).filter(Boolean);
  return { current: all.filter((m) => !m.supersededBy), archived: all.filter((m) => m.supersededBy) };
}

// Versi-versi lama sebuah dokumen, terbaru dulu.
function olderVersions(id) {
  const out = [];
  let cur = id;
  for (;;) {
    const prev = [...state.mediaMeta.values()].find((m) => m.supersededBy === cur);
    if (!prev) return out;
    out.push(prev);
    cur = prev.id;
  }
}

async function buildDocMedia(file, docType, noteId) {
  const label = DOC_LABEL[docType];
  toast(`Membaca isi ${label}: ${file.name}…`, 60000);
  const ex = await extractDocument(file, docType, (i, total) => {
    if (i % 5 === 0 || i === total) toast(`Membaca ${file.name}: hal. ${i}/${total}`, 60000);
  });
  if (ex.error) toast(`${file.name} disimpan utuh, tapi isinya tidak bisa dibaca untuk pencarian.`, 5000);
  return {
    id: uid(), noteId, kind: 'doc', docType, name: file.name,
    mime: file.type || 'application/octet-stream', size: file.size, caption: '',
    blob: file, thumb: ex.thumb || null, hasThumb: !!ex.thumb,
    docPages: ex.pages, pageCount: ex.pageCount, created: Date.now(), isNew: true,
  };
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Gambar tidak bisa dibaca')); };
    img.src = url;
  });
}

function resizeTo(img, maxSide, quality) {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', quality));
}

// Foto dikecilkan ke 2400 px (masih tajam untuk EKG/rontgen) agar memori iPhone tidak cepat penuh.
async function processImage(file) {
  try {
    const img = await loadImage(file);
    const big = Math.max(img.naturalWidth, img.naturalHeight);
    const blob = big > 2400 || file.size > 1.5e6 ? await resizeTo(img, 2400, 0.86) : file;
    const thumb = await resizeTo(img, 360, 0.7);
    return { blob: blob && blob.size < file.size ? blob : file, thumb };
  } catch {
    return { blob: file, thumb: null };
  }
}

async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  toast('Memproses lampiran…', 10000);
  for (const f of files) {
    const docType = docTypeOf(f);
    const kind = docType ? 'doc' : f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : f.type.startsWith('audio/') ? 'audio' : null;
    if (!kind) { toast('Jenis file tidak didukung: ' + f.name); continue; }
    if (kind === 'doc') {
      state.editor.media.push(await buildDocMedia(f, docType, state.editor.note.id));
      continue;
    }
    if (kind === 'video' && f.size > 300e6) toast('Video besar (' + fmtSize(f.size) + '). Pertimbangkan memotongnya agar memori tidak cepat penuh.', 5000);
    let blob = f;
    let thumb = null;
    if (kind === 'image') ({ blob, thumb } = await processImage(f));
    state.editor.media.push({ id: uid(), noteId: state.editor.note.id, kind, name: f.name, mime: blob.type || f.type, size: blob.size, caption: '', blob, thumb, created: Date.now(), isNew: true });
  }
  state.editor.dirty = true;
  renderEditorMedia();
  toast('Lampiran ditambahkan. Jangan lupa Simpan.');
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast('Perekaman tidak didukung di browser ini. Gunakan “File audio”.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Izin mikrofon ditolak. Aktifkan di Pengaturan > Safari > Mikrofon.');
    return;
  }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t));
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const started = Date.now();
  const panel = $('#recorder');
  panel.classList.remove('hidden');
  $('#rec').disabled = true;
  const timer = setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    $('#rec-time').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }, 250);
  rec.onstop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    panel.classList.add('hidden');
    $('#rec').disabled = false;
    const type = rec.mimeType || mime || 'audio/mp4';
    const blob = new Blob(chunks, { type });
    const ext = type.includes('webm') ? 'webm' : 'm4a';
    const stamp = new Date().toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
    state.editor.media.push({ id: uid(), noteId: state.editor.note.id, kind: 'audio', name: `Rekaman ${stamp}.${ext}`, mime: type, size: blob.size, caption: '', blob, created: Date.now(), isNew: true });
    state.editor.dirty = true;
    renderEditorMedia();
  };
  $('#rec-stop').onclick = () => rec.state !== 'inactive' && rec.stop();
  rec.start(1000);
}

// stay: simpan otomatis tanpa menutup editor (dipakai catatan cepat).
async function saveEditor(navigate = true, stay = false) {
  const ed = state.editor;
  const n = ed.note;
  n.type = $('#e-type').value;
  n.stase = $('#e-stase').value.trim();
  n.title = $('#e-title').value.trim();
  n.tags = [...new Set($('#e-tags').value.split(/[,#]/).map((x) => x.trim()).filter(Boolean))];
  n.body = $('#e-body').value.replace(/\s+$/, '');
  if (!n.title && !n.body.trim() && !ed.media.length) { if (navigate) toast('Catatan masih kosong'); return false; }
  if (n.quick) n.title = quickTitle(n.body);
  if (!n.title) n.title = n.body.split('\n').find((l) => l.trim())?.slice(0, 80) || 'Catatan ' + fmtDate(Date.now());
  touch(n);
  const strip = ({ isNew, dirty, ...m }) => m;
  const add = ed.media.filter((m) => m.isNew).map(strip);
  const upd = ed.media.filter((m) => !m.isNew && m.dirty).map((m) => ({ id: m.id, caption: m.caption }));
  const { mediaIds, ...stored } = n;
  try {
    await db.saveNote(stored, add, upd, ed.removed);
  } catch (e) {
    console.error(e);
    toast('Gagal menyimpan: ' + (e?.name === 'QuotaExceededError' ? 'memori penuh' : e?.message || e), 6000);
    return false;
  }
  ed.removed.forEach((id) => state.mediaMeta.delete(id));
  ed.media.forEach((m) => { const { blob, thumb, ...meta } = strip(m); state.mediaMeta.set(m.id, meta); });
  n.mediaIds = [...ed.media.map((m) => m.id), ...ed.archived];
  state.notes.set(n.id, n);
  indexNote(n);
  scheduleSync();
  if (stay) {
    // Editor tetap terbuka: yang baru saja tersimpan tidak lagi dianggap baru.
    ed.media = ed.media.map((m) => ({ ...m, isNew: false, dirty: false }));
    ed.removed = [];
    ed.isNew = false;
    ed.dirty = false;
    ed.note = { ...n, tags: [...n.tags] };
    return true;
  }
  state.editor = null;
  requestPersistence();
  toast(n.quick ? 'Catatan cepat tersimpan' : 'Tersimpan');
  if (navigate) location.replace(`#/${n.quick ? 'cepat' : 'catatan'}/${n.id}`);
  return true;
}

// ---------- Catatan cepat (quick notes) ----------
// Catatan cepat adalah catatan biasa bertanda quick: true, jadi gambar, sinkron, cadangan, dan pencarian ikut berlaku.
// Tidak tampil di daftar utama; dikumpulkan di kotak masuk #/cepat sampai dipindahkan ke catatan lain.

const quickNotes = () => [...state.notes.values()].filter((n) => n.quick).sort((a, b) => b.updated - a.updated);

function quickTitle(body) {
  const line = plainBody(body || '').split('\n').map((l) => stripFormat(l).replace(/^\s*[-*•]\s+|^\s*\d+[.)]\s+/, '').trim()).find(Boolean);
  return (line || 'Catatan cepat ' + fmtDate(Date.now())).slice(0, 80);
}

function quickBannerHtml() {
  const n = quickNotes().length;
  if (!n || state.query.trim()) return '';
  return `<a class="quick-banner" href="#/cepat"><span class="qb-ic" aria-hidden="true">⚡</span><span class="grow"><b>${n} catatan cepat</b> belum dipindahkan</span><span aria-hidden="true">›</span></a>`;
}

// Pesan singkat dengan satu tombol (mis. Batalkan).
function toastAction(msg, label, fn, ms = 8000) {
  const el = $('#toast');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'toast-btn';
  b.textContent = label;
  b.onclick = () => { el.classList.remove('show', 'has-action'); fn(); };
  el.replaceChildren(document.createTextNode(msg + ' '), b);
  el.classList.add('show', 'has-action');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show', 'has-action'), ms);
}

// Simpan otomatis selama menulis catatan cepat; editor tetap terbuka.
function bindQuickAutosave() {
  const ed = state.editor;
  const label = $('#autosave');
  let busy = false;
  const save = async () => {
    if (busy || state.editor !== ed || !ed.dirty || !$('#e-body')) return;
    busy = true;
    try {
      if (await saveEditor(false, true)) {
        if (label) label.textContent = 'Tersimpan';
        // Muat ulang halaman membuka catatan ini, bukan catatan cepat baru.
        if (location.hash === '#/cepat/baru') history.replaceState(null, '', '#/ubah/' + ed.note.id);
      }
    } finally { busy = false; }
  };
  const timer = setInterval(() => {
    if (state.editor !== ed || !$('#e-body')) { clearInterval(timer); document.removeEventListener('visibilitychange', onHide); return; }
    save();
  }, 4000);
  const onHide = () => { if (document.visibilityState === 'hidden') save(); };
  document.addEventListener('visibilitychange', onHide);
  $('#e-body').addEventListener('input', () => { if (label) label.textContent = ''; });
}

function renderQuickInbox() {
  releaseUrls();
  const list = quickNotes();
  view().innerHTML = `
    <div class="topbar">
      <a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a>
      <span class="grow title">⚡ Catatan cepat</span>
      <a href="#/cepat/baru" class="btn small">＋ Tulis</a>
    </div>
    <p class="hint">Tulis cepat dulu, rapikan nanti. Buka catatan cepat untuk menambahkannya ke catatan yang sudah ada, menjadikannya catatan baru, atau merapikannya dengan AI.</p>
    <div id="results" class="results">
      ${list.length ? list.map((n) => cardHtml(n, null)).join('') : '<div class="empty small"><div class="big">⚡</div><p>Kotak masuk kosong. Ketuk <b>＋ Tulis</b> atau tombol ⚡ di beranda.</p></div>'}
    </div>`;
  view().querySelectorAll('[data-thumb]').forEach(async (img) => {
    const m = await db.getMedia(img.dataset.thumb);
    if (m && (m.thumb || m.blob) && img.isConnected) img.src = objUrl(m.thumb || m.blob);
  });
}

// Isi dipecah per paragraf (dipisah baris kosong); judul yang berdiri sendiri digabung dengan paragraf sesudahnya.
function quickBlocks(body) {
  const raw = String(body || '').split(/\n[ \t]*\n/).map((b) => b.replace(/^\n+|\s+$/g, '')).filter((b) => b.trim());
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const lines = raw[i].split('\n');
    if (lines.length === 1 && headingOf(lines[0]) && i + 1 < raw.length) { raw[i + 1] = raw[i] + '\n\n' + raw[i + 1]; continue; }
    out.push(raw[i]);
  }
  return out;
}

// Lampiran yang tidak disisipkan di teks (rekaman suara, video, dokumen, foto lampiran).
const quickLooseMedia = (q) => currentMedia(q).filter((m) => !inlineImageIds(q.body).has(m.id));

async function renderQuick(id) {
  releaseUrls();
  const q = state.notes.get(id);
  if (!q || !q.quick) { location.replace('#/cepat'); return; }
  const blocks = quickBlocks(q.body);
  const loose = quickLooseMedia(q);
  view().innerHTML = `
    <div class="topbar">
      <a href="#/cepat" class="iconbtn" aria-label="Kembali ke catatan cepat" title="Kembali">${icon('back')}</a>
      <span class="grow crumb">⚡ ${esc(q.title || 'Catatan cepat')}</span>
      <a href="#/ubah/${q.id}" class="btn small ghost">${icon('edit')} Ubah</a>
    </div>
    <p class="muted small-meta">Ditulis ${new Date(q.created).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}${q.updated - q.created > 60000 ? ` · diubah ${fmtDate(q.updated)}` : ''}</p>
    ${blocks.length > 1 ? `<div class="qsel-bar"><span class="grow" id="qsel-count"></span><button type="button" class="linkbtn" id="qsel-all">Pilih semua</button><button type="button" class="linkbtn" id="qsel-none">Kosongkan</button></div>
    <p class="hint">Centang bagian yang mau dipindahkan. Bagian yang tidak dicentang tetap di sini, jadi satu catatan cepat bisa dibagi ke beberapa catatan.</p>` : ''}
    <div class="qblocks">
      ${blocks.map((b, i) => `<div class="qblock ${blocks.length > 1 ? '' : 'single'}">${blocks.length > 1 ? `<input type="checkbox" class="qcheck" data-i="${i}" checked aria-label="Pilih bagian ${i + 1}">` : ''}<div class="body">${renderBody(b, null, 'bebas')}</div></div>`).join('') || '<p class="muted">(belum ada teks)</p>'}
    </div>
    ${loose.length ? `<p class="hint">📎 ${loose.map((m) => `${KIND_ICON[m.kind]} ${esc(m.name || m.kind)}`).join(', ')} ikut pindah bila semua bagian dipindahkan.</p>` : ''}
    <div class="quick-actions">
      <button type="button" class="btn" id="q-add">➕ Tambah ke catatan</button>
      <button type="button" class="btn ghost" id="q-new">📄 Jadikan catatan baru</button>
      <button type="button" class="btn ghost" id="q-ai">✨ Rapikan dengan AI</button>
      <button type="button" class="btn danger ghost" id="q-del">${icon('trash')} Hapus</button>
    </div>
    <dialog class="sheet" id="sheet" aria-labelledby="sheet-title">
      <div class="sheet-head"><h2 id="sheet-title"></h2><button type="button" class="iconbtn" data-close aria-label="Tutup">${icon('x')}</button></div>
      <div class="sheet-body"></div>
    </dialog>`;
  hydrateInlineImages(view(), q);
  const dlg = $('#sheet');
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) closeSheet(); });

  const checks = [...view().querySelectorAll('.qcheck')];
  const selected = () => (checks.length ? checks.filter((c) => c.checked).map((c) => +c.dataset.i) : blocks.map((_, i) => i));
  const updateCount = () => {
    const el = $('#qsel-count');
    if (el) el.textContent = `${selected().length} dari ${blocks.length} bagian dipilih`;
    checks.forEach((c) => c.closest('.qblock').classList.toggle('off', !c.checked));
  };
  checks.forEach((c) => (c.onchange = updateCount));
  if ($('#qsel-all')) $('#qsel-all').onclick = () => { checks.forEach((c) => (c.checked = true)); updateCount(); };
  if ($('#qsel-none')) $('#qsel-none').onclick = () => { checks.forEach((c) => (c.checked = false)); updateCount(); };
  updateCount();

  const ready = () => {
    const sel = selected();
    if (!sel.length && !(blocks.length === 0 && loose.length)) { toast('Centang dulu bagian yang mau dipindahkan'); return null; }
    return sel;
  };
  $('#q-add').onclick = () => { const sel = ready(); if (sel) quickPickTarget(q, sel); };
  $('#q-new').onclick = async () => {
    const sel = ready();
    if (!sel) return;
    const text = sel.map((i) => blocks[i]).join('\n\n');
    const now = Date.now();
    const target = { id: uid(), type: 'bebas', title: quickTitle(text), body: '', tags: [], stase: '', pinned: false, created: now, updated: now, mediaIds: [] };
    if (await quickTransfer(q, sel, target, (_, t) => t, { isNew: true })) location.hash = '#/ubah/' + target.id;
  };
  $('#q-ai').onclick = () => quickTidy(q, selected());
  $('#q-del').onclick = async () => {
    if (!confirm('Hapus catatan cepat ini beserta gambarnya?')) return;
    await db.deleteNote(q.id);
    await addTombstone(q.id);
    q.mediaIds.forEach((m) => state.mediaMeta.delete(m));
    state.index.remove(q.id);
    state.notes.delete(q.id);
    scheduleSync();
    toast('Catatan cepat dihapus');
    location.replace('#/cepat');
  };
}

// ----- Menyisipkan teks ke catatan tujuan -----

// Baris akhir bagian yang dimulai di baris h (sebelum judul berikutnya yang setingkat atau lebih tinggi).
function sectionEnd(lines, h) {
  const lv = headingOf(lines[h]).level;
  for (let j = h + 1; j < lines.length; j++) { const hd = headingOf(lines[j]); if (hd && hd.level <= lv) return j; }
  return lines.length;
}

function insertAtLine(body, line, text) {
  const lines = body.split('\n');
  let end = line;
  while (end > 0 && !lines[end - 1].trim()) end--;
  const before = lines.slice(0, end).join('\n');
  const after = lines.slice(line).join('\n').replace(/^\n+/, '');
  return `${before}${before ? '\n\n' : ''}${text}${after ? '\n\n' + after : '\n'}`;
}

const appendEnd = (body, text) => `${body.replace(/\s+$/, '')}${body.trim() ? '\n\n' : ''}${text}\n`;

function insertInSection(body, h, text) {
  return insertAtLine(body, sectionEnd(body.split('\n'), h), text);
}

// Teks yang punya judul bagian disebar ke bagian catatan tujuan yang judulnya sama; sisanya ke paling bawah.
function mergeBySections(body, text) {
  const parts = [];
  let cur = { head: null, lines: [] };
  for (const l of text.split('\n')) {
    const hd = headingOf(l);
    if (hd) { if (cur.head || cur.lines.some((x) => x.trim())) parts.push(cur); cur = { head: hd, raw: l, lines: [] }; } else cur.lines.push(l);
  }
  parts.push(cur);
  let out = body;
  const rest = [];
  for (const p of parts) {
    const content = p.lines.join('\n').trim();
    if (!p.head) { if (content) rest.push(content); continue; }
    const lines = out.split('\n');
    const h = lines.findIndex((l) => { const hd = headingOf(l); return hd && headingKey(hd) === headingKey(p.head); });
    if (h >= 0 && content) out = insertInSection(out, h, content);
    else if (content || h < 0) rest.push([p.raw, content].filter(Boolean).join('\n\n'));
  }
  return rest.length ? appendEnd(out, rest.join('\n\n')) : out;
}

const quickStamp = () => new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

// Pilihan posisi untuk catatan tujuan: [label, fungsi(body, teks) -> body baru].
function quickPositions(target) {
  if (target.feed) {
    // Catatan auto updates: tambahan harus di bagian Catatanku agar tidak hilang saat direvisi.
    return [['Di bagian Catatanku', (body, t) => {
      t = t.replace(/^#{1,3}\s+/gm, '#### ');
      if (!/^##\s+Catatanku\s*$/im.test(body)) return appendEnd(body, '## Catatanku\n\n' + t);
      const h = body.split('\n').findIndex((l) => MINE_HEAD.test(l.trim()));
      return insertInSection(body, h, t);
    }]];
  }
  const pos = [
    ['⬇️ Paling bawah', appendEnd],
    [`🆕 Bagian baru “Tambahan ${quickStamp()}”`, (body, t) => appendEnd(body, `## Tambahan ${quickStamp()}\n\n${t}`)],
    ['🧩 Sebar ke bagian yang judulnya sama', mergeBySections],
  ];
  const lines = (target.body || '').split('\n');
  lines.forEach((l, i) => {
    const hd = headingOf(l);
    if (hd && !IMG_LINE.test(l)) pos.push([`${'· '.repeat(Math.max(0, hd.level - 1))}Akhir bagian “${judulEYD(hd.text.replace(/\*\*/g, ''))}”`, (body, t) => {
      // Cari ulang judulnya, karena isi bisa berubah sejak daftar dibuat.
      const ls = body.split('\n');
      const at = ls[i] === l ? i : ls.indexOf(l);
      return at >= 0 ? insertInSection(body, at, t) : appendEnd(body, t);
    }]);
  });
  return pos;
}

function quickPickTarget(q, sel) {
  const box = document.createElement('div');
  box.className = 'qpick';
  box.innerHTML = `
    <input type="search" class="qpick-q" placeholder="Cari catatan tujuan…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
    <div class="qpick-list"></div>`;
  const input = box.querySelector('.qpick-q');
  const listEl = box.querySelector('.qpick-list');
  const row = (n, tag = '') => `<button type="button" class="qpick-row" data-id="${esc(n.id)}"><span>${(TYPES[n.type] || TYPES.bebas).icon}</span><span class="grow">${esc(n.title ? judulEYD(n.title) : '(tanpa judul)')}${n.stase ? ` <small class="muted">· ${esc(n.stase)}</small>` : ''}</span>${tag}</button>`;
  // Saran: catatan yang paling mirip dengan isi catatan cepat (memakai indeks pencarian yang ada).
  const sugg = new Map();
  const words = tokenize(plainBody(sel.map((i) => quickBlocks(q.body)[i]).join(' '))).filter((w) => w.length >= 4);
  for (const w of [...new Set(words)].slice(0, 30)) {
    for (const r of state.index.search(w).results.slice(0, 10)) {
      const n = state.notes.get(r.id);
      if (n && !n.quick) sugg.set(n.id, (sugg.get(n.id) || 0) + 1);
    }
  }
  const suggested = [...sugg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id]) => state.notes.get(id));
  const show = () => {
    const t = input.value.trim();
    if (t) {
      const found = state.index.search(t).results.map((r) => state.notes.get(r.id)).filter((n) => n && !n.quick).slice(0, 30);
      listEl.innerHTML = found.length ? found.map((n) => row(n)).join('') : '<p class="muted">Tidak ada catatan yang cocok.</p>';
      return;
    }
    const recent = [...state.notes.values()].filter((n) => !n.quick && !suggested.includes(n)).sort((a, b) => b.updated - a.updated).slice(0, 12);
    listEl.innerHTML = (suggested.length ? `<h4 class="qpick-h">Saran</h4>${suggested.map((n) => row(n, '<span class="qpick-tag">mirip</span>')).join('')}` : '')
      + `<h4 class="qpick-h">Terakhir diubah</h4>${recent.map((n) => row(n)).join('') || '<p class="muted">Belum ada catatan lain.</p>'}`;
  };
  input.addEventListener('input', show);
  listEl.addEventListener('click', (e) => {
    const b = e.target.closest('.qpick-row');
    if (b) quickPickPosition(q, sel, state.notes.get(b.dataset.id));
  });
  show();
  openSheet('Tambah ke catatan', box);
  if (!matchMedia('(pointer: coarse)').matches) input.focus();
}

function quickPickPosition(q, sel, target) {
  if (!target) return;
  const pos = quickPositions(target);
  const box = document.createElement('div');
  box.innerHTML = `
    <p class="qpick-target">${(TYPES[target.type] || TYPES.bebas).icon} <b>${esc(judulEYD(target.title || '(tanpa judul)'))}</b> <button type="button" class="linkbtn" id="qp-back">Ganti</button></p>
    <h4 class="qpick-h">Taruh di</h4>
    <div class="qpos">${pos.map(([label], i) => `<label class="qpos-row"><input type="radio" name="qpos" value="${i}" ${i === 0 ? 'checked' : ''}><span>${esc(label)}</span></label>`).join('')}</div>
    <label class="qpos-row qpos-ai"><input type="checkbox" id="qp-ai"><span>✨ Rapikan dengan AI dulu, disesuaikan dengan bagian-bagian catatan ini (hasilnya ditampilkan sebelum dipindah)</span></label>
    <button type="button" class="btn qpick-go" id="qp-go">Pindahkan</button>`;
  openSheet('Tambah ke catatan', box);
  box.querySelector('#qp-back').onclick = () => quickPickTarget(q, sel);
  const aiBox = box.querySelector('#qp-ai');
  // Dengan AI, pilihan "sebar ke bagian" paling berguna karena AI memakai judul bagian catatan tujuan.
  aiBox.onchange = () => { if (aiBox.checked && !target.feed) box.querySelector('input[name="qpos"][value="2"]').checked = true; };
  box.querySelector('#qp-go').onclick = async () => {
    const fn = pos[+box.querySelector('input[name="qpos"]:checked').value][1];
    if (aiBox.checked) { quickTidy(q, sel, target, fn); return; }
    closeSheet();
    if (await quickTransfer(q, sel, target, fn)) location.hash = '#/catatan/' + target.id;
  };
}

// Memindahkan bagian terpilih (beserta gambarnya) ke catatan tujuan. Gambar disalin dengan id baru agar sinkron
// tetap rapi; catatan cepat dihapus bila semuanya sudah pindah. Bisa dibatalkan lewat tombol di pesan.
async function quickTransfer(q, sel, target, insert, { isNew = false, text = null } = {}) {
  const blocks = quickBlocks(q.body);
  const all = sel.length === blocks.length;
  let moving = text ?? sel.map((i) => blocks[i]).join('\n\n');
  const movedIds = [...inlineImageIds(sel.map((i) => blocks[i]).join('\n\n'))];
  const qMediaFull = (await Promise.all(q.mediaIds.map((id) => db.getMedia(id)))).filter(Boolean);
  const add = [];
  const copy = (m) => { const nid = uid(); add.push({ ...m, id: nid, noteId: target.id, created: Date.now() }); return nid; };
  for (const id of movedIds) {
    const m = qMediaFull.find((x) => x.id === id);
    if (!m) { moving = moving.split(`(img:${id})`).join('(img:-)'); continue; }
    moving = moving.split(`(img:${id})`).join(`(img:${copy(m)})`);
  }
  if (all) for (const meta of quickLooseMedia(q)) { const m = qMediaFull.find((x) => x.id === meta.id); if (m) copy(m); }
  // Gambar yang id-nya tidak ditemukan dibuang dari teks.
  moving = moving.replace(/^\s*!\[[^\]]*\]\(img:-\)\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  const prevTarget = isNew ? null : { ...target, tags: [...target.tags] };
  const next = { ...target, tags: [...target.tags], body: moving ? insert(target.body || '', moving).replace(/\n{3,}/g, '\n\n') : target.body };
  touch(next);
  const { mediaIds: _t, ...tStored } = next;
  try {
    await db.saveNote(tStored, add);
  } catch (e) {
    toast('Gagal memindahkan: ' + (e?.name === 'QuotaExceededError' ? 'memori penuh' : e?.message || e), 6000);
    return false;
  }
  add.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
  next.mediaIds = [...(target.mediaIds || []), ...add.map((m) => m.id)];
  state.notes.set(next.id, next);
  indexNote(next);

  const prevQuick = { ...q };
  if (all) {
    await db.deleteNote(q.id);
    await addTombstone(q.id);
    q.mediaIds.forEach((m) => state.mediaMeta.delete(m));
    state.index.remove(q.id);
    state.notes.delete(q.id);
  } else {
    const rest = { ...q, body: blocks.filter((_, i) => !sel.includes(i)).join('\n\n') };
    rest.title = quickTitle(rest.body);
    touch(rest);
    const { mediaIds: _q, ...qStored } = rest;
    await db.saveNote(qStored, [], [], movedIds);
    movedIds.forEach((m) => state.mediaMeta.delete(m));
    rest.mediaIds = q.mediaIds.filter((m) => !movedIds.includes(m));
    state.notes.set(rest.id, rest);
    indexNote(rest);
  }
  scheduleSync();

  const undo = async () => {
    // Catatan tujuan dikembalikan seperti semula (atau dihapus bila baru dibuat), catatan cepat dipulihkan utuh.
    const cur = state.notes.get(next.id);
    if (isNew) {
      await db.deleteNote(next.id);
      await addTombstone(next.id);
      state.index.remove(next.id);
      state.notes.delete(next.id);
    } else if (cur) {
      const back = { ...cur, body: prevTarget.body };
      touch(back);
      const { mediaIds: _b, ...bStored } = back;
      await db.saveNote(bStored, [], [], add.map((m) => m.id));
      back.mediaIds = cur.mediaIds.filter((id) => !add.some((m) => m.id === id));
      state.notes.set(back.id, back);
      indexNote(back);
    }
    add.forEach((m) => state.mediaMeta.delete(m.id));
    const restored = { ...prevQuick };
    touch(restored);
    const { mediaIds: _r, ...rStored } = restored;
    await db.saveNote(rStored, qMediaFull);
    const tomb = ((await db.getMeta('tombstones')) || []).filter((t) => t.id !== restored.id);
    await db.setMeta('tombstones', tomb);
    qMediaFull.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
    restored.mediaIds = qMediaFull.sort((a, b) => a.created - b.created).map((m) => m.id);
    state.notes.set(restored.id, restored);
    indexNote(restored);
    scheduleSync();
    toast('Dibatalkan');
    location.hash = '#/cepat/' + restored.id;
  };
  const where = isNew ? 'catatan baru' : `“${(next.title || 'catatan').slice(0, 40)}”`;
  toastAction(`${all ? 'Dipindahkan' : 'Sebagian dipindahkan'} ke ${where}.`, 'Batalkan', undo);
  return true;
}

// ----- Rapikan dengan AI -----

const QUICK_AI_SYSTEM = `Kamu merapikan catatan cepat milik mahasiswa kedokteran (koas) di Indonesia menjadi catatan yang rapi.
Format: Markdown sederhana. Judul bagian "## Nama bagian", poin "- ", sub-poin diindentasi dua spasi, **tebal** untuk istilah kunci.
Aturan:
- Jangan menambah fakta, angka, dosis, atau informasi baru. Jangan membuang informasi yang ada.
- Boleh memperbaiki ejaan, melengkapi singkatan yang maknanya jelas, dan mengelompokkan isi ke bagian yang sesuai.
- Setiap penanda gambar seperti ⟦GAMBAR 1⟧ wajib dipertahankan persis, di barisnya sendiri, dekat teks yang berkaitan.
- Jangan menulis identitas pasien (nama, No. RM, alamat). Ganti dengan inisial bila ada.
- Balas HANYA isi catatan, tanpa kalimat pembuka atau penutup, tanpa blok kode.`;

async function quickAiRewrite(text, target) {
  const imgs = [];
  const masked = text.replace(IMG_REF_G, (m) => { imgs.push(m); return `\n⟦GAMBAR ${imgs.length}⟧\n`; }).replace(/\n{3,}/g, '\n\n').trim();
  let prompt = `Rapikan catatan cepat berikut:\n\n${masked}`;
  if (target) {
    const heads = (target.body || '').split('\n').map(headingOf).filter(Boolean).map((h) => h.text.replace(/\*\*/g, ''));
    prompt = `Catatan cepat ini akan ditambahkan ke catatan berjudul "${target.title}".`
      + (heads.length ? `\nBagian yang ada di catatan itu: ${heads.join('; ')}.\nKelompokkan isi ke bagian dengan NAMA YANG PERSIS SAMA bila cocok (tulis sebagai "## Nama bagian"). Buat bagian baru hanya bila tidak ada yang cocok.` : '')
      + `\nJangan mengulang isi yang sudah ada di catatan itu. Cuplikan catatan tujuan:\n"""\n${tanya.pickSections(target.body, new Set(tokenize(masked)), 2500)}\n"""\n\n` + prompt;
  }
  const r = await tanya.ask({ keys: await tanyaKeys(), available: (await db.getMeta('tanyaModels')) || {}, system: QUICK_AI_SYSTEM, messages: [{ role: 'user', content: prompt }] });
  let out = r.text.replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, '$1').trim();
  // Penanda dikembalikan menjadi gambar; yang hilang dari jawaban AI ditaruh di akhir agar gambar tidak lenyap.
  const used = new Set();
  out = out.replace(/⟦\s*GAMBAR\s*(\d+)\s*⟧/gi, (m, n) => { const ref = imgs[+n - 1]; if (!ref || used.has(+n)) return ''; used.add(+n); return `\n\n${ref}\n\n`; });
  const missing = imgs.filter((_, i) => !used.has(i + 1));
  if (missing.length) out += '\n\n' + missing.join('\n\n');
  return { text: out.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim(), model: r.used.label };
}

// Tanpa target: hasil menggantikan bagian terpilih di catatan cepat. Dengan target: hasil langsung dipindahkan ke sana.
async function quickTidy(q, sel, target = null, insert = null) {
  const blocks = quickBlocks(q.body);
  const text = sel.map((i) => blocks[i]).join('\n\n');
  if (!plainBody(text).trim()) { toast('Belum ada teks untuk dirapikan'); return; }
  if (tanya.PRIVACY_RE.test(text) && !confirm('Sepertinya ada identitas pasien (nama, No. RM, NIK). Teks akan dikirim ke layanan AI. Tetap lanjutkan?')) return;
  const box = document.createElement('div');
  box.innerHTML = '<p class="muted qai-wait">✨ Sedang merapikan…</p>';
  openSheet(target ? 'Rapikan lalu pindahkan' : 'Rapikan dengan AI', box);
  let res;
  try {
    res = await quickAiRewrite(text, target);
  } catch (e) {
    const msg = String(e?.message || e);
    box.innerHTML = `<p>Gagal merapikan.</p><pre class="qai-err">${esc(msg)}</pre>${/API key/i.test(msg) ? '<p class="hint">Isi API key Gemini atau Groq dulu di <a href="#/ai/tanya">Tanya AI</a> (gratis).</p>' : ''}`;
    return;
  }
  if (!$('#sheet')?.open) return;
  box.innerHTML = `
    <p class="hint">Periksa hasilnya, terutama angka dan dosis. Dirapikan oleh ${esc(res.model)}.</p>
    <div class="qai-tabs" role="tablist"><button type="button" class="chip on" data-v="new">Hasil</button><button type="button" class="chip" data-v="old">Asli</button><button type="button" class="chip" data-v="edit">Ubah teks</button></div>
    <div class="body qai-view"></div>
    <textarea class="qai-edit hidden" aria-label="Ubah hasil"></textarea>
    <div class="qai-actions">
      <button type="button" class="btn" id="qai-ok">${target ? 'Pindahkan hasil ini' : 'Pakai hasil ini'}</button>
      <button type="button" class="btn ghost" id="qai-cancel">Batal</button>
    </div>`;
  const viewEl = box.querySelector('.qai-view');
  const ta = box.querySelector('.qai-edit');
  ta.value = res.text;
  const show = async (v) => {
    box.querySelectorAll('.qai-tabs .chip').forEach((c) => c.classList.toggle('on', c.dataset.v === v));
    ta.classList.toggle('hidden', v !== 'edit');
    viewEl.classList.toggle('hidden', v === 'edit');
    if (v !== 'edit') { viewEl.innerHTML = renderBody(v === 'new' ? ta.value : text, null, 'bebas'); await hydrateInlineImages(viewEl, q); }
  };
  box.querySelector('.qai-tabs').onclick = (e) => { const c = e.target.closest('[data-v]'); if (c) show(c.dataset.v); };
  show('new');
  box.querySelector('#qai-cancel').onclick = closeSheet;
  box.querySelector('#qai-ok').onclick = async () => {
    const result = ta.value.trim();
    closeSheet();
    if (target) {
      if (await quickTransfer(q, sel, target, insert, { text: result })) location.hash = '#/catatan/' + target.id;
      return;
    }
    // Bagian terpilih diganti hasil AI di posisi bagian pertama yang dipilih; gambar yang tidak lagi dipakai dihapus.
    const first = Math.min(...sel);
    const nextBlocks = blocks.flatMap((b, i) => (i === first ? [result] : sel.includes(i) ? [] : [b]));
    const upd = { ...q, body: nextBlocks.join('\n\n') };
    upd.title = quickTitle(upd.body);
    touch(upd);
    const keep = inlineImageIds(upd.body);
    const gone = [...inlineImageIds(q.body)].filter((id) => !keep.has(id));
    const goneFull = (await Promise.all(gone.map((id) => db.getMedia(id)))).filter(Boolean);
    const { mediaIds, ...stored } = upd;
    await db.saveNote(stored, [], [], gone);
    gone.forEach((id) => state.mediaMeta.delete(id));
    upd.mediaIds = q.mediaIds.filter((id) => !gone.includes(id));
    state.notes.set(upd.id, upd);
    indexNote(upd);
    scheduleSync();
    toastAction('Catatan cepat dirapikan.', 'Batalkan', async () => {
      const back = { ...upd, body: q.body, title: q.title };
      touch(back);
      const { mediaIds: _m, ...bs } = back;
      await db.saveNote(bs, goneFull);
      goneFull.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
      back.mediaIds = q.mediaIds;
      state.notes.set(back.id, back);
      indexNote(back);
      scheduleSync();
      renderQuick(back.id);
    });
    renderQuick(upd.id);
  };
}

// ---------- Pengaturan, backup, impor ----------

async function renderSettings() {
  releaseUrls();
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  const lastBackup = await db.getMeta('lastBackup');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const syncHtml = await syncSectionHtml();
  const feedHtml = `<section><h4>✨ Auto Updates dan AI</h4><p>Pengaturan Auto updates, permintaan catatan baru ke AI, revisi yang menunggu, serta jenis dan stase kini ada di tab AI.</p><div class="row"><a class="btn ghost" href="#/ai">Buka tab AI</a></div></section>`;
  // Halaman ini dirender asinkron; jangan menimpa tampilan lain bila pengguna sudah pindah.
  if (location.hash !== '#/pengaturan') return;
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Pengaturan</span></div>
    <div class="settings">
      <section>
        <h4>Penyimpanan di Perangkat Ini</h4>
        <p>${state.notes.size} catatan · ${state.mediaMeta.size} lampiran${est ? ` · terpakai ${fmtSize(est.usage || 0)}` : ''}</p>
        <p>Penyimpanan permanen: <b>${persisted === null ? 'tidak diketahui' : persisted ? 'aktif ✓' : 'belum aktif'}</b>${standalone ? '' : '. Pasang aplikasi ke layar utama agar iPhone tidak menghapus data saat memori menipis.'}</p>
      </section>
      ${standalone ? '' : `<section class="install">
        <h4>Pasang di iPhone (Sekali Saja)</h4>
        <ol><li>Buka halaman ini di <b>Safari</b>.</li><li>Ketuk tombol <b>Bagikan</b> (kotak dengan panah ke atas).</li><li>Pilih <b>Tambah ke Layar Utama</b>.</li></ol>
        <p>Setelah itu aplikasi terbuka seperti app biasa dan berjalan tanpa internet.</p>
      </section>`}
      ${syncHtml}
      ${feedHtml}
      <section>
        <h4>Backup</h4>
        <p>Terakhir: <b>${lastBackup ? fmtDate(lastBackup) : 'belum pernah'}</b>. Simpan file backup ke laptop, iCloud Drive, atau hard disk. File berisi catatan (juga dalam format Markdown, bisa dibuka di Obsidian) dan semua media.</p>
        <div class="row"><button class="btn" id="export">⬇️ Buat backup</button><label class="btn ghost">⬆️ Pulihkan dari backup<input type="file" id="import" accept=".zip,application/zip" hidden></label></div>
      </section>
      <section>
        <h4>Privasi pasien</h4>
        <p>Data tersimpan di perangkat ini. Jika sinkron aktif, salinannya dienkripsi dengan kata sandi sinkronmu sebelum disimpan di Google Drive, sehingga Google tidak bisa membaca isinya. Tetap hindari menyimpan nama, No. RM, NIK, alamat, atau wajah pasien. Minta izin sebelum memotret atau merekam, dan ikuti aturan rumah sakit.</p>
      </section>
      <section>
        <h4>Tentang</h4>
        <p>Catatan Koas versi ${APP_VERSION} · ${navigator.onLine ? 'online' : 'offline'} · siap dipakai tanpa internet setelah dibuka sekali.</p>
      </section>
    </div>`;
  bindSyncSection();
  bindFeedSection();
  $('#export').onclick = exportBackup;
  $('#import').onchange = (e) => e.target.files[0] && importBackup(e.target.files[0]);
}

function safeName(s) {
  return (s || 'catatan').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'catatan';
}

function extFor(m) {
  const fromName = (m.name || '').match(/\.([a-z0-9]{2,5})$/i);
  if (fromName && !(m.kind === 'image' && m.mime === 'image/jpeg')) return fromName[1].toLowerCase();
  return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/webm': 'webm', 'audio/wav': 'wav' }[(m.mime || '').split(';')[0]] || 'bin';
}

async function exportBackup() {
  const btn = $('#export');
  btn.disabled = true;
  btn.textContent = 'Menyiapkan…';
  try {
    const notes = [...state.notes.values()].map(({ mediaIds, ...n }) => n);
    const entries = [];
    const mediaList = [];
    const usedNames = new Set();
    for (const n of state.notes.values()) {
      const inline = inlineImageIds(n.body);
      const paths = new Map();
      const tail = [];
      for (const mid of n.mediaIds) {
        const m = await db.getMedia(mid);
        if (!m) continue;
        const path = `media/${m.id}.${extFor(m)}`;
        const { blob, thumb, ...meta } = m;
        mediaList.push({ ...meta, path });
        entries.push({ name: path, data: blob });
        paths.set(m.id, path);
        if (!inline.has(m.id)) tail.push(`![[${path}]]${m.caption ? ' ' + m.caption : ''}`);
      }
      // Gambar di dalam teks diubah ke format Obsidian agar tampil di tempatnya.
      const mdBody = n.body.replace(IMG_REF_G, (all, cap, id) => (paths.has(id) ? `![[${paths.get(id)}]]${cap ? '\n' + cap : ''}` : cap));
      const lines = ['---', `jenis: ${n.type}`, `stase: ${n.stase || ''}`, `tag: [${n.tags.map((t) => JSON.stringify(t)).join(', ')}]`, `dibuat: ${new Date(n.created).toISOString()}`, `diubah: ${new Date(n.updated).toISOString()}`, '---', '', `# ${n.title}`, '', mdBody, '', ...tail];
      let base = safeName(n.title);
      let name = base;
      for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = `${base} ${i}`;
      usedNames.add(name.toLowerCase());
      entries.push({ name: `catatan/${name}.md`, data: lines.join('\n') });
    }
    entries.unshift({ name: 'catatan-koas.json', data: JSON.stringify({ app: 'catatan-koas', version: 1, exported: Date.now(), notes, media: mediaList }, null, 1) });
    const zip = await createZip(entries);
    const fname = `backup-catatan-koas-${new Date().toISOString().slice(0, 10)}.zip`;
    const file = new File([zip], fname, { type: 'application/zip' });
    if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ files: [file], title: fname }); } catch (e) { if (e.name === 'AbortError') return; throw e; }
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zip);
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    }
    await db.setMeta('lastBackup', Date.now());
    toast(`Backup dibuat (${fmtSize(zip.size)})`);
  } catch (e) {
    console.error(e);
    toast('Backup gagal: ' + (e?.message || e), 6000);
  } finally {
    if (btn.isConnected) { btn.disabled = false; btn.textContent = '⬇️ Buat backup'; }
  }
}

async function importBackup(file) {
  try {
    toast('Memulihkan…', 20000);
    const files = await readZip(file);
    const manifest = await entryBlob(files.get('catatan-koas.json'));
    if (!manifest) throw new Error('Bukan file backup Catatan Koas');
    const data = JSON.parse(await manifest.text());
    let added = 0, updated = 0, skipped = 0;
    const notesToPut = [];
    const keep = new Set();
    for (const n of data.notes) {
      const cur = state.notes.get(n.id);
      if (!cur) added++;
      else if (n.updated > cur.updated) updated++;
      else { skipped++; continue; }
      notesToPut.push(n);
      keep.add(n.id);
    }
    const mediaToPut = [];
    for (const m of data.media) {
      if (!keep.has(m.noteId) || state.mediaMeta.has(m.id)) continue;
      const blob = await entryBlob(files.get(m.path));
      if (!blob) continue;
      const { path, ...meta } = m;
      let thumb = null;
      if (m.kind === 'image') { try { thumb = await resizeTo(await loadImage(blob), 360, 0.7); } catch {} }
      mediaToPut.push({ ...meta, blob: new Blob([blob], { type: m.mime }), thumb });
    }
    await db.putRaw(notesToPut, mediaToPut);
    mediaToPut.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
    for (const n of notesToPut) {
      n.mediaIds = [...state.mediaMeta.values()].filter((m) => m.noteId === n.id).sort((a, b) => a.created - b.created).map((m) => m.id);
      state.notes.set(n.id, n);
      indexNote(n);
    }
    requestPersistence();
    toast(`Pulih: ${added} baru, ${updated} diperbarui, ${skipped} sudah ada`, 5000);
    scheduleSync();
    renderSettings();
  } catch (e) {
    console.error(e);
    toast('Gagal memulihkan: ' + (e?.message || e), 6000);
  }
}

async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {}
}

// ---------- Contoh catatan ----------

async function loadDemo() {
  const now = Date.now();
  const demo = [
    { type: 'kasus', stase: 'IPD', title: 'Tn. S, 58 th, STEMI anterior', tags: ['kardio', 'igd'], body: 'Identitas: Tn. S, 58 th, laki-laki\nKeluhan utama: nyeri dada kiri seperti ditindih sejak 2 jam SMRS, menjalar ke lengan kiri, keringat dingin.\nRPD / RPK / sosial: DM tipe 2 dan hipertensi tidak terkontrol, perokok 30 tahun.\nPemeriksaan fisik: TD 150/90, HR 102, RR 22, SpO2 95%.\nPemeriksaan penunjang: EKG ST elevasi V1-V4. Troponin meningkat.\nDiagnosis: STEMI anterior onset 2 jam, Killip I.\nTatalaksana: aspirin 320 mg kunyah, clopidogrel 300 mg, nitrat sublingual, rujuk untuk PCI primer.\nPembelajaran: door-to-balloon < 90 menit. Lihat [[Infark miokard akut]].' },
    { type: 'topik', stase: 'IPD', title: 'Infark miokard akut', tags: ['kardio'], body: 'Definisi: nekrosis miokard akibat iskemia, bagian dari sindrom koroner akut.\nGejala & tanda: nyeri dada tipikal > 20 menit, diaforesis, mual.\nDiagnosis:\n- EKG: ST elevasi ≥ 2 sadapan berdekatan (STEMI)\n- Troponin meningkat\nTatalaksana: MONACO sebagai jembatan, reperfusi (PCI primer atau fibrinolitik).' },
    { type: 'obat', stase: '', title: 'Metformin', tags: ['endokrin', 'obat oral'], body: 'Golongan: biguanid\nIndikasi: diabetes melitus tipe 2, lini pertama.\nDosis dewasa: 500 mg 1-2x sehari bersama makan, titrasi sampai maks 2000-2550 mg/hari.\nKontraindikasi: eGFR < 30, asidosis metabolik, gagal hati berat.\nEfek samping: diare, mual, defisiensi B12, asidosis laktat (jarang).' },
    { type: 'kasus', stase: 'Anak', title: 'An. R, 6 th, DBD derajat II', tags: ['infeksi', 'dengue'], body: 'Keluhan utama: demam tinggi mendadak hari ke-4, mimisan, nyeri perut.\nPemeriksaan fisik: uji torniket positif, petekie di lengan.\nPemeriksaan penunjang: trombosit 65.000, Ht naik 22% dari awal.\nTatalaksana: cairan kristaloid sesuai berat badan, pantau tanda syok dan diuresis tiap jam.' },
    { type: 'prosedur', stase: 'Bedah', title: 'Hecting luka (jahitan simpul tunggal)', tags: ['keterampilan klinis'], body: 'Indikasi: luka robek bersih < 6-8 jam.\nAlat & bahan: needle holder, pinset anatomis, gunting, benang nylon 3-0/4-0, lidokain 2%.\nLangkah-langkah:\n- Cuci tangan, APD, desinfeksi\n- Anestesi infiltrasi lidokain\n- Jahit tegak lurus tepi luka, jarak 0,5-1 cm\n- Simpul di satu sisi, potong benang 0,5 cm\nTips: eversi tepi luka agar bekas jahitan rapi.' },
  ];
  const notes = demo.map((d, i) => ({ id: uid() + i, pinned: false, created: now - (demo.length - i) * 864e5, updated: now - (demo.length - i) * 864e5, ...d }));
  await db.putRaw(notes, []);
  notes.forEach((n) => { n.mediaIds = []; state.notes.set(n.id, n); indexNote(n); });
  toast('Contoh dimuat. Coba cari “dm”, “nyeri dada”, atau “ekg”.', 4000);
  renderResults();
}

// ---------- Router ----------

async function route() {
  const inEditor = location.hash.startsWith('#/ubah') || location.hash.startsWith('#/baru/') || location.hash === '#/cepat/baru';
  // Keluar dari editor (mis. geser kembali di iPhone) tanpa menekan Simpan: simpan otomatis.
  if (state.editor && !inEditor) {
    if (state.editor.dirty && $('#e-body')) await saveEditor(false);
    state.editor = null;
  }
  const [page, arg] = (location.hash.slice(2) || '').split('/');
  document.body.dataset.view = page || 'home';
  window.scrollTo(0, 0);
  switch (page) {
    case 'catatan': return renderNote(arg);
    case 'baru': return arg ? renderEditor(null, arg) : renderNewPicker();
    case 'cepat': return arg === 'baru' ? renderEditor(null, 'bebas', true) : arg ? renderQuick(arg) : renderQuickInbox();
    case 'tempel': return renderPaste(arg);
    case 'alat': return arg === 'bmi' ? renderBmi() : arg === 'puyer' ? renderPuyer() : arg === 'cairan' ? renderFluid() : renderTools();
    case 'ubah': return renderEditor(arg);
    case 'pengaturan': return renderSettings();
    case 'kuis': return renderKuis(arg === 'baru');
    case 'jaga': return renderJaga();
    case 'tutor': return renderTutor(arg);
    case 'pengingat': return renderPengingat();
    case 'ai': return arg === 'jenis-stase' ? renderTaxonomy() : arg === 'tanya' ? (history.replaceState(null, '', '#/ai'), openTanya(), renderAi()) : renderAi();
    case 'cari':
      state.query = decodeURIComponent(arg || '');
      history.replaceState(null, '', '#/');
      return renderHome();
    default: return renderHome();
  }
}

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e' && view().querySelector('.modebar')) {
    e.preventDefault();
    switchMode();
    return;
  }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 's' && state.editor && $('#e-body')) {
    e.preventDefault();
    saveEditor();
    return;
  }
  if ((e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
    e.preventDefault();
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    setTimeout(() => $('#q')?.focus(), 0);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (state.editor?.dirty) { e.preventDefault(); e.returnValue = ''; }
});


// ---------- Auto updates ----------
// Claude menulis rangkuman ilmu baru (berdasarkan guideline/buku/jurnal) ke feed/ilmu.json di situs ini secara terjadwal,
// lengkap dengan gambar/ilustrasi (feed/img) dan guideline terkait. Aplikasi memeriksanya saat dibuka dan online,
// lalu menambahkannya sebagai catatan bertag #auto-updates.

// Feed ada di repo data privat (lihat js/github.js); dibaca dengan token GitHub yang ikut sinkron antarperangkat.
const FEED_FILE = 'feed/ilmu.json';
const FEED_TAG = 'auto-updates';
const LEGACY_FEED_TAG = 'ilmu-baru';
let feedChecking = false;

const isFreshNote = (n) => n.id.startsWith('ilmu-') || n.tags.includes(FEED_TAG);
const hasFreshNotes = () => [...state.notes.values()].some(isFreshNote);

// Tag lama #ilmu-baru diganti #auto-updates. Waktu "diubah" tidak disentuh agar tidak memicu sinkron ulang.
function migrateFeedTag(n) {
  if (!n.tags?.includes(LEGACY_FEED_TAG)) return false;
  n.tags = [...new Set(n.tags.map((t) => (t === LEGACY_FEED_TAG ? FEED_TAG : t)))];
  return true;
}

const feedRev = (it) => Math.max(1, parseInt(it.rev, 10) || 1);
const feedUpdated = (it) => Date.parse(it.revised) || Date.parse(it.created) || Date.now();

async function fetchFeedImage(img) {
  const file = String(img.file || '');
  let blob;
  if (file) {
    // Gambar feed ("img/<id>-N.svg") ada di repo data privat, relatif terhadap folder feed.
    const path = 'feed/' + file.replace(/^\.?\//, '');
    if (path.includes('..')) throw Object.assign(new Error('Nama gambar tidak sah'), { permanent: true });
    const token = await getGhToken();
    if (!token) throw new Error('Token GitHub belum diisi');
    blob = await github.readRaw(token, path);
    if (!blob) throw Object.assign(new Error('HTTP 404'), { permanent: true });
  } else {
    const res = await fetch(String(img.url), { cache: 'no-store' });
    if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { permanent: res.status === 404 || res.status === 410 });
    blob = await res.blob();
  }
  const ext = (file || String(img.url)).split('?')[0].split('.').pop().toLowerCase();
  const mime = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[ext];
  if (mime && blob.type !== mime) blob = new Blob([blob], { type: mime });
  return blob;
}

// Mengembalikan { note, media } untuk satu item feed. Gambar yang gagal diambil dilewati.
async function feedItemToNote(it, id) {
  const type = TYPES[it.type] ? it.type : 'topik';
  const rev = feedRev(it);
  const media = [];
  const refs = [];
  let transient = 0; // gagal karena koneksi/server: sebaiknya dicoba lagi nanti
  const images = feedImages(it);
  for (let k = 0; k < images.length; k++) {
    const img = images[k];
    try {
      const raw = await fetchFeedImage(img);
      const { blob, thumb } = await processImage(raw);
      const caption = feedImageCaption(img);
      const mid = `${id}-r${rev}-img${k + 1}`;
      const name = feedImageName(img);
      media.push({ id: mid, noteId: id, kind: 'image', name, mime: blob.type || raw.type || 'image/png', size: blob.size, caption, blob, thumb, created: feedUpdated(it) + k });
      refs[k] = `![${caption.replace(/[\[\]]/g, '')}](img:${mid})`;
    } catch (e) {
      console.warn('Gambar feed', img, e);
      if (!e?.permanent) transient++;
    }
  }
  const body = feedBody(it, refs);
  // created/updated diambil dari feed agar dua perangkat yang mengimpor item yang sama menghasilkan catatan identik saat sinkron.
  const note = {
    id, type, title: String(it.title).slice(0, 200), body: body.trim(),
    tags: [...new Set([...(it.tags || []).map(String), FEED_TAG])],
    stase: it.stase || '', pinned: false, created: Date.parse(it.created) || Date.now(), updated: feedUpdated(it),
  };
  // Salinan versi feed: dasar untuk mengetahui apa yang kamu ubah dan apa yang diubah revisi berikutnya.
  note.feed = { rev, title: note.title, body: note.body, tags: [...note.tags], type: note.type, stase: note.stase, imgs: images.length };
  return { note, media, missing: images.length - media.length, transient };
}

// Sebelum 0.20.4 dibatasi 6 gambar; catatan yang terpotong diimpor ulang di checkFeed (lihat feed.imgs).
const FEED_MAX_IMAGES = 30;
const feedImages = (it) => (it.images || []).filter((x) => x && (x.file || x.url)).slice(0, FEED_MAX_IMAGES);
const feedImageCaption = (img) => [img.caption, img.credit].filter(Boolean).join(' · ').slice(0, 300);
const feedImageName = (img) => String(img.file || img.url).split('/').pop().split('?')[0] || 'gambar';

// Isi catatan dari item feed; refs[k] = baris gambar ke-k (boleh kosong bila gagal diambil).
function feedBody(it, refs) {
  let body = String(it.body || '').replace(/\s+$/, '');
  // {{gambar:N}} di body diganti gambar ke-N; gambar yang tidak disebut ditaruh di bawah label "Gambar:".
  const placed = new Set();
  body = body.replace(/^[ \t]*\{\{\s*gambar\s*:\s*(\d+)\s*\}\}[ \t]*$/gim, (_, n) => {
    const k = parseInt(n, 10) - 1;
    if (!refs[k]) return '';
    placed.add(k);
    return refs[k];
  }).replace(/\n{3,}/g, '\n\n');
  const rest = refs.filter((r, k) => r && !placed.has(k));
  if (rest.length) body += '\n\nGambar:\n' + rest.join('\n\n');
  const guidelines = (it.guidelines || []).filter((x) => x && (x.title || x.url));
  if (guidelines.length) {
    body += '\n\nGuideline terkait:\n' + guidelines.map((x) => `- ${[x.org, x.title, x.year].filter(Boolean).join(', ')}${x.url ? ` (${x.url})` : ''}`).join('\n');
  }
  const sources = (it.sources || []).filter((x) => x && (x.title || x.url));
  if (sources.length && !/^Sumber:\s*$/m.test(body)) {
    body += '\n\nSumber:\n' + sources.map((x) => `- ${[x.title, x.publisher, x.year].filter(Boolean).join(', ')}${x.url ? ` (${x.url})` : ''}`).join('\n');
  }
  return body.trim();
}

// ---------- Revisi feed: bawa perubahanmu, pratinjau sebelum dipasang ----------

// Bagian "## Catatanku" (sampai judul # / ## berikutnya) milikmu dan selalu dipertahankan saat revisi.
const MINE_HEAD = /^##\s+Catatanku\s*$/i;
function splitMine(body) {
  const lines = (body || '').split('\n');
  const start = lines.findIndex((l) => MINE_HEAD.test(l.trim()));
  if (start < 0) return { rest: body || '', mine: '' };
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s+\S/.test(l));
  if (end < 0) end = lines.length;
  const mine = lines.slice(start, end).join('\n').trim();
  const rest = [...lines.slice(0, start), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { rest, mine: mine.split('\n').length > 1 ? mine : '' };
}

// Teks untuk dibandingkan: penanda gambar (id-nya berganti tiap revisi) jadi keterangannya saja.
const feedNorm = (body) => (body || '').replace(IMG_REF_G, (_, cap) => `🖼️ ${cap || 'Gambar'}`).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

function feedUserEdited(n, known) {
  if (!n.feed) return n.updated !== known.updated; // catatan lama tanpa salinan: pakai waktu ubah
  return n.title !== n.feed.title || feedNorm(splitMine(n.body).rest) !== feedNorm(n.feed.body);
}

// Memasang revisi sambil membawa sematan, bagian Catatanku, tag tambahanmu, dan coretan pada gambar yang filenya sama.
// Gambar yang gagal karena koneksi membatalkan pemasangan (catatan lama tetap utuh); gambar yang memang
// tidak ada di feed (404) dilewati dan dilaporkan lewat missing.
async function applyFeedRevision(existing, it) {
  const { note, media, missing, transient } = await feedItemToNote(it, existing.id);
  if (transient) throw Object.assign(new Error(`${transient} gambar revisi gagal diunduh. Coba lagi saat koneksi stabil.`), { transient: true });
  // Jenis dan stase yang kamu ubah dipertahankan (catatan lama tanpa salinan feed: selalu pakai milikmu).
  for (const k of ['type', 'stase']) if (!existing.feed || existing.feed[k] === undefined || existing[k] !== existing.feed[k]) note[k] = existing[k];
  const { mine } = splitMine(existing.body);
  if (mine) note.body += '\n\n' + mine;
  note.pinned = !!existing.pinned;
  const feedTags = new Set(existing.feed?.tags || []);
  note.tags = [...new Set([...note.tags, ...existing.tags.filter((t) => !feedTags.has(t))])];
  const annotated = existing.mediaIds.map((m) => state.mediaMeta.get(m)).filter((m) => m?.annot);
  let carried = 0;
  for (const m of media) {
    const o = annotated.find((x) => x.name === m.name && x.size === m.size);
    if (o) { m.annot = o.annot; carried++; }
  }
  note.updated = Math.max(note.updated, existing.updated + 1);
  const remove = existing.mediaIds.filter((m) => !media.some((x) => x.id === m));
  await db.saveNote(note, media, [], remove);
  remove.forEach((m) => state.mediaMeta.delete(m));
  media.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
  note.mediaIds = media.map((m) => m.id);
  state.notes.set(note.id, note);
  indexNote(note);
  return { note, carried, lost: annotated.length - carried, missing };
}

// Perbandingan LCS sederhana: [{ t: '=' | '-' | '+', v }].
function diffSeq(a, b) {
  const n = a.length; const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ t: '=', v: a[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', v: a[i++] });
    else out.push({ t: '+', v: b[j++] });
  }
  while (i < n) out.push({ t: '-', v: a[i++] });
  while (j < m) out.push({ t: '+', v: b[j++] });
  return out;
}

function wordDiffHtml(a, b) {
  const tok = (x) => x.split(/(\s+)/).filter(Boolean);
  const ta = tok(a); const tb = tok(b);
  if (ta.length * tb.length > 250000) return `<del>${esc(a)}</del><br><ins>${esc(b)}</ins>`;
  return diffSeq(ta, tb).map((d) => (d.t === '=' ? esc(d.v) : d.t === '-' ? `<del>${esc(d.v)}</del>` : `<ins>${esc(d.v)}</ins>`)).join('');
}

// Bagian-bagian teks: { key, title, lines }. Judul = "#.. Judul" atau baris "Label:".
function feedSections(body) {
  const secs = [{ key: '', title: 'Pembuka', lines: [] }];
  for (const l of feedNorm(body).split('\n')) {
    const t = l.trim();
    const h = /^#{1,3}\s+\S/.test(t) || /^[^:\-•*]{1,60}:$/.test(t);
    if (h) secs.push({ key: t.replace(/^#+\s*/, '').replace(/:$/, '').toLowerCase(), title: t.replace(/^#+\s*/, '').replace(/:$/, ''), lines: [] });
    else if (t) secs.at(-1).lines.push(t);
  }
  return secs.filter((x) => x.key || x.lines.length);
}

// Ringkasan otomatis perubahan (dipakai bila rutin tidak menulis revNote).
function revisionSummary(oldBody, newBody, imgAdded, imgRemoved, titleChanged) {
  const A = feedSections(oldBody); const B = feedSections(newBody);
  let changed = 0; let lines = 0;
  for (const b of B) {
    const a = A.find((x) => x.key === b.key);
    if (!a) continue;
    const ops = diffSeq(a.lines, b.lines).filter((o) => o.t !== '=');
    if (ops.length) { changed++; lines += ops.filter((o) => o.t === '+').length || ops.length; }
  }
  const added = B.filter((b) => !A.some((a) => a.key === b.key)).map((b) => b.title);
  const removed = A.filter((a) => !B.some((b) => b.key === a.key)).map((a) => a.title);
  const out = [];
  if (titleChanged) out.push('judul diubah');
  if (changed) out.push(`${changed} bagian diubah (${lines} baris)`);
  if (added.length) out.push(`bagian baru: ${added.join(', ')}`);
  if (removed.length) out.push(`bagian dihapus: ${removed.join(', ')}`);
  if (imgAdded) out.push(`${imgAdded} gambar baru`);
  if (imgRemoved) out.push(`${imgRemoved} gambar dihapus`);
  return out.length ? out.join('; ') : 'tidak ada perubahan isi';
}

// HTML perbedaan dua versi teks per bagian; null bila sama persis.
function sectionDiffHtml(oldBody, newBody) {
  const A = feedSections(oldBody); const B = feedSections(newBody);
  const keys = [...new Set([...B.map((x) => x.key), ...A.map((x) => x.key)])];
  let same = 0;
  const parts = [];
  for (const k of keys) {
    const a = A.find((x) => x.key === k); const b = B.find((x) => x.key === k);
    const title = esc((b || a).title);
    if (!a) { parts.push(`<div class="dsec add"><b>＋ Bagian baru: ${title}</b>${b.lines.map((l) => `<p><ins>${esc(l)}</ins></p>`).join('')}</div>`); continue; }
    if (!b) { parts.push(`<div class="dsec del"><b>－ Bagian dihapus: ${title}</b>${a.lines.map((l) => `<p><del>${esc(l)}</del></p>`).join('')}</div>`); continue; }
    const ops = diffSeq(a.lines, b.lines);
    if (ops.every((o) => o.t === '=')) { same++; continue; }
    const rows = [];
    let kept = 0;
    for (let i = 0; i < ops.length; i++) {
      const o = ops[i];
      if (o.t === '=') { kept++; continue; }
      if (kept) { rows.push(`<p class="dsame">… ${kept} baris sama</p>`); kept = 0; }
      // Baris dihapus yang langsung diganti baris baru: tampilkan perubahan per kata.
      if (o.t === '-' && ops[i + 1]?.t === '+') { rows.push(`<p>${wordDiffHtml(o.v, ops[i + 1].v)}</p>`); i++; continue; }
      rows.push(o.t === '-' ? `<p><del>${esc(o.v)}</del></p>` : `<p><ins>${esc(o.v)}</ins></p>`);
    }
    if (kept) rows.push(`<p class="dsame">… ${kept} baris sama</p>`);
    parts.push(`<div class="dsec"><b>✎ ${title}</b>${rows.join('')}</div>`);
  }
  if (!parts.length) return null;
  if (same) parts.push(`<p class="hint">${same} bagian lain tidak berubah.</p>`);
  return parts.join('');
}

function revisionBannerHtml(n) {
  const it = state.feedPending.get(n.id);
  if (!it) return '';
  const rev = feedRev(it);
  if ((n.feed?.rev || 0) >= rev || (n.feedSkip || 0) >= rev) return '';
  const when = Date.parse(it.revised) ? ` · ${fmtDate(Date.parse(it.revised))}` : '';
  return `<div class="rev-banner" id="rev-banner">
      <p><b>🔄 Revisi tersedia (rev ${rev}${when})</b><br>Catatan ini sudah kamu ubah, jadi revisi belum dipasang. Lihat perubahannya dulu sebelum memutuskan.</p>
      <div class="row"><button type="button" class="btn small" data-rev="show">Lihat perubahan</button><button type="button" class="btn small ghost" data-rev="skip">Tetap versiku</button></div>
    </div>`;
}

function bindRevisionBanner(n) {
  const box = $('#rev-banner');
  if (!box) return;
  box.addEventListener('click', (e) => {
    const act = e.target.closest('[data-rev]')?.dataset.rev;
    if (act === 'show') showRevisionPreview(n);
    else if (act === 'skip') skipRevision(n);
  });
}

async function finishPending(id, rev, updated) {
  state.feedPending.delete(id);
  updateAiBadge();
  await db.setMeta('feedPending', Object.fromEntries(state.feedPending));
  const revs = (await db.getMeta('feedRevs')) || {};
  revs[id] = { rev, updated };
  await db.setMeta('feedRevs', revs);
}

async function skipRevision(n) {
  const it = state.feedPending.get(n.id);
  if (!it) return;
  // Disimpan di catatan agar ikut sinkron: perangkat lain tidak menanyakan revisi yang sama lagi.
  n.feedSkip = feedRev(it);
  touch(n);
  const { mediaIds, ...stored } = n;
  await db.saveNote(stored);
  await finishPending(n.id, n.feedSkip, n.updated);
  scheduleSync();
  toast('Versimu dipertahankan. Revisi berikutnya akan ditanyakan lagi.');
  renderNote(n.id);
}

async function showRevisionPreview(n) {
  const it = state.feedPending.get(n.id);
  if (!it) return;
  const rev = feedRev(it);
  const images = feedImages(it);
  const newBody = feedBody(it, images.map((img, k) => `![${feedImageCaption(img).replace(/[\[\]]/g, '')}](img:baru${k})`));
  const newTitle = String(it.title).slice(0, 200);
  const { rest: myRest, mine } = splitMine(n.body);
  const sec = (title, inner, cls = '') => `<section class="rev-sec ${cls}"><h3>${title}</h3>${inner}</section>`;
  const out = [];

  const oldRev = n.feed?.rev;
  const oldImgs = n.mediaIds.map((id) => state.mediaMeta.get(id)).filter((m) => m && m.kind === 'image' && !m.supersededBy);
  const newNames = images.map(feedImageName);
  const imgAdded = newNames.filter((x) => !oldImgs.some((m) => m.name === x)).length;
  const imgRemoved = oldImgs.filter((m) => !newNames.includes(m.name)).length;
  const auto = revisionSummary(n.feed ? n.feed.body : myRest, newBody, imgAdded, imgRemoved, (n.feed ? n.feed.title : n.title) !== newTitle);
  const noteHtml = it.revNote
    ? `<p class="rev-note">“${esc(String(it.revNote))}”</p>`
    : `<p class="rev-note">Ringkasan otomatis${n.feed ? '' : ' (termasuk editanmu)'}: ${esc(auto)}.</p>`;
  out.push(sec('Ringkasan', `<p>${oldRev ? `Rev ${oldRev} → rev ${rev}` : `Revisi rev ${rev}`}${Date.parse(it.revised) ? ` · direvisi ${fmtDate(Date.parse(it.revised))}` : ''}</p>${noteHtml}`));

  // 1. Yang diubah revisi pada isi feed.
  if (n.feed) {
    const titleDiff = n.feed.title !== newTitle ? `<div class="dsec"><b>✎ Judul</b><p>${wordDiffHtml(n.feed.title, newTitle)}</p></div>` : '';
    const d = sectionDiffHtml(n.feed.body, newBody);
    out.push(sec('Perubahan dari revisi', titleDiff + (d || (titleDiff ? '' : '<p class="hint">Teks tidak berubah.</p>'))));
  } else {
    const d = sectionDiffHtml(myRest, newBody);
    out.push(sec('Perbedaan versimu dengan revisi', `<p class="hint">Versi feed lama tidak tersimpan untuk catatan ini, jadi editanmu dan perubahan dari revisi tercampur di bawah. Hijau = isi revisi, merah = isi versimu sekarang.</p>${d || '<p class="hint">Teks sama.</p>'}`));
  }

  // 2. Gambar.
  const rows = [];
  images.forEach((img, k) => {
    const name = newNames[k];
    const o = oldImgs.find((m) => m.name === name);
    const status = o ? (o.annot ? 'sama · coretanmu ikut bila file tidak diganti' : 'sama') : 'baru';
    rows.push(`<div class="rev-img"><img alt="" data-feed-img="${k}"><span><b>${o ? '' : '＋ '}${esc(feedImageCaption(img) || name)}</b><small>${status}</small></span></div>`);
  });
  oldImgs.filter((m) => !newNames.includes(m.name)).forEach((m) => {
    rows.push(`<div class="rev-img gone"><img alt="" data-old-thumb="${m.id}"><span><b>－ ${esc(m.caption || m.name)}</b><small>dihapus${m.annot ? ' · coretanmu di gambar ini ikut hilang' : ''}</small></span></div>`);
  });
  out.push(sec('Gambar', rows.join('') || '<p class="hint">Tidak ada gambar.</p>'));

  // 3. Yang dibawa dan yang hilang.
  const carry = [];
  if (n.pinned) carry.push('Sematan 📌');
  if (mine) carry.push('Bagian Catatanku');
  const feedTags = new Set(n.feed?.tags || []);
  const myTags = n.tags.filter((t) => !feedTags.has(t) && !(it.tags || []).includes(t) && t !== FEED_TAG);
  if (n.feed && myTags.length) carry.push('Tag tambahanmu: ' + myTags.map((t) => '#' + esc(t)).join(' '));
  const newType = TYPES[it.type] ? it.type : 'topik';
  if (n.type !== newType && (!n.feed?.type || n.type !== n.feed.type)) carry.push(`Jenis pilihanmu: ${esc((TYPES[n.type] || TYPES.bebas).label)}`);
  if ((n.stase || '') !== (it.stase || '') && (!n.feed || n.feed.stase === undefined || n.stase !== n.feed.stase)) carry.push(`Stase pilihanmu: ${esc(n.stase || '(kosong)')}`);
  const annotN = oldImgs.filter((m) => m.annot && newNames.includes(m.name)).length;
  if (annotN) carry.push(`Coretan di ${annotN} gambar (bila file gambarnya tidak diganti)`);
  out.push(sec('Tetap dibawa', carry.length ? `<ul>${carry.map((c) => `<li>${c}</li>`).join('')}</ul>` : '<p class="hint">Tidak ada sematan, Catatanku, tag tambahan, atau coretan.</p>'));

  if (n.feed) {
    const titleLost = n.title !== n.feed.title ? `<div class="dsec"><b>✎ Judul</b><p>${wordDiffHtml(n.feed.title, n.title)}</p></div>` : '';
    const d = sectionDiffHtml(n.feed.body, myRest);
    if (titleLost || d) out.push(sec('⚠️ Editanmu yang akan hilang', `<p class="hint">Hijau = yang kamu tambahkan/ubah, merah = isi feed yang kamu hapus. Pindahkan ke bagian Catatanku dulu bila ingin disimpan.</p>${titleLost}${d || ''}`, 'warn'));
  } else {
    out.push(sec('⚠️ Editanmu', '<p class="hint">Editan teks di luar bagian Catatanku akan diganti isi revisi. Lihat bagian merah di atas.</p>', 'warn'));
  }

  const wrap = document.createElement('div');
  wrap.className = 'rev-preview';
  wrap.innerHTML = out.join('') + `<div class="row rev-actions"><button type="button" class="btn" data-rev="apply">Pakai revisi</button><button type="button" class="btn ghost" data-rev="skip">Tetap versiku</button></div>`;
  openSheet('Perubahan revisi', wrap);
  wrap.querySelectorAll('[data-feed-img]').forEach(async (el) => {
    try {
      const blob = await fetchFeedImage(images[+el.dataset.feedImg]);
      if (el.isConnected) el.src = objUrl(blob);
    } catch { /* offline: thumbnail kosong */ }
  });
  wrap.querySelectorAll('[data-old-thumb]').forEach(async (img) => {
    const m = await db.getMedia(img.dataset.oldThumb);
    if (m && (m.thumb || m.blob) && img.isConnected) img.src = objUrl(m.thumb || m.blob);
  });
  wrap.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-rev]')?.dataset.rev;
    if (act === 'skip') { closeSheet(); skipRevision(n); return; }
    if (act !== 'apply') return;
    if (!navigator.onLine) { toast('Perlu internet untuk mengunduh gambar revisi'); return; }
    const btn = e.target.closest('button');
    btn.disabled = true;
    btn.textContent = 'Memasang…';
    try {
      const r = await applyFeedRevision(n, it);
      await finishPending(n.id, rev, r.note.updated);
      scheduleSync();
      closeSheet();
      const warn = [r.lost && `coretan di ${r.lost} gambar tidak bisa dibawa karena gambarnya diganti/dihapus`, r.missing && `${r.missing} gambar tidak ada di feed`].filter(Boolean);
      toast(warn.length ? `Revisi dipasang. Catatan: ${warn.join('; ')}.` : 'Revisi dipasang', warn.length ? 6000 : 3000);
      renderNote(n.id);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Pakai revisi';
      toast('Gagal memasang revisi: ' + (err?.message || err), 6000);
    }
  });
}

async function checkFeed({ manual = false } = {}) {
  if (feedChecking || !navigator.onLine) { if (manual && !navigator.onLine) toast('Perlu internet untuk mengambil auto updates'); return; }
  if (!manual && (await db.getMeta('feedEnabled')) === false) return;
  feedChecking = true;
  try {
    const token = await getGhToken();
    if (!token) { if (manual) toast('Hubungkan GitHub dulu di tab AI (token cukup diisi sekali; perangkat lain menerimanya lewat sinkron)', 6000); return; }
    const { data: feed } = await github.readJson(token, FEED_FILE);
    if (!feed) { if (manual) toast('Belum ada auto updates baru'); return; }
    const imported = new Set((await db.getMeta('feedImported')) || []);
    const revs = (await db.getMeta('feedRevs')) || {};
    const tomb = new Set(((await db.getMeta('tombstones')) || []).map((x) => x.id));
    let added = 0;
    let revised = 0;
    let pending = 0;
    let retry = 0;
    for (const it of feed.items || []) {
      if (!it || !it.id || !it.title || !it.body) continue;
      const id = 'ilmu-' + String(it.id).replace(/[^\w-]/g, '').slice(0, 60);
      const rev = feedRev(it);
      if (tomb.has(id)) { imported.add(id); continue; } // sudah kamu hapus: tidak ditambahkan lagi
      const existing = state.notes.get(id);
      if (imported.has(id) || existing) {
        imported.add(id);
        const known = revs[id] || { rev: 1, updated: existing ? existing.created : 0 };
        // Catatan lama (sebelum 0.17) belum punya salinan versi feed; bila belum kamu ubah, isinya sendiri adalah salinannya.
        if (existing && !existing.feed && existing.updated === known.updated) {
          existing.feed = { rev: known.rev, title: existing.title, body: existing.body, tags: [...existing.tags], type: existing.type, stase: existing.stase };
          const { mediaIds, ...stored } = existing;
          await db.saveNote(stored);
        }
        // Catatan yang diimpor saat gambar masih dibatasi 6 (sebelum 0.20.4) diimpor ulang sekali bila belum kamu ubah.
        const missingImgs = !!existing?.feed && rev <= known.rev && (existing.feed.imgs ?? Math.min(6, (it.images || []).length)) < feedImages(it).length
          && !feedUserEdited(existing, known);
        if (!existing || (rev <= known.rev && !missingImgs)) continue;
        // Sudah tiba lewat sinkron, atau sudah kamu tolak di perangkat lain.
        const arrived = (existing.feed?.rev || 0) >= rev || (!existing.feed && existing.updated === feedUpdated(it));
        if (!missingImgs && (arrived || (existing.feedSkip || 0) >= rev)) {
          revs[id] = { rev, updated: existing.updated };
          state.feedPending.delete(id);
          continue;
        }
        // Sematan, coretan, bagian Catatanku, dan tag tambahan tidak dihitung "diubah": semuanya ikut dibawa.
        // Bila isi/judul kamu ubah, revisi menunggu persetujuan dengan pratinjau perubahan.
        if (feedUserEdited(existing, known)) {
          state.feedPending.set(id, it);
          pending++;
          continue;
        }
        let r;
        try {
          r = await applyFeedRevision(existing, it);
        } catch (e) {
          if (!e?.transient) throw e;
          retry++; // dicoba lagi pada pengecekan berikutnya; catatan lama tetap utuh
          continue;
        }
        revs[id] = { rev, updated: r.note.updated };
        state.feedPending.delete(id);
        state.feedUnread.add(id);
        revised++;
        continue;
      }
      const { note, media, transient } = await feedItemToNote(it, id);
      if (transient) { retry++; continue; } // gambar gagal diunduh: impor ditunda ke pengecekan berikutnya
      await db.saveNote(note, media);
      media.forEach(({ blob, thumb, ...meta }) => state.mediaMeta.set(meta.id, meta));
      note.mediaIds = media.map((m) => m.id);
      state.notes.set(id, note);
      indexNote(note);
      imported.add(id);
      revs[id] = { rev, updated: note.updated };
      state.feedUnread.add(id);
      added++;
    }
    await db.setMeta('feedImported', [...imported]);
    await db.setMeta('feedRevs', revs);
    await db.setMeta('feedPending', Object.fromEntries(state.feedPending));
    await db.setMeta('feedUnread', [...state.feedUnread]);
    await db.setMeta('feedChecked', Date.now());
    updateAiBadge();
    if (added || revised || pending || retry) {
      const parts = [];
      if (added) parts.push(`${added} catatan baru`);
      if (revised) parts.push(`${revised} catatan diperbarui`);
      if (pending) parts.push(`${pending} revisi menunggu persetujuanmu`);
      if (retry) parts.push(`${retry} ditunda karena gambar gagal diunduh`);
      toast(`✨ Auto updates: ${parts.join(', ')}`, 4000);
      scheduleSync();
      if (!location.hash || location.hash === '#/') renderHome();
    } else if (manual) toast('Belum ada auto updates baru');
    if (pending && location.hash.startsWith('#/catatan/ilmu-')) route();
  } catch (e) {
    console.warn('Feed', e);
    if (manual) toast('Gagal memeriksa auto updates: ' + (e?.message || e), 5000);
  } finally {
    feedChecking = false;
  }
}

async function feedSectionHtml() {
  const enabled = (await db.getMeta('feedEnabled')) !== false;
  const checked = await db.getMeta('feedChecked');
  const count = [...state.notes.values()].filter(isFreshNote).length;
  const token = await getGhToken();
  const rutinOn = state.taxonomy?.rutinAktif !== false;
  return `<section>
    <h4>✨ Auto updates</h4>
    <p>Sekali sehari (sekitar pukul 21.00 WIB, selama laptop menyala) AI merangkum satu topik dari guideline, buku ajar, atau jurnal tepercaya, lengkap dengan sumber, guideline terkait, dan gambar atau ilustrasi yang relevan (mis. contoh EKG). Rangkuman itu otomatis masuk ke catatanmu (tag <b>#${FEED_TAG}</b>) saat aplikasi dibuka dan ada internet.</p>
    <label class="switch-row"><input type="checkbox" id="feed-rutin" ${rutinOn ? 'checked' : ''} ${token ? '' : 'disabled'}> Rutin harian menulis catatan baru</label>
    <p class="hint">Saat dimatikan, rutin tidak menulis catatan giliran stase, tetapi permintaan catatan yang kamu kirim dari tab AI tetap dikerjakan.</p>
    <label class="switch-row"><input type="checkbox" id="feed-on" ${enabled ? 'checked' : ''}> Terima auto updates di perangkat ini</label>
    ${token ? '' : '<p class="hint">⚠️ Feed ada di repo privat: isi token di Koneksi GitHub (tab AI) agar auto updates bisa diambil dan rutin bisa dinyalakan/dimatikan.</p>'}
    <p class="hint">${count} catatan auto updates · terakhir diperiksa ${checked ? fmtDate(checked) + ' ' + new Date(checked).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : 'belum pernah'}</p>
    <div class="row"><button class="btn ghost" id="feed-check">Periksa sekarang</button></div>
  </section>`;
}

function bindFeedSection() {
  $('#feed-on')?.addEventListener('change', async (e) => {
    await db.setMeta('feedEnabled', e.target.checked);
    toast(e.target.checked ? 'Auto updates aktif' : 'Auto updates dimatikan');
    if (e.target.checked) checkFeed();
  });
  $('#feed-check')?.addEventListener('click', () => checkFeed({ manual: true }));
  // Tombol on/off rutin harian: disimpan di feed/pengaturan.json (rutinAktif), dibaca run.sh di laptop sebelum agen berjalan.
  $('#feed-rutin')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    try {
      const token = await getGhToken();
      if (!token || !navigator.onLine) throw new Error(token ? 'sedang offline' : 'token GitHub belum diisi');
      // Ubah hanya rutinAktif di versi repo (jenis & stase di repo bisa lebih baru daripada salinan perangkat ini).
      const cfg = await github.updateJson(token, TAX_FILE,
        (cur) => ({ ...(cur || state.taxonomy || defaultTaxonomy()), rutinAktif: on, updated: Date.now() }),
        on ? 'Rutin harian dinyalakan' : 'Rutin harian dimatikan');
      await db.setMeta('taxonomy', cfg);
      applyTaxonomy(cfg);
      toast(on ? 'Rutin harian dinyalakan' : 'Rutin harian dimatikan');
    } catch (err) {
      e.target.checked = !on;
      toast('Gagal menyimpan ke repo: ' + (err?.message || err) + '. Coba lagi saat online.', 6000);
    } finally {
      e.target.disabled = false;
    }
  });
}

// ---------- Tab AI: permintaan catatan, revisi, Auto updates, jenis & stase ----------

const REQ_FILE = 'feed/permintaan.json';
const TAX_FILE = 'feed/pengaturan.json';
const getGhToken = () => db.getMeta('githubToken');
const feedNoteId = (itemId) => 'ilmu-' + String(itemId).replace(/[^\w-]/g, '').slice(0, 60);
// Link share ChatGPT dinormalkan ke https://chatgpt.com/share/<uuid>; selain itu null.
function shareUrl(v) {
  const m = String(v || '').trim().match(/^https:\/\/(?:chatgpt\.com|chat\.openai\.com)\/share\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#].*)?$/i);
  return m ? 'https://chatgpt.com/share/' + m[1].toLowerCase() : null;
}
const cleanText = (t, max) => String(t || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);

function updateAiBadge() {
  const el = $('#aibadge');
  if (!el) return;
  const n = [...state.feedPending.entries()].filter(([id, it]) => {
    const note = state.notes.get(id);
    return note && feedRev(it) > Math.max(note.feed?.rev || 0, note.feedSkip || 0);
  }).length;
  el.textContent = n || '';
  el.classList.toggle('hidden', !n);
}

// File di repo data privat; tanpa token tidak bisa dibaca.
async function readRepoJson(file) {
  const token = await getGhToken();
  return token ? (await github.readJson(token, file)).data : null;
}

// Rahasia (token/key) disimpan di perangkat; waktu simpan menentukan versi terbaru saat sinkron Drive.
async function setSecret(name, value) {
  await db.setMeta(name, value);
  await db.setMeta(name + 'At', Date.now());
  scheduleSync();
}
const setGhToken = (value) => setSecret('githubToken', value);

// Jenis & stase: yang terbaru (waktu ubah) menang antara perangkat ini dan repo.
async function syncTaxonomy() {
  if (!navigator.onLine) return;
  const local = await db.getMeta('taxonomy');
  const remote = await readRepoJson(TAX_FILE).catch(() => null);
  if (remote?.types && (remote.updated || 0) > (local?.updated || 0)) {
    await db.setMeta('taxonomy', remote);
    applyTaxonomy(remote);
    if (location.hash === '#/' || !location.hash) renderHome();
    return;
  }
  const token = await getGhToken();
  if (local && token && (local.updated || 0) > (remote?.updated || 0)) {
    await github.updateJson(token, TAX_FILE, () => local, 'Pengaturan jenis & stase');
  }
}

async function saveTaxonomy(cfg) {
  cfg.updated = Date.now();
  await db.setMeta('taxonomy', cfg);
  applyTaxonomy(cfg);
  const token = await getGhToken();
  if (!token) return 'local';
  if (!navigator.onLine) return 'offline';
  await github.updateJson(token, TAX_FILE, () => cfg, 'Pengaturan jenis & stase');
  return 'repo';
}

// Prompt untuk aplikasi Claude/Gemini; hasilnya dimasukkan lewat "Tempel dari Claude".
function requestPrompt(r) {
  const t = TYPES[r.type];
  return `Buatkan materi untuk catatan koas-ku tentang: ${r.topik}${r.stase ? ` (stase ${r.stase})` : ''}${t ? `, jenis catatan ${t.label}` : ''}.
${r.detail ? `Fokus/permintaan khusus: ${r.detail}\n` : ''}Riset dulu dari sumber tepercaya dan buka sumbernya: PNPK/PPK Kemenkes, konsensus perhimpunan, WHO, NICE, atau jurnal bereputasi. Setiap angka (dosis, batas, kriteria) harus dari sumber itu, bukan dari ingatan. Jelaskan "mengapa", bukan hanya "apa".${t?.template ? `\nGunakan bagian-bagian ini: ${t.template.split('\n').filter((l) => l.trim()).join(' ')}` : ''}

Lalu tulis hasilnya dengan aturan berikut:

${CLAUDE_PROMPT}`;
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; } catch { return false; }
}

async function renderAi() {
  releaseUrls();
  const token = await getGhToken();
  if (location.hash !== '#/ai') return;
  const typeOpts = visibleTypes().map(([k, t]) => `<option value="${k}" ${k === 'topik' ? 'selected' : ''}>${t.icon} ${esc(t.label)}</option>`).join('');
  const staseOpts = `<option value="">Bebas (AI memilih)</option>` + STASE.map((x) => `<option>${esc(x)}</option>`).join('');
  // Hanya catatan Auto updates yang bisa direvisi rutin (isinya ada di repo data); catatan pribadi: pakai Tempel dari AI.
  const feedNotes = [...state.notes.values()].filter((n) => n.id.startsWith('ilmu-')).sort((a, b) => a.title.localeCompare(b.title, 'id'));
  const targetOpts = `<option value="">📄 Jadikan catatan baru</option><optgroup label="Tambahkan ke catatan Auto updates">`
    + feedNotes.map((n) => `<option value="${esc(n.id.slice(5))}">${esc(n.title.slice(0, 70))}</option>`).join('') + '</optgroup>';
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">✨ AI</span></div>
    <div class="settings ai-tab">
      <section>
        <h4>Tanya AI</h4>
        <p>Tanya jawab langsung, berdasarkan catatanmu sendiri, lewat API gratis Gemini dan Groq.</p>
        <div class="row"><a class="btn" href="#/ai/tanya">💬 Buka Tanya AI</a></div>
        <p class="hint">Bisa juga dibuka dari halaman mana pun lewat tombol 💬 di kiri bawah.</p>
      </section>
      <section>
        <h4>Minta Catatan Baru</h4>
        <form id="ai-req" class="ai-form" onsubmit="return false">
          <input id="ai-topik" maxlength="120" placeholder="Topik, mis. Sindrom nefrotik pada anak" autocomplete="off">
          <textarea id="ai-detail" maxlength="600" rows="3" placeholder="Fokus atau permintaan khusus (opsional), mis. tekankan dosis steroid dan kapan merujuk"></textarea>
          <input id="ai-share" type="url" maxlength="200" placeholder="Link share ChatGPT (opsional): https://chatgpt.com/share/…" autocomplete="off">
          <select id="ai-target" aria-label="Tujuan">${targetOpts}</select>
          <p class="hint">Dengan link share ChatGPT, rutin membaca seluruh percakapan beserta gambarnya, mencocokkan angka dengan sumber resmi, lalu menyusunnya dengan format catatan koas. Bila memilih catatan Auto updates, hanya bagian yang belum ada yang ditambahkan sebagai revisi. Topik boleh dikosongkan. Biarkan link share tetap aktif sampai permintaan selesai.</p>
          <div class="row"><select id="ai-stase" aria-label="Stase">${staseOpts}</select><select id="ai-type" aria-label="Jenis">${typeOpts}</select></div>
          <div class="row wrap">
            <button type="button" class="btn" id="ai-send" ${token ? '' : 'disabled'}>📨 Kirim ke rutin AI</button>
            <button type="button" class="btn ghost" id="ai-copy">📋 Salin prompt untuk Claude</button>
          </div>
          <p class="hint">${token ? 'Dikirim ke antrean di repo data privat; rutin AI berikutnya mengerjakannya lebih dulu, lalu hasilnya masuk sebagai catatan Auto updates.' : 'Kirim otomatis butuh token GitHub (lihat Koneksi GitHub di bawah). Tanpa token, salin prompt, tempel di aplikasi Claude, lalu masukkan jawabannya lewat Tempel dari AI.'} Tetap hindari data pasien: permintaan dibaca layanan AI.</p>
        </form>
      </section>
      <section>
        <h4>Riwayat Permintaan</h4>
        <div id="ai-history" class="ai-list"><p class="hint">Memuat…</p></div>
      </section>
      <section>
        <h4>Revisi Menunggu</h4>
        <div id="ai-pending" class="ai-list"></div>
      </section>
      ${await feedSectionHtml()}
      <section>
        <h4>Tempel dari AI</h4>
        <p>Jadikan jawaban Claude, ChatGPT, atau Gemini catatan baru, atau tambahkan ke catatan yang sudah ada.</p>
        <div class="row wrap"><a class="btn ghost" href="#/tempel">✨ Tempel dari AI</a><button type="button" class="btn ghost" id="ai-fmt">📋 Salin prompt format</button></div>
      </section>
      <section>
        <h4>Jenis dan Stase</h4>
        <p>${Object.values(TYPES).filter((t) => !t.hidden).length} jenis aktif · ${STASE.length} stase · ${(state.taxonomy?.stase || defaultTaxonomy().stase).filter((x) => x.rutin).length} stase dalam giliran rutin AI${(state.taxonomy?.stase || []).some((x) => x.fokus) ? ` · fokus: ${state.taxonomy.stase.filter((x) => x.fokus).map((x) => esc(x.name)).join(', ')}` : ''}</p>
        <div class="row"><a class="btn ghost" href="#/ai/jenis-stase">Atur jenis dan stase</a></div>
      </section>
      <section>
        <h4>Koneksi GitHub</h4>
        ${token
          ? `<p>Terhubung ke repo data privat <b>${esc(github.githubRepo())}</b>: Auto updates, permintaan, serta jenis dan stase dibaca dan ditulis di sana.</p><div class="row"><button type="button" class="btn ghost danger" id="gh-del">Hapus token dari semua perangkat</button></div>`
          : `<p>Auto updates dan permintaan ke rutin AI disimpan di repo privat <b>${esc(github.githubRepo())}</b>, jadi aplikasi butuh token untuk membacanya. Buat <b>fine-grained personal access token</b> di GitHub (Settings › Developer settings) dengan akses <b>hanya</b> ke repo itu dan izin <b>Contents: Read and write</b>, beri masa berlaku, lalu tempel di sini. Cukup sekali: perangkat lain menerimanya lewat sinkron Google Drive.</p>
             <div class="row"><input id="gh-token" type="password" autocomplete="off" placeholder="github_pat_…" aria-label="Token GitHub"><button type="button" class="btn" id="gh-save">Simpan</button></div>`}
        <p class="hint">🔒 Token ikut sinkron Google Drive dalam keadaan terenkripsi dengan kata sandi sinkronmu (Google tidak bisa membacanya), tidak masuk file backup, dan hanya dikirim ke api.github.com. Siapa pun yang membuka perangkatmu dalam keadaan tidak terkunci bisa memakainya; cabut token di GitHub bila perangkat hilang.</p>
      </section>
    </div>`;
  bindFeedSection();
  $('#ai-fmt').onclick = async () => { if (!(await copyText(CLAUDE_PROMPT, 'Prompt format disalin'))) toast('Gagal menyalin'); };
  const readForm = () => {
    const r = {
      topik: cleanText($('#ai-topik').value, 120), detail: cleanText($('#ai-detail').value, 600),
      stase: $('#ai-stase').value, type: $('#ai-type').value,
    };
    const share = shareUrl($('#ai-share').value);
    const target = $('#ai-target').value;
    if (share) r.share = share;
    if (target) r.target = target;
    if (!r.topik && (share || target)) {
      const n = target && state.notes.get(feedNoteId(target));
      r.topik = n ? cleanText('Tambahan: ' + n.title, 120) : 'Percakapan ChatGPT';
    }
    return r;
  };
  const shareError = () => {
    const v = $('#ai-share').value.trim();
    return v && !shareUrl(v) ? 'Link harus berupa link share ChatGPT: https://chatgpt.com/share/…' : '';
  };
  $('#ai-copy').onclick = async () => {
    const r = readForm();
    if (!r.topik) { toast('Isi topik dulu'); $('#ai-topik').focus(); return; }
    if (!(await copyText(requestPrompt(r), 'Prompt disalin. Tempel di aplikasi Claude, lalu masukkan jawabannya lewat Tempel dari AI.'))) { toast('Gagal menyalin'); return; }
    const local = (await db.getMeta('aiRequestsLocal')) || [];
    local.push({ id: 'l' + uid(), ...r, created: new Date().toISOString(), status: 'disalin' });
    await db.setMeta('aiRequestsLocal', local.slice(-50));
    loadAiHistory();
  };
  $('#ai-send').onclick = async (e) => {
    if (shareError()) { toast(shareError(), 5000); $('#ai-share').focus(); return; }
    const r = readForm();
    if (!r.topik) { toast('Isi topik atau link share ChatGPT dulu'); $('#ai-topik').focus(); return; }
    if (!navigator.onLine) { toast('Perlu internet untuk mengirim permintaan'); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const req = { id: new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6), ...r, created: new Date().toISOString(), status: 'menunggu' };
      await github.updateJson(await getGhToken(), REQ_FILE, (d) => {
        d = d && Array.isArray(d.items) ? d : { items: [] };
        if (d.items.filter((x) => x.status === 'menunggu').length >= 20) throw new Error('Antrean penuh (20 permintaan menunggu)');
        d.items.push(req);
        d.items = d.items.slice(-100);
        d.updated = req.created;
        return d;
      }, `Permintaan catatan: ${r.topik}`);
      toast('Permintaan masuk antrean rutin AI');
      $('#ai-topik').value = '';
      $('#ai-detail').value = '';
      $('#ai-share').value = '';
      $('#ai-target').value = '';
      loadAiHistory();
    } catch (err) {
      toast('Gagal mengirim: ' + (err?.message || err), 6000);
    } finally {
      btn.disabled = false;
    }
  };
  $('#gh-save')?.addEventListener('click', async () => {
    const t = $('#gh-token').value.trim();
    if (!t) return;
    try {
      await github.checkToken(t);
      await setGhToken(t);
      toast('Terhubung ke GitHub. Token ikut sinkron ke perangkatmu yang lain.', 4000);
      syncTaxonomy().catch(() => {});
      checkFeed();
      renderAi();
    } catch (err) {
      toast(err?.message || String(err), 6000);
    }
  });
  $('#gh-del')?.addEventListener('click', async () => {
    await setGhToken(null);
    toast('Token dihapus dari semua perangkat (lewat sinkron). Cabut juga di GitHub bila tidak dipakai lagi.', 5000);
    renderAi();
  });
  renderAiPending();
  loadAiHistory();
}

function renderAiPending() {
  const box = $('#ai-pending');
  if (!box) return;
  const rows = [...state.feedPending.entries()].map(([id, it]) => [state.notes.get(id), it])
    .filter(([n, it]) => n && feedRev(it) > Math.max(n.feed?.rev || 0, n.feedSkip || 0));
  box.innerHTML = rows.length
    ? rows.map(([n, it]) => `<div class="ai-item"><span class="grow"><b>${esc(judulEYD(n.title))}</b><small>rev ${feedRev(it)}${Date.parse(it.revised) ? ' · ' + fmtDate(Date.parse(it.revised)) : ''}${it.revNote ? ' · ' + esc(String(it.revNote)) : ''}</small></span><button type="button" class="btn small" data-open-rev="${esc(n.id)}">Lihat perubahan</button></div>`).join('')
    : '<p class="hint">Tidak ada. Revisi untuk catatan yang belum kamu ubah dipasang otomatis.</p>';
  box.onclick = (e) => {
    const id = e.target.closest('[data-open-rev]')?.dataset.openRev;
    if (!id) return;
    state.openRevPreview = id;
    location.hash = '#/catatan/' + id;
  };
}

const REQ_STATUS = { menunggu: '⏳ Menunggu', dikerjakan: '⚙️ Dikerjakan', selesai: '✅ Selesai', gagal: '⚠️ Gagal', disalin: '📋 Prompt disalin' };

async function loadAiHistory() {
  const box = $('#ai-history');
  if (!box) return;
  let remote = [];
  let note = '';
  try {
    remote = navigator.onLine ? ((await readRepoJson(REQ_FILE))?.items || []) : [];
    if (!navigator.onLine) note = 'Offline: hanya riwayat di perangkat ini.';
  } catch (e) {
    note = 'Gagal memuat antrean dari repo: ' + (e?.message || e);
  }
  const local = (await db.getMeta('aiRequestsLocal')) || [];
  if (!box.isConnected) return;
  const token = await getGhToken();
  const all = [...remote, ...local].filter((r) => r && r.id && r.topik).sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, 30);
  box.innerHTML = (note ? `<p class="hint">${esc(note)}</p>` : '') + (all.length ? all.map((r) => {
    const nid = r.itemId ? feedNoteId(r.itemId) : '';
    const link = r.status === 'selesai' && nid ? (state.notes.has(nid) ? `<a class="btn small ghost" href="#/catatan/${esc(nid)}">Buka</a>` : '<small class="muted">menunggu diimpor</small>') : '';
    const cancel = r.status === 'menunggu' && token ? `<button type="button" class="btn small ghost" data-cancel="${esc(r.id)}">Batalkan</button>` : '';
    const recopy = r.status === 'disalin' ? `<button type="button" class="btn small ghost" data-recopy="${esc(r.id)}">Salin lagi</button>` : '';
    return `<div class="ai-item"><span class="grow"><b>${esc(r.topik)}</b><small>${REQ_STATUS[r.status] || esc(r.status)} · ${r.created ? fmtDate(Date.parse(r.created)) : ''}${r.stase ? ' · ' + esc(r.stase) : ''}${r.share ? ' · 🔗 ChatGPT' : ''}${r.target ? ' · revisi' : ''}${r.catatan ? ' · ' + esc(String(r.catatan)) : ''}</small></span>${link}${cancel}${recopy}</div>`;
  }).join('') : '<p class="hint">Belum ada permintaan.</p>');
  box.onclick = async (e) => {
    const c = e.target.closest('[data-cancel]')?.dataset.cancel;
    const rc = e.target.closest('[data-recopy]')?.dataset.recopy;
    if (rc) { const r = local.find((x) => x.id === rc); if (r) copyText(requestPrompt(r), 'Prompt disalin'); return; }
    if (!c) return;
    try {
      await github.updateJson(await getGhToken(), REQ_FILE, (d) => {
        const i = d?.items?.findIndex((x) => x.id === c && x.status === 'menunggu') ?? -1;
        if (i < 0) throw new Error('Permintaan sudah dikerjakan atau tidak ada');
        d.items.splice(i, 1);
        d.updated = new Date().toISOString();
        return d;
      }, 'Batalkan permintaan catatan');
      toast('Permintaan dibatalkan');
      loadAiHistory();
    } catch (err) {
      toast('Gagal membatalkan: ' + (err?.message || err), 5000);
      loadAiHistory();
    }
  };
}

// ----- Atur jenis dan stase -----

// ---------- Tanya AI (Gemini & Groq, gratis) ----------

const TANYA_INFO = {
  gemini: { name: 'Gemini', ph: 'AIza…', how: 'Buka <b>aistudio.google.com</b> › Get API key › Create API key.' },
  groq: { name: 'Groq', ph: 'gsk_…', how: 'Buka <b>console.groq.com/keys</b> › Create API Key.' },
};
// Slot 1 memakai nama lama (geminiKey/groqKey) agar key yang sudah tersimpan tetap terbaca.
const tanyaSlot = (p, i) => `${p}Key${i ? i + 1 : ''}`;
const SLOTS = [...Array(tanya.KEY_SLOTS).keys()];

let tanyaKeysOpen = false; // panel key tetap terbuka setelah menyimpan/menghapus key, agar key berikutnya bisa langsung diisi

async function tanyaKeys() {
  const out = {};
  for (const p of Object.keys(TANYA_INFO)) out[p] = await Promise.all(SLOTS.map((i) => db.getMeta(tanyaSlot(p, i))));
  return out;
}

// Pertanyaan -> catatan paling relevan. Kolom cari mewajibkan semua kata cocok; pertanyaan bebas
// ("apa beda luka bakar derajat 1-3?") tidak, jadi skor dijumlah per kata dengan bobot kelangkaan (IDF):
// kata yang muncul di banyak catatan ("apa", "beda") hampir tidak berpengaruh.
function tanyaRefsFor(question) {
  const total = Math.max(state.notes.size, 1);
  const scores = new Map();
  const terms = new Set(tokenize(question));
  const add = (results, weight) => results.forEach(({ id, score }) => scores.set(id, (scores.get(id) || 0) + score * weight));
  const full = state.index.search(question, 50);
  full.terms.forEach((t) => terms.add(t));
  add(full.results, 2);
  for (const tok of new Set(tokenize(question))) {
    if (tok.length < 3 && !/\d/.test(tok)) continue;
    const r = state.index.search(tok, 500);
    if (!r.results.length) continue;
    r.terms.forEach((t) => terms.add(t));
    add(r.results, Math.log(1 + total / r.results.length));
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0]?.[1] || 0;
  const notes = ranked.filter(([, sc]) => sc >= top * 0.3).slice(0, 3).map(([id]) => state.notes.get(id)).filter(Boolean);
  return { notes, terms };
}

function tanyaRefs(question, prevQuestion) {
  const r = tanyaRefsFor(question);
  // Pertanyaan lanjutan pendek ("kalau derajat 2?") memakai topik pertanyaan sebelumnya.
  return r.notes.length || !prevQuestion ? r : tanyaRefsFor(prevQuestion + ' ' + question);
}

function tanyaMsgHtml(m) {
  if (m.role === 'user') return `<div class="tq-msg user"><div class="tq-bubble">${esc(m.content).replace(/\n/g, '<br>')}</div>${m.ctx ? `<small class="tq-meta">${esc(m.ctx)}</small>` : ''}</div>`;
  const refs = (m.refs || []).filter((r) => state.notes.has(r.id));
  return `<div class="tq-msg ai"><div class="tq-bubble note-body">${m.error ? `<p class="tq-err">${esc(m.content).replace(/\n/g, '<br>')}</p>` : renderBody(m.content, null, null)}</div>
    <small class="tq-meta">${refs.length ? 'Catatan dipakai: ' + refs.map((r) => `<a href="#/catatan/${esc(r.id)}">${esc(judulEYD(r.title))}</a>`).join(', ') + ' · ' : ''}${m.model ? esc(m.model) : ''}${m.note ? ' · ' + esc(m.note) : ''}${m.error ? '' : ' · cek angka klinis ke sumber'}</small></div>`;
}

// ---------- Tanya AI: membaca layar ----------
// Yang dibaca: teks yang sedang tampil (± sedikit di atas/bawah layar), nilai kolom isian, teks halaman PDF yang
// tampil (dari teks hasil ekstraksi), teks yang diblok, dan (bila dicentang) gambar yang tampil. Semua diambil
// saat Kirim ditekan, dari halaman di bawah panel.

const tanyaCtx = { screenOff: false, selOff: false, sel: '', img: false };
let tanyaSel = { text: '', at: 0 };

function tanyaScreenRoot() {
  return document.querySelector('.lightbox') || document.querySelector('.docviewer') || view();
}
const tqInView = (r, pad = 0) => r.width > 0 && r.height > 0 && r.bottom > -pad && r.top < innerHeight + pad && r.right > 0 && r.left < innerWidth;
const tqOutside = (n) => !(n && tanyaPanel?.contains(n.nodeType === 1 ? n : n.parentNode));

// Teks yang sedang diblok di halaman (termasuk di dalam kolom isian, mis. editor catatan).
function tanyaSelection() {
  const a = document.activeElement;
  if (a && /^(TEXTAREA|INPUT)$/.test(a.tagName) && tqOutside(a) && a.selectionEnd > a.selectionStart) {
    return a.value.slice(a.selectionStart, a.selectionEnd).trim();
  }
  const sel = getSelection();
  return sel && !sel.isCollapsed && tqOutside(sel.anchorNode) ? sel.toString().trim() : '';
}

document.addEventListener('selectionchange', () => {
  const t = tanyaSelection();
  if (!t) return; // di HP, blok hilang saat tombol 💬 diketuk; blok terakhir tetap diingat sebentar
  tanyaSel = { text: t.slice(0, 3000), at: Date.now() };
  if (tanyaOpen()) { tanyaCtx.sel = tanyaSel.text; tanyaCtx.selOff = false; tanyaCtxBar(); }
});

function tanyaScreenLabel(root) {
  if (root.classList.contains('lightbox')) return 'Gambar';
  if (root.classList.contains('docviewer')) {
    const name = root.querySelector('.dv-title b')?.textContent || 'Dokumen';
    const pg = [...root.querySelectorAll('.pdfpage, .dv-page')].find((d) => tqInView(d.getBoundingClientRect()));
    return pg && root.querySelectorAll('.pdfpage, .dv-page').length > 1 ? `${name} › hlm ${+pg.dataset.no + 1}` : name;
  }
  const title = root.querySelector('h1')?.textContent.trim() || root.querySelector('.topbar .title')?.textContent.trim() || document.title;
  // Judul bagian yang sedang dibaca: judul terakhir yang sudah lewat tepi atas layar, atau yang pertama tampil.
  const heads = [...root.querySelectorAll('h2, h3')].filter((h) => h.getBoundingClientRect().height > 0);
  const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--appbar-h')) || 56) + 60;
  let cur = null;
  for (const h of heads) { if (h.getBoundingClientRect().top <= top) cur = h; else break; }
  cur ||= heads.find((h) => tqInView(h.getBoundingClientRect()));
  const sec = cur?.textContent.trim();
  return [title, sec].filter(Boolean).map((s) => s.slice(0, 60)).join(' › ');
}

const TQ_BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,tr,pre,blockquote,dt,dd,label,figcaption,summary,section,div';

function tanyaVisibleText(root, max) {
  const out = [];
  let len = 0;
  let lastBlock = null;
  let lastCell = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (!n.data.trim() || n.parentElement?.closest('script,style,svg,button,textarea,select,option,.tq-panel,.tq-fab,[hidden],[aria-hidden="true"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const range = document.createRange();
  for (let n = walker.nextNode(); n && len < max; n = walker.nextNode()) {
    range.selectNodeContents(n);
    if (!tqInView(range.getBoundingClientRect(), 150)) continue;
    const block = n.parentElement.closest(TQ_BLOCK);
    const cell = n.parentElement.closest('td,th');
    let t = n.data.replace(/\s+/g, ' ');
    if (block !== lastBlock) { if (out.length) out.push('\n'); t = t.trimStart(); }
    else if (cell !== lastCell) out.push(' | ');
    out.push(t);
    len += t.length;
    lastBlock = block;
    lastCell = cell;
  }
  // Isian yang tampil (kalkulator, editor): label + nilai. Isi editor diambil di sekitar kursor saja.
  const fields = [];
  root.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=file]):not([type=search]), select, textarea').forEach((el) => {
    if (!tqOutside(el) || !tqInView(el.getBoundingClientRect())) return;
    let v = el.tagName === 'SELECT' ? el.selectedOptions[0]?.textContent
      : /^(checkbox|radio)$/.test(el.type) ? (el.checked ? '✓' : '')
      : el.tagName === 'TEXTAREA' ? el.value.slice(Math.max(0, el.selectionStart - 1500), Math.max(0, el.selectionStart - 1500) + 3000)
      : el.value;
    v = String(v || '').trim();
    if (!v) return;
    const lab = (el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 60);
    fields.push(lab ? `${lab}: ${v}` : v);
  });
  const text = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return (text + (fields.length ? '\n\nIsian di layar:\n' + fields.join('\n') : '')).slice(0, max);
}

async function tanyaScreen(max) {
  const root = tanyaScreenRoot();
  const label = tanyaScreenLabel(root);
  let text = '';
  const pdfPages = [...root.querySelectorAll('.pdfpage')].filter((d) => tqInView(d.getBoundingClientRect()));
  if (pdfPages.length) {
    const m = await db.getMedia(root.dataset.media);
    text = pdfPages.slice(0, 2).map((d) => `[Halaman ${+d.dataset.no + 1}]\n${(m?.docPages?.[+d.dataset.no] || '').trim() || '(halaman ini tidak memuat teks, mungkin hasil scan: sertakan gambar di layar agar terbaca)'}`).join('\n\n').slice(0, max);
  } else {
    text = tanyaVisibleText(root, max);
  }
  return { label, text };
}

// Catatan yang sedang dibuka di bawah panel (halaman catatan, editor, atau dokumen di dalam catatan).
function tanyaOpenNote() {
  const id = document.querySelector('.docviewer')?.dataset.note || location.hash.match(/^#\/(?:catatan|ubah)\/([^/?#]+)/)?.[1];
  return id ? state.notes.get(decodeURIComponent(id)) || null : null;
}

// Gambar yang tampil (foto catatan beserta coretannya, halaman PDF), diperkecil ke sisi terpanjang 1024 px, JPEG.
function tanyaScreenImageEls() {
  const root = tanyaScreenRoot();
  return [...root.querySelectorAll('img, .pdfpage canvas')]
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ el, r }) => tqOutside(el) && tqInView(r) && r.width >= 60 && r.height >= 60)
    .map(({ el, r }) => ({ el, area: (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) }))
    .sort((a, b) => b.area - a.area)
    .slice(0, 3)
    .map((x) => x.el);
}

async function tanyaImageData(el) {
  const w0 = el.naturalWidth || el.width;
  const h0 = el.naturalHeight || el.height;
  if (!w0 || !h0) return null;
  const k = Math.min(1, 1024 / Math.max(w0, h0));
  const w = Math.round(w0 * k);
  const h = Math.round(h0 * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(el, 0, 0, w, h);
  const svg = el.closest('.annot-wrap')?.querySelector('svg.annot');
  if (svg) {
    // Coretan disimpan sebagai SVG di atas gambar; gaya dari CSS ditulis ulang sebagai atribut agar ikut tergambar.
    const s = svg.cloneNode(true);
    s.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    s.setAttribute('width', w);
    s.setAttribute('height', h);
    s.querySelectorAll('path').forEach((p) => { p.setAttribute('fill', 'none'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); });
    s.querySelectorAll('text').forEach((t) => { t.setAttribute('font-family', 'system-ui, sans-serif'); t.setAttribute('font-weight', '600'); t.setAttribute('stroke', '#fff'); t.setAttribute('paint-order', 'stroke'); });
    const im = new Image();
    im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(s));
    await im.decode();
    g.drawImage(im, 0, 0, w, h);
  }
  return c.toDataURL('image/jpeg', 0.8).split(',')[1];
}

async function tanyaScreenImages() {
  const out = [];
  for (const el of tanyaScreenImageEls()) {
    try { const d = await tanyaImageData(el); if (d) out.push(d); } catch (e) { console.warn('Gambar layar dilewati', e); }
  }
  return out;
}

// Baris konteks di bawah judul panel: apa yang akan ikut dibaca, dengan tombol untuk mematikannya.
function tanyaCtxBar() {
  const bar = tanyaPanel?.querySelector('#tq-ctx');
  if (!bar) return;
  const nImg = tanyaScreenImageEls().length;
  if (!nImg) tanyaCtx.img = false;
  const sel = tanyaCtx.selOff ? '' : tanyaCtx.sel;
  bar.innerHTML = (tanyaCtx.screenOff
    ? '<button type="button" class="tq-chip off" data-ctx="screen">＋ Baca layar</button>'
    : `<span class="tq-chip"><span class="tq-chip-t">📄 Layar: ${esc(tanyaScreenLabel(tanyaScreenRoot()))}</span><button type="button" data-ctx="screen" aria-label="Jangan baca layar">×</button></span>`)
    + (sel ? `<span class="tq-chip"><span class="tq-chip-t">✂️ Dipilih: “${esc(sel.slice(0, 40))}${sel.length > 40 ? '…' : ''}”</span><button type="button" data-ctx="sel" aria-label="Abaikan teks dipilih">×</button></span>` : '')
    + (nImg ? `<label class="tq-chip ${tanyaCtx.img ? '' : 'off'}"><input type="checkbox" data-ctx="img" ${tanyaCtx.img ? 'checked' : ''}> 🖼️ Sertakan ${nImg} gambar di layar</label>` : '')
    + (tanyaCtx.img ? '<small class="tq-ctx-hint">Gambar hanya terbaca oleh Gemini. Pastikan tidak ada identitas pasien di gambar.</small>' : '');
}

let tqScrollRaf = 0;
window.addEventListener('scroll', (e) => {
  if (!tanyaOpen() || tqScrollRaf || !tqOutside(e.target === document ? null : e.target)) return;
  tqScrollRaf = requestAnimationFrame(() => { tqScrollRaf = 0; tanyaCtxBar(); });
}, { capture: true, passive: true });

// Panel melayang: bisa dibuka dari halaman mana pun lewat gelembung 💬 di kiri bawah. Percakapan tetap
// tersimpan saat panel ditutup atau halaman berpindah, dan jawaban yang datang saat panel tertutup tetap disimpan.
let tanyaPanel = null;

function tanyaBubble() {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'tq-bubble';
  b.className = 'tq-fab';
  b.setAttribute('aria-label', 'Tanya AI');
  b.title = 'Tanya AI';
  b.textContent = '💬';
  // Di desktop, menekan tombol tidak boleh menghapus blok teks sebelum sempat dibaca.
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => openTanya());
  document.body.append(b);
}

function openTanya() {
  const sel = tanyaSelection() || (Date.now() - tanyaSel.at < 8000 ? tanyaSel.text : '');
  Object.assign(tanyaCtx, { screenOff: false, selOff: false, sel: sel.slice(0, 3000), img: false });
  if (!tanyaPanel) {
    tanyaPanel = document.createElement('section');
    tanyaPanel.className = 'tq-panel settings';
    tanyaPanel.setAttribute('role', 'dialog');
    tanyaPanel.setAttribute('aria-label', 'Tanya AI');
    tanyaPanel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTanya(); } });
    tanyaPanel.addEventListener('click', (e) => {
      const c = e.target.closest('button[data-ctx]');
      if (c) { if (c.dataset.ctx === 'screen') tanyaCtx.screenOff = !tanyaCtx.screenOff; else tanyaCtx.selOff = true; tanyaCtxBar(); return; }
      // Di layar sempit panel menutupi halaman, jadi membuka catatan rujukan sekaligus menutup panel.
      if (e.target.closest('a[href^="#/"]') && matchMedia('(max-width: 640px)').matches) closeTanya();
    });
    tanyaPanel.addEventListener('change', (e) => { if (e.target.dataset?.ctx === 'img') { tanyaCtx.img = e.target.checked; tanyaCtxBar(); } });
    document.body.append(tanyaPanel);
  }
  tanyaPanel.hidden = false;
  document.body.classList.add('tq-open');
  renderTanya().then(() => tanyaPanel.querySelector('#tq-q:not([disabled])')?.focus({ preventScroll: true }));
}

function closeTanya() {
  if (!tanyaPanel) return;
  tanyaPanel.hidden = true;
  document.body.classList.remove('tq-open');
  $('#tq-bubble')?.focus({ preventScroll: true });
}

const tanyaOpen = () => !!tanyaPanel && !tanyaPanel.hidden;
const TANYA_HINT = 'Tanpa data pasien. Jawaban AI bisa salah: cek ke sumber.';

async function renderTanya() {
  const keys = await tanyaKeys();
  const models = (await db.getMeta('tanyaModels')) || {};
  const chat = (await db.getMeta('tanyaChat')) || [];
  if (!tanyaOpen()) return;
  const root = tanyaPanel;
  const draft = root.querySelector('#tq-q')?.value || '';
  const hasKey = Object.values(keys).some((ks) => ks.some(Boolean));
  const busy = !!state.tanyaBusy;
  const keyRows = (p) => {
    const info = TANYA_INFO[p];
    const ks = keys[p];
    const n = Array.isArray(models[p]) ? models[p].filter((id) => tanya.CHAIN.some((c) => c.model === id)).length : null;
    const saved = SLOTS.filter((i) => ks[i]).map((i) => `<div class="ai-item"><span class="grow"><b>${info.name} · key ${i + 1}</b><small>Tersimpan${i === SLOTS.find((j) => ks[j]) && n !== null ? ` · ${n} model dalam urutan dipakai` : ''}</small></span><button type="button" class="btn small ghost danger" data-key-del="${p}:${i}">Hapus</button></div>`).join('');
    const free = SLOTS.find((i) => !ks[i]);
    const anySaved = ks.some(Boolean);
    const input = free === undefined ? '' : `<div class="tq-keyrow"><label><b>${info.name} · key ${free + 1}</b> <small>${anySaved ? 'Opsional: dari proyek/akun lain untuk menambah kuota. ' : ''}${info.how}</small></label><div class="row"><input type="password" autocomplete="off" data-key-in="${p}:${free}" placeholder="${info.ph}" aria-label="API key ${info.name} ${free + 1}"><button type="button" class="btn" data-key-save="${p}:${free}">Simpan</button></div></div>`;
    return saved + input;
  };
  root.innerHTML = `
    <div class="tq-top"><span class="grow title">💬 Tanya AI</span>${chat.length ? '<button type="button" class="btn small ghost" id="tq-new">Percakapan baru</button>' : ''}<button type="button" class="iconbtn" id="tq-close" aria-label="Tutup Tanya AI" title="Tutup">${icon('x')}</button></div>
    <div class="tq-scroll tanya">
      <details class="tq-keys" ${hasKey && !tanyaKeysOpen ? '' : 'open'}><summary>API key (gratis) ${hasKey ? '✓' : ''}</summary>
        <p>Isi Gemini, Groq, atau keduanya; masing-masing hingga ${tanya.KEY_SLOTS} key. Kuota gratis dihitung per proyek Google / akun Groq dan per model, jadi key tambahan hanya menambah kuota bila dibuat di proyek atau akun lain. Bila satu model kena batas, key berikutnya dicoba, lalu model berikutnya: ${tanya.CHAIN.map((c) => esc(c.label)).join(' › ')}.</p>
        ${keyRows('gemini')}${keyRows('groq')}
        <p class="hint">🔒 Key disimpan di perangkat, ikut sinkron Google Drive terenkripsi dengan kata sandi sinkronmu, tidak masuk file backup, dan hanya dikirim ke Google (Gemini) atau Groq. Di tier gratis, Google boleh memakai isi pertanyaan untuk melatih modelnya: <b>jangan masukkan data pasien</b>.</p>
      </details>
      <div id="tq-chat" class="tq-chat">${chat.length ? chat.map(tanyaMsgHtml).join('') : `<p class="hint">Contoh: "Apa beda luka bakar derajat 1, 2, dan 3?" atau, sambil membuka catatan, "jelaskan bagian ini". Jawaban memakai teks di layar, teks yang kamu blok, dan catatanmu yang paling relevan, lalu pengetahuan umum model bila perlu (ditandai).</p>`}</div>
    </div>
    <form id="tq-form" class="ai-form tq-form" onsubmit="return false">
      <div class="tq-ctx" id="tq-ctx"></div>
      <textarea id="tq-q" rows="2" maxlength="2000" placeholder="${hasKey ? 'Tulis pertanyaan…' : 'Isi API key dulu'}" ${hasKey ? '' : 'disabled'}></textarea>
      <div class="row"><span class="hint grow" id="tq-status">${busy ? 'Menunggu jawaban…' : TANYA_HINT}</span><button type="button" class="btn" id="tq-send" ${hasKey && !busy ? '' : 'disabled'}>Kirim</button></div>
    </form>`;
  const box = root.querySelector('#tq-chat');
  box.lastElementChild?.scrollIntoView({ block: 'end' });
  root.querySelector('#tq-close').addEventListener('click', closeTanya);
  tanyaCtxBar();

  root.querySelectorAll('[data-key-save]').forEach((b) => b.addEventListener('click', async () => {
    const [p, i] = b.dataset.keySave.split(':');
    const v = root.querySelector(`[data-key-in="${p}:${i}"]`).value.trim();
    if (!v) return;
    if ((await tanyaKeys())[p].includes(v)) { toast('Key ini sudah tersimpan'); return; }
    b.disabled = true;
    try {
      const ids = await tanya.listModels(p, v);
      await setSecret(tanyaSlot(p, +i), v);
      tanyaKeysOpen = true;
      const all = (await db.getMeta('tanyaModels')) || {};
      await db.setMeta('tanyaModels', { ...all, [p]: [...new Set([...(all[p] || []), ...ids])] });
      const n = ids.filter((id) => tanya.CHAIN.some((c) => c.model === id)).length;
      toast(n ? `Key ${TANYA_INFO[p].name} ${+i + 1} tersimpan · ${n} model siap. Ikut sinkron ke perangkatmu yang lain.` : `Key ${TANYA_INFO[p].name} benar, tetapi model dalam daftar tidak tersedia untuknya`, 5000);
      renderTanya();
    } catch (err) {
      b.disabled = false;
      toast(`Key ${TANYA_INFO[p].name} gagal dicek: ${err?.message || err}`, 6000);
    }
  }));
  root.querySelectorAll('[data-key-del]').forEach((b) => b.addEventListener('click', async () => {
    const [p, i] = b.dataset.keyDel.split(':');
    await setSecret(tanyaSlot(p, +i), null);
    tanyaKeysOpen = true;
    toast('Key dihapus dari semua perangkat (lewat sinkron)', 4000);
    renderTanya();
  }));
  const clearChat = async () => { if (state.tanyaBusy) return; await db.setMeta('tanyaChat', []); renderTanya(); };
  root.querySelector('#tq-new')?.addEventListener('click', clearChat);

  const q = root.querySelector('#tq-q');
  q.value = draft;
  let privacyOk = false;
  q.addEventListener('input', () => { privacyOk = false; });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); root.querySelector('#tq-send').click(); } });
  root.querySelector('#tq-send').addEventListener('click', async () => {
    const question = cleanText(q.value, 2000);
    if (!question || state.tanyaBusy) return;
    if (!navigator.onLine) { toast('Perlu internet untuk bertanya'); return; }
    // Batas konteks ±9.000 karakter (muat di batas token per menit tier gratis Groq). Bila sebuah catatan sedang
    // dibuka, catatan itu yang utama (bagian yang paling cocok dengan pertanyaan, ≤4.500), layar hanya menunjuk
    // posisi baca (≤1.500), dan catatan lain ikut hanya bila membahas topik yang sama (≤1.500).
    const selText = tanyaCtx.selOff ? '' : tanyaCtx.sel.slice(0, 2000);
    const openNote = tanyaCtx.screenOff ? null : tanyaOpenNote();
    const scr = tanyaCtx.screenOff ? null : await tanyaScreen(openNote ? 1500 : selText ? 2500 : 4000);
    if (!privacyOk) {
      const where = tanya.PRIVACY_RE.test(question) ? 'pertanyaan' : tanya.PRIVACY_RE.test(selText) ? 'teks yang dipilih' : scr && tanya.PRIVACY_RE.test(scr.text) ? 'teks di layar' : '';
      if (where) {
        privacyOk = true;
        toast(`Sepertinya ada data pasien (nama/No. RM/nomor panjang) di ${where}. Hapus dulu${where === 'teks di layar' ? ' atau matikan "Layar"' : ''}, atau tekan Kirim lagi bila yakin aman.`, 7000);
        return;
      }
    }
    const images = tanyaCtx.img ? await tanyaScreenImages() : [];
    const history = (await db.getMeta('tanyaChat')) || [];
    const prevQ = [...history].reverse().find((m) => m.role === 'user')?.content;
    const toCtx = (n) => ({ title: judulEYD(n.title), body: plainBody(n.body) });
    const blocks = [];
    if (scr?.text) blocks.push(`LAYAR (${scr.label}):\n${scr.text}`);
    if (selText) blocks.push(`TEKS DIPILIH:\n${selText}`);
    let refs;
    if (openNote) {
      const qTerms = new Set(tokenize(question + ' ' + selText.slice(0, 300) + ' ' + (prevQ || '')));
      // Ejaan bervariasi di catatan: "tatalaksana" vs "tata laksana".
      if (qTerms.has('tatalaksana')) qTerms.add('laksana');
      if (qTerms.has('laksana')) qTerms.add('tatalaksana');
      blocks.push(`CATATAN TERBUKA:\n### ${judulEYD(openNote.title)}\n${tanya.pickSections(plainBody(openNote.body), qTerms, 4500)}`);
      // Catatan lain hanya yang memuat judul inti catatan terbuka (mis. "Luka Bakar"), agar kata umum seperti
      // "tatalaksana" tidak menarik catatan topik lain.
      const core = judulEYD(openNote.title).split(/[:(—–]/)[0].trim();
      const sameTopic = new Set(core ? state.index.search(core, 100).results.map((r) => r.id) : []);
      const r = tanyaRefsFor(core + ' ' + question);
      const others = r.notes.filter((n) => n.id !== openNote.id && sameTopic.has(n.id)).slice(0, 2);
      if (others.length) blocks.push(`CATATAN LAIN (topik sama):\n${tanya.buildContext(others.map(toCtx), r.terms, 1500)}`);
      refs = [openNote, ...others];
    } else {
      let { notes, terms } = tanyaRefs(question + (selText ? ' ' + selText.slice(0, 300) : ''), prevQ);
      if (!notes.length && scr?.label) ({ notes, terms } = tanyaRefsFor(scr.label.split(' › ')[0]));
      const used = selText.length + (scr?.text.length || 0);
      const ctx = tanya.buildContext(notes.map(toCtx), terms, Math.max(2000, 8000 - used));
      blocks.push(`CATATAN:\n${ctx || '(tidak ada catatan yang cocok)'}`);
      refs = notes;
    }
    blocks.push(`PERTANYAAN:\n${question}`);
    const msgs = history.filter((m) => !m.error).slice(-6).map((m) => ({ role: m.role, content: m.content }));
    msgs.push({ role: 'user', content: blocks.join('\n\n') });
    const ctxLabel = [scr?.text ? '📄 ' + scr.label : '', selText ? '✂️ teks dipilih' : '', images.length ? `🖼️ ${images.length} gambar` : ''].filter(Boolean).join(' · ');
    const userMsg = { role: 'user', content: question, ...(ctxLabel ? { ctx: ctxLabel } : {}), at: Date.now() };
    // Pertanyaan disimpan sebelum menunggu, agar tetap tampil bila panel ditutup lalu dibuka lagi.
    await db.setMeta('tanyaChat', [...history, userMsg].slice(-40));
    if (!history.length) box.innerHTML = '';
    box.insertAdjacentHTML('beforeend', tanyaMsgHtml(userMsg));
    box.lastElementChild.scrollIntoView({ block: 'end' });
    q.value = '';
    state.tanyaBusy = true;
    root.querySelector('#tq-send').disabled = true;
    const status = root.querySelector('#tq-status');
    let reply;
    try {
      const r = await tanya.ask({
        keys: await tanyaKeys(), available: (await db.getMeta('tanyaModels')) || {}, messages: msgs, images,
        onTry: (step, no) => { const st = tanyaPanel.querySelector('#tq-status'); if (st) st.textContent = `Bertanya ke ${step.label}${no > 1 ? ` (key ${no})` : ''}…`; },
      });
      const note = [r.keyNo ? `key ${r.keyNo}` : '', r.imagesDropped ? 'gambar tidak terbaca (model Groq hanya teks)' : ''].filter(Boolean).join(' · ');
      reply = { role: 'assistant', content: r.text, model: r.used.label, ...(note ? { note } : {}), refs: refs.slice(0, 3).map((n) => ({ id: n.id, title: n.title })), at: Date.now() };
    } catch (err) {
      reply = { role: 'assistant', error: true, content: 'Gagal mendapat jawaban:\n' + (err?.message || err) };
    } finally {
      state.tanyaBusy = false;
    }
    const latest = (await db.getMeta('tanyaChat')) || [];
    await db.setMeta('tanyaChat', [...latest, reply].slice(-40));
    if (!tanyaOpen()) { toast('Jawaban Tanya AI sudah masuk 💬'); return; }
    if (!box.isConnected) { await renderTanya(); return; }
    box.insertAdjacentHTML('beforeend', tanyaMsgHtml(reply));
    box.lastElementChild.scrollIntoView({ block: 'start', behavior: 'smooth' });
    root.querySelector('#tq-send').disabled = false;
    if (status) status.textContent = TANYA_HINT;
    if (reply.error && !q.value) q.value = question;
    if (!root.querySelector('#tq-new')) {
      root.querySelector('#tq-close').insertAdjacentHTML('beforebegin', '<button type="button" class="btn small ghost" id="tq-new">Percakapan baru</button>');
      root.querySelector('#tq-new').addEventListener('click', clearChat);
    }
  });
}

async function renderTaxonomy() {
  releaseUrls();
  const base = structuredClone(state.taxonomy || defaultTaxonomy());
  // Stase lama yang belum ada di daftar ikut ditampilkan sesuai daftar aktif.
  const known = new Set(base.stase.map((x) => x.name));
  const work = { ...base, types: base.types.map((t) => ({ ...t })), stase: base.stase.map((x) => ({ ...x, orig: x.name })) };
  const usage = (key) => [...state.notes.values()].filter((n) => n.type === key).length;
  const staseUse = (name) => [...state.notes.values()].filter((n) => n.stase === name).length;
  const orphan = [...new Set([...state.notes.values()].map((n) => n.stase).filter((x) => x && !known.has(x)))];
  const root = document.createElement('div');
  view().replaceChildren(root);
  const draw = () => {
    root.innerHTML = `
      <div class="topbar"><a href="#/ai" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Jenis dan stase</span><button class="btn small" id="tx-save">Simpan</button></div>
      <div class="settings taxo">
        <section>
          <h4>Jenis Catatan</h4>
          <p class="hint">Jenis bawaan tidak bisa dihapus, hanya disembunyikan (catatan lama tetap tampil). Template mengisi catatan baru jenis itu.</p>
          ${work.types.map((t, i) => `<div class="tx-row" data-kind="type" data-i="${i}">
            <input class="tx-icon" data-f="icon" value="${esc(t.icon)}" maxlength="8" aria-label="Ikon">
            <input class="grow" data-f="label" value="${esc(t.label)}" maxlength="40" aria-label="Nama jenis">
            <label class="tx-check"><input type="checkbox" data-f="show" ${t.hidden ? '' : 'checked'} ${t.key === 'bebas' ? 'disabled' : ''}> Tampil</label>
            <span class="tx-btns"><button type="button" class="iconbtn" data-mv="-1" aria-label="Naikkan">${icon('up')}</button><button type="button" class="iconbtn" data-mv="1" aria-label="Turunkan">${icon('down')}</button>${BUILTIN_TYPES[t.key] ? '' : `<button type="button" class="iconbtn" data-del aria-label="Hapus jenis">${icon('trash')}</button>`}</span>
            <details class="tx-tpl"><summary>Template${usage(t.key) ? ` · ${usage(t.key)} catatan` : ''}</summary><textarea data-f="template" rows="5" placeholder="Satu label per baris, mis. Definisi:">${esc(t.template)}</textarea></details>
          </div>`).join('')}
          <div class="row"><button type="button" class="btn small ghost" id="tx-add-type">＋ Jenis baru</button></div>
        </section>
        <section>
          <h4>Stase</h4>
          <p class="hint"><b>Rutin AI</b>: stase ikut giliran Auto updates. <b>Fokus</b>: dapat giliran dua kali lebih sering (mis. stase yang sedang kamu jalani). Mengganti nama stase ikut mengubah catatan yang memakainya.</p>
          ${work.stase.map((x, i) => `<div class="tx-row" data-kind="stase" data-i="${i}">
            <input class="grow" data-f="name" value="${esc(x.name)}" maxlength="40" aria-label="Nama stase">
            <label class="tx-check"><input type="checkbox" data-f="rutin" ${x.rutin ? 'checked' : ''}> Rutin AI</label>
            <label class="tx-check"><input type="checkbox" data-f="fokus" ${x.fokus ? 'checked' : ''}> Fokus</label>
            <span class="tx-btns"><button type="button" class="iconbtn" data-mv="-1" aria-label="Naikkan">${icon('up')}</button><button type="button" class="iconbtn" data-mv="1" aria-label="Turunkan">${icon('down')}</button><button type="button" class="iconbtn" data-del aria-label="Hapus stase">${icon('trash')}</button></span>
            ${x.orig && staseUse(x.orig) ? `<small class="tx-use">${staseUse(x.orig)} catatan</small>` : ''}
          </div>`).join('')}
          ${orphan.length ? `<p class="hint">Stase di catatanmu yang belum ada di daftar: ${orphan.map((o) => `<button type="button" class="linkbtn" data-orphan="${esc(o)}">＋ ${esc(o)}</button>`).join(' ')}</p>` : ''}
          <div class="row"><button type="button" class="btn small ghost" id="tx-add-stase">＋ Stase baru</button></div>
        </section>
        <section>
          <div class="row"><button type="button" class="btn ghost danger" id="tx-reset">Kembalikan bawaan</button></div>
        </section>
      </div>`;
  };
  draw();
  const list = (kind) => (kind === 'type' ? work.types : work.stase);
  root.addEventListener('input', (e) => {
    const row = e.target.closest('.tx-row');
    const f = e.target.dataset.f;
    if (!row || !f) return;
    const item = list(row.dataset.kind)[+row.dataset.i];
    if (f === 'show') item.hidden = !e.target.checked;
    else if (e.target.type === 'checkbox') item[f] = e.target.checked;
    else item[f] = e.target.value;
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const row = b.closest('.tx-row');
    if (row && b.dataset.mv) {
      const arr = list(row.dataset.kind); const i = +row.dataset.i; const j = i + +b.dataset.mv;
      if (j < 0 || j >= arr.length) return;
      [arr[i], arr[j]] = [arr[j], arr[i]];
      draw();
    } else if (row && b.hasAttribute('data-del')) {
      const arr = list(row.dataset.kind);
      arr.splice(+row.dataset.i, 1);
      draw();
    } else if (b.id === 'tx-add-type') {
      work.types.push({ key: 'j-' + uid().slice(-6), label: 'Jenis baru', icon: '🗂️', template: '', hidden: false });
      draw();
    } else if (b.id === 'tx-add-stase') {
      work.stase.push({ name: '', rutin: false, fokus: false });
      draw();
      [...root.querySelectorAll('.tx-row[data-kind="stase"] input[data-f="name"]')].at(-1)?.focus();
    } else if (b.dataset.orphan) {
      work.stase.push({ name: b.dataset.orphan, orig: b.dataset.orphan, rutin: false, fokus: false });
      orphan.splice(orphan.indexOf(b.dataset.orphan), 1);
      draw();
    } else if (b.id === 'tx-reset') {
      const d = defaultTaxonomy();
      work.types = d.types;
      work.stase = d.stase.map((x) => ({ ...x, orig: x.name }));
      draw();
      toast('Bawaan dipulihkan. Tekan Simpan untuk menerapkan.');
    } else if (b.id === 'tx-save') {
      const names = work.stase.map((x) => x.name.trim());
      if (names.some((x) => !x)) { toast('Nama stase tidak boleh kosong'); return; }
      if (new Set(names.map((x) => x.toLowerCase())).size !== names.length) { toast('Ada nama stase yang sama'); return; }
      if (work.types.some((t) => !t.label.trim())) { toast('Nama jenis tidak boleh kosong'); return; }
      const removedTypes = base.types.filter((t) => !work.types.some((x) => x.key === t.key)).map((t) => t.key);
      const renamed = work.stase.filter((x) => x.orig && x.orig !== x.name.trim());
      const affected = [...state.notes.values()].filter((n) => removedTypes.includes(n.type) || renamed.some((x) => x.orig === n.stase));
      b.disabled = true;
      try {
        for (const n of affected) {
          if (removedTypes.includes(n.type)) n.type = 'bebas';
          const rn = renamed.find((x) => x.orig === n.stase);
          if (rn) n.stase = rn.name.trim();
          touch(n);
          const { mediaIds, ...stored } = n;
          await db.saveNote(stored);
          indexNote(n);
        }
        if (affected.length) scheduleSync();
        const cfg = {
          updated: 0,
          types: work.types.map((t) => ({ key: t.key, label: t.label.trim(), icon: t.icon.trim() || '📝', template: t.template, hidden: t.key === 'bebas' ? false : !!t.hidden })),
          stase: work.stase.map((x) => ({ name: x.name.trim(), rutin: !!x.rutin, fokus: !!x.fokus })),
          rutinAktif: state.taxonomy?.rutinAktif !== false,
        };
        const where = await saveTaxonomy(cfg);
        toast(where === 'repo' ? 'Disimpan dan dikirim ke rutin AI' : where === 'offline' ? 'Disimpan di perangkat ini; dikirim ke repo saat online' : 'Disimpan di perangkat ini (isi token GitHub agar rutin AI ikut memakai daftar ini)', 5000);
        if (affected.length) toast(`${affected.length} catatan ikut diperbarui`, 4000);
        location.hash = '#/ai';
      } catch (err) {
        b.disabled = false;
        toast('Gagal menyimpan ke repo: ' + (err?.message || err) + '. Perubahan tetap tersimpan di perangkat ini.', 6000);
      }
    }
  });
}

// ---------- Sinkronisasi Google Drive ----------

let syncing = false;
let syncTimer = null;

async function addTombstone(id) {
  const list = (await db.getMeta('tombstones')) || [];
  list.push({ id, at: Date.now() });
  await db.setMeta('tombstones', list);
}

async function reloadAll() {
  state.notes.clear();
  state.mediaMeta.clear();
  state.index = new SearchIndex();
  await loadAll();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(), 4000);
}

async function updateSyncBadge(status) {
  const btn = $('#syncbtn');
  if (!btn) return;
  const enabled = await db.getMeta('syncEnabled');
  btn.classList.toggle('hidden', !enabled);
  if (!enabled) return;
  if (!status) status = (await sync.getToken()) ? 'ok' : 'pending';
  btn.dataset.status = status;
  btn.title = { ok: 'Sinkron', busy: 'Sedang sinkron…', pending: 'Ketuk untuk sinkron', error: 'Sinkron gagal, ketuk untuk coba lagi' }[status];
}

async function runSync({ manual = false } = {}) {
  if (syncing || !(await db.getMeta('syncEnabled'))) return;
  if (state.editor) { if (manual) toast('Simpan catatan dulu, lalu sinkron.'); else scheduleSync(); return; }
  if (!navigator.onLine) { if (manual) toast('Tidak ada internet. Sinkron otomatis saat online lagi.'); return; }
  if (!(await sync.getToken())) {
    await updateSyncBadge('pending');
    if (manual) { await db.setMeta('syncAfterAuth', true); await sync.startAuth(); }
    return;
  }
  syncing = true;
  await updateSyncBadge('busy');
  try {
    const st = await sync.syncNow((t) => { if (manual && t) toast(t, 60000); });
    if (st.secrets) {
      if (await getGhToken()) { checkFeed(); syncTaxonomy().catch(() => {}); }
      if (location.hash === '#/ai' && !state.editor) renderAi();
      if (tanyaOpen() && !state.tanyaBusy) renderTanya();
    }
    if (st.down || st.deleted) {
      await reloadAll();
      if (!state.editor && !document.querySelector('.docviewer')) route();
    }
    await updateSyncBadge('ok');
    if (manual) {
      const parts = [];
      if (st.up) parts.push(`${st.up} terkirim`);
      if (st.down) parts.push(`${st.down} diterima`);
      if (st.deleted) parts.push(`${st.deleted} dihapus`);
      toast(parts.length ? 'Sinkron selesai: ' + parts.join(', ') : 'Sudah sinkron');
    }
    if (location.hash === '#/pengaturan' && !state.editor) renderSettings();
  } catch (e) {
    console.error(e);
    if (e instanceof sync.AuthError) {
      await updateSyncBadge('pending');
      if (manual) { await db.setMeta('syncAfterAuth', true); await sync.startAuth(); }
    } else {
      await updateSyncBadge('error');
      if (manual) toast('Sinkron gagal: ' + (e?.message || e), 6000);
    }
  } finally {
    syncing = false;
  }
}

async function syncSectionHtml() {
  const clientId = await sync.getClientId();
  const enabled = await db.getMeta('syncEnabled');
  const key = await sync.getKey();
  const token = await sync.getToken();
  const last = await db.getMeta('lastSync');
  let inner;
  if (!clientId) {
    inner = `
      <p>Agar catatan di iPhone dan laptop otomatis sama, sambungkan ke Google Drive. Isinya dienkripsi dengan kata sandimu sebelum diunggah.</p>
      <p>Langkah awal: tempel <b>Client ID Google</b> dari panduan Claude.</p>
      <div class="row"><input id="g-client" class="field" placeholder="xxxx.apps.googleusercontent.com" autocapitalize="off" spellcheck="false"><button class="btn" id="g-client-save">Simpan</button></div>`;
  } else if (enabled && key) {
    inner = `
      <p>Tersambung ke Google Drive. Terakhir sinkron: <b>${last ? new Date(last).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : 'belum pernah'}</b>.</p>
      <p>Sinkron berjalan otomatis saat aplikasi dibuka dan setelah kamu menyimpan. Jika login Google sudah kedaluwarsa (setiap sekitar 1 jam), ketuk tombol di bawah atau ikon ⟳ di atas.</p>
      <div class="row"><button class="btn" id="g-sync">⟳ Sinkron sekarang</button><button class="btn ghost" id="g-off">Putuskan</button></div>`;
  } else if (!token) {
    inner = `
      <p>Sambungkan ke Google Drive agar catatan, foto, dan dokumen sama di semua perangkat. Data disimpan di folder aplikasi tersembunyi di Drive-mu, terenkripsi.</p>
      <div class="row"><button class="btn" id="g-connect">Hubungkan Google Drive</button></div>
      <details><summary>Ganti Client ID</summary><div class="row"><input id="g-client" class="field" value="${esc(clientId)}" autocapitalize="off" spellcheck="false"><button class="btn ghost" id="g-client-save">Simpan</button></div></details>`;
  } else {
    let hasRemote = null;
    try { hasRemote = await sync.remoteHasPassword(token); } catch (e) { hasRemote = null; }
    inner = hasRemote === null
      ? `<p>Google Drive tidak bisa dihubungi. Periksa internet lalu buka halaman ini lagi.</p>`
      : hasRemote
        ? `<p>Drive ini sudah dipakai perangkat lain. Masukkan <b>kata sandi sinkron</b> yang kamu buat di sana.</p>
           <div class="row"><input id="g-pass" class="field" type="password" placeholder="Kata sandi sinkron" autocomplete="current-password"><button class="btn" id="g-pass-save">Sambungkan</button></div>`
        : `<p>Buat <b>kata sandi sinkron</b> (minimal 8 karakter). Kata sandi ini mengenkripsi catatanmu di Drive dan diperlukan saat menyambungkan perangkat lain. Jika lupa, data di Drive tidak bisa dibuka, tapi data di perangkat tetap aman.</p>
           <div class="row"><input id="g-pass" class="field" type="password" placeholder="Kata sandi baru" autocomplete="new-password"><input id="g-pass2" class="field" type="password" placeholder="Ulangi kata sandi" autocomplete="new-password"><button class="btn" id="g-pass-save">Buat & sinkron</button></div>`;
  }
  return `<section class="sync"><h4>Sinkron iPhone & Laptop (Google Drive)</h4>${inner}<p class="sync-status" id="g-status"></p></section>`;
}

function bindSyncSection() {
  const status = (t) => { const el = $('#g-status'); if (el) el.textContent = t; };
  $('#g-client-save') && ($('#g-client-save').onclick = async () => {
    const v = $('#g-client').value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(v)) { toast('Client ID biasanya berakhiran .apps.googleusercontent.com'); return; }
    await db.setMeta('gClientId', v);
    renderSettings();
  });
  $('#g-connect') && ($('#g-connect').onclick = () => sync.startAuth().catch((e) => toast(e.message)));
  $('#g-sync') && ($('#g-sync').onclick = () => runSync({ manual: true }));
  $('#g-off') && ($('#g-off').onclick = async () => {
    if (!confirm('Putuskan sinkronisasi di perangkat ini? Catatan di perangkat dan di Drive tetap ada.')) return;
    await sync.disconnect();
    await updateSyncBadge();
    renderSettings();
  });
  $('#g-pass-save') && ($('#g-pass-save').onclick = async () => {
    const pass = $('#g-pass').value;
    const pass2 = $('#g-pass2');
    if (pass.length < 8) { toast('Kata sandi minimal 8 karakter'); return; }
    if (pass2 && pass2.value !== pass) { toast('Kedua kata sandi tidak sama'); return; }
    const btn = $('#g-pass-save');
    btn.disabled = true;
    status('Menyiapkan enkripsi…');
    try {
      const token = await sync.getToken();
      if (!token) throw new sync.AuthError('Login Google kedaluwarsa');
      await sync.setupPassword(token, pass);
      await db.setMeta('syncEnabled', true);
      await updateSyncBadge();
      status('');
      await runSync({ manual: true });
      renderSettings();
    } catch (e) {
      status('');
      btn.disabled = false;
      if (e instanceof sync.AuthError) { toast('Login Google kedaluwarsa, hubungkan lagi.'); renderSettings(); }
      else toast(e?.message || String(e), 5000);
    }
  });
}

function updateOnline() {
  $('#net').textContent = navigator.onLine ? '' : 'offline';
  $('#net').classList.toggle('hidden', navigator.onLine);
}

// Keyboard iPhone menutupi elemen fixed di bawah; tombol mode dinaikkan setinggi keyboard.
function trackKeyboard() {
  const appbarH = () => document.documentElement.style.setProperty('--appbar-h', ($('.appbar')?.offsetHeight || 56) + 'px');
  appbarH();
  window.addEventListener('resize', appbarH);
  const vv = window.visualViewport;
  if (!vv) return;
  const set = () => document.documentElement.style.setProperty('--kb', Math.max(0, window.innerHeight - vv.height - vv.offsetTop) + 'px');
  vv.addEventListener('resize', set);
  vv.addEventListener('scroll', set);
  set();
}

// ---------- Pembaruan aplikasi ----------
// Service worker baru langsung mengambil alih (skipWaiting + clients.claim). Saat itu terjadi, tampilkan ajakan memuat ulang
// agar versi baru terpakai tanpa harus menutup-buka aplikasi dua kali. Tidak memuat ulang otomatis supaya tulisan tidak hilang.
function watchForUpdates() {
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller; // pemasangan pertama kali bukan "pembaruan"
  sw.register('sw.js').then((reg) => {
    // Aplikasi di iPhone sering dilanjutkan, bukan dibuka ulang; periksa pembaruan setiap kali kembali tampil.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  sw.addEventListener('controllerchange', () => { if (hadController) showUpdateBanner(); });
}

function showUpdateBanner() {
  if ($('#updbar')) return;
  const bar = document.createElement('div');
  bar.id = 'updbar';
  bar.className = 'updbar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>Versi baru tersedia.</span><button type="button" class="btn small" data-act="reload">Muat ulang</button><button type="button" class="iconbtn" data-act="later" aria-label="Nanti saja" title="Nanti saja">${icon('x')}</button>`;
  bar.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'later') bar.remove();
    if (act !== 'reload') return;
    // Tulisan di editor disimpan dulu agar tidak hilang saat memuat ulang.
    if (state.editor?.dirty && $('#e-body') && !(await saveEditor(false))) return;
    state.editor = null;
    location.reload();
  });
  document.body.appendChild(bar);
}

async function start() {
  trackKeyboard();
  let authResult = null;
  try {
    authResult = await sync.handleAuthRedirect();
  } catch (e) {
    authResult = 'Login Google gagal: ' + (e?.message || e);
  }
  try {
    const tax = await db.getMeta('taxonomy');
    if (tax) applyTaxonomy(tax);
    await loadAll();
  } catch (e) {
    view().innerHTML = `<div class="empty"><h2>Penyimpanan Tidak Bisa Dibuka</h2><p>${esc(e?.message || e)}. Jika memakai mode Private di Safari, buka di tab biasa.</p></div>`;
    return;
  }
  window.addEventListener('hashchange', route);
  tanyaBubble();
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();
  route();
  await updateSyncBadge();
  $('#syncbtn').onclick = () => runSync({ manual: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { runSync(); checkFeed(); } });
  window.addEventListener('online', () => { runSync(); checkFeed(); });
  checkFeed();
  syncTaxonomy().catch((e) => console.warn('Jenis & stase', e));
  updateAiBadge();
  setInterval(() => document.visibilityState === 'visible' && checkFeed(), 30 * 60 * 1000);
  if (authResult === 'ok') {
    if (await db.getMeta('syncAfterAuth')) {
      await db.setMeta('syncAfterAuth', false);
      runSync({ manual: true });
    } else {
      toast('Google Drive tersambung');
    }
  } else if (authResult) {
    toast(authResult, 6000);
  } else {
    runSync();
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    watchForUpdates();
  }
}

start();
