// Hitungan klinis murni (tanpa DOM): analisis gas darah, elektrolit, fungsi ginjal, dosis drip, skor klinis.
// Satuan mengikuti laporan lab Indonesia: pCO2/PaO2 mmHg, HCO3/Na/Cl mmol/L, albumin g/dL,
// kreatinin/glukosa/kalsium mg/dL.

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const ok = (x) => typeof x === 'number' && Number.isFinite(x);

// ---------- Analisis gas darah ----------
export const ABG_NORMAL = { ph: [7.35, 7.45], pco2: [35, 45], hco3: [22, 26], ag: 12 };

export const ABG_DDX = {
  hagma: 'GOLDMARK: Glikol (etilen/propilen), Oksoprolin (parasetamol kronis), L-laktat (syok, sepsis, hipoksia), D-laktat, Metanol, Aspirin, Renal (uremia), Ketoasidosis (DKA, alkohol, kelaparan).',
  nagma: 'Diare atau fistula GI, RTA, infus NaCl 0,9% banyak (hiperkloremik), asetazolamid, insufisiensi adrenal, ureterosigmoidostomi. Anion gap urin (Na + K − Cl urin) negatif mengarah ke GI, positif ke RTA.',
  metalk: 'Responsif klorida (Cl urin < 20): muntah atau NGT, diuretik yang efeknya sudah habis, pasca-hiperkapnia. Resisten klorida (Cl urin > 20): hiperaldosteronisme, Cushing, diuretik aktif, Bartter/Gitelman, hipokalemia berat.',
  respac: 'Depresi pusat napas (opioid, sedatif, stroke), neuromuskular (GBS, miastenia), PPOK atau asma berat, obstruksi jalan napas, obesitas-hipoventilasi.',
  respalk: 'Cemas atau nyeri, hipoksemia (emboli paru, pneumonia), sepsis awal, salisilat (fase awal), kehamilan, sirosis, ventilasi mekanik berlebih.',
};

// Masukan: { ph, pco2, hco3, na?, cl?, alb?, pao2?, fio2?, age? }. Hasil: langkah berurutan + kesimpulan.
export function analyzeAbg(inp) {
  const { ph, pco2, hco3 } = inp;
  if (![ph, pco2, hco3].every(ok) || ph < 6.5 || ph > 8 || pco2 <= 0 || hco3 <= 0) return null;
  const out = { steps: [], disorders: [], ddx: [], flags: [] };

  // 1. Konsistensi Henderson: [H+] = 24 × pCO2 / HCO3 dibanding [H+] dari pH.
  const hCalc = (24 * pco2) / hco3;
  const hPh = 10 ** (9 - ph);
  const diff = Math.abs(hCalc - hPh) / hPh;
  out.valid = diff <= 0.1;
  out.steps.push({ key: 'valid', title: 'Konsistensi data', ok: out.valid,
    text: out.valid
      ? `[H⁺] dari pH ${r1(hPh)} nmol/L ≈ dari pCO₂/HCO₃ ${r1(hCalc)} nmol/L. Data konsisten.`
      : `[H⁺] dari pH ${r1(hPh)} nmol/L berbeda ${Math.round(diff * 100)}% dengan dari pCO₂/HCO₃ (${r1(hCalc)} nmol/L). Cek ulang angka atau sampel (HCO₃ serum vena vs gas darah arteri).` });

  // 2. Asidemia / alkalemia.
  const status = ph < 7.35 ? 'asidemia' : ph > 7.45 ? 'alkalemia' : 'normal';
  out.status = status;
  out.steps.push({ key: 'ph', title: 'pH', text: status === 'normal' ? `pH ${ph} dalam rentang normal (7,35–7,45). Tetap cek gangguan campuran.` : `pH ${ph}: ${status}.` });

  // 3. Gangguan primer.
  const hiCO2 = pco2 > 45, loCO2 = pco2 < 35, loHCO3 = hco3 < 22, hiHCO3 = hco3 > 26;
  let primary = null;
  if (status === 'asidemia') {
    if (hiCO2 && loHCO3) { primary = 'mixac'; out.disorders.push('Asidosis campuran: respiratorik dan metabolik'); }
    else if (loHCO3) primary = 'metac';
    else if (hiCO2) primary = 'respac';
  } else if (status === 'alkalemia') {
    if (loCO2 && hiHCO3) { primary = 'mixalk'; out.disorders.push('Alkalosis campuran: respiratorik dan metabolik'); }
    else if (hiHCO3) primary = 'metalk';
    else if (loCO2) primary = 'respalk';
  } else if (hiCO2 && hiHCO3) {
    primary = ph < 7.4 ? 'respac' : 'metalk';
    out.flags.push('pH normal dengan pCO₂ dan HCO₃ sama-sama tinggi: asidosis respiratorik + alkalosis metabolik (kompensasi biasanya tidak sampai menormalkan pH).');
  } else if (loCO2 && loHCO3) {
    primary = ph < 7.4 ? 'metac' : 'respalk';
    out.flags.push('pH normal dengan pCO₂ dan HCO₃ sama-sama rendah: asidosis metabolik + alkalosis respiratorik.');
  }
  const PRIMARY_LABEL = { metac: 'Asidosis metabolik', metalk: 'Alkalosis metabolik', respac: 'Asidosis respiratorik', respalk: 'Alkalosis respiratorik' };
  if (PRIMARY_LABEL[primary]) out.disorders.push(PRIMARY_LABEL[primary]);
  out.primary = primary;
  out.steps.push({ key: 'primary', title: 'Gangguan primer',
    text: primary ? (PRIMARY_LABEL[primary] || out.disorders[0]) + `. pCO₂ ${pco2} mmHg (35–45), HCO₃ ${hco3} mmol/L (22–26).`
      : (status === 'normal' ? 'pCO₂ dan HCO₃ normal: tidak ada gangguan asam-basa primer (kecuali anion gap tinggi).' : 'Pola tidak khas. Cek ulang angka.') });

  // 4. Kompensasi.
  const comp = compensation(primary, pco2, hco3);
  if (comp) {
    out.steps.push({ key: 'comp', title: 'Kompensasi', ok: !comp.extra, text: comp.text });
    if (comp.extra) out.disorders.push(comp.extra);
  }

  // 5. Anion gap (dikoreksi albumin) dan rasio delta.
  if (ok(inp.na) && ok(inp.cl)) {
    const ag = inp.na - (inp.cl + hco3);
    const agc = ok(inp.alb) ? ag + 2.5 * (4 - inp.alb) : ag;
    out.ag = r1(ag); out.agc = r1(agc);
    const high = agc > ABG_NORMAL.ag;
    out.steps.push({ key: 'ag', title: 'Anion gap', ok: !high,
      text: `AG = Na − (Cl + HCO₃) = ${r1(ag)}${ok(inp.alb) ? `; dikoreksi albumin ${inp.alb} g/dL: ${r1(agc)}` : ''} (normal ±12, tergantung alat lab).${!ok(inp.alb) ? ' Isi albumin bila rendah: tiap turun 1 g/dL menyembunyikan ±2,5 AG.' : ''}` });
    const mi = out.disorders.indexOf('Asidosis metabolik');
    if (mi >= 0) out.disorders[mi] = high ? 'Asidosis metabolik anion gap tinggi' : 'Asidosis metabolik anion gap normal';
    if (high) {
      if (!out.disorders.some((d) => /metabolik/.test(d) && /Asidosis/.test(d))) out.disorders.push('Asidosis metabolik anion gap tinggi tersembunyi');
      out.ddx.push(['Asidosis metabolik anion gap tinggi', ABG_DDX.hagma]);
      if (hco3 < 24) {
        const dr = (agc - 12) / (24 - hco3);
        out.delta = r2(dr);
        let t;
        if (dr < 0.4) { t = 'asidosis hiperkloremik (anion gap normal) yang dominan'; out.disorders.push('Asidosis metabolik anion gap normal'); }
        else if (dr < 0.8) { t = 'campuran anion gap tinggi + anion gap normal'; out.disorders.push('Asidosis metabolik anion gap normal (campuran)'); }
        else if (dr <= 2) t = 'asidosis anion gap tinggi murni (pada DKA sering mendekati 1)';
        else { t = 'anion gap tinggi + alkalosis metabolik, atau asidosis respiratorik kronis terkompensasi'; out.disorders.push('Alkalosis metabolik penyerta'); }
        out.steps.push({ key: 'delta', title: 'Rasio delta', text: `ΔAG/ΔHCO₃ = (${r1(agc)} − 12)/(24 − ${hco3}) = ${r2(dr)}: ${t}.` });
      } else {
        out.steps.push({ key: 'delta', title: 'Rasio delta', text: `AG tinggi tetapi HCO₃ ≥ 24: ada alkalosis metabolik penyerta yang menutupi asidosis.` });
        out.disorders.push('Alkalosis metabolik penyerta');
      }
    } else if (primary === 'metac' || primary === 'mixac') {
      out.ddx.push(['Asidosis metabolik anion gap normal', ABG_DDX.nagma]);
    }
  } else if (primary === 'metac' || primary === 'mixac') {
    out.flags.push('Isi Na dan Cl untuk menghitung anion gap: penentu arah penyebab asidosis metabolik.');
  }

  if (primary === 'metalk' || primary === 'mixalk') out.ddx.push(['Alkalosis metabolik', ABG_DDX.metalk]);
  if (primary === 'respac' || primary === 'mixac' || out.disorders.some((d) => /Asidosis respiratorik/.test(d))) out.ddx.push(['Asidosis respiratorik', ABG_DDX.respac]);
  if (primary === 'respalk' || primary === 'mixalk' || out.disorders.some((d) => /Alkalosis respiratorik/.test(d))) out.ddx.push(['Alkalosis respiratorik', ABG_DDX.respalk]);

  // 6. Oksigenasi.
  const oxy = oxygenation(inp);
  if (oxy) { out.oxy = oxy; out.steps.push({ key: 'oxy', title: 'Oksigenasi', ok: !oxy.abnormal, text: oxy.text }); }

  // Desimal gaya Indonesia di teks penjelasan.
  const id = (t) => t.replace(/(\d)\.(\d)/g, '$1,$2');
  out.steps.forEach((st) => { st.text = id(st.text); });
  out.flags = out.flags.map(id);
  out.disorders = [...new Set(out.disorders)];
  out.summary = out.disorders.length ? out.disorders.join(' + ') : 'Tidak ada gangguan asam-basa';
  return out;
}

function compensation(primary, pco2, hco3) {
  if (primary === 'metac') {
    const e = 1.5 * hco3 + 8;
    const lo = e - 2, hi = e + 2;
    const extra = pco2 > hi ? 'Asidosis respiratorik penyerta' : pco2 < lo ? 'Alkalosis respiratorik penyerta' : null;
    return { extra, text: `Winter: pCO₂ harapan = 1,5 × ${hco3} + 8 = ${r1(e)} ± 2 (${r1(lo)}–${r1(hi)}). pCO₂ ${pco2}: ${extra ? extra.toLowerCase() : 'kompensasi respiratorik sesuai'}.` };
  }
  if (primary === 'metalk') {
    const e = 0.7 * hco3 + 21;
    const lo = e - 2, hi = e + 2;
    const extra = pco2 > hi ? 'Asidosis respiratorik penyerta' : pco2 < lo ? 'Alkalosis respiratorik penyerta' : null;
    return { extra, text: `pCO₂ harapan = 0,7 × ${hco3} + 21 = ${r1(e)} ± 2 (${r1(lo)}–${r1(hi)}). pCO₂ ${pco2}: ${extra ? extra.toLowerCase() : 'kompensasi respiratorik sesuai'}. Kompensasi jarang membuat pCO₂ > 55.` };
  }
  if (primary === 'respac') {
    const d = pco2 - 40;
    const acute = 24 + 0.1 * d, chronicLo = 24 + 0.35 * d, chronicHi = 24 + 0.4 * d;
    let t, extra = null;
    if (hco3 < acute - 2) { extra = 'Asidosis metabolik penyerta'; t = 'lebih rendah dari harapan akut: ada asidosis metabolik penyerta'; }
    else if (hco3 <= acute + 2) t = 'sesuai asidosis respiratorik akut';
    else if (hco3 < chronicLo - 2) t = 'di antara akut dan kronis: akut pada kronis, atau kronis yang belum terkompensasi penuh';
    else if (hco3 <= chronicHi + 2) t = 'sesuai asidosis respiratorik kronis';
    else { extra = 'Alkalosis metabolik penyerta'; t = 'lebih tinggi dari harapan kronis: ada alkalosis metabolik penyerta'; }
    return { extra, text: `HCO₃ harapan: akut ${r1(acute)} (naik 1 per 10 mmHg), kronis ${r1(chronicLo)}–${r1(chronicHi)} (naik 3,5–4 per 10). HCO₃ ${hco3}: ${t}.` };
  }
  if (primary === 'respalk') {
    const d = 40 - pco2;
    const acute = 24 - 0.2 * d, chronicLo = 24 - 0.5 * d, chronicHi = 24 - 0.4 * d;
    let t, extra = null;
    if (hco3 > acute + 2) { extra = 'Alkalosis metabolik penyerta'; t = 'lebih tinggi dari harapan akut: ada alkalosis metabolik penyerta'; }
    else if (hco3 >= acute - 2) t = 'sesuai alkalosis respiratorik akut';
    else if (hco3 > chronicHi + 2) t = 'di antara akut dan kronis';
    else if (hco3 >= chronicLo - 2) t = 'sesuai alkalosis respiratorik kronis';
    else { extra = 'Asidosis metabolik penyerta'; t = 'lebih rendah dari harapan kronis: ada asidosis metabolik penyerta'; }
    return { extra, text: `HCO₃ harapan: akut ${r1(acute)} (turun 2 per 10 mmHg), kronis ${r1(chronicLo)}–${r1(chronicHi)} (turun 4–5 per 10). HCO₃ ${hco3}: ${t}.` };
  }
  return null;
}

// FiO2 boleh pecahan (0,21) atau persen (21). A-a gradien pada permukaan laut (760 mmHg), RQ 0,8.
export function oxygenation({ pao2, fio2, pco2, age }) {
  if (!ok(pao2)) return null;
  const f = ok(fio2) ? (fio2 > 1 ? fio2 / 100 : fio2) : null;
  const bits = [];
  let abnormal = false;
  const hyp = pao2 < 40 ? 'hipoksemia berat' : pao2 < 60 ? 'hipoksemia sedang' : pao2 < 80 ? 'hipoksemia ringan' : null;
  bits.push(`PaO₂ ${pao2} mmHg${hyp ? `: ${hyp}` : ''}.`);
  if (hyp) abnormal = true;
  const res = { pao2 };
  if (f && f >= 0.21 && f <= 1) {
    const pf = pao2 / f;
    res.pf = Math.round(pf);
    const sev = pf <= 100 ? 'berat' : pf <= 200 ? 'sedang' : pf <= 300 ? 'ringan' : null;
    bits.push(`P/F = ${res.pf}${sev ? ` (≤ 300; bila kriteria ARDS lain terpenuhi: ARDS ${sev})` : ''}.`);
    if (sev) abnormal = true;
    if (ok(pco2)) {
      const aa = f * (760 - 47) - pco2 / 0.8 - pao2;
      res.aa = Math.round(aa);
      const exp = ok(age) ? age / 4 + 4 : null;
      const high = exp != null ? aa > exp : aa > 15;
      bits.push(`A-a gradien ${res.aa} mmHg (harapan ${exp != null ? `≤ ${r1(exp)} untuk usia ${age}` : '< 15 pada dewasa muda'})${high ? ': meningkat, masalah di paru (V/Q, shunt, difusi)' : ': normal, hipoksemia (bila ada) karena hipoventilasi atau FiO₂ rendah'}.`);
      if (high) abnormal = true;
      if (f > 0.21) bits.push('A-a gradien kurang andal pada FiO₂ tinggi.');
    }
  } else bits.push('Isi FiO₂ (udara ruang 21%) untuk P/F dan A-a gradien.');
  return { ...res, abnormal, text: bits.join(' ') };
}

// ---------- Elektrolit ----------
// Air tubuh total: anak 0,6; pria 0,6; wanita 0,5; pria lansia 0,5; wanita lansia 0,45 × BB.
export function tbw({ weightKg, sex, age }) {
  if (!ok(weightKg) || weightKg <= 0) return null;
  let f;
  if (ok(age) && age < 18) f = 0.6;
  else if (sex === 'P') f = ok(age) && age >= 65 ? 0.45 : 0.5;
  else f = ok(age) && age >= 65 ? 0.5 : 0.6;
  return { factor: f, liters: r1(weightKg * f) };
}

export const INFUSATES = [
  { id: 'nacl3', label: 'NaCl 3%', na: 513 },
  { id: 'nacl09', label: 'NaCl 0,9%', na: 154 },
  { id: 'rl', label: 'Ringer laktat', na: 130, k: 4 },
  { id: 'nacl045', label: 'NaCl 0,45%', na: 77 },
  { id: 'd5', label: 'Dekstrosa 5%', na: 0 },
];

// Adrogue-Madias: perubahan Na serum per 1 L infus = (Na infus + K infus − Na serum) / (TBW + 1).
export function adrogue({ na, weightKg, sex, age, infNa, infK = 0, target }) {
  const w = tbw({ weightKg, sex, age });
  if (!w || !ok(na) || !ok(infNa)) return null;
  const perL = (infNa + infK - na) / (w.liters + 1);
  const res = { tbw: w, perL: r2(perL) };
  if (ok(target) && target !== 0 && Math.sign(perL) === Math.sign(target) && perL !== 0) {
    const liters = target / perL;
    res.liters = r2(liters);
    res.mlPerHour24 = Math.round((liters * 1000) / 24);
  }
  return res;
}

// Defisit air bebas pada hipernatremia: TBW × (Na/140 − 1).
export function freeWaterDeficit({ na, weightKg, sex, age }) {
  const w = tbw({ weightKg, sex, age });
  if (!w || !ok(na) || na <= 140) return null;
  return { tbw: w, liters: r1(w.liters * (na / 140 - 1)) };
}

// Na koreksi untuk hiperglikemia (glukosa mg/dL): Katz 1,6 dan Hillier 2,4 per 100 mg/dL di atas 100.
export function correctedNa({ na, glucose }) {
  if (!ok(na) || !ok(glucose)) return null;
  const ex = Math.max(0, glucose - 100) / 100;
  return { katz: r1(na + 1.6 * ex), hillier: r1(na + 2.4 * ex) };
}

// Kalsium koreksi albumin (mg/dL, g/dL).
export function correctedCa({ ca, alb }) {
  if (!ok(ca) || !ok(alb)) return null;
  return r2(ca + 0.8 * (4 - alb));
}

// ---------- Fungsi ginjal ----------
// CKD-EPI 2021 tanpa ras (dewasa ≥ 18), kreatinin mg/dL.
export function ckdEpi2021({ scr, age, sex }) {
  if (!ok(scr) || scr <= 0 || !ok(age) || age < 18) return null;
  const fem = sex === 'P';
  const k = fem ? 0.7 : 0.9, a = fem ? -0.241 : -0.302;
  const v = 142 * Math.min(scr / k, 1) ** a * Math.max(scr / k, 1) ** -1.2 * 0.9938 ** age * (fem ? 1.012 : 1);
  return Math.round(v);
}

// Cockcroft-Gault (mL/menit), untuk penyesuaian dosis obat.
export function cockcroftGault({ scr, age, sex, weightKg }) {
  if (!ok(scr) || scr <= 0 || !ok(age) || !ok(weightKg)) return null;
  return Math.round(((140 - age) * weightKg) / (72 * scr) * (sex === 'P' ? 0.85 : 1));
}

// Schwartz bedside (anak 1–17 th): 0,413 × TB (cm) / kreatinin.
export function schwartz({ scr, heightCm }) {
  if (!ok(scr) || scr <= 0 || !ok(heightCm)) return null;
  return Math.round((0.413 * heightCm) / scr);
}

export function ckdStage(egfr) {
  if (!ok(egfr)) return null;
  if (egfr >= 90) return { g: 'G1', label: 'normal atau tinggi' };
  if (egfr >= 60) return { g: 'G2', label: 'menurun ringan' };
  if (egfr >= 45) return { g: 'G3a', label: 'menurun ringan–sedang' };
  if (egfr >= 30) return { g: 'G3b', label: 'menurun sedang–berat' };
  if (egfr >= 15) return { g: 'G4', label: 'menurun berat' };
  return { g: 'G5', label: 'gagal ginjal' };
}

// ---------- Dosis drip ----------
// Sediaan lazim di syringe pump 50 mL. Rentang dosis sebagai pengingat, bukan pengganti protokol RS.
export const DRIPS = [
  { id: 'ne', label: 'Norepinefrin', mg: 4, ml: 50, unit: 'mcg/kg/menit', steps: [0.05, 0.1, 0.2, 0.3, 0.5], range: 'mulai 0,05–0,1, titrasi sesuai MAP (target ≥ 65 mmHg)' },
  { id: 'epi', label: 'Epinefrin', mg: 2, ml: 50, unit: 'mcg/kg/menit', steps: [0.05, 0.1, 0.2, 0.3, 0.5], range: 'umumnya 0,05–0,5' },
  { id: 'dobu', label: 'Dobutamin', mg: 250, ml: 50, unit: 'mcg/kg/menit', steps: [2.5, 5, 10, 15, 20], range: '2,5–20' },
  { id: 'dopa', label: 'Dopamin', mg: 200, ml: 50, unit: 'mcg/kg/menit', steps: [5, 10, 15, 20], range: '5–20' },
  { id: 'lain', label: 'Obat lain', mg: null, ml: 50, unit: 'mcg/kg/menit', steps: [], range: '' },
];

// mL/jam = dosis (mcg/kg/menit) × BB × 60 / konsentrasi (mcg/mL).
export function dripRate({ dose, weightKg, mg, ml }) {
  if (![dose, weightKg, mg, ml].every(ok) || mg <= 0 || ml <= 0) return null;
  const conc = (mg * 1000) / ml;
  return r2((dose * weightKg * 60) / conc);
}
export function dripDose({ rate, weightKg, mg, ml }) {
  if (![rate, weightKg, mg, ml].every(ok) || weightKg <= 0 || mg <= 0 || ml <= 0) return null;
  const conc = (mg * 1000) / ml;
  return r2((rate * conc) / (weightKg * 60));
}

// ---------- Skor klinis ----------
// item: { key, label, pts } (centang) atau { key, label, opts: [[label, pts], ...] } (pilih satu).
// interpret(total, v) -> { level: 'ok'|'warn'|'high', text, more? }.
export const SCORES = [
  {
    id: 'gcs', name: 'GCS', full: 'Glasgow Coma Scale', sub: 'Tingkat kesadaran: mata, verbal, motorik',
    items: [
      { key: 'e', label: 'Mata (E)', opts: [['Membuka spontan', 4], ['Terhadap suara', 3], ['Terhadap nyeri/tekanan', 2], ['Tidak membuka', 1]] },
      { key: 'v', label: 'Verbal (V)', opts: [['Orientasi baik', 5], ['Bingung', 4], ['Kata-kata tidak tepat', 3], ['Suara tidak bermakna', 2], ['Tidak ada suara', 1]] },
      { key: 'm', label: 'Motorik (M)', opts: [['Mengikuti perintah', 6], ['Melokalisasi nyeri', 5], ['Menarik (fleksi normal)', 4], ['Fleksi abnormal (dekortikasi)', 3], ['Ekstensi (deserebrasi)', 2], ['Tidak ada gerakan', 1]] },
    ],
    label: (t, v) => `E${v.e ?? '–'}V${v.v ?? '–'}M${v.m ?? '–'}`,
    interpret: (t) => t <= 8 ? { level: 'high', text: 'Cedera otak berat (≤ 8)', more: 'Jalan napas terancam: pertimbangkan intubasi untuk proteksi jalan napas.' }
      : t <= 12 ? { level: 'warn', text: 'Sedang (9–12)' } : { level: 'ok', text: 'Ringan (13–15)' },
    note: 'Pasien terintubasi: tulis V sebagai "T" (mis. E3VTM5) dan laporkan per komponen.',
  },
  {
    id: 'qsofa', name: 'qSOFA', full: 'quick SOFA', sub: 'Risiko luaran buruk pada curiga infeksi',
    items: [
      { key: 'rr', label: 'Laju napas ≥ 22/menit', pts: 1 },
      { key: 'mental', label: 'Perubahan status mental (GCS < 15)', pts: 1 },
      { key: 'sbp', label: 'TD sistolik ≤ 100 mmHg', pts: 1 },
    ],
    interpret: (t) => t >= 2 ? { level: 'high', text: 'Risiko tinggi luaran buruk', more: 'Cari disfungsi organ (skor SOFA, laktat), mulai bundel sepsis bila sesuai.' }
      : { level: 'ok', text: 'qSOFA < 2', more: 'Tidak menyingkirkan sepsis.' },
    note: 'Surviving Sepsis Campaign 2021 tidak menganjurkan qSOFA sebagai alat skrining tunggal; bandingkan dengan SIRS, NEWS, atau MEWS.',
  },
  {
    id: 'curb65', name: 'CURB-65', full: 'CURB-65', sub: 'Keparahan pneumonia komunitas',
    items: [
      { key: 'c', label: 'Confusion: bingung/disorientasi baru', pts: 1 },
      { key: 'u', label: 'Ureum > 42 mg/dL (BUN > 19 mg/dL; urea > 7 mmol/L)', pts: 1 },
      { key: 'r', label: 'Laju napas ≥ 30/menit', pts: 1 },
      { key: 'b', label: 'TD sistolik < 90 atau diastolik ≤ 60 mmHg', pts: 1 },
      { key: 'a', label: 'Usia ≥ 65 tahun', pts: 1 },
    ],
    interpret: (t) => {
      const mort = ['0,7%', '2,1%', '9,2%', '14,5%', '40%', '57%'][t];
      if (t <= 1) return { level: 'ok', text: 'Risiko rendah', more: `Mortalitas 30 hari ±${mort}. Pertimbangkan rawat jalan.` };
      if (t === 2) return { level: 'warn', text: 'Risiko sedang', more: `Mortalitas ±${mort}. Rawat inap singkat atau rawat jalan dengan pengawasan ketat.` };
      return { level: 'high', text: 'Pneumonia berat', more: `Mortalitas ±${mort}. Rawat inap${t >= 4 ? ', pertimbangkan ICU' : ''}.` };
    },
  },
  {
    id: 'wellspe', name: 'Wells PE', full: 'Skor Wells emboli paru', sub: 'Probabilitas klinis emboli paru',
    items: [
      { key: 'dvt', label: 'Tanda dan gejala klinis DVT', pts: 3 },
      { key: 'likely', label: 'Diagnosis lain lebih kecil kemungkinannya dari EP', pts: 3 },
      { key: 'hr', label: 'Denyut jantung > 100/menit', pts: 1.5 },
      { key: 'immob', label: 'Imobilisasi ≥ 3 hari atau operasi dalam 4 minggu', pts: 1.5 },
      { key: 'prev', label: 'Riwayat DVT atau EP', pts: 1.5 },
      { key: 'hemo', label: 'Hemoptisis', pts: 1 },
      { key: 'ca', label: 'Keganasan (terapi ≤ 6 bulan atau paliatif)', pts: 1 },
    ],
    interpret: (t) => {
      const tier = t > 6 ? 'tinggi' : t >= 2 ? 'sedang' : 'rendah';
      return t > 4
        ? { level: 'high', text: `EP mungkin (> 4), probabilitas ${tier}`, more: 'Langsung CT angiografi paru (CTPA).' }
        : { level: t >= 2 ? 'warn' : 'ok', text: `EP tidak mungkin (≤ 4), probabilitas ${tier}`, more: 'Periksa D-dimer; normal = EP tersingkir. Probabilitas rendah: pertimbangkan kriteria PERC.' };
    },
  },
  {
    id: 'heart', name: 'HEART', full: 'HEART score', sub: 'Nyeri dada curiga SKA tanpa STEMI',
    items: [
      { key: 'h', label: 'History (anamnesis)', opts: [['Sedikit mencurigakan', 0], ['Cukup mencurigakan', 1], ['Sangat mencurigakan', 2]] },
      { key: 'e', label: 'EKG', opts: [['Normal', 0], ['Gangguan repolarisasi nonspesifik (LBBB, LVH, pacu)', 1], ['Deviasi ST bermakna', 2]] },
      { key: 'a', label: 'Usia', opts: [['< 45 tahun', 0], ['45–64 tahun', 1], ['≥ 65 tahun', 2]] },
      { key: 'r', label: 'Faktor risiko (HT, dislipidemia, DM, obesitas, merokok, riwayat keluarga)', opts: [['Tidak ada', 0], ['1–2 faktor', 1], ['≥ 3 faktor atau riwayat penyakit aterosklerotik', 2]] },
      { key: 't', label: 'Troponin', opts: [['≤ batas normal', 0], ['1–3× batas normal', 1], ['> 3× batas normal', 2]] },
    ],
    interpret: (t) => t <= 3 ? { level: 'ok', text: 'Risiko rendah (0–3)', more: 'MACE 6 minggu 0,9–1,7%. Pertimbangkan pulang dengan tindak lanjut.' }
      : t <= 6 ? { level: 'warn', text: 'Risiko sedang (4–6)', more: 'MACE 12–16,6%. Observasi, troponin serial, uji lanjutan.' }
      : { level: 'high', text: 'Risiko tinggi (7–10)', more: 'MACE 50–65%. Strategi invasif dini, konsul kardiologi.' },
  },
  {
    id: 'cha2ds2va', name: 'CHA₂DS₂-VA', full: 'CHA₂DS₂-VA (ESC 2024)', sub: 'Risiko stroke pada fibrilasi atrium',
    items: [
      { key: 'c', label: 'Gagal jantung (C)', pts: 1 },
      { key: 'h', label: 'Hipertensi (H)', pts: 1 },
      { key: 'age', label: 'Usia (A₂, A)', opts: [['< 65 tahun', 0], ['65–74 tahun', 1], ['≥ 75 tahun', 2]] },
      { key: 'd', label: 'Diabetes (D)', pts: 1 },
      { key: 's', label: 'Riwayat stroke, TIA, atau tromboemboli (S₂)', pts: 2 },
      { key: 'v', label: 'Penyakit vaskular: infark, PAD, plak aorta (V)', pts: 1 },
    ],
    interpret: (t) => t >= 2 ? { level: 'high', text: 'Antikoagulan oral dianjurkan (≥ 2)', more: 'Utamakan DOAC bila tidak ada kontraindikasi; nilai juga risiko perdarahan.' }
      : t === 1 ? { level: 'warn', text: 'Pertimbangkan antikoagulan (1)' } : { level: 'ok', text: 'Antikoagulan tidak diperlukan (0)' },
    note: 'ESC 2024 menghapus poin jenis kelamin. Versi CHA₂DS₂-VASc (perempuan +1; ambang pria ≥ 2, wanita ≥ 3) masih dipakai pedoman AHA/ACC 2023.',
  },
  {
    id: 'apgar', name: 'APGAR', full: 'Skor APGAR', sub: 'Kondisi bayi baru lahir menit 1 dan 5',
    items: [
      { key: 'a', label: 'Appearance (warna kulit)', opts: [['Biru/pucat seluruh tubuh', 0], ['Tubuh merah, ekstremitas biru', 1], ['Merah seluruh tubuh', 2]] },
      { key: 'p', label: 'Pulse (denyut jantung)', opts: [['Tidak ada', 0], ['< 100/menit', 1], ['≥ 100/menit', 2]] },
      { key: 'g', label: 'Grimace (respons rangsang)', opts: [['Tidak ada', 0], ['Meringis', 1], ['Menangis, batuk, atau bersin', 2]] },
      { key: 'ac', label: 'Activity (tonus otot)', opts: [['Lemas', 0], ['Sedikit fleksi', 1], ['Gerak aktif', 2]] },
      { key: 'r', label: 'Respiration (napas)', opts: [['Tidak ada', 0], ['Lemah atau tidak teratur', 1], ['Menangis kuat', 2]] },
    ],
    interpret: (t) => t >= 7 ? { level: 'ok', text: 'Normal (7–10)' } : t >= 4 ? { level: 'warn', text: 'Sedang (4–6)' } : { level: 'high', text: 'Rendah (0–3)' },
    note: 'Keputusan resusitasi tidak menunggu skor APGAR: nilai napas, tonus, dan denyut jantung sejak lahir.',
  },
  {
    id: 'centor', name: 'Centor (McIsaac)', full: 'Skor Centor dengan modifikasi McIsaac', sub: 'Faringitis streptokokus grup A',
    items: [
      { key: 'ex', label: 'Eksudat atau bengkak tonsil', pts: 1 },
      { key: 'ln', label: 'KGB servikal anterior nyeri atau membesar', pts: 1 },
      { key: 'fev', label: 'Demam > 38 °C', pts: 1 },
      { key: 'cough', label: 'Tidak ada batuk', pts: 1 },
      { key: 'age', label: 'Usia', opts: [['3–14 tahun', 1], ['15–44 tahun', 0], ['≥ 45 tahun', -1]] },
    ],
    interpret: (t) => {
      const risk = t <= 0 ? '1–2,5%' : t === 1 ? '5–10%' : t === 2 ? '11–17%' : t === 3 ? '28–35%' : '51–53%';
      if (t <= 1) return { level: 'ok', text: `Risiko strep ${risk}`, more: 'Tidak perlu tes atau antibiotik.' };
      if (t <= 3) return { level: 'warn', text: `Risiko strep ${risk}`, more: 'Tes cepat antigen atau kultur; antibiotik bila positif.' };
      return { level: 'high', text: `Risiko strep ${risk}`, more: 'Tes cepat atau kultur; sebagian pedoman membolehkan antibiotik empiris.' };
    },
  },
];

export const scoreById = (id) => SCORES.find((s) => s.id === id) || null;

// v: { key: pts } untuk pilihan, { key: true } untuk centang. Hasil null bila ada pilihan wajib yang belum diisi.
export function scoreTotal(def, v) {
  let total = 0, missing = 0;
  for (const it of def.items) {
    if (it.opts) { if (typeof v[it.key] === 'number') total += v[it.key]; else missing++; }
    else if (v[it.key]) total += it.pts;
  }
  return { total, missing, complete: missing === 0 };
}
