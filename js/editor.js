// Editor catatan: pilih jenis, gambar & tabel di teks, format, daftar bertingkat, lampiran, simpan.
import { db } from './db.js';
import { convertTabRuns, fromCsv, fromDelimited, looksTabular, readXlsx, tableAt, tablesFromHtml, toMarkdown } from './table.js';
import { icon } from './icons.js';
import { DOC_ACCEPT, DOC_LABEL, docTypeOf, extractDocument } from './docs.js';
import { $, KIND_ICON, TYPES, esc, fmtDate, fmtSize, indexNote, inlineImageIds, objUrl, releaseUrls, state, toast, touch, typeIcon, uid, view, visibleTypes } from './core.js';
import { pageUnit } from './render.js';
import { allStase } from './home.js';
import { bindModeBar, cropImage, modeBarHtml, restoreEditAnchor } from './note.js';
import { appendPasteBody } from './tempel.js';
import { slideText } from './paste.js';
import { bindQuickAutosave, quickTitle } from './quick.js';
import { requestPersistence } from './settings.js';
import { scheduleSync } from './syncui.js';

// ---------- Tampilan: pilih jenis & editor ----------

function renderNewPicker() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Catatan baru</span></div>
    <div class="picker">
      ${visibleTypes().map(([k, t]) => `<a class="pick" href="#/baru/${k}"><span class="big">${typeIcon(k)}</span><b>${esc(t.label)}</b><small>${esc(pickHint(k))}</small></a>`).join('')}
      <a class="pick pick-claude" href="#/tempel"><span class="big">${icon('sparkles')}</span><b>Tempel dari AI</b><small>Jawaban Claude, ChatGPT, atau Gemini jadi catatan baru atau tambahan catatan</small></a>
    </div>`;
}

function pickHint(k) {
  return { kasus: 'Pasien yang kamu temui', topik: 'Penyakit atau materi', obat: 'Dosis, indikasi, efek samping', prosedur: 'Langkah tindakan', bebas: 'Tanpa template' }[k]
    || (TYPES[k]?.template || '').split('\n').filter((l) => l.trim()).slice(0, 3).join(' · ').replace(/:/g, '') || 'Jenis buatanmu';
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
        <button class="iconbtn" data-act="cancel" aria-label="Batal">${icon('x')}</button>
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
    grid.innerHTML = `<thead><tr><th></th>${rows[0].map((_, c) => `<th><button type="button" class="tbl-x" data-delcol="${c}" aria-label="Hapus kolom ${c + 1}" ${cols < 2 ? 'disabled' : ''}>${icon('x')}</button></th>`).join('')}</tr></thead>
      <tbody>${rows.map((r, ri) => `<tr class="${ri === 0 ? 'tbl-head' : ''}"><th><button type="button" class="tbl-x" data-delrow="${ri}" aria-label="Hapus baris ${ri + 1}" ${rows.length < 2 ? 'disabled' : ''}>${icon('x')}</button></th>${r.map((c, ci) => `<td><input data-r="${ri}" data-c="${ci}" value="${esc(c)}" ${ri === 0 ? 'placeholder="Judul"' : ''} autocomplete="off"></td>`).join('')}</tr>`).join('')}</tbody>`;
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
      const slide = paste.images[+n]?.slide;
      if (!im && slide !== undefined) return slideText(slide, cap);
      if (!im) return cap ? `[Gambar tidak terbaca: ${cap}]` : '[Gambar tidak terbaca]';
      const mid = uid();
      media.push({ id: mid, noteId: note.id, kind: 'image', name: im.name, mime: im.blob.type || 'image/png', size: im.blob.size, caption: '', blob: im.blob, thumb: im.thumb, created: Date.now(), isNew: true });
      return `![${cap}](img:${mid})`;
    });
  }
  if (paste?.attachments) media.push(...paste.attachments.map((m) => ({ ...m, noteId: note.id })));

  view().innerHTML = `
    <div class="topbar">
      <button class="iconbtn" id="cancel" aria-label="Batal" title="Batal">${icon('x')}</button>
      <span class="grow title">${quick ? 'Catatan cepat' : existing ? 'Ubah catatan' : draft ? 'Periksa hasil tempel' : 'Catatan baru'}</span>
      ${quick ? '<span class="autosave muted" id="autosave" aria-live="polite"></span>' : ''}
      <button class="btn small" id="save">${quick ? 'Selesai' : 'Simpan'}</button>
    </div>
    <form class="editor ${quick ? 'quick-editor' : ''}" onsubmit="return false">
      <div class="row ${quick ? 'hidden' : ''}">
        <select id="e-type" aria-label="Jenis">${visibleTypes(note.type).map(([k, t]) => `<option value="${k}" ${k === note.type ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
        <input id="e-stase" list="stase-list" placeholder="Stase" value="${esc(note.stase)}" aria-label="Stase">
        <datalist id="stase-list">${allStase().map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
      </div>
      <input id="e-title" class="title-input ${quick ? 'hidden' : ''}" placeholder="Judul (mis. STEMI anterior, Metformin)" value="${esc(note.title)}">
      <input id="e-tags" class="${quick ? 'hidden' : ''}" placeholder="Tag, pisahkan dengan koma (mis. kardio, ugd)" value="${esc(note.tags.join(', '))}" autocapitalize="off">
      <div class="body-tools">
        ${quick ? `<label class="btn small">${icon('camera')} Kamera<input type="file" id="f-camera" accept="image/*" capture="environment" hidden></label>` : ''}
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
        <label class="btn small ghost">${icon('image')} Gambar<input type="file" id="f-inline" accept="image/*" multiple hidden></label>
        <label class="btn small ghost">${icon('table')} Impor tabel Excel / CSV<input type="file" id="f-table" accept=".csv,.tsv,.xlsx,.xlsm,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label>
      </div>
      <textarea id="e-body" aria-label="Isi catatan" placeholder="${quick ? 'Tulis cepat apa saja… Nanti bisa dipindahkan atau ditambahkan ke catatan yang sudah ada.' : 'Tulis catatan… Baris &#39;## Judul&#39; atau &#39;Label:&#39; menjadi bagian yang bisa dilipat. [[Judul catatan lain]] untuk menautkan.'}">${esc(note.body)}</textarea>
      ${note.type === 'kasus' ? `<p class="hint hint-ic">${icon('lock')} <span>Jangan tulis nama, No. RM, NIK, atau alamat pasien. Gunakan inisial dan usia.</span></p>` : ''}
      ${note.feed ? `<p class="hint">Tulis tambahanmu di bagian <b>## Catatanku</b> agar tetap ada saat catatan ini direvisi. Editan di luar bagian itu akan ditanyakan dulu sebelum revisi dipasang. <button type="button" class="linkbtn" id="e-mine">＋ Bagian Catatanku</button></p>` : ''}
      <h4 class="section">Lampiran</h4>
      <div class="attach-actions">
        <label class="btn ghost">${icon('camera')} Foto / video<input type="file" id="f-visual" accept="image/*,video/*" multiple hidden></label>
        <button type="button" class="btn ghost" id="rec">${icon('mic')} Rekam suara</button>
        <label class="btn ghost">${icon('paperclip')} File audio<input type="file" id="f-audio" accept="audio/*" multiple hidden></label>
        <label class="btn ghost">${icon('filetext')} PDF / Word<input type="file" id="f-doc" accept="${DOC_ACCEPT}" multiple hidden></label>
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
  if (paste?.notice) toast(paste.notice, 9000);
  else if (paste) toast('Periksa dan rapikan dulu, lalu ketuk Simpan', 3500);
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
        ${m.kind === 'image' ? '<button type="button" class="linkbtn e-crop">Potong gambar</button>' : ''}
      </div>
      <button type="button" class="iconbtn e-del" aria-label="Hapus lampiran">${icon('trash')}</button>`;
    row.querySelector('input').oninput = (e) => { m.caption = e.target.value; m.dirty = true; state.editor.dirty = true; };
    const ins = row.querySelector('.e-inline');
    if (ins) ins.onclick = () => { insertIntoBody(`![${(m.caption || '').replace(/[\[\]]/g, '')}](img:${m.id})`); renderEditorMedia(); };
    const crop = row.querySelector('.e-crop');
    if (crop) crop.onclick = () => cropEditorImage(m.id);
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

// Potongan disimpan sebagai lampiran baru menggantikan yang lama (sinkron tidak mengunggah ulang isi lampiran ber-id sama).
async function cropEditorImage(id) {
  const ed = state.editor;
  const old = ed.media.find((m) => m.id === id);
  const src = old.blob || (await db.getMedia(id))?.blob;
  if (!src) { toast('Gambar belum tersedia di perangkat ini'); return; }
  if (old.annot && !confirm('Coretan di gambar ini akan hilang setelah dipotong. Lanjutkan?')) return;
  const next = await croppedMedia(old, src);
  const i = ed.media.findIndex((m) => m.id === id);
  if (!next || state.editor !== ed || i < 0) return;
  if (!ed.media[i].isNew) ed.removed.push(id);
  ed.media[i] = { ...next, caption: ed.media[i].caption, isNew: true };
  ed.dirty = true;
  const body = $('#e-body');
  body.value = body.value.replaceAll(`(img:${id})`, `(img:${next.id})`);
  body.dispatchEvent(new Event('input', { bubbles: true }));
  renderEditorMedia();
}

// Lampiran gambar baru berisi bagian yang dipilih dari src, atau null bila batal.
async function croppedMedia(old, src) {
  const cut = await cropImage(src, 'Potong gambar');
  if (!cut) return null;
  const { blob, thumb } = await processImage(cut);
  return { id: uid(), noteId: old.noteId, kind: 'image', name: old.name, mime: blob.type || 'image/jpeg', size: blob.size, caption: old.caption || '', blob, thumb, created: Date.now() };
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
export {
  buildDocMedia,
  croppedMedia,
  loadImage,
  olderVersions,
  processImage,
  renderEditor,
  renderNewPicker,
  resizeTo,
  saveEditor,
};
