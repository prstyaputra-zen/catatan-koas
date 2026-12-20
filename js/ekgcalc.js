// Hitungan EKG tanpa tampilan: koreksi perspektif, deteksi grid, interval, QTc, aksis, wilayah ST, dan bacaan AI.
// Semua fungsi murni (tanpa DOM) agar bisa diuji dan dipakai ulang.

// ---------- Koreksi perspektif (homografi) ----------
// Mencari H (3x3) yang memetakan 4 titik src -> 4 titik dst. Titik: [[x,y] x4].
export function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Ukuran hasil pelurusan dari 4 sudut (kiri-atas, kanan-atas, kanan-bawah, kiri-bawah), dibatasi maxSide.
export function warpSize(quad, maxSide = 2400) {
  const w = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  const h = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

// Meluruskan gambar: src {data,width,height} (ImageData), quad di koordinat src. Interpolasi bilinear.
export function warpImage(src, quad, w, h) {
  const H = homography([[0, 0], [w, 0], [w, h], [0, h]], quad); // tujuan -> sumber
  const out = new Uint8ClampedArray(w * h * 4);
  const { data, width: sw, height: sh } = src;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const wq = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / wq;
      const sy = (H[3] * x + H[4] * y + H[5]) / wq;
      const o = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 255; continue; }
      const x0 = sx | 0, y0 = sy | 0, x1 = Math.min(x0 + 1, sw - 1), y1 = Math.min(y0 + 1, sh - 1);
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * fx;
        const bot = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

// ---------- Deteksi grid kertas EKG ----------
// Profil: rata-rata "kemerahan" (garis grid merah/merah muda) atau kegelapan per kolom/baris.
export function gridProfiles(img, mode = 'red') {
  const { data, width: w, height: h } = img;
  const col = new Float64Array(w);
  const row = new Float64Array(h);
  // Resolusi penuh di sepanjang sumbu profil (garis grid tipis 1 px tidak boleh terlewat); sampel jarang di sumbu lain.
  const step = Math.max(1, Math.round(Math.max(w, h) / 900));
  const val = (i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    return mode === 'red' ? Math.max(0, r - (g + b) / 2) * (r > 110 ? 1 : 0.3) : 255 - (r + g + b) / 3;
  };
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x++) col[x] += val((y * w + x) * 4);
  for (let x = 0; x < w; x += step) for (let y = 0; y < h; y++) row[y] += val((y * w + x) * 4);
  return { col: Array.from(col), row: Array.from(row), step: 1 };
}

// Periode dominan sebuah profil (piksel) lewat autokorelasi ternormalisasi. Mengembalikan {period, score}.
export function dominantPeriod(profile, minLag = 3, maxLag = 120) {
  const n = profile.length;
  if (n < minLag * 4) return { best: 0, score: 0, small: 0, smallScore: 0 };
  const mean = profile.reduce((a, b) => a + b, 0) / n;
  const x = profile.map((v) => v - mean);
  const var0 = x.reduce((a, v) => a + v * v, 0);
  if (var0 <= 0) return { best: 0, score: 0, small: 0, smallScore: 0 };
  const top = Math.min(maxLag, Math.floor(n / 3));
  const ac = new Float64Array(top + 2);
  for (let L = minLag; L <= top + 1; L++) {
    let s = 0;
    for (let i = 0; i + L < n; i++) s += x[i] * x[i + L];
    ac[L] = s / var0 * (n / (n - L));
  }
  // Puncak lokal dengan nilai tertinggi; lalu cek apakah ada puncak di sepertiga/seperlimanya (kotak kecil).
  // Kelipatan periode punya puncak hampir sama tinggi; ambil lag terkecil yang tingginya ≥ 90% puncak tertinggi.
  const peaks = [];
  for (let L = minLag + 1; L <= top; L++) if (ac[L] > ac[L - 1] && ac[L] >= ac[L + 1] && ac[L] > 0) peaks.push(L);
  if (!peaks.length) return { best: 0, score: 0, small: 0, smallScore: 0 };
  const maxV = Math.max(...peaks.map((L) => ac[L]));
  const best = peaks.find((L) => ac[L] >= 0.9 * maxV);
  const bestV = ac[best];
  // Garis tebal tiap 5 kotak membuat puncak di kotak besar paling kuat; kotak kecil = puncak di sekitar best/5 bila ada.
  const peakNear = (target) => {
    let p = 0, pv = -Infinity;
    for (let L = Math.max(minLag + 1, Math.floor(target * 0.85)); L <= Math.min(top, Math.ceil(target * 1.15)); L++) {
      if (ac[L] > ac[L - 1] && ac[L] >= ac[L + 1] && ac[L] > pv) { p = L; pv = ac[L]; }
    }
    return p ? { p, pv } : null;
  };
  const small = best / 5 >= minLag ? peakNear(best / 5) : null;
  return { best: refine(ac, best), score: bestV, small: small && small.pv > 0.1 ? refine(ac, small.p) : 0, smallScore: small ? small.pv : 0 };
}

// Penghalusan puncak parabola agar periode tidak terkunci ke bilangan bulat.
function refine(ac, L) {
  const a = ac[L - 1], b = ac[L], c = ac[L + 1];
  const d = a - 2 * b + c;
  return d ? L + 0.5 * (a - c) / d : L;
}

// Ukuran 1 kotak kecil (1 mm) dalam piksel. Puncak autokorelasi terkuat bisa kotak kecil (1 mm) atau kotak besar (5 mm);
// pilihan diputuskan dari lebar kertas yang masuk akal (EKG 12 sadapan ± 250 mm, potongan 80–420 mm). null bila tidak yakin.
export function pickMm(per, sizePx) {
  const cands = [per.small, per.best / 5, per.best].filter((v) => v >= 2.5);
  for (const c of cands) {
    const mm = sizePx / c;
    if (mm >= 80 && mm <= 420) return c;
  }
  return 0;
}

export function detectGrid(img) {
  for (const mode of ['red', 'dark']) {
    const { col, row, step } = gridProfiles(img, mode);
    const a = dominantPeriod(col);
    const b = dominantPeriod(row);
    if (!a.best || !b.best) continue;
    const pa = pickMm({ small: a.small * step, best: a.best * step }, img.width);
    // Tinggi kertas tidak dipakai untuk memilih (bisa dipotong); baris mengikuti kandidat yang paling dekat dengan kolom.
    const rowCands = [b.small * step, b.best * step / 5, b.best * step].filter((v) => v > 0);
    const pb = rowCands.reduce((x, y) => (Math.abs(y - pa) < Math.abs(x - pa) ? y : x), rowCands[0] || 0);
    if (!pa || !pb) continue;
    const agree = Math.abs(pa - pb) / Math.max(pa, pb);
    if (agree < 0.12 && Math.min(a.score, b.score) > 0.08) {
      return { pxPerMm: (pa + pb) / 2, mode, confidence: Math.max(0, Math.min(1, Math.min(a.score, b.score) * 2) * (1 - agree)) };
    }
  }
  return null;
}

// ---------- Interval & laju ----------
export const msFromPx = (px, pxPerMm, speed = 25) => (px / pxPerMm) / speed * 1000;
export const mmFromPx = (px, pxPerMm) => px / pxPerMm;
export const bpmFromRR = (rrMs) => (rrMs > 0 ? 60000 / rrMs : null);

export function qtc(qtMs, rrMs) {
  if (!(qtMs > 0 && rrMs > 0)) return null;
  const rr = rrMs / 1000;
  const hr = 60 / rr;
  return {
    bazett: qtMs / Math.sqrt(rr),
    fridericia: qtMs / Math.cbrt(rr),
    framingham: qtMs + 154 * (1 - rr),
    hodges: qtMs + 1.75 * (hr - 60),
  };
}

// Aksis listrik dari amplitudo bersih QRS (mm, boleh negatif) di sadapan I dan aVF.
export function axisDeg(netI, netAVF) {
  if (!Number.isFinite(netI) || !Number.isFinite(netAVF) || (netI === 0 && netAVF === 0)) return null;
  return Math.round(Math.atan2(netAVF, netI) * 180 / Math.PI);
}

export function axisLabel(deg) {
  if (deg == null) return '';
  if (deg >= -30 && deg <= 90) return 'Normal (−30° sampai +90°)';
  if (deg < -30 && deg >= -90) return 'Deviasi aksis kiri (LAD)';
  if (deg > 90 && deg <= 180) return 'Deviasi aksis kanan (RAD)';
  return 'Aksis ekstrem (northwest)';
}

export function rateLabel(bpm) {
  if (bpm == null) return '';
  if (bpm < 60) return 'Bradikardia (< 60/menit)';
  if (bpm > 100) return 'Takikardia (> 100/menit)';
  return 'Normal (60–100/menit)';
}

export function prLabel(ms) {
  if (ms == null) return '';
  if (ms < 120) return 'Pendek (< 120 ms): pikirkan pre-eksitasi (WPW) atau ritme junctional';
  if (ms > 200) return 'Memanjang (> 200 ms): AV blok derajat 1';
  return 'Normal (120–200 ms)';
}

export function qrsLabel(ms) {
  if (ms == null) return '';
  if (ms >= 120) return 'Lebar (≥ 120 ms): BBB, ritme ventrikel, hiperkalemia, pre-eksitasi, atau pacu';
  if (ms >= 110) return 'Agak lebar (110–119 ms): IVCD atau BBB inkomplet';
  return 'Normal (< 110 ms)';
}

// Batas QTc: >450 ms (laki-laki) / >460 ms (perempuan) memanjang; ≥500 ms risiko torsades tinggi; <350 ms pendek.
export function qtcLabel(ms, sex = '') {
  if (ms == null) return '';
  if (ms >= 500) return 'Sangat memanjang (≥ 500 ms): risiko torsades de pointes tinggi';
  const batas = sex === 'P' ? 460 : 450;
  if (ms > batas) return `Memanjang (> ${batas} ms${sex ? '' : ' laki-laki, > 460 ms perempuan'})`;
  if (ms < 350) return 'Pendek (< 350 ms): pikirkan hiperkalsemia, digoksin, short QT';
  return 'Normal';
}

// ---------- Wilayah ST ----------
export const LEADS = ['I', 'II', 'III', 'aVR', 'aVL', 'aVF', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6'];

export const TERRITORIES = [
  { key: 'inferior', label: 'Inferior', leads: ['II', 'III', 'aVF'], artery: 'RCA (sering) atau LCx', recip: 'depresi resiprokal di I/aVL' },
  { key: 'septal', label: 'Septal', leads: ['V1', 'V2'], artery: 'LAD proksimal (cabang septal)' },
  { key: 'anterior', label: 'Anterior', leads: ['V3', 'V4'], artery: 'LAD' },
  { key: 'lateral', label: 'Lateral', leads: ['I', 'aVL', 'V5', 'V6'], artery: 'LCx atau diagonal LAD', recip: 'depresi resiprokal di inferior' },
];

// stMap: { lead: 'up' | 'down' }. Wilayah dianggap bermakna bila ≥ 2 sadapan bersebelahan di wilayah itu elevasi.
export function stTerritories(stMap) {
  const up = (l) => stMap[l] === 'up';
  const out = [];
  for (const t of TERRITORIES) {
    const hit = t.leads.filter(up);
    if (hit.length >= 2) out.push({ ...t, hit });
  }
  // Gabungan yang lazim disebut: anteroseptal (V1–V4), anterolateral (V3–V6 + I/aVL), anterior luas.
  const keys = out.map((t) => t.key);
  let name = '';
  if (keys.includes('septal') && keys.includes('anterior') && keys.includes('lateral')) name = 'Anterior luas (extensive anterior)';
  else if (keys.includes('septal') && keys.includes('anterior')) name = 'Anteroseptal';
  else if (keys.includes('anterior') && keys.includes('lateral')) name = 'Anterolateral';
  else if (keys.includes('inferior') && keys.includes('lateral')) name = 'Inferolateral';
  const downs = LEADS.filter((l) => stMap[l] === 'down');
  const posterior = ['V1', 'V2', 'V3'].filter((l) => stMap[l] === 'down').length >= 2 && !keys.includes('septal') && !keys.includes('anterior');
  const avrPattern = stMap.aVR === 'up' && downs.length >= 6;
  return { territories: out, name, downs, posterior, avrPattern };
}

// ---------- Pola berbahaya (rujukan untuk checklist) ----------
export const DANGER = [
  { key: 'stemi', label: 'STEMI', crit: 'ST elevasi baru di titik J pada ≥ 2 sadapan bersebelahan: ≥ 1 mm di semua sadapan kecuali V2–V3. V2–V3: ≥ 2 mm laki-laki ≥ 40 th, ≥ 2,5 mm laki-laki < 40 th, ≥ 1,5 mm perempuan (Fourth Universal Definition of MI, 2018).', act: 'Aktifkan jalur STEMI: reperfusi (IKP primer, door-to-balloon ≤ 90 menit, atau fibrinolitik bila IKP tidak tersedia tepat waktu).' },
  { key: 'posterior', label: 'Infark posterior', crit: 'Depresi ST horizontal di V1–V3 dengan R tinggi dan T tegak di V1–V2; konfirmasi elevasi ST ≥ 0,5 mm di V7–V9.', act: 'Rekam V7–V9; tatalaksana sebagai STEMI ekuivalen.' },
  { key: 'dewinter', label: 'Pola de Winter', crit: 'Depresi ST upsloping > 1 mm di titik J V1–V6 dengan T tinggi simetris; sering elevasi ST ringan di aVR.', act: 'STEMI ekuivalen (oklusi LAD proksimal): konsultasi kardiologi segera.' },
  { key: 'wellens', label: 'Sindrom Wellens', crit: 'T bifasik (tipe A) atau inversi T dalam simetris (tipe B) di V2–V3 saat nyeri dada mereda; ST hampir isoelektrik, tanpa Q patologis.', act: 'Stenosis kritis LAD proksimal: rawat, konsul kardiologi, hindari uji latih (stress test).' },
  { key: 'sgarbossa', label: 'Sgarbossa (LBBB/pacu)', crit: 'Elevasi ST konkordan ≥ 1 mm (5 poin), depresi ST konkordan ≥ 1 mm di V1–V3 (3 poin), elevasi ST diskordan berlebihan ≥ 5 mm (2 poin); skor ≥ 3 mendukung infark. Modifikasi Smith: rasio ST/S ≤ −0,25.', act: 'Infark pada LBBB/pacu: tatalaksana sebagai STEMI.' },
  { key: 'avr', label: 'Elevasi ST aVR + depresi difus', crit: 'Elevasi ST di aVR (± V1) dengan depresi ST di ≥ 6 sadapan lain.', act: 'Iskemia subendokardial difus (LMCA, penyakit 3 pembuluh, atau sebab sekunder seperti takikardia/anemia berat).' },
  { key: 'hyperk', label: 'Hiperkalemia', crit: 'T runcing (peaked), PR memanjang, P mendatar/hilang, QRS melebar, hingga gelombang sinus.', act: 'Cek kalium segera; kalsium glukonas IV bila ada perubahan EKG, insulin-glukosa, salbutamol nebul.' },
  { key: 'brugada', label: 'Brugada tipe 1', crit: 'Elevasi ST coved ≥ 2 mm di ≥ 1 sadapan V1–V2 diikuti T negatif.', act: 'Risiko henti jantung mendadak: rujuk kardiologi/elektrofisiologi; hindari obat pemicu, atasi demam.' },
  { key: 'wpw', label: 'Pre-eksitasi (WPW)', crit: 'PR < 120 ms, gelombang delta, QRS > 110 ms.', act: 'Bila disertai AF cepat: hindari penghambat nodus AV (adenosin, verapamil, digoksin, beta bloker); pertimbangkan prokainamid atau kardioversi.' },
  { key: 'longqt', label: 'QT memanjang', crit: 'QTc ≥ 500 ms atau QTc memanjang dengan gejala (sinkop, kejang).', act: 'Hentikan obat pemanjang QT, koreksi K dan Mg; waspada torsades.' },
  { key: 'avb', label: 'AV blok derajat tinggi', crit: 'Mobitz II (QRS hilang tiba-tiba tanpa PR memanjang) atau AV blok total (P dan QRS tidak berhubungan).', act: 'Siapkan pacu transkutan; atropin sering tidak efektif pada blok infranodal.' },
  { key: 'vt', label: 'Takikardia QRS lebar', crit: 'Laju > 100/menit dengan QRS ≥ 120 ms; anggap VT sampai terbukti lain (disosiasi AV, capture/fusion beat, konkordansi prekordial).', act: 'Tidak stabil: kardioversi tersinkron. Stabil: amiodaron, konsul.' },
];

// ---------- Bacaan AI (Gemini) ----------
export const EKG_AI_SYSTEM = `Kamu kardiolog yang membimbing koas di Indonesia membaca EKG 12 sadapan dari foto/pindaian. Jawab dalam Bahasa Indonesia.
Aturan:
- Baca hanya yang terlihat di gambar. Bila bagian tidak terbaca (buram, terpotong, sadapan hilang), katakan tidak yakin dan beri null; jangan mengarang angka.
- Pengukuran koas (bila diberikan) berasal dari kaliper digital dan biasanya lebih akurat daripada perkiraan visual; bila pembacaanmu berbeda jauh, sebutkan.
- Sebutkan sadapan spesifik untuk setiap temuan.
- Kotak penanda: koordinat [ymin, xmin, ymax, xmax] dinormalisasi 0-1000 terhadap gambar, mengelilingi kompleks/segmen yang dimaksud.
- Ini untuk belajar dan second opinion, bukan diagnosis final.
Keluarkan HANYA JSON valid dengan bentuk:
{"kualitas":"baik|cukup|buruk","catatan_kualitas":"","laju_bpm":null,"ritme":"","sinus":null,"aksis_derajat":null,"aksis":"","gelombang_p":"","pr_ms":null,"qrs_ms":null,"qt_ms":null,"qtc_ms":null,"qrs":"","st":"","gelombang_t":"","temuan":[{"lead":"V2","label":"Elevasi ST 3 mm","box":[0,0,0,0],"penting":true}],"pola_bahaya":[""],"kesimpulan":"","diferensial":[""],"saran":"","keyakinan":"rendah|sedang|tinggi"}`;

export function parseAiReading(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Jawaban AI tidak berisi JSON');
  let j;
  try { j = JSON.parse(m[0]); } catch { throw new Error('JSON dari AI tidak valid'); }
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : null);
  const str = (v) => (v == null ? '' : String(v)).slice(0, 800);
  const arr = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 12) : []);
  const temuan = (Array.isArray(j.temuan) ? j.temuan : []).slice(0, 24).map((t) => {
    const box = Array.isArray(t?.box) && t.box.length === 4 && t.box.every((v) => Number.isFinite(+v)) ? t.box.map((v) => Math.max(0, Math.min(1000, +v))) : null;
    return { lead: str(t?.lead).slice(0, 12), label: str(t?.label).slice(0, 120), box, penting: !!t?.penting };
  }).filter((t) => t.label);
  return {
    kualitas: str(j.kualitas), catatan_kualitas: str(j.catatan_kualitas),
    laju_bpm: num(j.laju_bpm), ritme: str(j.ritme), sinus: typeof j.sinus === 'boolean' ? j.sinus : null,
    aksis_derajat: num(j.aksis_derajat), aksis: str(j.aksis), gelombang_p: str(j.gelombang_p),
    pr_ms: num(j.pr_ms), qrs_ms: num(j.qrs_ms), qt_ms: num(j.qt_ms), qtc_ms: num(j.qtc_ms),
    qrs: str(j.qrs), st: str(j.st), gelombang_t: str(j.gelombang_t),
    temuan, pola_bahaya: arr(j.pola_bahaya), kesimpulan: str(j.kesimpulan), diferensial: arr(j.diferensial),
    saran: str(j.saran), keyakinan: str(j.keyakinan),
  };
}

// Selisih antara bacaan AI dan ukuran kaliper yang melewati batas toleransi.
export const TOLERANCE = { bpm: 0.15, pr: 40, qrs: 30, qtc: 40 };
export function mismatches(ai, m) {
  const out = [];
  if (ai.laju_bpm != null && m.bpm != null && Math.abs(ai.laju_bpm - m.bpm) / m.bpm > TOLERANCE.bpm) out.push({ key: 'bpm', label: 'Laju', ai: `${Math.round(ai.laju_bpm)}/menit`, kamu: `${Math.round(m.bpm)}/menit` });
  if (ai.pr_ms != null && m.pr != null && Math.abs(ai.pr_ms - m.pr) > TOLERANCE.pr) out.push({ key: 'pr', label: 'PR', ai: `${Math.round(ai.pr_ms)} ms`, kamu: `${Math.round(m.pr)} ms` });
  if (ai.qrs_ms != null && m.qrs != null && Math.abs(ai.qrs_ms - m.qrs) > TOLERANCE.qrs) out.push({ key: 'qrs', label: 'QRS', ai: `${Math.round(ai.qrs_ms)} ms`, kamu: `${Math.round(m.qrs)} ms` });
  if (ai.qtc_ms != null && m.qtc != null && Math.abs(ai.qtc_ms - m.qtc) > TOLERANCE.qtc) out.push({ key: 'qtc', label: 'QTc', ai: `${Math.round(ai.qtc_ms)} ms`, kamu: `${Math.round(m.qtc)} ms` });
  return out;
}
