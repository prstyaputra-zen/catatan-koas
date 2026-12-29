// Tempel dari AI (Claude, ChatGPT, Gemini).
import { CLAUDE_PROMPT, parseClaude } from './paste.js';
import { icon } from './icons.js';
import { db } from './db.js';
import { closePdf, openPdf, renderPdfPageToBlob } from './docs.js';
import { $, TYPES, esc, releaseUrls, state, toast, view } from './core.js';
import { allStase } from './home.js';
import { buildDocMedia, loadImage, processImage } from './editor.js';
import { MINE_HEAD } from './feed.js';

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
  // PDF yang sudah menjadi lampiran catatan, dari catatan yang terakhir diubah.
  const pdfs = [...state.mediaMeta.values()].filter((m) => m.docType === 'pdf' && !m.supersededBy && state.notes.has(m.noteId))
    .sort((a, b) => state.notes.get(b.noteId).updated - state.notes.get(a.noteId).updated);
  view().innerHTML = `
    <div class="topbar"><a href="#/baru" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Tempel dari AI</span></div>
    <div class="paste">
      <ol class="steps">
        <li>Di Claude, ChatGPT, atau Gemini, ketuk <b>Salin</b> (Copy) di bawah jawaban yang ingin disimpan.</li>
        <li>Kembali ke sini dan tempel. Jawaban biasa tanpa format juga bisa; ulangi untuk jawaban berikutnya.</li>
        <li>Khusus Claude: kirim prompt ini di akhir obrolan supaya materinya tersalin utuh, rapi, dan gambarnya ikut. <button type="button" class="btn small ghost" id="copyprompt">${icon('copy')} Salin prompt</button></li>
      </ol>
      <label class="field"><span>Simpan ke</span>
        <select id="p-target">
          <option value="">Catatan baru</option>
          <optgroup label="Tambahkan ke catatan yang ada">${notes.map(opt).join('')}</optgroup>
        </select>
      </label>
      <p class="hint" id="p-target-hint"></p>
      <label class="field"><span>PDF presentasi untuk gambar slide (opsional)</span>
        <select id="p-pdf">
          <option value="">Tanpa PDF</option>
          ${pdfs.length ? `<optgroup label="Lampiran catatan">${pdfs.map((m) => `<option value="${esc(m.id)}">${esc(`${m.name} · ${state.notes.get(m.noteId).title || '(tanpa judul)'}`.slice(0, 90))}</option>`).join('')}</optgroup>` : ''}
        </select>
      </label>
      <div class="row"><label class="btn small ghost">${icon('upload')} Pilih file PDF<input type="file" id="p-pdf-file" accept=".pdf,application/pdf" hidden></label>
        <label class="hint hidden" id="p-pdf-keep"><input type="checkbox" id="p-pdf-attach"> Simpan juga PDF ini sebagai lampiran catatan</label></div>
      <p class="hint">Baris <b>![keterangan](slide:11)</b> di jawaban AI diganti gambar halaman 11 dari PDF ini. PDF hanya dibaca di perangkat.</p>
      <div class="row"><button type="button" class="btn" id="pastebtn">${icon('clipboard')} Tempel</button><span class="hint grow">atau tahan lalu pilih Tempel di kotak bawah</span></div>
      <textarea id="p-text" class="paste-box" placeholder="Tempel jawaban AI di sini…"></textarea>
      <div id="p-preview" class="paste-preview hidden"></div>
      <p class="hint">Periksa lagi isinya. Jawaban AI bisa keliru, cocokkan dengan guideline atau buku sebelum dipakai.</p>
      <button type="button" class="btn" id="p-next" disabled>Lanjut ke editor</button>
    </div>`;
  const box = $('#p-text');
  let parsed = null;
  let pdfFile = null; // PDF baru yang dipilih di sini (belum tersimpan di aplikasi)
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
    const slides = parsed.images.filter((im) => im.slide !== undefined).length;
    const svgs = parsed.images.length - slides;
    pv.innerHTML = `<div class="pv-title">${t.icon} ${esc(parsed.title || '(tanpa judul)')}</div>
      <div class="pv-meta">${esc(t.label)}${parsed.stase ? ' · ' + esc(parsed.stase) : ''} · ${parsed.tags.map((x) => '#' + esc(x)).join(' ')}</div>
      <div class="pv-meta">${parsed.body.split('\n').filter((l) => /:$/.test(l.trim())).length} bagian · ${parsed.sources.length} sumber${svgs ? ` · ${svgs} gambar` : ''}${slides ? ` · ${slides} gambar slide` : ''}</div>
      ${slides && !$('#p-pdf').value ? '<div class="pv-meta"><b>Pilih PDF presentasinya di atas agar gambar slide terpasang.</b></div>' : ''}`;
  };
  box.addEventListener('input', update);
  const pdfChanged = () => { $('#p-pdf-keep').classList.toggle('hidden', $('#p-pdf').value !== 'baru'); update(); };
  $('#p-pdf').addEventListener('change', pdfChanged);
  $('#p-pdf-file').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    pdfFile = f;
    const sel = $('#p-pdf');
    sel.querySelector('option[value="baru"]')?.remove();
    sel.options[0].insertAdjacentHTML('afterend', `<option value="baru">${esc(f.name)}</option>`);
    sel.value = 'baru';
    pdfChanged();
  };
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
    const n = target();
    const pdfId = $('#p-pdf').value;
    const attach = pdfId === 'baru' && $('#p-pdf-attach').checked;
    $('#p-next').disabled = true;
    try {
      if (draft.images.length) {
        toast('Membuat gambar…', 10000);
        const getPdf = !pdfId ? null : async () => (pdfId === 'baru' ? pdfFile : (await db.getMedia(pdfId))?.blob);
        const { media, notices } = await draftMedia(draft, getPdf);
        draft.inlineMedia = media;
        draft.notice = notices.join(' ');
      }
      if (attach) draft.attachments = [await buildDocMedia(pdfFile, 'pdf', null)];
    } catch (e) {
      console.error(e);
      toast('Gagal menyiapkan tempelan: ' + (e?.message || e), 6000);
      if (box.isConnected) $('#p-next').disabled = false;
      return;
    }
    if (!box.isConnected) return; // halaman ini sudah ditinggalkan selagi gambar dibuat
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

const SLIDE_WIDTH = 1600; // px; teks slide masih terbaca

// Merender setiap slide yang diminta satu per satu (hemat memori iPhone), masing-masing sekali.
// Mengembalikan { shots: Map(nomor -> { blob, thumb }), notices }.
async function renderSlides(slides, getPdf) {
  const shots = new Map();
  const asText = 'Keterangannya ditulis sebagai teks "Lihat slide …".';
  if (!getPdf) return { shots, notices: [`PDF belum dipilih, ${slides.length} gambar slide tidak terpasang. ${asText}`] };
  let pdf;
  try {
    const blob = await getPdf();
    if (!blob) return { shots, notices: [`PDF belum tersedia di perangkat ini. ${asText}`] };
    pdf = await openPdf(blob);
  } catch (e) {
    console.warn(e);
    return { shots, notices: [`PDF tidak bisa dibuka. ${asText}`] };
  }
  const unknown = [];
  const failed = [];
  const wanted = [...new Set(slides)];
  try {
    for (const [i, slide] of wanted.entries()) {
      if (!/^\d+$/.test(slide) || +slide < 1 || +slide > pdf.numPages) { unknown.push(slide || '(kosong)'); continue; }
      toast(`Memasang gambar slide ${i + 1}/${wanted.length}…`, 60000);
      try {
        const page = await renderPdfPageToBlob(pdf, +slide, SLIDE_WIDTH, 0.88);
        if (!page) throw new Error('Halaman tidak bisa dirender');
        shots.set(slide, await processImage(page));
      } catch (e) {
        console.warn('Slide gagal dirender', slide, e);
        failed.push(slide);
      }
    }
  } finally { closePdf(pdf); }
  const notices = [];
  if (unknown.length) notices.push(`Slide ${unknown.join(', ')} tidak ada di PDF (${pdf.numPages} halaman).`);
  if (failed.length) notices.push(`Slide ${failed.join(', ')} gagal dibuat.`);
  if (notices.length) notices.push(asText);
  return { shots, notices };
}

// Gambar untuk setiap entri draft.images (null bila gagal) dan pemberitahuan untuk yang gagal.
async function draftMedia(draft, getPdf) {
  const slides = draft.images.filter((im) => im.slide !== undefined).map((im) => im.slide);
  const { shots, notices } = slides.length ? await renderSlides(slides, getPdf) : { shots: new Map(), notices: [] };
  const media = [];
  let failedSvg = 0;
  for (const [n, im] of draft.images.entries()) {
    if (im.slide !== undefined) {
      const shot = shots.get(im.slide);
      media.push(shot ? { ...shot, caption: im.caption, name: `slide-${im.slide}.jpg` } : null);
      continue;
    }
    try {
      const png = await svgToPng(im.svg);
      const file = new File([png], `gambar-${n + 1}.png`, { type: 'image/png' });
      const { blob, thumb } = await processImage(file);
      media.push({ blob, thumb, caption: im.caption, name: file.name });
    } catch {
      failedSvg++;
      media.push(null);
    }
  }
  if (failedSvg) notices.push(`${failedSvg} gambar tidak bisa dibuat (kode SVG rusak atau terpotong). Keterangannya tetap ada di teks.`);
  return { media, notices };
}
export {
  appendPasteBody,
  renderPaste,
};
