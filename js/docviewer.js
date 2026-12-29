// Dokumen di catatan: kartu, penampil PDF/Word/PowerPoint, versi, jadikan catatan.
import { db } from './db.js';
import { icon } from './icons.js';
import { normalize, tokenize } from './search.js';
import { DOC_ACCEPT, DOC_LABEL, closePdf, docTypeOf, extractDocImages, extractDocument, openPdf, pageMatchRects, renderPdfPageToBlob } from './docs.js';
import { esc, fmtDate, fmtSize, indexNote, objUrl, pagesWithTerms, state, toast, touch, uid } from './core.js';
import { docTextHtml, highlight, pageUnit } from './render.js';
import { cropImage, cropNoteImage, pickImages, renderNote, saveImagesToNote } from './note.js';
import { annotSvg, editAnnotation, fitImage } from './annot.js';
import { buildDocMedia, olderVersions } from './editor.js';
import { scheduleSync } from './syncui.js';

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
  if (m.docType === 'other') return 'Format ini (misalnya .doc, .ppt, .xls lama, atau Pages) tidak bisa dibaca aplikasi, jadi isinya tidak bisa dicari. Simpan ulang sebagai .docx, .pptx, .xlsx, atau PDF, lalu pakai “Simpan versi baru”.';
  if (m.docType === 'pdf') return 'PDF ini tidak memiliki teks yang bisa dibaca, biasanya karena hasil scan atau foto halaman, jadi isinya belum bisa dicari.';
  return 'Teks dokumen ini tidak terbaca, jadi isinya belum bisa dicari.';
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
      <button class="iconbtn" data-act="close" aria-label="Tutup">${icon('x')}</button>
      <div class="dv-title"><b>${esc(m.name)}</b><small>${DOC_LABEL[m.docType] || 'Dokumen'}${m.pageCount ? ` · ${m.pageCount} ${pageUnit(m)}` : ''} · ${fmtSize(m.size)}${isCurrent ? '' : ` · versi lama, ${fmtDate(m.created)}`}</small></div>
      ${m.docType === 'pdf' ? '<button class="iconbtn" data-act="zoomout" aria-label="Perkecil">−</button><button class="iconbtn" data-act="zoomin" aria-label="Perbesar">＋</button>' : ''}
    </div>
    <div class="dv-actions">
      <button class="btn small" data-act="open">${m.docType === 'docx' ? 'Edit di Word / Pages' : 'Buka di…'}</button>
      ${isCurrent ? '<label class="btn small ghost">Simpan versi baru<input type="file" hidden data-act="newver"></label>' : ''}
      ${hasText ? '<button class="btn small ghost" data-act="tonote">Jadikan catatan</button>' : ''}
      ${m.docType === 'pdf' ? `<button class="btn small ghost" data-act="grab">${icon('scissors')} Ambil gambar</button>` : ''}
      ${['docx', 'pptx', 'xlsx'].includes(m.docType) ? `<button class="btn small ghost" data-act="docimgs">${icon('image')} Gambar di dokumen</button>` : ''}
    </div>
    ${hasText ? '' : `<div class="dv-notext">${noTextReason(m)}${m.docType !== 'other' ? ' <button class="btn small ghost" data-act="reread">Baca ulang teks</button>' : ''}</div>`}
    ${hasText ? `<div class="dv-find">
      <input id="dv-q" type="search" placeholder="Cari di dokumen ini" value="${esc(query)}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      <span class="dv-count" id="dv-count"></span>
      <button class="iconbtn" data-act="prev" aria-label="Hasil sebelumnya">⌃</button>
      <button class="iconbtn" data-act="next" aria-label="Hasil berikutnya">⌄</button>
    </div>` : ''}
    <div class="dv-body"></div>
    ${older.length ? `<div class="dv-versions"><h4 class="section">Versi sebelumnya</h4>${older.map((v) => `<div class="dv-ver"><span>${fmtDate(v.created)} · ${fmtSize(v.size)}</span><button class="btn small ghost" data-ver="${v.id}">Buka</button></div>`).join('')}</div>` : ''}`;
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
    ${mid ? `<button type="button" class="btn small" data-act="annot">${icon('edit')} Coret & catatan</button>${note ? '<button type="button" class="btn small" data-act="crop">Potong gambar</button>' : ''}` : ''}<button class="iconbtn" aria-label="Tutup">${icon('x')}</button>`;
  fitImage(lb.querySelector('img'), '80vh');
  lb.onclick = async (e) => {
    lb.remove();
    if (e.target.closest('[data-act="annot"]')) await editAnnotation(note, mid);
    if (e.target.closest('[data-act="crop"]')) await cropNoteImage(note, mid);
  };
  document.body.appendChild(lb);
}
export {
  docFigure,
  openLightbox,
  termsForQuery,
};
