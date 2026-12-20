// Catatan cepat: kotak masuk, pindah ke catatan, rapikan dengan AI.
import { db } from './db.js';
import { tokenize } from './search.js';
import { icon } from './icons.js';
import * as tanya from './tanya.js';
import { $, IMG_LINE, IMG_REF_G, KIND_ICON, TYPES, currentMedia, esc, fmtDate, indexNote, inlineImageIds, objUrl, plainBody, releaseUrls, state, toast, touch, uid, view } from './core.js';
import { headingKey, headingOf, judulEYD, renderBody, stripFormat } from './render.js';
import { cardHtml } from './home.js';
import { closeSheet, hydrateInlineImages, openSheet } from './note.js';
import { saveEditor } from './editor.js';
import { MINE_HEAD } from './feed.js';
import { tanyaKeys } from './tanyaui.js';
import { addTombstone, scheduleSync } from './syncui.js';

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
  return `<a class="quick-banner" href="#/cepat"><span class="qb-ic" aria-hidden="true">${icon('zap')}</span><span class="grow"><b>${n} catatan cepat</b> belum dipindahkan</span><span aria-hidden="true">›</span></a>`;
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
      <span class="grow title">Catatan cepat</span>
      <a href="#/cepat/baru" class="btn small">＋ Tulis</a>
    </div>
    <p class="hint">Tulis cepat dulu, rapikan nanti. Buka catatan cepat untuk menambahkannya ke catatan yang sudah ada, menjadikannya catatan baru, atau merapikannya dengan AI.</p>
    <div id="results" class="results">
      ${list.length ? list.map((n) => cardHtml(n, null)).join('') : `<div class="empty small"><div class="big">${icon('zap')}</div><p>Kotak masuk kosong. Ketuk <b>＋ Tulis</b> atau tombol petir di beranda.</p></div>`}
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
      <span class="grow crumb">${esc(q.title || 'Catatan cepat')}</span>
      <a href="#/ubah/${q.id}" class="btn small ghost">${icon('edit')} Ubah</a>
    </div>
    <p class="muted small-meta">Ditulis ${new Date(q.created).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}${q.updated - q.created > 60000 ? ` · diubah ${fmtDate(q.updated)}` : ''}</p>
    ${blocks.length > 1 ? `<div class="qsel-bar"><span class="grow" id="qsel-count"></span><button type="button" class="linkbtn" id="qsel-all">Pilih semua</button><button type="button" class="linkbtn" id="qsel-none">Kosongkan</button></div>
    <p class="hint">Centang bagian yang mau dipindahkan. Bagian yang tidak dicentang tetap di sini, jadi satu catatan cepat bisa dibagi ke beberapa catatan.</p>` : ''}
    <div class="qblocks">
      ${blocks.map((b, i) => `<div class="qblock ${blocks.length > 1 ? '' : 'single'}">${blocks.length > 1 ? `<input type="checkbox" class="qcheck" data-i="${i}" checked aria-label="Pilih bagian ${i + 1}">` : ''}<div class="body">${renderBody(b, null, 'bebas')}</div></div>`).join('') || '<p class="muted">(belum ada teks)</p>'}
    </div>
    ${loose.length ? `<p class="hint">${loose.map((m) => `${KIND_ICON[m.kind]} ${esc(m.name || m.kind)}`).join(', ')} ikut pindah bila semua bagian dipindahkan.</p>` : ''}
    <div class="quick-actions">
      <button type="button" class="btn" id="q-add">${icon('plus')} Tambah ke catatan</button>
      <button type="button" class="btn ghost" id="q-new">${icon('filetext')} Jadikan catatan baru</button>
      <button type="button" class="btn ghost" id="q-ai">${icon('sparkles')} Rapikan dengan AI</button>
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
    ['Sebar ke bagian yang judulnya sama', mergeBySections],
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
    <label class="qpos-row qpos-ai"><input type="checkbox" id="qp-ai"><span>Rapikan dengan AI dulu, disesuaikan dengan bagian-bagian catatan ini (hasilnya ditampilkan sebelum dipindah)</span></label>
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
  box.innerHTML = '<p class="muted qai-wait">Sedang merapikan…</p>';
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
export {
  bindQuickAutosave,
  quickBannerHtml,
  quickTitle,
  renderQuick,
  renderQuickInbox,
};
