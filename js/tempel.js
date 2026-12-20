// Tempel dari AI (Claude, ChatGPT, Gemini).
import { CLAUDE_PROMPT, parseClaude } from './paste.js';
import { icon } from './icons.js';
import { $, TYPES, esc, releaseUrls, state, toast, view } from './core.js';
import { allStase } from './home.js';
import { loadImage, processImage } from './editor.js';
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
      <div class="row"><button type="button" class="btn" id="pastebtn">${icon('clipboard')} Tempel</button><span class="hint grow">atau tahan lalu pilih Tempel di kotak bawah</span></div>
      <textarea id="p-text" class="paste-box" placeholder="Tempel jawaban AI di sini…"></textarea>
      <div id="p-preview" class="paste-preview hidden"></div>
      <p class="hint">Periksa lagi isinya. Jawaban AI bisa keliru, cocokkan dengan guideline atau buku sebelum dipakai.</p>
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
export {
  appendPasteBody,
  renderPaste,
};
