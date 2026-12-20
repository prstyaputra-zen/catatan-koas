// Kunci aplikasi dengan PIN: menutup layar saat aplikasi dibuka dan setelah lama di latar belakang.
// Ini penghalang akses di HP yang dipinjam orang, bukan enkripsi: data tetap di IndexedDB perangkat.
// PIN disimpan sebagai hash PBKDF2-SHA256 bergaram, per perangkat (tidak ikut sinkron).
import { db } from './db.js';
import { $ } from './core.js';

const ITER = 150000;
const FAIL_KEY = 'ck-pin-gagal';
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashPin(pin, salt, iter = ITER) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}

export async function pinInfo() { return (await db.getMeta('pinLock')) || null; }

export async function setPin(pin, lockAfterMin = 5) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await db.setMeta('pinLock', { salt: b64(salt), hash: await hashPin(pin, salt), iter: ITER, after: lockAfterMin });
}
export async function setLockAfter(min) {
  const p = await pinInfo();
  if (p) await db.setMeta('pinLock', { ...p, after: min });
}
export async function clearPin() { await db.setMeta('pinLock', null); }

export async function checkPin(pin) {
  const p = await pinInfo();
  if (!p) return true;
  return (await hashPin(pin, unb64(p.salt), p.iter)) === p.hash;
}

// Jeda bertambah setelah salah berulang: 5 kali salah -> 30 detik, lalu dua kali lipat (maks 15 menit).
function failState() { try { return JSON.parse(localStorage.getItem(FAIL_KEY) || '{"n":0,"until":0}'); } catch { return { n: 0, until: 0 }; } }
function saveFail(s) { try { localStorage.setItem(FAIL_KEY, JSON.stringify(s)); } catch { /* diblokir */ } }

let locked = false;
let hiddenAt = 0;

export async function showLock() {
  if (locked) return;
  const p = await pinInfo();
  if (!p) return;
  locked = true;
  document.body.classList.add('pin-locked');
  const el = document.createElement('div');
  el.className = 'pin-screen';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'pin-title');
  el.innerHTML = `
    <div class="pin-box">
      <span class="logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M2 13h4l2-6 4 12 3-9 2 3h5"/></svg></span>
      <h1 id="pin-title">Masukkan PIN</h1>
      <form id="pin-form" autocomplete="off">
        <input id="pin-in" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" aria-label="PIN" aria-describedby="pin-msg">
        <p class="pin-msg" id="pin-msg" aria-live="assertive"></p>
        <div class="pin-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-d="${n}">${n}</button>`).join('')}<button type="button" data-d="del" aria-label="Hapus satu angka">⌫</button><button type="button" data-d="0">0</button><button type="submit" class="ok" aria-label="Buka">OK</button></div>
      </form>
      <details class="pin-lupa"><summary>Lupa PIN?</summary>
        <p>PIN tidak bisa dipulihkan. Pilihanmu: hapus semua data aplikasi di perangkat ini, lalu pulihkan dari file backup atau sinkron Google Drive (butuh kata sandi sinkron).</p>
        <button type="button" class="btn ghost danger" id="pin-reset">Hapus data di perangkat ini</button>
      </details>
    </div>`;
  document.body.append(el);
  const input = el.querySelector('#pin-in');
  const msg = el.querySelector('#pin-msg');
  const tick = () => {
    const f = failState();
    const wait = Math.ceil((f.until - Date.now()) / 1000);
    if (wait > 0) { msg.textContent = `Terlalu banyak salah. Coba lagi dalam ${wait} detik.`; input.disabled = true; setTimeout(tick, 1000); }
    else if (input.disabled) { input.disabled = false; msg.textContent = ''; input.focus(); }
  };
  tick();
  const submit = async () => {
    if (input.disabled || !input.value) return;
    if (await checkPin(input.value)) {
      saveFail({ n: 0, until: 0 });
      locked = false;
      el.remove();
      document.body.classList.remove('pin-locked');
      return;
    }
    const f = failState();
    f.n++;
    if (f.n >= 5) f.until = Date.now() + Math.min(15 * 60, 30 * 2 ** (f.n - 5)) * 1000;
    saveFail(f);
    input.value = '';
    msg.textContent = 'PIN salah.';
    el.querySelector('.pin-box').classList.remove('shake'); void el.offsetWidth; el.querySelector('.pin-box').classList.add('shake');
    tick();
  };
  el.querySelector('#pin-form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  el.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => {
    if (input.disabled) return;
    if (b.dataset.d === 'del') input.value = input.value.slice(0, -1);
    else if (input.value.length < 8) input.value += b.dataset.d;
  }));
  el.querySelector('#pin-reset').addEventListener('click', async () => {
    const t = prompt('Semua catatan, media, logbook, dan pengaturan di perangkat ini akan dihapus. Ketik HAPUS untuk melanjutkan.');
    if (t !== 'HAPUS') return;
    localStorage.clear();
    try { (await caches.keys()).forEach((k) => caches.delete(k)); } catch { /* abaikan */ }
    const req = indexedDB.deleteDatabase('catatan-koas');
    req.onsuccess = req.onerror = req.onblocked = () => location.replace(location.pathname);
  });
  if (!matchMedia('(pointer: coarse)').matches) input.focus();
}

// Dipanggil sekali saat aplikasi mulai, sebelum halaman pertama dirender.
export async function initLock() {
  const p = await pinInfo();
  if (p) await showLock();
  document.addEventListener('visibilitychange', async () => {
    const info = await pinInfo();
    if (!info) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      // Sembunyikan isi agar tidak tampil di pengalih aplikasi bila langsung terkunci.
      if (!info.after) document.body.classList.add('pin-locked');
    } else if (hiddenAt && Date.now() - hiddenAt >= (info.after || 0) * 60000) {
      showLock();
    } else if (!locked) document.body.classList.remove('pin-locked');
  });
}

export const isLocked = () => locked || !!$('.pin-screen');
