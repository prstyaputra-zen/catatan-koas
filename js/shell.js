// Kerangka aplikasi: navigasi utama (tab bawah di HP, rel samping di layar lebar) dan penanda tab aktif.
import { icon } from './icons.js';

// Tiap area punya "kanal" warna sendiri, seperti kanal tanda vital di monitor pasien.
const TABS = [
  { key: 'catatan', href: '#/', label: 'Catatan', ic: 'read' },
  { key: 'alat', href: '#/alat', label: 'Alat', ic: 'stethoscope' },
  { key: 'latihan', href: '#/latihan', label: 'Latihan', ic: 'cap' },
  { key: 'ai', href: '#/ai', label: 'AI', ic: 'sparkles' },
  { key: 'pengaturan', href: '#/pengaturan', label: 'Pengaturan', ic: 'settings', railOnly: true },
];

// Halaman yang memenuhi layar (menulis, presentasi, sesi kuis/jaga) tanpa navigasi utama.
const IMMERSIVE = new Set(['ubah', 'baru', 'tempel', 'tutor', 'kuis', 'jaga']);

const TAB_OF = {
  '': 'catatan', home: 'catatan', cari: 'catatan', catatan: 'catatan', cepat: 'catatan',
  alat: 'alat', logbook: 'alat',
  latihan: 'latihan', pengingat: 'latihan', kuis: 'latihan', jaga: 'latihan', tutor: 'latihan', 'tebak-ekg': 'latihan', 'tebak-cxr': 'latihan',
  ai: 'ai',
  pengaturan: 'pengaturan',
};

export const PULSE_MARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 13h4l2-6 4 12 3-9 2 3h5"/></svg>';

export function initShell() {
  const nav = document.getElementById('tabbar');
  if (!nav || nav.childElementCount) return;
  nav.innerHTML = `<a href="#/" class="rail-brand" aria-label="Catatan Koas, ke beranda"><span class="logo">${PULSE_MARK}</span><span>Catatan Koas</span></a>`
    + TABS.map((t) => `<a href="${t.href}" class="tab tab-${t.key}${t.railOnly ? ' rail-only' : ''}" data-tab="${t.key}"><span class="tab-ic">${icon(t.ic)}${t.key === 'ai' ? '<span id="aibadge" class="aibadge hidden" aria-label="revisi menunggu"></span>' : ''}</span><span class="tab-label">${t.label}</span></a>`).join('');
}

export function setNav(page, arg) {
  const immersive = IMMERSIVE.has(page) || (page === 'cepat' && !!arg);
  document.body.dataset.nav = immersive ? 'off' : 'on';
  const active = TAB_OF[page || ''] || 'catatan';
  document.querySelectorAll('#tabbar .tab').forEach((a) => {
    if (a.dataset.tab === active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}
