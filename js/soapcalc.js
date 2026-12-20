// SOAP, SBAR, dan NEWS2: fungsi murni (tanpa DOM) agar bisa diuji.
// NEWS2 mengikuti Royal College of Physicians, National Early Warning Score 2 (2017), untuk dewasa ≥ 16 tahun, bukan ibu hamil.

// Poin per parameter. Batas atas tiap rentang inklusif (contoh: suhu 36,0 masih poin 1, 36,1 poin 0).
const band = (x, steps) => { for (const [max, pts] of steps) if (x <= max) return pts; return steps[steps.length - 1][1]; };
const RR = [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]];
const SPO2_1 = [[91, 3], [93, 2], [95, 1], [Infinity, 0]];
const SBP = [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]];
const HR = [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]];
const TEMP = [[35, 3], [36, 1], [38, 0], [39, 1], [Infinity, 2]];

// Skala SpO2 2: hanya untuk pasien dengan target saturasi 88–92% (gagal napas hiperkapnia) yang ditetapkan dokter.
function spo2Scale2(spo2, onO2) {
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92 || !onO2) return 0;
  if (spo2 <= 94) return 1;
  if (spo2 <= 96) return 2;
  return 3;
}

export const AVPU = [
  ['A', 'Sadar penuh (Alert)'],
  ['C', 'Bingung baru (Confusion)'],
  ['V', 'Respons terhadap suara'],
  ['P', 'Respons terhadap nyeri'],
  ['U', 'Tidak respons'],
];

const ok = (x) => typeof x === 'number' && Number.isFinite(x);

// v: { rr, spo2, scale2, o2, sbp, hr, avpu, temp }. Mengembalikan null bila belum ada satu pun tanda vital.
export function news2(v) {
  const items = [
    { key: 'rr', label: 'Laju napas', pts: ok(v.rr) ? band(v.rr, RR) : null },
    { key: 'spo2', label: v.scale2 ? 'SpO₂ (skala 2)' : 'SpO₂', pts: ok(v.spo2) ? (v.scale2 ? spo2Scale2(v.spo2, !!v.o2) : band(v.spo2, SPO2_1)) : null },
    { key: 'o2', label: 'Oksigen tambahan', pts: v.o2 ? 2 : 0 },
    { key: 'sbp', label: 'TD sistolik', pts: ok(v.sbp) ? band(v.sbp, SBP) : null },
    { key: 'hr', label: 'Nadi', pts: ok(v.hr) ? band(v.hr, HR) : null },
    { key: 'avpu', label: 'Kesadaran', pts: !v.avpu || v.avpu === 'A' ? 0 : 3 },
    { key: 'temp', label: 'Suhu', pts: ok(v.temp) ? band(v.temp, TEMP) : null },
  ];
  const missing = items.filter((x) => x.pts === null).map((x) => x.label);
  if (missing.length === 5) return null;
  const total = items.reduce((s, x) => s + (x.pts || 0), 0);
  const anyThree = items.some((x) => x.pts === 3);
  let level, risk, response;
  if (total >= 7) {
    level = 'high'; risk = 'Risiko tinggi';
    response = 'Respons darurat: lapor dokter segera, pertimbangkan tim gawat darurat/ICU, pantau terus-menerus.';
  } else if (total >= 5) {
    level = 'high'; risk = 'Risiko sedang';
    response = 'Respons segera: dokter menilai pasien sekarang, pantau tanda vital minimal tiap jam.';
  } else if (anyThree) {
    level = 'warn'; risk = 'Risiko rendah-sedang';
    response = 'Satu parameter bernilai 3: minta dokter menilai segera, pantau minimal tiap jam.';
  } else if (total >= 1) {
    level = 'warn'; risk = 'Risiko rendah';
    response = 'Nilai ulang oleh perawat/dokter jaga, pantau tiap 4–6 jam.';
  } else {
    level = 'ok'; risk = 'Risiko rendah';
    response = 'Pemantauan rutin minimal tiap 12 jam.';
  }
  return { total, items, anyThree, level, risk, response, complete: !missing.length, missing };
}

// Penulisan angka gaya Indonesia (koma desimal).
const id = (x) => String(x).replace('.', ',');

// Satu baris tanda vital untuk O (SOAP) atau A (SBAR). Kosong bila tidak ada isian.
export function vitalsLine(v) {
  const p = [];
  if (ok(v.sbp)) p.push(`TD ${v.sbp}${ok(v.dbp) ? '/' + v.dbp : ''} mmHg`);
  if (ok(v.hr)) p.push(`N ${v.hr}x/mnt`);
  if (ok(v.rr)) p.push(`RR ${v.rr}x/mnt`);
  if (ok(v.temp)) p.push(`S ${id(v.temp)} °C`);
  if (ok(v.spo2)) p.push(`SpO₂ ${v.spo2}%${v.o2 ? ` dengan O₂${v.o2txt ? ' ' + v.o2txt : ''}` : ' udara ruang'}`);
  if (v.avpu && v.avpu !== 'A') p.push(`kesadaran: ${(AVPU.find(([k]) => k === v.avpu) || [, ''])[1].toLowerCase()}`);
  else if (p.length) p.push('sadar penuh');
  return p.join(', ');
}

export function patientLine(pt) {
  return [pt.inisial, pt.usia ? `${pt.usia} th` : '', pt.jk, pt.bed ? `bed ${pt.bed}` : ''].map((x) => String(x || '').trim()).filter(Boolean).join(', ');
}

const block = (label, text) => {
  const t = String(text || '').trim();
  if (!t) return '';
  const lines = t.split('\n');
  return `${label}: ${lines[0]}${lines.slice(1).map((l) => '\n   ' + l).join('')}`;
};

// Teks siap salin/tempel (WhatsApp, rekam medis): baris label pendek, tanpa format Markdown.
export function formatHandover(mode, pt, v, f, score) {
  const head = [mode === 'sbar' ? 'SBAR' : 'SOAP', patientLine(pt)].filter(Boolean).join(' ');
  const vit = vitalsLine(v);
  const ews = score ? `NEWS2 ${score.total} (${score.risk.toLowerCase()})${score.complete ? '' : ', belum lengkap'}` : '';
  const vitBlock = [vit, ews].filter(Boolean).join('. ');
  const parts = [head, pt.dx ? `Dx: ${pt.dx.trim()}` : ''];
  if (mode === 'sbar') {
    parts.push(block('S', f.s), block('B', f.b), block('A', [vitBlock, f.a].filter((x) => String(x || '').trim()).join('\n')), block('R', f.r));
  } else {
    parts.push(block('S', f.s), block('O', [vitBlock, f.o].filter((x) => String(x || '').trim()).join('\n')), block('A', f.a), block('P', f.p));
  }
  return parts.filter(Boolean).join('\n');
}

// Peringatan identitas: catatan serah terima sering dikirim lewat chat, jadi nama lengkap dan nomor RM harus dicegah.
export function identityWarnings(text) {
  const t = String(text || '');
  const w = [];
  // Spasi dan tanda hubung di antara angka diabaikan (0812 3456, 01-23-45); titik tidak, agar 150.000 (trombosit) tidak terhitung.
  if (/\d{6,}/.test(t.replace(/(\d)[ -](?=\d)/g, '$1'))) w.push('Ada deretan 6 angka atau lebih, mungkin No. RM, NIK, atau nomor telepon.');
  if (/\b(Tn|Ny|Nn|Nona|An|Sdr|Sdri|Bpk|Bapak|Ibu|By)\.?\s+[A-Z][a-z]{2,}/.test(t)) w.push('Sepertinya ada nama lengkap pasien. Pakai inisial, mis. "Tn. S".');
  return w;
}
