// Sinkronisasi Google Drive (tampilan).
import { db } from './db.js';
import { SearchIndex } from './search.js';
import * as sync from './sync.js';
import { $, esc, loadAll, state, toast } from './core.js';
import { renderSettings } from './settings.js';
import { checkFeed } from './feed.js';
import { getGhToken, renderAi, syncTaxonomy } from './ai.js';
import { renderTanya, tanyaOpen } from './tanyaui.js';
import { route } from './router.js';

// ---------- Sinkronisasi Google Drive ----------

let syncing = false;
let syncTimer = null;

async function addTombstone(id) {
  const list = (await db.getMeta('tombstones')) || [];
  list.push({ id, at: Date.now() });
  await db.setMeta('tombstones', list);
}

async function reloadAll() {
  state.notes.clear();
  state.logs.clear();
  state.mediaMeta.clear();
  state.index = new SearchIndex();
  await loadAll();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(), 4000);
}

async function updateSyncBadge(status) {
  const btn = $('#syncbtn');
  if (!btn) return;
  const enabled = await db.getMeta('syncEnabled');
  btn.classList.toggle('hidden', !enabled);
  if (!enabled) return;
  if (!status) status = (await sync.getToken()) ? 'ok' : 'pending';
  btn.dataset.status = status;
  btn.title = { ok: 'Sinkron', busy: 'Sedang sinkron…', pending: 'Ketuk untuk sinkron', error: 'Sinkron gagal, ketuk untuk coba lagi' }[status];
}

async function runSync({ manual = false } = {}) {
  if (syncing || !(await db.getMeta('syncEnabled'))) return;
  if (state.editor) { if (manual) toast('Simpan catatan dulu, lalu sinkron.'); else scheduleSync(); return; }
  if (!navigator.onLine) { if (manual) toast('Tidak ada internet. Sinkron otomatis saat online lagi.'); return; }
  if (!(await sync.getToken())) {
    await updateSyncBadge('pending');
    if (manual) { await db.setMeta('syncAfterAuth', true); await sync.startAuth(); }
    return;
  }
  syncing = true;
  await updateSyncBadge('busy');
  try {
    const st = await sync.syncNow((t) => { if (manual && t) toast(t, 60000); });
    if (st.secrets) {
      if (await getGhToken()) { checkFeed(); syncTaxonomy().catch(() => {}); }
      if (location.hash === '#/ai' && !state.editor) renderAi();
      if (tanyaOpen() && !state.tanyaBusy) renderTanya();
    }
    if (st.down || st.deleted) {
      await reloadAll();
      if (!state.editor && !document.querySelector('.docviewer')) route();
    }
    await updateSyncBadge('ok');
    if (manual) {
      const parts = [];
      if (st.up) parts.push(`${st.up} terkirim`);
      if (st.down) parts.push(`${st.down} diterima`);
      if (st.deleted) parts.push(`${st.deleted} dihapus`);
      toast(parts.length ? 'Sinkron selesai: ' + parts.join(', ') : 'Sudah sinkron');
    }
    if (location.hash === '#/pengaturan' && !state.editor) renderSettings();
  } catch (e) {
    console.error(e);
    if (e instanceof sync.AuthError) {
      await updateSyncBadge('pending');
      if (manual) { await db.setMeta('syncAfterAuth', true); await sync.startAuth(); }
    } else {
      await updateSyncBadge('error');
      if (manual) toast('Sinkron gagal: ' + (e?.message || e), 6000);
    }
  } finally {
    syncing = false;
  }
}

async function syncSectionHtml() {
  const clientId = await sync.getClientId();
  const enabled = await db.getMeta('syncEnabled');
  const key = await sync.getKey();
  const token = await sync.getToken();
  const last = await db.getMeta('lastSync');
  let inner;
  if (!clientId) {
    inner = `
      <p>Agar catatan di iPhone dan laptop otomatis sama, sambungkan ke Google Drive. Isinya dienkripsi dengan kata sandimu sebelum diunggah.</p>
      <p>Langkah awal: tempel <b>Client ID Google</b> dari panduan Claude.</p>
      <div class="row"><input id="g-client" class="field" placeholder="xxxx.apps.googleusercontent.com" autocapitalize="off" spellcheck="false"><button class="btn" id="g-client-save">Simpan</button></div>`;
  } else if (enabled && key) {
    inner = `
      <p>Tersambung ke Google Drive. Terakhir sinkron: <b>${last ? new Date(last).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : 'belum pernah'}</b>.</p>
      <p>Sinkron berjalan otomatis saat aplikasi dibuka dan setelah kamu menyimpan. Jika login Google sudah kedaluwarsa (setiap sekitar 1 jam), ketuk tombol di bawah atau ikon ⟳ di atas.</p>
      <div class="row"><button class="btn" id="g-sync">⟳ Sinkron sekarang</button><button class="btn ghost" id="g-off">Putuskan</button></div>`;
  } else if (!token) {
    inner = `
      <p>Sambungkan ke Google Drive agar catatan, foto, dan dokumen sama di semua perangkat. Data disimpan di folder aplikasi tersembunyi di Drive-mu, terenkripsi.</p>
      <div class="row"><button class="btn" id="g-connect">Hubungkan Google Drive</button></div>
      <details><summary>Ganti Client ID</summary><div class="row"><input id="g-client" class="field" value="${esc(clientId)}" autocapitalize="off" spellcheck="false"><button class="btn ghost" id="g-client-save">Simpan</button></div></details>`;
  } else {
    let hasRemote = null;
    try { hasRemote = await sync.remoteHasPassword(token); } catch (e) { hasRemote = null; }
    inner = hasRemote === null
      ? `<p>Google Drive tidak bisa dihubungi. Periksa internet lalu buka halaman ini lagi.</p>`
      : hasRemote
        ? `<p>Drive ini sudah dipakai perangkat lain. Masukkan <b>kata sandi sinkron</b> yang kamu buat di sana.</p>
           <div class="row"><input id="g-pass" class="field" type="password" placeholder="Kata sandi sinkron" autocomplete="current-password"><button class="btn" id="g-pass-save">Sambungkan</button></div>`
        : `<p>Buat <b>kata sandi sinkron</b> (minimal 8 karakter). Kata sandi ini mengenkripsi catatanmu di Drive dan diperlukan saat menyambungkan perangkat lain. Jika lupa, data di Drive tidak bisa dibuka, tapi data di perangkat tetap aman.</p>
           <div class="row"><input id="g-pass" class="field" type="password" placeholder="Kata sandi baru" autocomplete="new-password"><input id="g-pass2" class="field" type="password" placeholder="Ulangi kata sandi" autocomplete="new-password"><button class="btn" id="g-pass-save">Buat & sinkron</button></div>`;
  }
  return `<section class="sync"><h4>Sinkron iPhone & Laptop (Google Drive)</h4>${inner}<p class="sync-status" id="g-status"></p></section>`;
}

function bindSyncSection() {
  const status = (t) => { const el = $('#g-status'); if (el) el.textContent = t; };
  $('#g-client-save') && ($('#g-client-save').onclick = async () => {
    const v = $('#g-client').value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(v)) { toast('Client ID biasanya berakhiran .apps.googleusercontent.com'); return; }
    await db.setMeta('gClientId', v);
    renderSettings();
  });
  $('#g-connect') && ($('#g-connect').onclick = () => sync.startAuth().catch((e) => toast(e.message)));
  $('#g-sync') && ($('#g-sync').onclick = () => runSync({ manual: true }));
  $('#g-off') && ($('#g-off').onclick = async () => {
    if (!confirm('Putuskan sinkronisasi di perangkat ini? Catatan di perangkat dan di Drive tetap ada.')) return;
    await sync.disconnect();
    await updateSyncBadge();
    renderSettings();
  });
  $('#g-pass-save') && ($('#g-pass-save').onclick = async () => {
    const pass = $('#g-pass').value;
    const pass2 = $('#g-pass2');
    if (pass.length < 8) { toast('Kata sandi minimal 8 karakter'); return; }
    if (pass2 && pass2.value !== pass) { toast('Kedua kata sandi tidak sama'); return; }
    const btn = $('#g-pass-save');
    btn.disabled = true;
    status('Menyiapkan enkripsi…');
    try {
      const token = await sync.getToken();
      if (!token) throw new sync.AuthError('Login Google kedaluwarsa');
      await sync.setupPassword(token, pass);
      await db.setMeta('syncEnabled', true);
      await updateSyncBadge();
      status('');
      await runSync({ manual: true });
      renderSettings();
    } catch (e) {
      status('');
      btn.disabled = false;
      if (e instanceof sync.AuthError) { toast('Login Google kedaluwarsa, hubungkan lagi.'); renderSettings(); }
      else toast(e?.message || String(e), 5000);
    }
  });
}
export {
  addTombstone,
  bindSyncSection,
  runSync,
  scheduleSync,
  syncSectionHtml,
  updateSyncBadge,
};
