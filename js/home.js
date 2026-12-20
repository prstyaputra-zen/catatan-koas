// Beranda dan hasil pencarian.
import { db } from './db.js';
import { icon } from './icons.js';
import { $, KIND_ICON, STASE, TYPES, currentMedia, docHit, esc, fmtDate, hasTerm, objUrl, releaseUrls, state, typeIcon, view, visibleTypes } from './core.js';
import { highlight, judulEYD, sectionsOf, snippet, visibleBody } from './render.js';
import { harianBannerHtml } from './latihan.js';
import { quickBannerHtml } from './quick.js';
import { loadDemo } from './settings.js';
import { hasFreshNotes, isFreshNote } from './feed.js';

// ---------- Tampilan: beranda & pencarian ----------

function renderHome() {
  releaseUrls();
  view().innerHTML = `
    <div class="searchbar">
      <div class="searchbox">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2a8 8 0 0 1 6.32 12.9l5.39 5.4-1.41 1.4-5.4-5.39A8 8 0 1 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"/></svg>
        <input id="q" type="search" placeholder="Cari: dm, nyeri dada, metformin…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" value="${esc(state.query)}">
        <button id="clearq" class="iconbtn ${state.query ? '' : 'hidden'}" aria-label="Hapus pencarian">${icon('x')}</button>
      </div>
      <div class="filters">
        ${hasFreshNotes() ? `<button class="chip fresh-chip ${state.filterFresh ? 'on' : ''}" data-fresh>${icon('sparkles')} Auto updates${state.feedUnread.size ? ` <b class="dot-count">${state.feedUnread.size}</b>` : ''}</button>` : ''}
        <button class="chip ${state.filterType === '' ? 'on' : ''}" data-type="">Semua</button>
        ${visibleTypes(state.filterType).map(([k, t]) => `<button class="chip ${state.filterType === k ? 'on' : ''}" data-type="${k}">${typeIcon(k)} ${esc(t.label)}</button>`).join('')}
        <select id="stasefilter" class="chip ${state.filterStase ? 'on' : ''}" aria-label="Filter stase">
          <option value="">Semua stase</option>
          ${allStase().map((s) => `<option ${s === state.filterStase ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="results" class="results"></div>
    <a href="#/cepat/baru" class="fab quick-fab" aria-label="Catatan cepat" title="Catatan cepat">${icon('zap')}</a>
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
        <div class="big">${icon('stethoscope')}</div>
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
        <div class="card-top">${n.quick ? `<span class="badge t-cepat">${icon('zap')} Catatan cepat</span>` : `<span class="badge t-${n.type}">${typeIcon(n.type)} ${esc(t.label)}</span>`}${n.stase ? `<span class="badge">${esc(n.stase)}</span>` : ''}${n.pinned ? `<span class="pin" aria-label="Disematkan">${icon('pin')}</span>` : ''}</div>
        <h3>${highlight(n.title ? judulEYD(n.title) : '(tanpa judul)', terms)}</h3>
        ${secHitsHtml(n, terms) || `<p class="snip">${snippet(visibleBody(n.body, n.type), terms)}</p>`}
        ${matchedMedia ? `<p class="snip media-hit">${KIND_ICON[matchedMedia.kind]} ${highlight(matchedMedia.caption || matchedMedia.name, terms)}</p>` : ''}
        ${dh ? `<p class="snip media-hit doc-hit"><b>${KIND_ICON.doc} ${esc(dh.m.name)}${dh.m.pageCount ? ` · hal. ${dh.page + 1}` : ''}</b> ${snippet(dh.m.docPages[dh.page], terms, 120)}</p>` : ''}
        <div class="card-foot">
          ${n.tags.slice(0, 4).map((x) => `<span class="tag">#${highlight(x, terms)}</span>`).join('')}
          <span class="spacer"></span>
          ${['image', 'video', 'audio', 'doc'].filter((k) => counts[k]).map((k) => `<span class="cnt">${KIND_ICON[k]} ${counts[k]}</span>`).join('')}
          <span>${fmtDate(n.updated)}</span>
        </div>
      </div>
      ${firstImg ? `<img class="thumb" alt="" data-thumb="${firstImg.id}">` : ''}
    </a>`;
}
export {
  allStase,
  cardHtml,
  renderHome,
  renderResults,
};
