// Tab AI: permintaan catatan, revisi, Auto updates, jenis & stase.
import { db } from './db.js';
import { CLAUDE_PROMPT } from './paste.js';
import { icon } from './icons.js';
import * as github from './github.js';
import { $, BUILTIN_TYPES, STASE, TYPES, applyTaxonomy, defaultTaxonomy, esc, fmtDate, indexNote, releaseUrls, state, toast, touch, uid, view, visibleTypes } from './core.js';
import { judulEYD } from './render.js';
import { renderHome } from './home.js';
import { bindFeedSection, checkFeed, feedRev, feedSectionHtml } from './feed.js';
import { scheduleSync } from './syncui.js';

// ---------- Tab AI: permintaan catatan, revisi, Auto updates, jenis & stase ----------

const REQ_FILE = 'feed/permintaan.json';
const TAX_FILE = 'feed/pengaturan.json';
const getGhToken = () => db.getMeta('githubToken');
const feedNoteId = (itemId) => 'ilmu-' + String(itemId).replace(/[^\w-]/g, '').slice(0, 60);
// Link share ChatGPT dinormalkan ke https://chatgpt.com/share/<uuid>; selain itu null.
function shareUrl(v) {
  const m = String(v || '').trim().match(/^https:\/\/(?:chatgpt\.com|chat\.openai\.com)\/share\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#].*)?$/i);
  return m ? 'https://chatgpt.com/share/' + m[1].toLowerCase() : null;
}
const cleanText = (t, max) => String(t || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);

function updateAiBadge() {
  const el = $('#aibadge');
  if (!el) return;
  const n = [...state.feedPending.entries()].filter(([id, it]) => {
    const note = state.notes.get(id);
    return note && feedRev(it) > Math.max(note.feed?.rev || 0, note.feedSkip || 0);
  }).length;
  el.textContent = n || '';
  el.classList.toggle('hidden', !n);
}

// File di repo data privat; tanpa token tidak bisa dibaca.
async function readRepoJson(file) {
  const token = await getGhToken();
  return token ? (await github.readJson(token, file)).data : null;
}

// Rahasia (token/key) disimpan di perangkat; waktu simpan menentukan versi terbaru saat sinkron Drive.
async function setSecret(name, value) {
  await db.setMeta(name, value);
  await db.setMeta(name + 'At', Date.now());
  scheduleSync();
}
const setGhToken = (value) => setSecret('githubToken', value);

// Jenis & stase: yang terbaru (waktu ubah) menang antara perangkat ini dan repo.
async function syncTaxonomy() {
  if (!navigator.onLine) return;
  const local = await db.getMeta('taxonomy');
  const remote = await readRepoJson(TAX_FILE).catch(() => null);
  if (remote?.types && (remote.updated || 0) > (local?.updated || 0)) {
    await db.setMeta('taxonomy', remote);
    applyTaxonomy(remote);
    if (location.hash === '#/' || !location.hash) renderHome();
    return;
  }
  const token = await getGhToken();
  if (local && token && (local.updated || 0) > (remote?.updated || 0)) {
    await github.updateJson(token, TAX_FILE, () => local, 'Pengaturan jenis & stase');
  }
}

async function saveTaxonomy(cfg) {
  cfg.updated = Date.now();
  await db.setMeta('taxonomy', cfg);
  applyTaxonomy(cfg);
  const token = await getGhToken();
  if (!token) return 'local';
  if (!navigator.onLine) return 'offline';
  await github.updateJson(token, TAX_FILE, () => cfg, 'Pengaturan jenis & stase');
  return 'repo';
}

// Prompt untuk aplikasi Claude/Gemini; hasilnya dimasukkan lewat "Tempel dari Claude".
function requestPrompt(r) {
  const t = TYPES[r.type];
  return `Buatkan materi untuk catatan koas-ku tentang: ${r.topik}${r.stase ? ` (stase ${r.stase})` : ''}${t ? `, jenis catatan ${t.label}` : ''}.
${r.detail ? `Fokus/permintaan khusus: ${r.detail}\n` : ''}Riset dulu dari sumber tepercaya dan buka sumbernya: PNPK/PPK Kemenkes, konsensus perhimpunan, WHO, NICE, atau jurnal bereputasi. Setiap angka (dosis, batas, kriteria) harus dari sumber itu, bukan dari ingatan. Jelaskan "mengapa", bukan hanya "apa".${t?.template ? `\nGunakan bagian-bagian ini: ${t.template.split('\n').filter((l) => l.trim()).join(' ')}` : ''}

Lalu tulis hasilnya dengan aturan berikut:

${CLAUDE_PROMPT}`;
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; } catch { return false; }
}

async function renderAi() {
  releaseUrls();
  const token = await getGhToken();
  if (location.hash !== '#/ai') return;
  const typeOpts = visibleTypes().map(([k, t]) => `<option value="${k}" ${k === 'topik' ? 'selected' : ''}>${t.icon} ${esc(t.label)}</option>`).join('');
  const staseOpts = `<option value="">Bebas (AI memilih)</option>` + STASE.map((x) => `<option>${esc(x)}</option>`).join('');
  // Hanya catatan Auto updates yang bisa direvisi rutin (isinya ada di repo data); catatan pribadi: pakai Tempel dari AI.
  const feedNotes = [...state.notes.values()].filter((n) => n.id.startsWith('ilmu-')).sort((a, b) => a.title.localeCompare(b.title, 'id'));
  const targetOpts = `<option value="">Jadikan catatan baru</option><optgroup label="Tambahkan ke catatan Auto updates">`
    + feedNotes.map((n) => `<option value="${esc(n.id.slice(5))}">${esc(n.title.slice(0, 70))}</option>`).join('') + '</optgroup>';
  view().innerHTML = `
    <header class="page-head"><h1>AI</h1><p>Tanya jawab dari catatanmu, permintaan catatan baru, dan Auto updates.</p></header>
    <div class="settings ai-tab">
      <section>
        <h4>Tanya AI</h4>
        <p>Tanya jawab langsung, berdasarkan catatanmu sendiri, lewat API gratis Gemini dan Groq.</p>
        <div class="row"><a class="btn" href="#/ai/tanya">${icon('chat')} Buka Tanya AI</a></div>
        <p class="hint">Bisa juga dibuka dari halaman mana pun lewat tombol obrolan di kiri bawah.</p>
      </section>
      <section>
        <h4>Minta Catatan Baru</h4>
        <form id="ai-req" class="ai-form" onsubmit="return false">
          <input id="ai-topik" maxlength="120" placeholder="Topik, mis. Sindrom nefrotik pada anak" autocomplete="off">
          <textarea id="ai-detail" maxlength="600" rows="3" placeholder="Fokus atau permintaan khusus (opsional), mis. tekankan dosis steroid dan kapan merujuk"></textarea>
          <input id="ai-share" type="url" maxlength="200" placeholder="Link share ChatGPT (opsional): https://chatgpt.com/share/…" autocomplete="off">
          <select id="ai-target" aria-label="Tujuan">${targetOpts}</select>
          <p class="hint">Dengan link share ChatGPT, rutin membaca seluruh percakapan beserta gambarnya, mencocokkan angka dengan sumber resmi, lalu menyusunnya dengan format catatan koas. Bila memilih catatan Auto updates, hanya bagian yang belum ada yang ditambahkan sebagai revisi. Topik boleh dikosongkan. Biarkan link share tetap aktif sampai permintaan selesai.</p>
          <div class="row"><select id="ai-stase" aria-label="Stase">${staseOpts}</select><select id="ai-type" aria-label="Jenis">${typeOpts}</select></div>
          <div class="row wrap">
            <button type="button" class="btn" id="ai-send" ${token ? '' : 'disabled'}>${icon('send')} Kirim ke rutin AI</button>
            <button type="button" class="btn ghost" id="ai-copy">${icon('copy')} Salin prompt untuk Claude</button>
          </div>
          <p class="hint">${token ? 'Dikirim ke antrean di repo data privat; rutin AI berikutnya mengerjakannya lebih dulu, lalu hasilnya masuk sebagai catatan Auto updates.' : 'Kirim otomatis butuh token GitHub (lihat Koneksi GitHub di bawah). Tanpa token, salin prompt, tempel di aplikasi Claude, lalu masukkan jawabannya lewat Tempel dari AI.'} Tetap hindari data pasien: permintaan dibaca layanan AI.</p>
        </form>
      </section>
      <section>
        <h4>Riwayat Permintaan</h4>
        <div id="ai-history" class="ai-list"><p class="hint">Memuat…</p></div>
      </section>
      <section>
        <h4>Revisi Menunggu</h4>
        <div id="ai-pending" class="ai-list"></div>
      </section>
      ${await feedSectionHtml()}
      <section>
        <h4>Tempel dari AI</h4>
        <p>Jadikan jawaban Claude, ChatGPT, atau Gemini catatan baru, atau tambahkan ke catatan yang sudah ada.</p>
        <div class="row wrap"><a class="btn ghost" href="#/tempel">${icon('sparkles')} Tempel dari AI</a><button type="button" class="btn ghost" id="ai-fmt">${icon('copy')} Salin prompt format</button></div>
      </section>
      <section>
        <h4>Jenis dan Stase</h4>
        <p>${Object.values(TYPES).filter((t) => !t.hidden).length} jenis aktif · ${STASE.length} stase · ${(state.taxonomy?.stase || defaultTaxonomy().stase).filter((x) => x.rutin).length} stase dalam giliran rutin AI${(state.taxonomy?.stase || []).some((x) => x.fokus) ? ` · fokus: ${state.taxonomy.stase.filter((x) => x.fokus).map((x) => esc(x.name)).join(', ')}` : ''}</p>
        <div class="row"><a class="btn ghost" href="#/ai/jenis-stase">Atur jenis dan stase</a></div>
      </section>
      <section>
        <h4>Koneksi GitHub</h4>
        ${token
          ? `<p>Terhubung ke repo data privat <b>${esc(github.githubRepo())}</b>: Auto updates, permintaan, serta jenis dan stase dibaca dan ditulis di sana.</p><div class="row"><button type="button" class="btn ghost danger" id="gh-del">Hapus token dari semua perangkat</button></div>`
          : `<p>Auto updates dan permintaan ke rutin AI disimpan di repo privat <b>${esc(github.githubRepo())}</b>, jadi aplikasi butuh token untuk membacanya. Buat <b>fine-grained personal access token</b> di GitHub (Settings › Developer settings) dengan akses <b>hanya</b> ke repo itu dan izin <b>Contents: Read and write</b>, beri masa berlaku, lalu tempel di sini. Cukup sekali: perangkat lain menerimanya lewat sinkron Google Drive.</p>
             <div class="row"><input id="gh-token" type="password" autocomplete="off" placeholder="github_pat_…" aria-label="Token GitHub"><button type="button" class="btn" id="gh-save">Simpan</button></div>`}
        <p class="hint">Token ikut sinkron Google Drive dalam keadaan terenkripsi dengan kata sandi sinkronmu (Google tidak bisa membacanya), tidak masuk file backup, dan hanya dikirim ke api.github.com. Siapa pun yang membuka perangkatmu dalam keadaan tidak terkunci bisa memakainya; cabut token di GitHub bila perangkat hilang.</p>
      </section>
    </div>`;
  bindFeedSection();
  $('#ai-fmt').onclick = async () => { if (!(await copyText(CLAUDE_PROMPT, 'Prompt format disalin'))) toast('Gagal menyalin'); };
  const readForm = () => {
    const r = {
      topik: cleanText($('#ai-topik').value, 120), detail: cleanText($('#ai-detail').value, 600),
      stase: $('#ai-stase').value, type: $('#ai-type').value,
    };
    const share = shareUrl($('#ai-share').value);
    const target = $('#ai-target').value;
    if (share) r.share = share;
    if (target) r.target = target;
    if (!r.topik && (share || target)) {
      const n = target && state.notes.get(feedNoteId(target));
      r.topik = n ? cleanText('Tambahan: ' + n.title, 120) : 'Percakapan ChatGPT';
    }
    return r;
  };
  const shareError = () => {
    const v = $('#ai-share').value.trim();
    return v && !shareUrl(v) ? 'Link harus berupa link share ChatGPT: https://chatgpt.com/share/…' : '';
  };
  $('#ai-copy').onclick = async () => {
    const r = readForm();
    if (!r.topik) { toast('Isi topik dulu'); $('#ai-topik').focus(); return; }
    if (!(await copyText(requestPrompt(r), 'Prompt disalin. Tempel di aplikasi Claude, lalu masukkan jawabannya lewat Tempel dari AI.'))) { toast('Gagal menyalin'); return; }
    const local = (await db.getMeta('aiRequestsLocal')) || [];
    local.push({ id: 'l' + uid(), ...r, created: new Date().toISOString(), status: 'disalin' });
    await db.setMeta('aiRequestsLocal', local.slice(-50));
    loadAiHistory();
  };
  $('#ai-send').onclick = async (e) => {
    if (shareError()) { toast(shareError(), 5000); $('#ai-share').focus(); return; }
    const r = readForm();
    if (!r.topik) { toast('Isi topik atau link share ChatGPT dulu'); $('#ai-topik').focus(); return; }
    if (!navigator.onLine) { toast('Perlu internet untuk mengirim permintaan'); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const req = { id: new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6), ...r, created: new Date().toISOString(), status: 'menunggu' };
      await github.updateJson(await getGhToken(), REQ_FILE, (d) => {
        d = d && Array.isArray(d.items) ? d : { items: [] };
        if (d.items.filter((x) => x.status === 'menunggu').length >= 20) throw new Error('Antrean penuh (20 permintaan menunggu)');
        d.items.push(req);
        d.items = d.items.slice(-100);
        d.updated = req.created;
        return d;
      }, `Permintaan catatan: ${r.topik}`);
      toast('Permintaan masuk antrean rutin AI');
      $('#ai-topik').value = '';
      $('#ai-detail').value = '';
      $('#ai-share').value = '';
      $('#ai-target').value = '';
      loadAiHistory();
    } catch (err) {
      toast('Gagal mengirim: ' + (err?.message || err), 6000);
    } finally {
      btn.disabled = false;
    }
  };
  $('#gh-save')?.addEventListener('click', async () => {
    const t = $('#gh-token').value.trim();
    if (!t) return;
    try {
      await github.checkToken(t);
      await setGhToken(t);
      toast('Terhubung ke GitHub. Token ikut sinkron ke perangkatmu yang lain.', 4000);
      syncTaxonomy().catch(() => {});
      checkFeed();
      renderAi();
    } catch (err) {
      toast(err?.message || String(err), 6000);
    }
  });
  $('#gh-del')?.addEventListener('click', async () => {
    await setGhToken(null);
    toast('Token dihapus dari semua perangkat (lewat sinkron). Cabut juga di GitHub bila tidak dipakai lagi.', 5000);
    renderAi();
  });
  renderAiPending();
  loadAiHistory();
}

function renderAiPending() {
  const box = $('#ai-pending');
  if (!box) return;
  const rows = [...state.feedPending.entries()].map(([id, it]) => [state.notes.get(id), it])
    .filter(([n, it]) => n && feedRev(it) > Math.max(n.feed?.rev || 0, n.feedSkip || 0));
  box.innerHTML = rows.length
    ? rows.map(([n, it]) => `<div class="ai-item"><span class="grow"><b>${esc(judulEYD(n.title))}</b><small>rev ${feedRev(it)}${Date.parse(it.revised) ? ' · ' + fmtDate(Date.parse(it.revised)) : ''}${it.revNote ? ' · ' + esc(String(it.revNote)) : ''}</small></span><button type="button" class="btn small" data-open-rev="${esc(n.id)}">Lihat perubahan</button></div>`).join('')
    : '<p class="hint">Tidak ada. Revisi untuk catatan yang belum kamu ubah dipasang otomatis.</p>';
  box.onclick = (e) => {
    const id = e.target.closest('[data-open-rev]')?.dataset.openRev;
    if (!id) return;
    state.openRevPreview = id;
    location.hash = '#/catatan/' + id;
  };
}

const REQ_STATUS = { menunggu: 'Menunggu', dikerjakan: 'Dikerjakan', selesai: 'Selesai', gagal: 'Gagal', disalin: 'Prompt disalin' };

async function loadAiHistory() {
  const box = $('#ai-history');
  if (!box) return;
  let remote = [];
  let note = '';
  try {
    remote = navigator.onLine ? ((await readRepoJson(REQ_FILE))?.items || []) : [];
    if (!navigator.onLine) note = 'Offline: hanya riwayat di perangkat ini.';
  } catch (e) {
    note = 'Gagal memuat antrean dari repo: ' + (e?.message || e);
  }
  const local = (await db.getMeta('aiRequestsLocal')) || [];
  if (!box.isConnected) return;
  const token = await getGhToken();
  const all = [...remote, ...local].filter((r) => r && r.id && r.topik).sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, 30);
  box.innerHTML = (note ? `<p class="hint">${esc(note)}</p>` : '') + (all.length ? all.map((r) => {
    const nid = r.itemId ? feedNoteId(r.itemId) : '';
    const link = r.status === 'selesai' && nid ? (state.notes.has(nid) ? `<a class="btn small ghost" href="#/catatan/${esc(nid)}">Buka</a>` : '<small class="muted">menunggu diimpor</small>') : '';
    const cancel = r.status === 'menunggu' && token ? `<button type="button" class="btn small ghost" data-cancel="${esc(r.id)}">Batalkan</button>` : '';
    const recopy = r.status === 'disalin' ? `<button type="button" class="btn small ghost" data-recopy="${esc(r.id)}">Salin lagi</button>` : '';
    return `<div class="ai-item"><span class="grow"><b>${esc(r.topik)}</b><small>${REQ_STATUS[r.status] || esc(r.status)} · ${r.created ? fmtDate(Date.parse(r.created)) : ''}${r.stase ? ' · ' + esc(r.stase) : ''}${r.share ? ' · dari ChatGPT' : ''}${r.target ? ' · revisi' : ''}${r.catatan ? ' · ' + esc(String(r.catatan)) : ''}</small></span>${link}${cancel}${recopy}</div>`;
  }).join('') : '<p class="hint">Belum ada permintaan.</p>');
  box.onclick = async (e) => {
    const c = e.target.closest('[data-cancel]')?.dataset.cancel;
    const rc = e.target.closest('[data-recopy]')?.dataset.recopy;
    if (rc) { const r = local.find((x) => x.id === rc); if (r) copyText(requestPrompt(r), 'Prompt disalin'); return; }
    if (!c) return;
    try {
      await github.updateJson(await getGhToken(), REQ_FILE, (d) => {
        const i = d?.items?.findIndex((x) => x.id === c && x.status === 'menunggu') ?? -1;
        if (i < 0) throw new Error('Permintaan sudah dikerjakan atau tidak ada');
        d.items.splice(i, 1);
        d.updated = new Date().toISOString();
        return d;
      }, 'Batalkan permintaan catatan');
      toast('Permintaan dibatalkan');
      loadAiHistory();
    } catch (err) {
      toast('Gagal membatalkan: ' + (err?.message || err), 5000);
      loadAiHistory();
    }
  };
}

async function renderTaxonomy() {
  releaseUrls();
  const base = structuredClone(state.taxonomy || defaultTaxonomy());
  // Stase lama yang belum ada di daftar ikut ditampilkan sesuai daftar aktif.
  const known = new Set(base.stase.map((x) => x.name));
  const work = { ...base, types: base.types.map((t) => ({ ...t })), stase: base.stase.map((x) => ({ ...x, orig: x.name })) };
  const usage = (key) => [...state.notes.values()].filter((n) => n.type === key).length;
  const staseUse = (name) => [...state.notes.values()].filter((n) => n.stase === name).length;
  const orphan = [...new Set([...state.notes.values()].map((n) => n.stase).filter((x) => x && !known.has(x)))];
  const root = document.createElement('div');
  view().replaceChildren(root);
  const draw = () => {
    root.innerHTML = `
      <div class="topbar"><a href="#/ai" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Jenis dan stase</span><button class="btn small" id="tx-save">Simpan</button></div>
      <div class="settings taxo">
        <section>
          <h4>Jenis Catatan</h4>
          <p class="hint">Jenis bawaan tidak bisa dihapus, hanya disembunyikan (catatan lama tetap tampil). Template mengisi catatan baru jenis itu.</p>
          ${work.types.map((t, i) => `<div class="tx-row" data-kind="type" data-i="${i}">
            <input class="tx-icon" data-f="icon" value="${esc(t.icon)}" maxlength="8" aria-label="Ikon">
            <input class="grow" data-f="label" value="${esc(t.label)}" maxlength="40" aria-label="Nama jenis">
            <label class="tx-check"><input type="checkbox" data-f="show" ${t.hidden ? '' : 'checked'} ${t.key === 'bebas' ? 'disabled' : ''}> Tampil</label>
            <span class="tx-btns"><button type="button" class="iconbtn" data-mv="-1" aria-label="Naikkan">${icon('up')}</button><button type="button" class="iconbtn" data-mv="1" aria-label="Turunkan">${icon('down')}</button>${BUILTIN_TYPES[t.key] ? '' : `<button type="button" class="iconbtn" data-del aria-label="Hapus jenis">${icon('trash')}</button>`}</span>
            <details class="tx-tpl"><summary>Template${usage(t.key) ? ` · ${usage(t.key)} catatan` : ''}</summary><textarea data-f="template" rows="5" placeholder="Satu label per baris, mis. Definisi:">${esc(t.template)}</textarea></details>
          </div>`).join('')}
          <div class="row"><button type="button" class="btn small ghost" id="tx-add-type">＋ Jenis baru</button></div>
        </section>
        <section>
          <h4>Stase</h4>
          <p class="hint"><b>Rutin AI</b>: stase ikut giliran Auto updates. <b>Fokus</b>: dapat giliran dua kali lebih sering (mis. stase yang sedang kamu jalani). Mengganti nama stase ikut mengubah catatan yang memakainya.</p>
          ${work.stase.map((x, i) => `<div class="tx-row" data-kind="stase" data-i="${i}">
            <input class="grow" data-f="name" value="${esc(x.name)}" maxlength="40" aria-label="Nama stase">
            <label class="tx-check"><input type="checkbox" data-f="rutin" ${x.rutin ? 'checked' : ''}> Rutin AI</label>
            <label class="tx-check"><input type="checkbox" data-f="fokus" ${x.fokus ? 'checked' : ''}> Fokus</label>
            <span class="tx-btns"><button type="button" class="iconbtn" data-mv="-1" aria-label="Naikkan">${icon('up')}</button><button type="button" class="iconbtn" data-mv="1" aria-label="Turunkan">${icon('down')}</button><button type="button" class="iconbtn" data-del aria-label="Hapus stase">${icon('trash')}</button></span>
            ${x.orig && staseUse(x.orig) ? `<small class="tx-use">${staseUse(x.orig)} catatan</small>` : ''}
          </div>`).join('')}
          ${orphan.length ? `<p class="hint">Stase di catatanmu yang belum ada di daftar: ${orphan.map((o) => `<button type="button" class="linkbtn" data-orphan="${esc(o)}">＋ ${esc(o)}</button>`).join(' ')}</p>` : ''}
          <div class="row"><button type="button" class="btn small ghost" id="tx-add-stase">＋ Stase baru</button></div>
        </section>
        <section>
          <div class="row"><button type="button" class="btn ghost danger" id="tx-reset">Kembalikan bawaan</button></div>
        </section>
      </div>`;
  };
  draw();
  const list = (kind) => (kind === 'type' ? work.types : work.stase);
  root.addEventListener('input', (e) => {
    const row = e.target.closest('.tx-row');
    const f = e.target.dataset.f;
    if (!row || !f) return;
    const item = list(row.dataset.kind)[+row.dataset.i];
    if (f === 'show') item.hidden = !e.target.checked;
    else if (e.target.type === 'checkbox') item[f] = e.target.checked;
    else item[f] = e.target.value;
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const row = b.closest('.tx-row');
    if (row && b.dataset.mv) {
      const arr = list(row.dataset.kind); const i = +row.dataset.i; const j = i + +b.dataset.mv;
      if (j < 0 || j >= arr.length) return;
      [arr[i], arr[j]] = [arr[j], arr[i]];
      draw();
    } else if (row && b.hasAttribute('data-del')) {
      const arr = list(row.dataset.kind);
      arr.splice(+row.dataset.i, 1);
      draw();
    } else if (b.id === 'tx-add-type') {
      work.types.push({ key: 'j-' + uid().slice(-6), label: 'Jenis baru', icon: '🗂️', template: '', hidden: false });
      draw();
    } else if (b.id === 'tx-add-stase') {
      work.stase.push({ name: '', rutin: false, fokus: false });
      draw();
      [...root.querySelectorAll('.tx-row[data-kind="stase"] input[data-f="name"]')].at(-1)?.focus();
    } else if (b.dataset.orphan) {
      work.stase.push({ name: b.dataset.orphan, orig: b.dataset.orphan, rutin: false, fokus: false });
      orphan.splice(orphan.indexOf(b.dataset.orphan), 1);
      draw();
    } else if (b.id === 'tx-reset') {
      const d = defaultTaxonomy();
      work.types = d.types;
      work.stase = d.stase.map((x) => ({ ...x, orig: x.name }));
      draw();
      toast('Bawaan dipulihkan. Tekan Simpan untuk menerapkan.');
    } else if (b.id === 'tx-save') {
      const names = work.stase.map((x) => x.name.trim());
      if (names.some((x) => !x)) { toast('Nama stase tidak boleh kosong'); return; }
      if (new Set(names.map((x) => x.toLowerCase())).size !== names.length) { toast('Ada nama stase yang sama'); return; }
      if (work.types.some((t) => !t.label.trim())) { toast('Nama jenis tidak boleh kosong'); return; }
      const removedTypes = base.types.filter((t) => !work.types.some((x) => x.key === t.key)).map((t) => t.key);
      const renamed = work.stase.filter((x) => x.orig && x.orig !== x.name.trim());
      const affected = [...state.notes.values()].filter((n) => removedTypes.includes(n.type) || renamed.some((x) => x.orig === n.stase));
      b.disabled = true;
      try {
        for (const n of affected) {
          if (removedTypes.includes(n.type)) n.type = 'bebas';
          const rn = renamed.find((x) => x.orig === n.stase);
          if (rn) n.stase = rn.name.trim();
          touch(n);
          const { mediaIds, ...stored } = n;
          await db.saveNote(stored);
          indexNote(n);
        }
        if (affected.length) scheduleSync();
        const cfg = {
          updated: 0,
          types: work.types.map((t) => ({ key: t.key, label: t.label.trim(), icon: t.icon.trim() || '📝', template: t.template, hidden: t.key === 'bebas' ? false : !!t.hidden })),
          stase: work.stase.map((x) => ({ name: x.name.trim(), rutin: !!x.rutin, fokus: !!x.fokus })),
          rutinAktif: state.taxonomy?.rutinAktif !== false,
        };
        const where = await saveTaxonomy(cfg);
        toast(where === 'repo' ? 'Disimpan dan dikirim ke rutin AI' : where === 'offline' ? 'Disimpan di perangkat ini; dikirim ke repo saat online' : 'Disimpan di perangkat ini (isi token GitHub agar rutin AI ikut memakai daftar ini)', 5000);
        if (affected.length) toast(`${affected.length} catatan ikut diperbarui`, 4000);
        location.hash = '#/ai';
      } catch (err) {
        b.disabled = false;
        toast('Gagal menyimpan ke repo: ' + (err?.message || err) + '. Perubahan tetap tersimpan di perangkat ini.', 6000);
      }
    }
  });
}
export {
  TAX_FILE,
  cleanText,
  getGhToken,
  renderAi,
  renderTaxonomy,
  setSecret,
  syncTaxonomy,
  updateAiBadge,
};
