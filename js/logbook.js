// Logbook koas: catatan kegiatan klinis harian (kasus, tindakan, jaga, presentasi) dengan level SKDI.
// Disimpan sebagai rekaman kind:'log' di store notes sehingga ikut sinkron terenkripsi dan backup,
// tetapi tidak masuk daftar catatan, pencarian, kuis, atau tutor (dipisah di loadAll).
import { db } from './db.js';
import { icon } from './icons.js';
import { $, STASE, esc, releaseUrls, state, toast, uid, view } from './core.js';
import { addTombstone, scheduleSync } from './syncui.js';

export const LOG_JENIS = [
  ['kasus', 'Kasus/pasien'],
  ['tindakan', 'Tindakan/keterampilan'],
  ['jaga', 'Jaga'],
  ['presentasi', 'Presentasi/ilmiah'],
  ['lain', 'Lainnya'],
];
export const LOG_PERAN = [['observasi', 'Observasi'], ['asistensi', 'Asistensi'], ['mandiri', 'Mandiri (disupervisi)']];
export const SKDI = ['1', '2', '3A', '3B', '4A'];
const label = (list, k) => (list.find(([v]) => v === k) || [k, k])[1];
const tglLokal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtTgl = (s) => new Date(s + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtBulan = (s) => new Date(s + 'T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });

let filterStase = '';

function sortedLogs() {
  return [...state.logs.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.created - a.created);
}

// ---------- Daftar ----------
function renderLogbook(id) {
  if (id === 'baru' || (id && state.logs.has(id))) return renderLogForm(id === 'baru' ? null : id);
  releaseUrls();
  const all = sortedLogs();
  const stases = [...new Set(all.map((l) => l.stase).filter(Boolean))];
  if (filterStase && !stases.includes(filterStase)) filterStase = '';
  const list = filterStase ? all.filter((l) => l.stase === filterStase) : all;
  const byStase = new Map();
  all.forEach((l) => byStase.set(l.stase || 'Tanpa stase', (byStase.get(l.stase || 'Tanpa stase') || 0) + 1));
  const mandiri = list.filter((l) => l.peran === 'mandiri').length;
  let lastMonth = '';
  const rows = list.map((l) => {
    const m = (l.date || '').slice(0, 7);
    const head = m !== lastMonth ? `<h2 class="glist-h">${esc(fmtBulan(l.date))}</h2>` : '';
    lastMonth = m;
    const pas = [l.inisial, l.usia ? `${l.usia} th` : '', l.jk].filter(Boolean).join(', ');
    return `${head}<a class="lg-row" href="#/logbook/${l.id}">
      <span class="lg-date"><b>${new Date(l.date + 'T00:00:00').getDate()}</b><small>${new Date(l.date + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'short' })}</small></span>
      <span class="grow"><b>${esc(l.judul || '(tanpa judul)')}</b><small>${esc([label(LOG_JENIS, l.jenis), l.stase, pas].filter(Boolean).join(' · '))}</small></span>
      <span class="lg-tags">${l.skdi ? `<span class="lg-skdi">${esc(l.skdi)}</span>` : ''}<span class="lg-peran p-${esc(l.peran || '')}">${esc(label(LOG_PERAN, l.peran || '').split(' ')[0])}</span></span>
    </a>`;
  }).join('');
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Logbook koas</span><a class="btn small" href="#/logbook/baru">${icon('plus')} Entri</a></div>
    ${all.length ? `
      <section class="lg-stats" aria-label="Ringkasan">
        <div><b>${list.length}</b><small>entri${filterStase ? ` ${esc(filterStase)}` : ''}</small></div>
        <div><b>${mandiri}</b><small>mandiri</small></div>
        <div><b>${new Set(list.map((l) => l.date)).size}</b><small>hari tercatat</small></div>
      </section>
      ${stases.length > 1 ? `<nav class="filters lg-filter" aria-label="Saring stase"><button type="button" class="chip ${filterStase ? '' : 'on'}" data-st="">Semua</button>${stases.map((s) => `<button type="button" class="chip ${s === filterStase ? 'on' : ''}" data-st="${esc(s)}">${esc(s)} <small>${byStase.get(s)}</small></button>`).join('')}</nav>` : ''}
      <div class="lg-list">${rows}</div>
      <div class="lg-actions"><button type="button" class="btn ghost" id="lg-csv">${icon('down')} Ekspor CSV</button></div>
      <p class="hint">CSV bisa dibuka di Excel atau Google Sheets untuk portofolio dan rekap stase. Logbook ikut backup dan sinkron Drive (terenkripsi).</p>`
    : `<div class="empty small"><p>Catat kegiatan klinis harian: pasien yang kamu periksa, tindakan, jaga, dan presentasi, lengkap dengan level SKDI dan peranmu. Rekapnya bisa diekspor untuk portofolio.</p><a class="btn" href="#/logbook/baru">${icon('plus')} Entri pertama</a></div>`}`;
  view().querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => { filterStase = b.dataset.st; renderLogbook(); }));
  $('#lg-csv')?.addEventListener('click', () => downloadCsv());
}

// ---------- Formulir ----------
function renderLogForm(id) {
  releaseUrls();
  const l = id ? state.logs.get(id) : null;
  const last = sortedLogs()[0];
  const v = l || { date: tglLokal(), stase: last?.stase || '', jenis: 'kasus', peran: 'observasi', skdi: '' };
  const prev = (k) => [...new Set(sortedLogs().map((x) => x[k]).filter(Boolean))].slice(0, 30);
  const opt = (list, cur) => list.map(([k, t]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(t)}</option>`).join('');
  view().innerHTML = `
    <div class="topbar"><a href="#/logbook" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">${l ? 'Ubah entri' : 'Entri baru'}</span></div>
    <form class="editor calc lg-form" id="lg-form">
      <div class="row">
        <label class="field"><span>Tanggal</span><input type="date" id="l-date" value="${esc(v.date)}" required></label>
        <label class="field"><span>Stase</span><select id="l-stase"><option value="">–</option>${STASE.map((s) => `<option ${s === v.stase ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Jenis kegiatan</span><select id="l-jenis">${opt(LOG_JENIS, v.jenis)}</select></label>
      <label class="field"><span>Diagnosis, tindakan, atau topik</span><input id="l-judul" list="l-judul-list" value="${esc(v.judul || '')}" placeholder="mis. Pneumonia komunitas; Pemasangan infus" autocomplete="off" required><datalist id="l-judul-list">${prev('judul').map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="row">
        <label class="field"><span>Level SKDI</span><select id="l-skdi"><option value="">–</option>${SKDI.map((k) => `<option ${k === v.skdi ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <label class="field"><span>Peranmu</span><select id="l-peran">${opt(LOG_PERAN, v.peran)}</select></label>
      </div>
      <fieldset class="lg-pas"><legend>Pasien <small>inisial saja, tanpa nama lengkap atau No. RM</small></legend>
        <div class="row">
          <label class="field"><span>Inisial</span><input id="l-inisial" value="${esc(v.inisial || '')}" maxlength="6" placeholder="Tn. A" autocomplete="off"></label>
          <label class="field"><span>Usia</span><span class="unit"><input id="l-usia" inputmode="numeric" value="${esc(v.usia || '')}" placeholder="45" autocomplete="off"><i>th</i></span></label>
          <label class="field"><span>JK</span><select id="l-jk"><option value="">–</option><option ${v.jk === 'L' ? 'selected' : ''}>L</option><option ${v.jk === 'P' ? 'selected' : ''}>P</option></select></label>
        </div>
      </fieldset>
      <label class="field"><span>Dokter pembimbing</span><input id="l-pemb" list="l-pemb-list" value="${esc(v.pembimbing || '')}" placeholder="dr. … Sp.…" autocomplete="off"><datalist id="l-pemb-list">${prev('pembimbing').map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="field"><span>Catatan atau refleksi</span><textarea id="l-cat" rows="4" placeholder="Apa yang dipelajari, umpan balik pembimbing, hal yang perlu dibaca lagi">${esc(v.catatan || '')}</textarea></label>
      <div class="row lg-save">
        ${l ? `<button type="button" class="btn ghost danger" id="l-del">${icon('trash')} Hapus</button>` : ''}
        <button type="submit" class="btn" id="l-save">Simpan</button>
      </div>
    </form>`;
  $('#lg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const judul = $('#l-judul').value.trim();
    if (!judul) { $('#l-judul').focus(); return; }
    const now = Date.now();
    const rec = {
      ...(l || { id: uid(), created: now }),
      kind: 'log', updated: now,
      date: $('#l-date').value || tglLokal(), stase: $('#l-stase').value, jenis: $('#l-jenis').value, judul,
      skdi: $('#l-skdi').value, peran: $('#l-peran').value,
      inisial: $('#l-inisial').value.trim(), usia: $('#l-usia').value.trim(), jk: $('#l-jk').value,
      pembimbing: $('#l-pemb').value.trim(), catatan: $('#l-cat').value.trim(),
    };
    rec.title = `Logbook: ${judul}`;
    await db.saveNote(rec);
    state.logs.set(rec.id, rec);
    scheduleSync();
    toast(l ? 'Entri diperbarui' : 'Entri tersimpan');
    location.hash = '#/logbook';
  });
  $('#l-del')?.addEventListener('click', async () => {
    if (!confirm('Hapus entri logbook ini?')) return;
    await db.deleteNote(l.id);
    await addTombstone(l.id);
    state.logs.delete(l.id);
    scheduleSync();
    toast('Entri dihapus');
    location.hash = '#/logbook';
  });
  if (!l && !matchMedia('(pointer: coarse)').matches) $('#l-judul').focus();
}

// ---------- Ekspor ----------
export function logbookCsv() {
  const cols = [['Tanggal', 'date'], ['Stase', 'stase'], ['Jenis', (l) => label(LOG_JENIS, l.jenis)], ['Diagnosis/Tindakan', 'judul'], ['SKDI', 'skdi'], ['Peran', (l) => label(LOG_PERAN, l.peran)], ['Inisial', 'inisial'], ['Usia', 'usia'], ['JK', 'jk'], ['Pembimbing', 'pembimbing'], ['Catatan', 'catatan']];
  const cell = (x) => { const t = String(x ?? ''); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const rows = [...state.logs.values()].sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.created - b.created)
    .map((l) => cols.map(([, k]) => cell(typeof k === 'function' ? k(l) : l[k])).join(','));
  return [cols.map(([h]) => h).join(','), ...rows].join('\r\n');
}

function downloadCsv() {
  const blob = new Blob(['﻿' + logbookCsv()], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `logbook-koas-${tglLokal()}.csv`;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast('CSV diunduh');
}

export { renderLogbook, fmtTgl };
