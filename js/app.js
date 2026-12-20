// Titik masuk: router, pintasan papan ketik, pembaruan aplikasi, dan start().
import { db } from './db.js';
import * as sync from './sync.js';
import { icon } from './icons.js';
import { $, applyTaxonomy, esc, loadAll, state, toast, view } from './core.js';
import { switchMode } from './note.js';
import { saveEditor } from './editor.js';
import { checkFeed } from './feed.js';
import { syncTaxonomy, updateAiBadge } from './ai.js';
import { tanyaBubble } from './tanyaui.js';
import { runSync, updateSyncBadge } from './syncui.js';
import { initShell } from './shell.js';
import { initLock } from './kunci.js';
import { route } from './router.js';

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e' && view().querySelector('.modebar')) {
    e.preventDefault();
    switchMode();
    return;
  }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 's' && state.editor && $('#e-body')) {
    e.preventDefault();
    saveEditor();
    return;
  }
  if ((e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
    e.preventDefault();
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    setTimeout(() => $('#q')?.focus(), 0);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (state.editor?.dirty) { e.preventDefault(); e.returnValue = ''; }
});

function updateOnline() {
  $('#net').textContent = navigator.onLine ? '' : 'offline';
  $('#net').classList.toggle('hidden', navigator.onLine);
}

// Keyboard iPhone menutupi elemen fixed di bawah; tombol mode dinaikkan setinggi keyboard.
function trackKeyboard() {
  const appbarH = () => document.documentElement.style.setProperty('--appbar-h', ($('.appbar')?.offsetHeight || 56) + 'px');
  appbarH();
  window.addEventListener('resize', appbarH);
  const vv = window.visualViewport;
  if (!vv) return;
  const set = () => document.documentElement.style.setProperty('--kb', Math.max(0, window.innerHeight - vv.height - vv.offsetTop) + 'px');
  vv.addEventListener('resize', set);
  vv.addEventListener('scroll', set);
  set();
}

// ---------- Pembaruan aplikasi ----------
// Service worker baru langsung mengambil alih (skipWaiting + clients.claim). Saat itu terjadi, tampilkan ajakan memuat ulang
// agar versi baru terpakai tanpa harus menutup-buka aplikasi dua kali. Tidak memuat ulang otomatis supaya tulisan tidak hilang.
function watchForUpdates() {
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller; // pemasangan pertama kali bukan "pembaruan"
  sw.register('sw.js').then((reg) => {
    // Aplikasi di iPhone sering dilanjutkan, bukan dibuka ulang; periksa pembaruan setiap kali kembali tampil.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  sw.addEventListener('controllerchange', () => { if (hadController) showUpdateBanner(); });
}

function showUpdateBanner() {
  if ($('#updbar')) return;
  const bar = document.createElement('div');
  bar.id = 'updbar';
  bar.className = 'updbar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>Versi baru tersedia.</span><button type="button" class="btn small" data-act="reload">Muat ulang</button><button type="button" class="iconbtn" data-act="later" aria-label="Nanti saja" title="Nanti saja">${icon('x')}</button>`;
  bar.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'later') bar.remove();
    if (act !== 'reload') return;
    // Tulisan di editor disimpan dulu agar tidak hilang saat memuat ulang.
    if (state.editor?.dirty && $('#e-body') && !(await saveEditor(false))) return;
    state.editor = null;
    location.reload();
  });
  document.body.appendChild(bar);
}

async function start() {
  initShell();
  trackKeyboard();
  await initLock();
  let authResult = null;
  try {
    authResult = await sync.handleAuthRedirect();
  } catch (e) {
    authResult = 'Login Google gagal: ' + (e?.message || e);
  }
  try {
    const tax = await db.getMeta('taxonomy');
    if (tax) applyTaxonomy(tax);
    await loadAll();
  } catch (e) {
    view().innerHTML = `<div class="empty"><h2>Penyimpanan Tidak Bisa Dibuka</h2><p>${esc(e?.message || e)}. Jika memakai mode Private di Safari, buka di tab biasa.</p></div>`;
    return;
  }
  window.addEventListener('hashchange', route);
  tanyaBubble();
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();
  route();
  await updateSyncBadge();
  $('#syncbtn').onclick = () => runSync({ manual: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { runSync(); checkFeed(); } });
  window.addEventListener('online', () => { runSync(); checkFeed(); });
  checkFeed();
  syncTaxonomy().catch((e) => console.warn('Jenis & stase', e));
  updateAiBadge();
  setInterval(() => document.visibilityState === 'visible' && checkFeed(), 30 * 60 * 1000);
  if (authResult === 'ok') {
    if (await db.getMeta('syncAfterAuth')) {
      await db.setMeta('syncAfterAuth', false);
      runSync({ manual: true });
    } else {
      toast('Google Drive tersambung');
    }
  } else if (authResult) {
    toast(authResult, 6000);
  } else {
    runSync();
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    watchForUpdates();
  }
}

start();