// Detail catatan: daftar isi, rujukan, lipat bagian, mode Baca/Ubah, gambar di teks, catatan terkait.
import { db } from './db.js';
import { icon } from './icons.js';
import { $, TYPES, currentMedia, esc, fmtDate, indexNote, inlineImageIds, objUrl, releaseUrls, state, toast, touch, typeIcon, uid, view } from './core.js';
import { decoratePaham, headingKey, headingOf, highlight, intiHtml, judulEYD, loadFolds, renderBody, saveFolds } from './render.js';
import { docFigure, termsForQuery } from './docviewer.js';
import { annotatedImage } from './annot.js';
import { processImage, saveEditor, croppedMedia } from './editor.js';
import { bindRevisionBanner, revisionBannerHtml, showRevisionPreview } from './feed.js';
import { addTombstone, scheduleSync } from './syncui.js';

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
      <span class="grow crumb">${esc(n.title ? judulEYD(n.title) : '(tanpa judul)')}</span>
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
        <div class="nh-badges">
          <span class="badge t-${n.type}">${typeIcon(n.type)} ${esc(t.label)}</span>
          ${n.stase ? `<span class="badge">${esc(n.stase)}</span>` : ''}
        </div>
        <h1>${highlight(n.title ? judulEYD(n.title) : '(tanpa judul)', terms)}</h1>
        ${n.tags.length ? `<div class="nh-tags">${n.tags.map((x) => `<a class="tag" href="#/cari/${encodeURIComponent(x)}">#${esc(x)}</a>`).join('')}</div>` : ''}
        <p class="nh-date">Diubah ${fmtDate(n.updated)}, dibuat ${fmtDate(n.created)}</p>
      </header>
      ${n.id.startsWith('ilmu-') ? `<p class="fresh-note">${icon('sparkles')} Dirangkum otomatis oleh Claude dari sumber di kartu Rujukan. Cocokkan dengan sumber aslinya sebelum dipakai untuk pasien.</p>` : ''}
      ${revisionBannerHtml(n)}
      ${intiHtml(n, terms)}
      <nav class="bab-chips hidden" id="bab-chips" aria-label="Lompat ke bagian"></nav>
      <div class="paham-bar hidden" id="paham-bar"><span></span><div class="batang" aria-hidden="true"><i></i></div></div>
      <button type="button" class="saklar" id="saklar" aria-pressed="false">${icon('eyeoff')}<span class="grow">Mode tutup jawaban<small>Isi disamarkan, ketuk untuk membuka</small></span><span class="pil" aria-hidden="true"></span></button>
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
    else el.innerHTML = `<div class="audio-row">${icon('mic')}<audio src="${url}" controls preload="metadata"></audio></div>${cap}`;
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
    if (sk) { sk.setAttribute('aria-pressed', String(on)); }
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

// Memotong gambar yang sudah tersimpan di catatan; hasilnya menggantikan gambar lama di tempat yang sama.
async function cropNoteImage(note, mid) {
  const old = await db.getMedia(mid);
  if (!old?.blob) { toast('Gambar belum tersedia di perangkat ini'); return; }
  const next = await croppedMedia(old, old.blob);
  if (!next || !confirm(`Ganti gambar ini dengan hasil potongan? Gambar utuhnya${old.annot ? ' dan coretannya' : ''} dihapus.`)) return;
  const { mediaIds, ...stored } = note;
  stored.body = note.body.replaceAll(`(img:${mid})`, `(img:${next.id})`);
  touch(stored);
  try {
    await db.saveNote(stored, [next], [], [mid]);
  } catch (e) {
    toast('Gagal menyimpan potongan: ' + (e?.name === 'QuotaExceededError' ? 'memori penuh' : e?.message || e), 6000);
    return;
  }
  const { blob, thumb, ...meta } = next;
  state.mediaMeta.delete(mid);
  state.mediaMeta.set(next.id, meta);
  Object.assign(note, stored, { mediaIds: mediaIds.map((id) => (id === mid ? next.id : id)) });
  state.notes.set(note.id, note);
  indexNote(note);
  scheduleSync();
  if (location.hash.startsWith('#/catatan/' + note.id)) {
    const y = window.scrollY;
    await renderNote(note.id);
    window.scrollTo(0, y);
  }
  toast('Potongan disimpan');
}

// Memotong gambar: seret untuk memilih bagian. Mengembalikan Blob JPEG atau null bila batal.
function cropImage(blob, title = 'Pilih bagian gambar') {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const ov = document.createElement('div');
    ov.className = 'cropper';
    ov.innerHTML = `
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">${icon('x')}</button><span class="grow title">${esc(title)}</span><button class="btn small" data-act="ok">Simpan</button></div>
      <p class="hint">Seret di gambar untuk memilih bagian yang ingin disimpan.</p>
      <div class="crop-stage"><img src="${url}" alt="" draggable="false"><div class="crop-box"></div></div>
      <div class="row"><button type="button" class="btn small ghost" data-act="all">Seluruh gambar</button></div>`;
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
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">${icon('x')}</button><span class="grow title">${esc(title)}</span><button class="btn small" data-act="ok">Simpan</button></div>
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
  return `<h4 class="section">Catatan terkait</h4><div class="related">${scored.slice(0, 6).map(([o]) => `<a href="#/catatan/${o.id}">${typeIcon(o.type)} ${esc(o.title)}</a>`).join('')}</div>`;
}
export {
  bindModeBar,
  closeSheet,
  cropImage,
  cropNoteImage,
  hydrateInlineImages,
  jumpToSection,
  modeBarHtml,
  openSheet,
  pickImages,
  renderNote,
  restoreEditAnchor,
  saveImagesToNote,
  switchMode,
};
