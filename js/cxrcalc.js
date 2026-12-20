// Pembacaan foto toraks (CXR) sistematis: teknik (RIPE), lalu ABCDE. Murni data dan perhitungan, tanpa DOM.

export const SIDE = { ka: 'kanan', ki: 'kiri', bi: 'bilateral' };
export const ZONE = { atas: 'zona atas', tengah: 'zona tengah', bawah: 'zona bawah' };

// Pilihan tunggal per butir. Pilihan pertama = normal (dipakai bila tidak diisi tidak dianggap apa pun).
export const TECH = [
  { key: 'proj', label: 'Proyeksi', opts: [['pa', 'PA tegak'], ['ap', 'AP'], ['sup', 'AP berbaring']] },
  { key: 'rot', label: 'Rotasi', hint: 'Ujung medial klavikula berjarak sama dari prosesus spinosus.', opts: [['ok', 'Simetris'], ['rot', 'Berotasi']] },
  { key: 'insp', label: 'Inspirasi', hint: 'Cukup bila 9-10 iga posterior (atau 6 anterior) di atas diafragma kanan.', opts: [['ok', 'Cukup'], ['kurang', 'Kurang'], ['hiper', 'Berlebih']] },
  { key: 'exp', label: 'Eksposur', hint: 'Cukup bila korpus vertebra torakal tampak samar di balik jantung.', opts: [['ok', 'Cukup'], ['under', 'Kurang (terlalu putih)'], ['over', 'Berlebih (terlalu hitam)']] },
];

export const TRAKEA = [['tengah', 'Di tengah'], ['ka', 'Bergeser ke kanan'], ['ki', 'Bergeser ke kiri']];
export const MEDIASTINUM = [['normal', 'Normal'], ['lebar', 'Melebar']];
export const BATAS = [['jelas', 'Jelas'], ['ka', 'Kabur kanan (silhouette)'], ['ki', 'Kabur kiri (silhouette)']];

// Temuan paru dan pleura, masing-masing dengan sisi; sebagian dengan zona.
export const FINDS = [
  { key: 'kons', label: 'Konsolidasi', zone: true, hint: 'Opasitas homogen, bisa dengan air bronchogram.' },
  { key: 'efusi', label: 'Efusi pleura', hint: 'Sudut kostofrenikus tumpul, meniskus; masif bila mendorong mediastinum.' },
  { key: 'ptx', label: 'Pneumotoraks', hint: 'Garis pleura viseral tipis, tanpa corakan paru di luarnya.' },
  { key: 'massa', label: 'Massa atau nodul', zone: true, hint: 'Nodul < 3 cm, massa >= 3 cm.' },
  { key: 'kav', label: 'Kavitas', zone: true, hint: 'Lusen berdinding; TB bila di zona atas.' },
  { key: 'milier', label: 'Pola milier/retikulonodular', hint: 'Nodul kecil difus, seperti butir jagung.' },
  { key: 'kolaps', label: 'Kolaps/atelektasis', zone: true, hint: 'Opasitas dengan tanda kehilangan volume (fisura, trakea, diafragma tertarik).' },
  { key: 'edema', label: 'Edema/kongesti paru', hint: 'Sefalisasi, Kerley B, opasitas perihiler (batwing), efusi bilateral.' },
  { key: 'hiper', label: 'Hiperinflasi', hint: 'Diafragma mendatar, > 10 iga posterior, ruang retrosternal lebar.' },
  { key: 'fibro', label: 'Fibrosis', zone: true, hint: 'Garis kasar, retraksi, sering pada bekas TB di apeks.' },
];

export const DIAF = [
  { key: 'cpka', label: 'Sudut kostofrenikus kanan tumpul' },
  { key: 'cpki', label: 'Sudut kostofrenikus kiri tumpul' },
  { key: 'free', label: 'Udara bebas di bawah diafragma' },
  { key: 'elka', label: 'Hemidiafragma kanan terangkat' },
  { key: 'elki', label: 'Hemidiafragma kiri terangkat' },
];

export const LAIN = [
  { key: 'fraktur', label: 'Fraktur iga' },
  { key: 'emsub', label: 'Emfisema subkutis' },
  { key: 'ett', label: 'ETT', check: 'ujung ETT 3-5 cm di atas karina' },
  { key: 'cvc', label: 'CVC', check: 'ujung CVC di vena kava superior/atrium kanan atas, tanpa pneumotoraks' },
  { key: 'ngt', label: 'NGT', check: 'NGT lurus di tengah, menembus diafragma, ujung di lambung' },
  { key: 'wsd', label: 'WSD/selang dada', check: 'lubang terakhir selang di dalam rongga toraks' },
  { key: 'ppm', label: 'Pacu jantung' },
  { key: 'stern', label: 'Kawat sternotomi' },
];

export const DANGER = [
  { key: 'tension', label: 'Tension pneumotoraks', act: 'Diagnosis klinis: dekompresi jarum/finger thoracostomy segera, jangan menunggu foto. Lanjut WSD.' },
  { key: 'ptx', label: 'Pneumotoraks', act: 'Nilai ukuran dan klinis; aspirasi atau WSD sesuai pedoman, konsul bedah toraks/paru.' },
  { key: 'free', label: 'Udara bebas subdiafragma', act: 'Curiga perforasi organ berongga: puasakan, resusitasi, konsul bedah segera.' },
  { key: 'efusimasif', label: 'Efusi masif dengan pendorongan mediastinum', act: 'Torakosentesis/WSD; cari penyebab (keganasan, empiema, hemotoraks).' },
  { key: 'mediastinum', label: 'Mediastinum melebar', act: 'Curiga diseksi aorta atau cedera vaskular sesuai klinis: CT angiografi, kontrol tekanan darah.' },
  { key: 'edema', label: 'Edema paru', act: 'Posisi duduk, oksigen, diuretik/nitrat sesuai hemodinamik; cari penyebab (SKA, aritmia, gagal ginjal).' },
  { key: 'alat', label: 'Posisi alat perlu dicek', act: 'Jangan pakai NGT/CVC sebelum posisi ujung dipastikan benar.' },
];

// CTR dari 4 garis vertikal (dalam piksel gambar): batas jantung kanan-kiri dan batas dalam toraks kanan-kiri.
export function ctr(lines) {
  if (!lines) return null;
  const { j1, j2, t1, t2 } = lines;
  const heart = Math.abs(j2 - j1), thorax = Math.abs(t2 - t1);
  if (!(heart > 0 && thorax > 0) || heart >= thorax) return null;
  return Math.round((heart * 100) / thorax) / 100;
}

export function ctrLabel(r, proj) {
  if (r == null) return '';
  if (proj && proj !== 'pa') return r > 0.5 ? 'Tampak membesar, tetapi foto AP memperbesar jantung: tidak bisa memastikan kardiomegali' : 'Dalam batas normal';
  return r > 0.5 ? 'Kardiomegali (> 0,5 pada PA)' : 'Dalam batas normal';
}

const opposite = { ka: 'ki', ki: 'ka' };

// Pola berbahaya yang disarankan dari isian (koas tetap yang memutuskan).
export function suggestedDanger(s) {
  const out = new Set();
  const f = s.finds || {};
  if (f.ptx) out.add('ptx');
  if (f.ptx && f.ptx !== 'bi' && s.trakea === opposite[f.ptx]) out.add('tension');
  if (f.efusi && f.efusi !== 'bi' && s.trakea === opposite[f.efusi]) out.add('efusimasif');
  if (s.many?.has('free')) out.add('free');
  if (s.med === 'lebar') out.add('mediastinum');
  if (f.edema) out.add('edema');
  if (['ett', 'cvc', 'ngt', 'wsd'].some((k) => s.many?.has(k))) out.add('alat');
  return out;
}

const fmt = (x) => String(x).replace('.', ',');
const pick = (list, v) => (list.find(([k]) => k === v) || [])[1] || '';

export function composeKesimpulan(s) {
  const parts = [];
  const tech = [];
  const proj = pick(TECH[0].opts, s.tech?.proj);
  if (proj) tech.push(`Foto toraks ${proj}`);
  if (s.tech?.insp) tech.push(`inspirasi ${pick(TECH[2].opts, s.tech.insp).toLowerCase()}`);
  if (s.tech?.rot === 'rot') tech.push('berotasi');
  if (s.tech?.exp && s.tech.exp !== 'ok') tech.push(`eksposur ${pick(TECH[3].opts, s.tech.exp).toLowerCase()}`);
  if (tech.length) parts.push(tech.join(', ') + '.');
  if (s.trakea) parts.push(s.trakea === 'tengah' ? 'Trakea di tengah.' : `Trakea ${pick(TRAKEA, s.trakea).toLowerCase()}.`);
  const fs = FINDS.filter((x) => s.finds?.[x.key]).map((x) => {
    const z = x.zone && s.zones?.[x.key] ? ` ${ZONE[s.zones[x.key]]}` : '';
    return `${x.label.toLowerCase()} ${SIDE[s.finds[x.key]]}${z}`;
  });
  if (fs.length) parts.push(fs.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.');
  else if (s.lungChecked) parts.push('Paru dan pleura tidak tampak kelainan.');
  const r = ctr(s.ctrLines);
  if (r != null) { const l = ctrLabel(r, s.tech?.proj); parts.push(`CTR ${fmt(r)}: ${l[0].toLowerCase()}${l.slice(1)}.`); }
  if (s.med === 'lebar') parts.push('Mediastinum melebar.');
  if (s.batas && s.batas !== 'jelas') parts.push(`Batas jantung ${pick(BATAS, s.batas).toLowerCase()}.`);
  const d = DIAF.filter((x) => s.many?.has(x.key)).map((x) => x.label.toLowerCase());
  if (d.length) parts.push(d.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.');
  const l = LAIN.filter((x) => s.many?.has(x.key)).map((x) => x.label);
  if (l.length) parts.push(`Lain-lain: ${l.join(', ')}.`);
  return parts.join(' ');
}

export const CXR_AI_SYSTEM = `Kamu radiolog yang membimbing koas di Indonesia membaca foto toraks (CXR) dari foto/pindaian. Jawab dalam Bahasa Indonesia.
Aturan:
- Baca hanya yang terlihat. Bila kualitas tidak cukup atau bagian terpotong, katakan tidak yakin; jangan mengarang.
- Ikuti urutan sistematis: teknik (proyeksi, rotasi, inspirasi, eksposur), trakea/jalan napas, paru dan pleura, jantung dan mediastinum, diafragma, tulang/jaringan lunak/alat.
- Ingat sisi: kanan pasien tampil di kiri gambar pada proyeksi PA/AP standar, kecuali ada penanda sisi yang menyatakan lain.
- Pembacaan koas (bila diberikan) adalah pendapatnya sendiri; bila berbeda dengan pembacaanmu, sebutkan dengan sopan.
- Kotak penanda: koordinat [ymin, xmin, ymax, xmax] dinormalisasi 0-1000 terhadap gambar.
- Ini untuk belajar dan second opinion, bukan diagnosis final.
Keluarkan HANYA JSON valid dengan bentuk:
{"kualitas":"baik|cukup|buruk","teknik":"","trakea":"","paru_pleura":"","jantung_mediastinum":"","ctr":null,"diafragma":"","lain":"","alat":[""],"temuan":[{"label":"Konsolidasi lobus bawah kanan","box":[0,0,0,0],"penting":true}],"pola_bahaya":[""],"kesimpulan":"","diferensial":[""],"saran":"","keyakinan":"rendah|sedang|tinggi"}`;

export function parseCxrAi(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Jawaban AI tidak berisi JSON');
  let j;
  try { j = JSON.parse(m[0]); } catch { throw new Error('JSON dari AI tidak valid'); }
  const str = (v) => (v == null ? '' : String(v)).slice(0, 800);
  const arr = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 12) : []);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\s*\d+([.,]\d+)?\s*$/.test(v) ? Number(v.replace(',', '.')) : null);
  const temuan = (Array.isArray(j.temuan) ? j.temuan : []).slice(0, 16).map((t) => {
    const box = Array.isArray(t?.box) && t.box.length === 4 && t.box.every((v) => Number.isFinite(+v)) ? t.box.map((v) => Math.max(0, Math.min(1000, +v))) : null;
    return { label: str(t?.label).slice(0, 120), box: box && box[2] > box[0] && box[3] > box[1] ? box : null, penting: !!t?.penting };
  }).filter((t) => t.label);
  const c = num(j.ctr);
  return {
    kualitas: str(j.kualitas), teknik: str(j.teknik), trakea: str(j.trakea), paru_pleura: str(j.paru_pleura),
    jantung_mediastinum: str(j.jantung_mediastinum), ctr: c != null && c > 0.2 && c < 0.9 ? c : null,
    diafragma: str(j.diafragma), lain: str(j.lain), alat: arr(j.alat), temuan, pola_bahaya: arr(j.pola_bahaya),
    kesimpulan: str(j.kesimpulan), diferensial: arr(j.diferensial), saran: str(j.saran), keyakinan: str(j.keyakinan),
  };
}
