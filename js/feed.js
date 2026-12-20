// Auto updates: impor feed dan revisi.
import { db } from './db.js';
import * as github from './github.js';
import { $, IMG_REF_G, TYPES, applyTaxonomy, defaultTaxonomy, esc, fmtDate, indexNote, objUrl, state, toast, touch } from './core.js';
import { renderHome } from './home.js';
import { closeSheet, openSheet, renderNote } from './note.js';
import { processImage } from './editor.js';
import { TAX_FILE, getGhToken, updateAiBadge } from './ai.js';
import { scheduleSync } from './syncui.js';
import { route } from './router.js';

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
export {
  MINE_HEAD,
  bindFeedSection,
  bindRevisionBanner,
  checkFeed,
  feedRev,
  feedSectionHtml,
  hasFreshNotes,
  isFreshNote,
  migrateFeedTag,
  revisionBannerHtml,
  showRevisionPreview,
};
