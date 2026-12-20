// Inti aplikasi: versi, jenis & stase, state bersama, helper umum, indeks pencarian.
import { db } from './db.js';
import { SearchIndex, normalize } from './search.js';
import { migrateFeedTag } from './feed.js';
import { icon } from './icons.js';

const APP_VERSION = '0.38.0';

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

// Ikon jenis catatan: jenis bawaan memakai ikon garis; jenis buatan pengguna (atau bawaan yang ikonnya
// diganti di tab AI) tetap memakai emoji pilihannya.
const TYPE_SVG = { kasus: 'stethoscope', topik: 'library', obat: 'pill', prosedur: 'scissors', bebas: 'edit' };
function typeIcon(key, cls = '') {
  const t = TYPES[key] || TYPES.bebas;
  if (TYPE_SVG[key] && t.icon === BUILTIN_TYPES[key]?.icon) return icon(TYPE_SVG[key], cls);
  return `<span class="emo ${cls}" aria-hidden="true">${t.icon}</span>`;
}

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
  logs: new Map(),        // entri logbook koas (rekaman kind:'log' di store notes; ikut sinkron & backup, bukan catatan)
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

const KIND_ICON = { image: icon('image'), video: icon('video'), audio: icon('mic'), doc: icon('filetext') };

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
    if (n.kind === 'log') { state.logs.set(n.id, n); return; }
    n.mediaIds = media.filter((m) => m.noteId === n.id).sort((a, b) => a.created - b.created).map((m) => m.id);
    if (migrateFeedTag(n)) { const { mediaIds, ...stored } = n; db.saveNote(stored); }
    state.notes.set(n.id, n);
    indexNote(n);
  });
  state.feedUnread = new Set(((await db.getMeta('feedUnread')) || []).filter((id) => state.notes.has(id)));
  state.feedPending = new Map(Object.entries((await db.getMeta('feedPending')) || {}));
}
export {
  $,
  APP_VERSION,
  BUILTIN_TYPES,
  IMG_LINE,
  IMG_REF_G,
  KIND_ICON,
  STASE,
  TYPES,
  applyTaxonomy,
  currentMedia,
  defaultTaxonomy,
  docHit,
  esc,
  fmtDate,
  fmtSize,
  hasTerm,
  indexNote,
  inlineImageIds,
  loadAll,
  objUrl,
  pagesWithTerms,
  plainBody,
  releaseUrls,
  state,
  toast,
  touch,
  typeIcon,
  uid,
  view,
  visibleTypes,
};
