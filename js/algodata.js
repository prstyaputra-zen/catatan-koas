// Algoritma IGD dewasa sebagai graf langkah. Tiap langkah: judul (t), isi (body), tautan ke kalkulator (links),
// dan pilihan (choices: [label, id langkah berikutnya]). Langkah tanpa pilihan adalah akhir algoritma.
// tone: 'alarm' untuk langkah gawat. onset: tampilkan isian waktu awitan (stroke). calc: hitungan kecil di langkah itu.

const L = {
  qsofa: ['qSOFA', '#/alat/skor/qsofa'],
  news2: ['NEWS2 (SOAP)', '#/alat/soap'],
  drip: ['Dosis drip', '#/alat/drip'],
  anakResus: ['Dosis anak: resusitasi', '#/alat/anak/resus'],
  anakNapas: ['Dosis anak: napas', '#/alat/anak/napas'],
  agd: ['Analisis gas darah', '#/alat/agd'],
  naGlu: ['Koreksi Na-glukosa', '#/alat/elektrolit/glukosa'],
  ginjal: ['Fungsi ginjal', '#/alat/ginjal'],
  gcs: ['GCS', '#/alat/skor/gcs'],
  ekg: ['Pembaca EKG', '#/alat/ekg'],
};

const SEPSIS = {
  id: 'sepsis', title: 'Sepsis dan syok sepsis', ic: 'siren', sub: 'Antibiotik ≤1 jam, cairan 30 mL/kg, norepinefrin',
  src: ['Surviving Sepsis Campaign 2021 (Evans dkk., Crit Care Med 2021)'],
  start: 'kenali',
  nodes: {
    kenali: {
      t: 'Kenali sepsis',
      body: [
        'Curiga infeksi ditambah tanda disfungsi organ: hipotensi, takipnea, penurunan kesadaran, oliguria, laktat naik.',
        'Jangan pakai qSOFA sendirian untuk skrining; gabungkan dengan NEWS2 atau penilaian klinis.',
        'Seberapa besar kemungkinan sepsis pada pasien ini?',
      ],
      links: [L.qsofa, L.news2],
      choices: [
        ['Kemungkinan syok sepsis (hipotensi atau laktat ≥4 mmol/L)', 'syok'],
        ['Kemungkinan sepsis tinggi, tanpa syok', 'sepsis1j'],
        ['Mungkin sepsis, tanpa syok', 'sepsis3j'],
        ['Kecil kemungkinan sepsis', 'observasi'],
      ],
    },
    syok: {
      t: 'Bundel jam pertama', tone: 'alarm',
      body: [
        'Ukur laktat; ulang dalam 2–4 jam bila awal > 2 mmol/L.',
        'Ambil 2 set kultur darah sebelum antibiotik, tanpa menunda antibiotik.',
        'Antibiotik spektrum luas segera, idealnya ≤ 1 jam sejak syok dikenali.',
        'Kristaloid 30 mL/kg dalam 3 jam pertama; larutan seimbang (RL) lebih dipilih daripada NaCl 0,9%.',
        'Pantau MAP, CRT, kesadaran, dan urin (kateter, target ≥ 0,5 mL/kg/jam).',
      ],
      choices: [['Lanjut: nilai MAP setelah cairan', 'map']],
    },
    sepsis1j: {
      t: 'Antibiotik ≤ 1 jam',
      body: [
        'Ukur laktat dan ambil kultur darah, lalu antibiotik segera (ideal ≤ 1 jam).',
        'Beri cairan sesuai perfusi; nilai ulang tanda vital dan laktat.',
      ],
      choices: [['Lanjut: nilai ulang', 'nilai']],
    },
    sepsis3j: {
      t: 'Nilai cepat, antibiotik ≤ 3 jam',
      body: [
        'Cari cepat penyebab infeksi maupun non-infeksi.',
        'Bila kecurigaan infeksi menetap, beri antibiotik dalam 3 jam sejak sepsis pertama dicurigai.',
      ],
      choices: [['Lanjut: nilai ulang', 'nilai']],
    },
    nilai: {
      t: 'Nilai ulang',
      body: ['Muncul hipotensi, laktat ≥ 4 mmol/L, atau perfusi memburuk?'],
      choices: [['Ya, ada tanda syok', 'syok'], ['Tidak, stabil', 'sumber']],
    },
    map: {
      t: 'MAP setelah cairan',
      body: ['Target MAP ≥ 65 mmHg dengan perfusi membaik (CRT, kesadaran, urin, laktat turun).'],
      choices: [['MAP ≥ 65 dan perfusi membaik', 'sumber'], ['MAP < 65 mmHg', 'vaso']],
    },
    vaso: {
      t: 'Norepinefrin', tone: 'alarm',
      body: [
        'Norepinefrin lini pertama; titrasi untuk MAP ≥ 65 mmHg.',
        'Boleh dimulai lewat vena perifer besar (proksimal) agar tidak tertunda; pindah ke vena sentral sesegera mungkin.',
        'Pasang jalur arteri bila tersedia. Konsul ICU.',
      ],
      links: [L.drip],
      choices: [['Target MAP tercapai', 'sumber'], ['Norepinefrin 0,25–0,5 mcg/kg/menit, MAP tetap rendah', 'refrakter']],
    },
    refrakter: {
      t: 'Syok refrakter', tone: 'alarm',
      body: [
        'Tambah vasopresin 0,03 U/menit, jangan naikkan norepinefrin terus.',
        'Hidrokortison 200 mg/hari (50 mg IV tiap 6 jam) bila norepinefrin ≥ 0,25 mcg/kg/menit selama ≥ 4 jam.',
        'Disfungsi jantung dengan hipoperfusi menetap: tambah dobutamin atau ganti ke epinefrin.',
      ],
      links: [L.drip],
      choices: [['Lanjut: kontrol sumber', 'sumber']],
    },
    sumber: {
      t: 'Kontrol sumber dan pemantauan',
      body: [
        'Kontrol sumber infeksi secepatnya: drainase abses, debridemen, lepas kateter yang terinfeksi.',
        'Ulang laktat bila awal tinggi; pakai CRT sebagai pemandu tambahan.',
        'Kaji de-eskalasi antibiotik tiap hari sesuai kultur.',
        'Rawat di ICU bila butuh vasopresor atau ventilasi.',
      ],
    },
    observasi: {
      t: 'Observasi',
      body: [
        'Pantau tanda vital berkala (NEWS2) dan cari diagnosis lain.',
        'Ulangi algoritma bila kondisi memburuk.',
      ],
      links: [L.news2],
    },
  },
};

const ANAFILAKSIS = {
  id: 'anafilaksis', title: 'Anafilaksis', ic: 'syringe', sub: 'Adrenalin IM, ulang tiap 5 menit, refrakter, observasi',
  src: ['Resuscitation Council UK: Emergency treatment of anaphylaxis 2021'],
  start: 'kenali',
  nodes: {
    kenali: {
      t: 'Kenali anafilaksis',
      body: [
        'Awitan mendadak dan cepat memburuk.',
        'Masalah jalan napas (bengkak, serak, stridor), napas (sesak, mengi, SpO₂ turun), atau sirkulasi (hipotensi, syok, kolaps).',
        'Biasanya disertai perubahan kulit atau mukosa, tapi bisa tidak ada.',
      ],
      choices: [['Ada masalah A, B, atau C: curiga anafilaksis', 'adr1'], ['Hanya kulit/mukosa, A-B-C aman', 'alergi']],
    },
    adr1: {
      t: 'Adrenalin IM sekarang', tone: 'alarm',
      body: [
        'Panggil bantuan. Hentikan pemicu (stop infus obat yang dicurigai).',
        'Posisi berbaring dengan kaki diangkat; duduk bila sesak; ibu hamil miring kiri. Jangan berdiri tiba-tiba.',
        'Adrenalin 1 mg/mL (1:1000) IM di paha anterolateral: dewasa dan anak > 12 tahun 500 mcg (0,5 mL); 6–12 tahun 300 mcg (0,3 mL); 6 bulan–6 tahun 150 mcg (0,15 mL); < 6 bulan 100–150 mcg.',
        'Oksigen aliran tinggi, pasang akses IV, monitor EKG, SpO₂, dan tekanan darah.',
      ],
      links: [L.anakResus],
      choices: [['Lanjut: nilai ulang setelah 5 menit', 'nilai5']],
    },
    nilai5: {
      t: 'Nilai ulang setelah 5 menit',
      body: ['Masih ada masalah jalan napas, napas, atau sirkulasi?'],
      choices: [['Membaik', 'observasi'], ['Belum membaik', 'adr2']],
    },
    adr2: {
      t: 'Ulang adrenalin dan cairan', tone: 'alarm',
      body: [
        'Ulang adrenalin IM tiap 5 menit selama A-B-C belum membaik.',
        'Bolus kristaloid IV: dewasa 500–1000 mL, anak 10 mL/kg.',
      ],
      choices: [['Membaik', 'observasi'], ['Tetap buruk setelah 2 dosis IM', 'refrakter']],
    },
    refrakter: {
      t: 'Anafilaksis refrakter', tone: 'alarm',
      body: [
        'Minta bantuan ahli (anestesi/ICU) segera.',
        'Infus adrenalin IV dosis rendah oleh ahli, misalnya 1 mg dalam 100 mL NaCl 0,9% (10 mcg/mL) mulai 0,5–1 mL/kg/jam, dititrasi. Sambil menyiapkan, lanjutkan adrenalin IM tiap 5 menit.',
        'Lanjutkan cairan IV. Sumbatan jalan napas: siapkan jalan napas definitif.',
        'Pasien dengan penyekat beta yang tidak respons: pertimbangkan glukagon.',
        'Henti jantung: mulai RJP sesuai algoritma ALS.',
      ],
      choices: [['Stabil: lanjut observasi', 'observasi']],
    },
    observasi: {
      t: 'Setelah stabil',
      body: [
        'Antihistamin dan steroid bukan terapi lini pertama. Antihistamin non-sedatif oral boleh untuk gejala kulit setelah stabil.',
        'Tryptase serum: segera setelah resusitasi dimulai, lalu 1–2 jam (paling lambat 4 jam) setelah gejala mulai.',
        'Lama observasi dari gejala hilang: 2 jam bila respons baik dengan 1 dosis dan syarat pulang terpenuhi; ≥ 6 jam bila butuh 2 dosis atau pernah reaksi bifasik; ≥ 12 jam bila reaksi berat (> 2 dosis), asma berat, atau akses gawat darurat sulit.',
        'Saat pulang: resepkan 2 autoinjektor adrenalin, latih cara pakai, beri rencana tindakan, rujuk ke klinik alergi.',
      ],
    },
    alergi: {
      t: 'Reaksi alergi tanpa anafilaksis',
      body: [
        'Antihistamin non-sedatif oral; hindari pemicu.',
        'Observasi dan waspadai perburukan; bila muncul masalah A, B, atau C, beri adrenalin IM.',
      ],
    },
  },
};

const KAD = {
  id: 'kad', title: 'Ketoasidosis diabetik (KAD)', ic: 'droplet', sub: 'Cairan, kalium dulu, insulin 0,1 U/kg/jam, HHS',
  src: ['Konsensus ADA/EASD/JBDS/AACE/DTS 2024: krisis hiperglikemik pada dewasa', 'ISPAD 2022 (KAD anak)'],
  start: 'dx',
  nodes: {
    dx: {
      t: 'Tegakkan diagnosis',
      body: [
        'Glukosa ≥ 200 mg/dL atau riwayat diabetes (KAD euglikemik bisa terjadi, misalnya pada pengguna SGLT2i).',
        'Keton: β-hidroksibutirat ≥ 3,0 mmol/L atau keton urin ≥ 2+.',
        'Asidosis: pH < 7,3 dan/atau HCO₃ < 18 mmol/L.',
        'Periksa: elektrolit, ureum/kreatinin, AGD vena, osmolalitas, darah lengkap, EKG. Cari pencetus: infeksi, insulin terhenti, SKA.',
      ],
      links: [L.agd, L.naGlu],
      choices: [
        ['KAD pada dewasa', 'cairan'],
        ['Glukosa ≥ 600, osmolalitas efektif > 300, tanpa asidosis berat (HHS)', 'hhs'],
        ['Anak atau remaja', 'anak'],
      ],
    },
    cairan: {
      t: 'Cairan', tone: 'alarm',
      body: [
        'Kristaloid isotonik (NaCl 0,9% atau larutan seimbang) 1–1,5 L dalam jam pertama.',
        'Lalu 250–500 mL/jam sesuai status hidrasi dan urin. Lebih hati-hati pada gagal jantung atau gagal ginjal.',
      ],
      choices: [['Lanjut: cek kalium sebelum insulin', 'kalium']],
    },
    kalium: {
      t: 'Kalium sebelum insulin',
      body: ['Insulin menurunkan kalium. Berapa kalium serum sekarang?'],
      choices: [['< 3,5 mmol/L', 'krendah'], ['3,5–5,0 mmol/L', 'knormal'], ['> 5,0 mmol/L', 'ktinggi']],
    },
    krendah: {
      t: 'Hipokalemia: tunda insulin', tone: 'alarm',
      body: [
        'Jangan mulai insulin dulu.',
        'KCl 10 mmol/jam IV dengan monitor EKG; cek kalium tiap jam.',
        'Mulai insulin saat kalium ≥ 3,5 mmol/L.',
      ],
      choices: [['Kalium ≥ 3,5: mulai insulin', 'insulin']],
    },
    knormal: {
      t: 'Kalium 3,5–5,0',
      body: ['Tambahkan KCl 20–30 mmol per liter cairan IV. Target kalium 4–5 mmol/L.'],
      choices: [['Lanjut: insulin', 'insulin']],
    },
    ktinggi: {
      t: 'Kalium > 5,0',
      body: ['Belum perlu kalium. Cek ulang tiap 2 jam; tambahkan kalium saat turun < 5,0 mmol/L.'],
      choices: [['Lanjut: insulin', 'insulin']],
    },
    insulin: {
      t: 'Insulin IV dosis tetap',
      body: [
        'Insulin regular IV 0,1 U/kg/jam (dosis tetap sesuai BB).',
        'GDS tiap jam; elektrolit dan AGD vena tiap 2–4 jam; kalium 2 jam setelah insulin mulai, lalu tiap 4 jam.',
        'Bikarbonat hanya bila pH < 7,0.',
      ],
      calc: 'insulin',
      choices: [['Lanjut: saat glukosa turun', 'dekstrosa']],
    },
    dekstrosa: {
      t: 'Glukosa < 250 mg/dL',
      body: [
        'Tambahkan dekstrosa 5–10% ke cairan; insulin tetap jalan (boleh turun ke 0,05 U/kg/jam).',
        'Jaga glukosa 150–200 mg/dL sampai KAD teratasi. Insulin baru berhenti setelah asidosis teratasi, bukan saat glukosa normal.',
      ],
      choices: [['Lanjut: kriteria resolusi', 'resolusi']],
    },
    resolusi: {
      t: 'Kriteria resolusi',
      body: ['Keton < 0,6 mmol/L dan pH vena ≥ 7,3 atau HCO₃ ≥ 18 mmol/L (glukosa idealnya < 200 mg/dL).'],
      choices: [['Tercapai', 'transisi'], ['Belum', 'belum']],
    },
    belum: {
      t: 'Belum teratasi',
      body: [
        'Lanjutkan cairan, kalium, dan insulin. Periksa laju pompa, akses IV, dan dosis insulin.',
        'Cari dan tangani pencetus. Nilai ulang tiap 2–4 jam.',
      ],
      choices: [['Cek ulang kriteria resolusi', 'resolusi']],
    },
    transisi: {
      t: 'Transisi ke insulin subkutan',
      body: [
        'Mulai insulin basal subkutan 1–2 jam sebelum infus insulin dihentikan (tumpang tindih).',
        'Mulai makan bila bisa, tambah insulin prandial.',
        'Edukasi hari sakit dan kepatuhan insulin; tangani pencetus.',
      ],
    },
    hhs: {
      t: 'Keadaan hiperglikemik hiperosmolar (HHS)', tone: 'alarm',
      body: [
        'Ciri: glukosa ≥ 600 mg/dL, osmolalitas efektif > 300 mOsm/kg, keton < 3,0 mmol/L, tanpa asidosis bermakna (pH ≥ 7,3).',
        'Cairan adalah terapi utama; target osmolalitas turun 3–8 mOsm/kg/jam. Hitung Na terkoreksi.',
        'Insulin dimulai bila glukosa tidak turun lagi dengan cairan saja atau ada ketosis; dosis lebih rendah (sekitar 0,05 U/kg/jam).',
        'Kalium mengikuti aturan yang sama dengan KAD. Risiko trombosis tinggi: beri profilaksis.',
      ],
      links: [L.naGlu],
    },
    anak: {
      t: 'KAD pada anak (ISPAD)', tone: 'alarm',
      body: [
        'Syok: bolus 10–20 mL/kg kristaloid. Tanpa syok: 10–20 mL/kg dalam 20–30 menit, lalu ganti defisit dalam 24–48 jam.',
        'Insulin 0,05–0,1 U/kg/jam, mulai paling cepat 1 jam setelah cairan dimulai; tanpa bolus insulin.',
        'Waspada edema serebri: sakit kepala, bradikardia, hipertensi, kesadaran turun. Beri manitol 0,5–1 g/kg atau NaCl 3% 2,5–5 mL/kg.',
        'Konsul dokter anak atau PICU.',
      ],
      links: [L.anakResus],
    },
  },
};

const ASMA = {
  id: 'asma', title: 'Asma eksaserbasi akut', ic: 'wind', sub: 'Keparahan, SABA tiap 20 menit, MgSO₄, syarat pulang',
  src: ['GINA 2024: tata laksana eksaserbasi asma di fasilitas gawat darurat (dewasa, remaja, anak 6–11 tahun)'],
  start: 'nilai',
  nodes: {
    nilai: {
      t: 'Nilai keparahan',
      body: ['Pilih gambaran yang paling sesuai. Bila ragu, anggap lebih berat.'],
      links: [L.anakNapas],
      choices: [
        ['Ringan–sedang: bicara kalimat, nadi 100–120, SpO₂ 90–95%, APE > 50%', 'ringan'],
        ['Berat: bicara kata, duduk membungkuk, gelisah, RR > 30, nadi > 120, SpO₂ < 90%, APE ≤ 50%', 'berat'],
        ['Mengancam nyawa: mengantuk, bingung, silent chest', 'ancam'],
      ],
    },
    ringan: {
      t: 'Ringan–sedang',
      body: [
        'Salbutamol 4–10 semprot lewat spacer tiap 20 menit selama 1 jam (atau nebul 2,5–5 mg).',
        'Prednisolon 40–50 mg oral (anak 1–2 mg/kg, maks 40 mg).',
        'Oksigen bila perlu, target SpO₂ 93–95% (anak 94–98%).',
      ],
      choices: [['Lanjut: nilai ulang setelah 1 jam', 'evaluasi']],
    },
    berat: {
      t: 'Berat', tone: 'alarm',
      body: [
        'Salbutamol nebul tiap 20 menit atau kontinu, ditambah ipratropium bromida.',
        'Oksigen target SpO₂ 93–95%.',
        'Kortikosteroid sistemik segera: prednisolon 40–50 mg oral atau hidrokortison IV.',
        'Tidak respons: MgSO₄ 2 g IV dalam 20 menit.',
      ],
      choices: [['Lanjut: nilai ulang setelah 1 jam', 'evaluasi']],
    },
    ancam: {
      t: 'Mengancam nyawa', tone: 'alarm',
      body: [
        'Panggil tim ICU/anestesi; siapkan intubasi.',
        'Salbutamol dan ipratropium nebul dengan oksigen, steroid IV, MgSO₄ 2 g IV dalam 20 menit.',
        'AGD: PaCO₂ normal atau naik pada pasien sesak berat adalah tanda bahaya kelelahan napas.',
      ],
      links: [L.agd],
      choices: [['Lanjut: rawat ICU', 'icu']],
    },
    evaluasi: {
      t: 'Nilai ulang setelah 1 jam',
      body: ['Nilai gejala, SpO₂, dan APE/FEV₁.'],
      choices: [
        ['Membaik, APE/FEV₁ > 60–80% prediksi', 'pulang'],
        ['Membaik sebagian', 'lanjut'],
        ['Memburuk atau tanda mengancam nyawa', 'icu'],
      ],
    },
    lanjut: {
      t: 'Lanjutkan terapi',
      body: ['Lanjutkan SABA, ipratropium, steroid, dan oksigen. Pertimbangkan rawat inap dan MgSO₄ IV bila belum.'],
      choices: [['Nilai ulang', 'evaluasi']],
    },
    pulang: {
      t: 'Syarat dan bekal pulang',
      body: [
        'Gejala membaik, SpO₂ stabil di udara ruangan, APE/FEV₁ > 60–80% prediksi atau nilai terbaik.',
        'Mulai atau naikkan obat pengontrol berisi ICS; jangan pulang dengan SABA saja.',
        'Prednisolon 5–7 hari (anak 3–5 hari). Periksa teknik inhaler, beri rencana aksi tertulis.',
        'Kontrol dalam 2–7 hari.',
      ],
    },
    icu: {
      t: 'Rawat ICU', tone: 'alarm',
      body: [
        'Rawat di ICU untuk pemantauan ketat dan dukungan napas.',
        'Lanjutkan bronkodilator kontinu, steroid IV, dan oksigen; nilai AGD berkala.',
      ],
    },
  },
};

const STROKE = {
  id: 'stroke', title: 'Stroke akut', ic: 'brain', sub: 'BE-FAST, waktu awitan, CT, trombolisis, trombektomi, ICH', onset: true,
  src: ['AHA/ASA 2019: tata laksana awal stroke iskemik akut', 'AHA/ASA 2022: perdarahan intraserebral spontan'],
  start: 'kenali',
  nodes: {
    kenali: {
      t: 'Kenali stroke',
      body: [
        'BE-FAST: keseimbangan, mata (gangguan lapang pandang), wajah mencong, lengan lemah, bicara pelo; catat waktu.',
        'Catat waktu terakhir terlihat normal (last known well). Bila bangun tidur dengan gejala, hitung dari saat terakhir terlihat normal sebelum tidur.',
        'Periksa GDS segera: hipoglikemia bisa meniru stroke. Aktifkan kode stroke.',
      ],
      onset: true,
      links: [L.gcs],
      choices: [['Curiga stroke, GDS ≥ 60 mg/dL', 'ct'], ['GDS < 60 mg/dL', 'hipo']],
    },
    hipo: {
      t: 'Hipoglikemia',
      body: [
        'Koreksi dengan dekstrosa IV, lalu periksa ulang GDS.',
        'Nilai ulang defisit neurologis; bila menetap setelah glukosa normal, lanjutkan jalur stroke.',
      ],
      choices: [['Defisit menetap: lanjut CT', 'ct']],
    },
    ct: {
      t: 'CT kepala tanpa kontras',
      body: [
        'Target pintu–CT ≤ 25 menit. Nilai NIHSS.',
        'Jangan tunda CT dan trombolisis untuk lab, kecuali curiga koagulopati atau memakai antikoagulan. EKG dan troponin tidak boleh menunda.',
      ],
      choices: [['Perdarahan intraserebral', 'ich'], ['Tidak ada perdarahan: stroke iskemik', 'iskemik']],
    },
    iskemik: {
      t: 'Stroke iskemik: jendela waktu',
      body: ['Berapa lama sejak terakhir terlihat normal?'],
      choices: [['≤ 4,5 jam', 'trombolisis'], ['4,5–24 jam', 'trombektomi'], ['> 24 jam atau tidak diketahui', 'umum']],
    },
    trombolisis: {
      t: 'Trombolisis IV', tone: 'alarm',
      body: [
        'Periksa kontraindikasi: perdarahan aktif, stroke iskemik atau cedera kepala berat ≤ 3 bulan, bedah intrakranial, trombosit < 100.000, INR > 1,7, DOAC ≤ 48 jam, infark luas di CT.',
        'TD harus < 185/110 mmHg sebelum mulai (misalnya labetalol 10–20 mg IV atau nikardipin 5 mg/jam).',
        'Alteplase 0,9 mg/kg (maks 90 mg): 10% bolus dalam 1 menit, sisanya infus 60 menit. Target pintu–jarum ≤ 60 menit.',
        'Sesudahnya TD < 180/105 mmHg selama 24 jam; antitrombotik ditunda 24 jam; pantau neuro ketat.',
      ],
      calc: 'alteplase',
      choices: [['Sumbatan pembuluh besar (LVO) di CTA', 'trombektomi'], ['Tidak ada LVO atau CTA tidak tersedia', 'rawat']],
    },
    trombektomi: {
      t: 'Trombektomi mekanik', tone: 'alarm',
      body: [
        'Kandidat: sumbatan ICA atau M1 di CTA, NIHSS ≥ 6, ASPECTS ≥ 6, dalam 6 jam.',
        '6–24 jam: hanya dengan seleksi pencitraan perfusi (kriteria DAWN atau DEFUSE 3).',
        'Rujuk segera ke pusat yang bisa trombektomi; jangan menunggu respons alteplase.',
      ],
      choices: [['Lanjut: perawatan stroke', 'rawat'], ['Bukan kandidat', 'umum']],
    },
    umum: {
      t: 'Tanpa reperfusi',
      body: [
        'Aspirin 160–325 mg dalam 24–48 jam, setelah CT menyingkirkan perdarahan dan skrining menelan lulus.',
        'Stroke minor (NIHSS ≤ 3) non-kardioemboli: aspirin + klopidogrel 21 hari.',
        'Turunkan TD hanya bila > 220/120 mmHg, sekitar 15% dalam 24 jam pertama.',
      ],
      choices: [['Lanjut: perawatan stroke', 'rawat']],
    },
    rawat: {
      t: 'Perawatan unit stroke',
      body: [
        'Skrining menelan sebelum makan, minum, atau obat oral.',
        'Glukosa 140–180 mg/dL, suhu normal, oksigen bila SpO₂ < 94%.',
        'Profilaksis TVD dengan kompresi pneumatik intermiten; statin; monitor EKG untuk mencari fibrilasi atrium.',
      ],
    },
    ich: {
      t: 'Perdarahan intraserebral', tone: 'alarm',
      body: [
        'TD sistolik 150–220: target sekitar 140 mmHg (rentang 130–150), hindari < 130.',
        'Balik efek antikoagulan: warfarin dengan 4F-PCC + vitamin K 10 mg IV; dabigatran dengan idarusizumab; penghambat faktor Xa dengan andeksanet atau 4F-PCC.',
        'Kepala 30°, GCS berkala, glukosa dan suhu normal.',
        'Konsul bedah saraf: perdarahan serebelum dengan kompresi batang otak atau hidrosefalus, perburukan neurologis.',
      ],
      links: [L.gcs],
    },
  },
};

const HIPERKALEMIA = {
  id: 'hiperkalemia', title: 'Hiperkalemia', ic: 'zap', sub: 'EKG, kalsium, insulin-glukosa, salbutamol, buang kalium',
  src: ['UK Kidney Association 2023: tata laksana hiperkalemia pada dewasa', 'ERC 2021: henti jantung pada keadaan khusus'],
  start: 'kenali',
  nodes: {
    kenali: {
      t: 'Pastikan dan nilai',
      body: [
        'Singkirkan pseudohiperkalemia (sampel hemolisis, tourniquet lama); jangan menunda terapi bila EKG abnormal.',
        'EKG 12 sadapan dan monitor jantung: T runcing, PR memanjang, P hilang, QRS melebar, bradikardia.',
      ],
      links: [L.ekg, L.ginjal],
      choices: [
        ['K ≥ 6,5 mmol/L atau ada perubahan EKG', 'kalsium'],
        ['K 6,0–6,4 tanpa perubahan EKG', 'geser'],
        ['K 5,5–5,9', 'ringan'],
      ],
    },
    kalsium: {
      t: 'Lindungi jantung: kalsium', tone: 'alarm',
      body: [
        'Kalsium glukonas 10% 30 mL IV dalam 5–10 menit (atau kalsium klorida 10% 10 mL lewat vena besar).',
        'Efek dalam 1–3 menit, bertahan 30–60 menit. Ulang bila EKG belum membaik.',
        'Pasien dengan digoksin: beri lebih lambat (20–30 menit).',
      ],
      choices: [['Lanjut: geser kalium ke sel', 'geser']],
    },
    geser: {
      t: 'Geser kalium ke dalam sel', tone: 'alarm',
      body: [
        'Insulin regular 10 U IV + glukosa 25 g (misalnya D40% 62,5 mL atau D10% 250 mL) dalam 15 menit. Kalium turun sekitar 0,6–1 mmol/L dalam 30–60 menit, efek 4–6 jam.',
        'GDS tiap jam sampai 6 jam (risiko hipoglikemia). Bila GDS awal < 126 mg/dL: lanjutkan D10% 50 mL/jam selama 5 jam.',
        'Tambahan: salbutamol nebul 10–20 mg (hati-hati pada penyakit jantung iskemik dan takiaritmia).',
        'Natrium bikarbonat hanya dipertimbangkan bila ada asidosis metabolik, bukan terapi tunggal.',
      ],
      choices: [['Lanjut: buang kalium dari tubuh', 'buang']],
    },
    buang: {
      t: 'Buang kalium dari tubuh',
      body: [
        'Hentikan sumber kalium dan obat pencetus: suplemen K, ACEi/ARB, spironolakton, OAINS, trimetoprim, heparin.',
        'Pengikat kalium: natrium zirkonium siklosilikat 10 g tiga kali sehari, atau kalsium polistiren sulfonat 15 g 3–4 kali sehari.',
        'Diuretik loop bila tidak hipovolemia dan ginjal masih menghasilkan urin.',
        'Cek kalium 1, 2, 4, 6, dan 24 jam setelah terapi.',
      ],
      links: [L.ginjal],
      choices: [['Kalium turun dan EKG membaik', 'pantau'], ['K tetap ≥ 6,5 atau EKG memburuk', 'dialisis']],
    },
    dialisis: {
      t: 'Hiperkalemia refrakter', tone: 'alarm',
      body: [
        'Konsul nefrologi untuk dialisis segera, terutama pada AKI atau CKD lanjut dengan oliguria.',
        'Ulang kalsium dan insulin-glukosa sambil menunggu dialisis.',
      ],
    },
    pantau: {
      t: 'Pantau dan cegah berulang',
      body: [
        'Ulang kalium sesuai jadwal; terapi geser hanya bertahan beberapa jam sehingga kalium bisa naik lagi.',
        'Cari penyebab: gangguan ginjal, obat, asidosis, kerusakan jaringan. Tinjau ulang obat dan diet.',
      ],
    },
    ringan: {
      t: 'Hiperkalemia ringan',
      body: [
        'Tidak perlu terapi darurat bila EKG normal.',
        'Cari penyebab, tinjau obat dan diet, ulang kalium. Pengikat kalium bila menetap.',
      ],
    },
  },
};

const ALGOS = [SEPSIS, ANAFILAKSIS, KAD, ASMA, STROKE, HIPERKALEMIA];
const algoById = (id) => ALGOS.find((a) => a.id === id);

// Hitungan kecil di dalam langkah. Mengembalikan baris teks, atau null bila BB belum diisi.
function stepCalc(kind, kg) {
  if (!(kg > 0)) return null;
  const r1 = (x) => Math.round(x * 10) / 10;
  const c = (x) => String(r1(x)).replace('.', ',');
  if (kind === 'alteplase') {
    const total = r1(Math.min(0.9 * kg, 90));
    const bolus = r1(total / 10);
    return [`Total ${c(total)} mg${0.9 * kg > 90 ? ' (dibatasi maks 90 mg)' : ''}`, `Bolus ${c(bolus)} mg dalam 1 menit`, `Infus ${c(total - bolus)} mg dalam 60 menit`];
  }
  if (kind === 'insulin') return [`0,1 U/kg/jam = ${c(0.1 * kg)} U/jam`, `0,05 U/kg/jam = ${c(0.05 * kg)} U/jam`];
  return null;
}

export { ALGOS, algoById, stepCalc };
