// Dosis anak per kg untuk resusitasi dan obat IGD yang sering dipakai. Murni perhitungan, tanpa DOM, agar mudah diuji.
// Ditinjau Des 2026 terhadap RCH Melbourne CPG (kejang akut, anafilaksis, croup), AHA PALS 2020, APLS, WHO Pocket Book
// of Hospital Care for Children 2013, BNFc, dan rekomendasi IDAI (kejang demam, diare). Sediaan mengikuti yang umum di Indonesia.
// Dosis bukan pengganti formularium lokal dan konsul DPJP; selalu periksa ulang sebelum memberi obat.

// Perkiraan BB dari usia (APLS): 0-12 bulan (0,5 x bulan) + 4; 1-5 th (2 x th) + 8; 6-12 th (3 x th) + 7.
export function estimateWeight(ageMonths) {
  if (!(ageMonths >= 0) || ageMonths > 12 * 12) return null;
  if (ageMonths <= 12) return 0.5 * ageMonths + 4;
  const y = Math.floor(ageMonths / 12);
  return y <= 5 ? 2 * y + 8 : 3 * y + 7;
}

// Pipa ETT dan tanda vital minimal (usia >= 1 tahun). Di bawah 1 tahun memakai nilai tetap.
export function airway(ageMonths) {
  if (!(ageMonths >= 0)) return null;
  if (ageMonths < 12) {
    return { cuffed: ageMonths < 1 ? 3 : 3.5, uncuffed: ageMonths < 1 ? 3.5 : 4, depth: ageMonths < 1 ? 9.5 : 11, sbpMin: 70, infant: true };
  }
  const y = Math.min(ageMonths / 12, 18);
  const half = (x) => Math.round(x * 2) / 2;
  return { cuffed: half(y / 4 + 3.5), uncuffed: half(y / 4 + 4), depth: Math.round(y / 2 + 12), sbpMin: Math.round(y <= 10 ? 70 + 2 * y : 90), infant: false };
}

// Satu obat: per = mg (atau satuan lain) per kg, boleh rentang [lo, hi]; max = batas per kali; conc = mg per mL sediaan.
// unit: 'mg' | 'mcg' | 'g' | 'mL' (dosis langsung dalam mL) | 'J'. fixed(ageMonths) untuk dosis menurut usia.
export const RESUS = [
  { id: 'adr-arrest', name: 'Adrenalin (henti jantung)', route: 'IV/IO', per: 0.01, max: 1, unit: 'mg', conc: 0.1,
    prep: '1 mg (1 mL) diencerkan NaCl 0,9% sampai 10 mL = 0,1 mg/mL', note: 'Ulang tiap 3-5 menit selama RJP.' },
  { id: 'adr-ana', name: 'Adrenalin (anafilaksis)', route: 'IM paha anterolateral', per: 0.01, max: 0.5, unit: 'mg', conc: 1,
    prep: 'Ampul 1 mg/mL (1:1.000), tanpa diencerkan', note: 'Ulang tiap 5 menit bila belum membaik.' },
  { id: 'amio', name: 'Amiodaron (VF/VT tanpa nadi)', route: 'IV/IO bolus', per: 5, max: 300, unit: 'mg', conc: 50,
    prep: 'Ampul 150 mg/3 mL', note: 'Setelah kejut ke-3 dan ke-5. Total maks 15 mg/kg.' },
  { id: 'adeno1', name: 'Adenosin dosis 1 (SVT)', route: 'IV cepat + bilas', per: 0.1, max: 6, unit: 'mg', conc: 3,
    prep: 'Ampul 6 mg/2 mL', note: 'Dorong cepat lalu bilas NaCl 5-10 mL, rekam EKG.' },
  { id: 'adeno2', name: 'Adenosin dosis 2', route: 'IV cepat + bilas', per: 0.2, max: 12, unit: 'mg', conc: 3,
    prep: 'Ampul 6 mg/2 mL', note: 'Bila dosis 1 gagal.' },
  { id: 'atro', name: 'Atropin (bradikardia vagal)', route: 'IV/IO', per: 0.02, max: 0.5, unit: 'mg', conc: 0.25,
    prep: 'Ampul sulfas atropin 0,25 mg/mL', note: 'Bradikardia pada anak biasanya karena hipoksia: ventilasi dan oksigenasi dulu.' },
  { id: 'defib', name: 'Defibrilasi', route: 'Bifasik', per: [2, 4], max: 200, unit: 'J',
    note: 'Kejut pertama 2 J/kg, berikutnya 4 J/kg (maks 10 J/kg atau dosis dewasa).' },
  { id: 'cardio', name: 'Kardioversi sinkron', route: 'Bifasik', per: [0.5, 1], max: 200, unit: 'J',
    note: 'Mulai 0,5-1 J/kg, naikkan ke 2 J/kg bila gagal.' },
  { id: 'bolus', name: 'Bolus kristaloid (syok)', route: 'IV/IO', per: [10, 20], max: 1000, unit: 'mL',
    note: 'NaCl 0,9% atau RL. Nilai ulang tiap bolus; hati-hati pada malnutrisi berat, gagal jantung, DBD fase kritis.' },
  { id: 'd10', name: 'Dekstrosa 10% (hipoglikemia)', route: 'IV/IO', per: 2, max: 250, unit: 'mL',
    note: 'Sama dengan 0,2 g/kg. WHO Pocket Book memakai 5 mL/kg. Cek ulang gula darah 15-30 menit.' },
  { id: 'nalox', name: 'Nalokson (intoksikasi opioid)', route: 'IV/IO/IM', per: 0.1, max: 2, unit: 'mg', conc: 0.4,
    prep: 'Ampul 0,4 mg/mL', note: 'Dosis reversal penuh. Efek bisa lebih singkat dari opioid: pantau.' },
  { id: 'cagluk', name: 'Kalsium glukonas 10%', route: 'IV pelan 5-10 menit', per: 0.5, max: 20, unit: 'mL',
    note: 'Untuk hiperkalemia berat, hipokalsemia simtomatik, keracunan penyekat kanal kalsium. Jangan campur dengan bikarbonat.' },
];

export const KEJANG = [
  { id: 'mdz-buk', name: 'Midazolam bukal/intranasal', route: 'Bukal atau IN', per: 0.3, max: 10, unit: 'mg', conc: 5,
    prep: 'Ampul 5 mg/mL', note: 'Lini pertama bila belum ada akses IV.' },
  { id: 'mdz-iv', name: 'Midazolam IV/IM', route: 'IV/IM/IO', per: 0.15, max: 10, unit: 'mg', conc: 5,
    prep: 'Ampul 5 mg/mL' },
  { id: 'dzp-iv', name: 'Diazepam IV', route: 'IV pelan (maks 2 mg/menit)', per: 0.3, max: 10, unit: 'mg', conc: 5,
    prep: 'Ampul 10 mg/2 mL', note: 'IDAI: 0,2-0,5 mg/kg. Bisa diulang sekali setelah 5 menit.' },
  { id: 'dzp-rek', name: 'Diazepam rektal', route: 'Rektal', fixed: (_m, kg) => (kg < 12 ? 5 : 10), max: 10, unit: 'mg',
    note: 'IDAI: 5 mg bila BB < 12 kg, 10 mg bila >= 12 kg. Bisa diulang sekali setelah 5 menit.' },
  { id: 'lev', name: 'Levetirasetam', route: 'IV/IO 5 menit', per: [40, 60], max: 4500, unit: 'mg', conc: 100,
    prep: 'Vial 500 mg/5 mL, encerkan sampai 50 mg/mL', note: 'Lini kedua.' },
  { id: 'phe', name: 'Fenitoin', route: 'IV/IO, 1 mg/kg/menit (maks 50 mg/menit)', per: 20, max: 2000, unit: 'mg', conc: 50,
    prep: 'Ampul 100 mg/2 mL, encerkan dengan NaCl 0,9% saja', note: 'Lini kedua. Pasang monitor jantung. Kontraindikasi sindrom Dravet.' },
  { id: 'pb', name: 'Fenobarbital', route: 'IV 20 menit', per: 20, max: 1000, unit: 'mg', conc: 50,
    prep: 'Ampul 50 mg/mL', note: 'Lini kedua atau ketiga. Waspadai depresi napas setelah benzodiazepin.' },
];

export const NAPAS = [
  { id: 'salb', name: 'Salbutamol nebul', route: 'Nebulisasi', fixed: (m) => (m < 60 ? 2.5 : 5), unit: 'mg',
    note: 'Usia < 5 th 2,5 mg, >= 5 th 5 mg. Serangan berat: tiap 20 menit pada jam pertama.' },
  { id: 'ipra', name: 'Ipratropium nebul', route: 'Nebulisasi bersama salbutamol', fixed: (m) => (m < 144 ? 250 : 500), unit: 'mcg',
    note: 'Usia < 12 th 250 mcg, >= 12 th 500 mcg. Untuk serangan asma sedang-berat.' },
  { id: 'mgso4', name: 'MgSO₄ (asma berat)', route: 'IV 20 menit', per: 40, max: 2000, unit: 'mg', conc: 200,
    prep: 'MgSO₄ 20% = 200 mg/mL', note: 'Pantau tekanan darah dan refleks.' },
  { id: 'pred', name: 'Prednisolon (asma)', route: 'Oral', per: [1, 2], max: 40, unit: 'mg',
    note: 'Sekali sehari 3-5 hari.' },
  { id: 'dexa-croup', name: 'Deksametason (croup)', route: 'Oral/IM/IV', per: [0.15, 0.6], max: 10, unit: 'mg', conc: 5,
    prep: 'Ampul 5 mg/mL (bisa diminum)', note: 'Croup ringan-sedang 0,15 mg/kg; berat 0,6 mg/kg.' },
  { id: 'adr-neb', name: 'Adrenalin nebul (croup berat)', route: 'Nebulisasi, tanpa diencerkan', per: 0.5, max: 5, unit: 'mL',
    note: 'Adrenalin 1 mg/mL (1:1.000). Efek 2 jam, observasi rebound minimal 3-4 jam.' },
];

export const UMUM = [
  { id: 'pct', name: 'Parasetamol', route: 'Oral/rektal/IV', per: [10, 15], max: 1000, unit: 'mg',
    note: 'Tiap 4-6 jam, maks 60 mg/kg/hari. IV pada BB < 10 kg: 7,5 mg/kg.' },
  { id: 'ibu', name: 'Ibuprofen', route: 'Oral', per: [5, 10], max: 400, unit: 'mg',
    note: 'Tiap 6-8 jam. Tidak untuk < 3 bulan, dehidrasi, curiga DBD.' },
  { id: 'ond', name: 'Ondansetron (muntah pada gastroenteritis)', route: 'Oral/IV', per: 0.15, max: 4, unit: 'mg', conc: 2,
    prep: 'Ampul 4 mg/2 mL', note: 'Dosis tunggal, usia >= 6 bulan.' },
  { id: 'ceftri', name: 'Seftriakson', route: 'IV/IM sekali sehari', per: [50, 80], max: 2000, unit: 'mg', conc: 100,
    prep: 'Vial 1 g dilarutkan 10 mL = 100 mg/mL', note: 'Meningitis: 100 mg/kg/hari (maks 4 g), bisa dibagi 2. Hindari pada neonatus ikterik dan bersama kalsium IV.' },
  { id: 'amp', name: 'Ampisilin', route: 'IV/IM tiap 6 jam', per: 50, max: 2000, unit: 'mg', conc: 100,
    prep: 'Vial 1 g dilarutkan 10 mL = 100 mg/mL', note: 'WHO: bersama gentamisin untuk pneumonia berat dan sepsis.' },
  { id: 'genta', name: 'Gentamisin', route: 'IV/IM sekali sehari', per: 7.5, max: 400, unit: 'mg', conc: 40,
    prep: 'Ampul 80 mg/2 mL', note: 'Neonatus memakai dosis dan interval berbeda. Pantau fungsi ginjal.' },
  { id: 'zinc', name: 'Zinc (diare)', route: 'Oral sekali sehari, 10 hari', fixed: (m) => (m < 6 ? 10 : 20), unit: 'mg',
    note: 'Usia < 6 bulan 10 mg, >= 6 bulan 20 mg (WHO, IDAI).' },
  { id: 'ors-b', name: 'Oralit rencana B (dehidrasi ringan-sedang)', route: 'Oral dalam 3-4 jam', per: 75, unit: 'mL',
    note: 'Ditambah 5-10 mL/kg tiap kali BAB cair. Nilai ulang setelah 3-4 jam.' },
];

export const GROUPS = [
  ['resus', 'Resusitasi', RESUS],
  ['kejang', 'Kejang', KEJANG],
  ['napas', 'Napas', NAPAS],
  ['umum', 'Umum', UMUM],
];

const round = (x) => (x >= 100 ? Math.round(x) : x >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100);

// Hasil: { lo, hi, capped, volLo, volHi } dalam satuan obat. hi === lo bila bukan rentang.
export function computeDose(drug, kg, ageMonths) {
  if (drug.fixed) {
    if (drug.fixed.length >= 2 ? !(kg > 0) : !(ageMonths >= 0)) return null;
    const d = drug.fixed(ageMonths, kg);
    return { lo: d, hi: d, capped: false, fixed: true, volLo: drug.conc ? round(d / drug.conc) : null, volHi: drug.conc ? round(d / drug.conc) : null };
  }
  if (!(kg > 0 && kg <= 150)) return null;
  const [pLo, pHi] = Array.isArray(drug.per) ? drug.per : [drug.per, drug.per];
  const cap = (x) => (drug.max && x > drug.max ? drug.max : x);
  const rawHi = pHi * kg;
  const lo = round(cap(pLo * kg)), hi = round(cap(rawHi));
  const vol = (x) => (drug.conc ? round(x / drug.conc) : null);
  return { lo, hi, capped: !!(drug.max && rawHi > drug.max), volLo: vol(lo), volHi: vol(hi) };
}

const fmt = (x) => String(x).replace('.', ',');
export function doseText(drug, r) {
  if (!r) return '';
  const range = (a, b, u) => (a === b ? `${fmt(a)} ${u}` : `${fmt(a)}-${fmt(b)} ${u}`);
  let s = range(r.lo, r.hi, drug.unit);
  if (r.volLo != null) s += ` = ${range(r.volLo, r.volHi, 'mL')}`;
  return s;
}

export function perText(drug) {
  if (drug.fixed) return 'Dosis menurut usia/BB';
  const p = Array.isArray(drug.per) ? `${fmt(drug.per[0])}-${fmt(drug.per[1])}` : fmt(drug.per);
  return `${p} ${drug.unit}/kg${drug.max ? `, maks ${fmt(drug.max)} ${drug.unit}` : ''}`;
}
