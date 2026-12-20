// Teks & tampilan isi catatan: sorotan, bagian, Inti 30 Detik, "Sudah paham", lipat bagian.
import { normalize } from './search.js';
import { splitBlocks } from './table.js';
import { icon } from './icons.js';
import { $, IMG_LINE, TYPES, esc, plainBody, view } from './core.js';
import { jumpToSection } from './note.js';
import { pendek } from './kuis.js';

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
        html += `<figure class="inline-img" data-mid="${esc(img[2])}"><span class="img-ph">${icon('image')}</span>${img[1].trim() ? `<figcaption>${inlineHtml(img[1], terms)}</figcaption>` : ''}</figure>`;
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
export {
  decoratePaham,
  docTextHtml,
  headingKey,
  headingOf,
  highlight,
  inlineHtml,
  intiHtml,
  judulEYD,
  kalimatPertama,
  loadFolds,
  pageUnit,
  pointLine,
  renderBody,
  saveFolds,
  sectionsOf,
  snippet,
  stripFormat,
  visibleBody,
};
