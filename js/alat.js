// Alat: daftar alat dan kalkulator klinis (IMT, puyer, cairan). Alat IGD ada di klinik.js.
import { BMI_SYSTEMS, FLUID_CAP_DAY, PUYER_DRUGS, bmiSummaryText, brocaStatus, computeBmi, computeFluid, computePuyer, fluidSummaryText, fmtKg, fmtNum, fmtTablets, parseNum, puyerRecipe, puyerSummaryText } from './tools.js';
import { icon } from './icons.js';
import { $, esc, releaseUrls, state, toast, view } from './core.js';
import { normalize } from './search.js';

// ---------- Alat: kalkulator klinis ----------

// Daftar alat dikelompokkan per kegunaan. Tambah alat baru cukup di sini dan di router.
const TOOL_GROUPS = [
  { title: 'Koas', items: [
    { href: '#/logbook', ic: 'listcheck', ch: 'notes', label: 'Logbook koas', sub: 'Kasus, tindakan, jaga, level SKDI, ekspor CSV' },
    { href: '#/alat/soap', ic: 'filetext', ch: 'notes', label: 'SOAP & serah terima', sub: 'SOAP atau SBAR, NEWS2 otomatis, salin ke chat atau simpan' },
  ] },
  { title: 'Interpretasi', items: [
    { href: '#/alat/ekg', ic: 'heartpulse', ch: 'ecg', label: 'Pembaca EKG 12 sadapan', sub: 'Foto, luruskan, kaliper digital, baca sistematis, draf AI' },
    { href: '#/alat/cxr', ic: 'lungs', ch: 'ecg', label: 'Pembaca foto toraks (CXR)', sub: 'RIPE + ABCDE, ukur CTR, red flag, draf AI' },
    { href: '#/alat/agd', ic: 'flask', label: 'Analisis gas darah', sub: 'Gangguan primer, kompensasi, anion gap, rasio delta, P/F' },
  ] },
  { title: 'Algoritma IGD', items: [
    { href: '#/alat/algoritma/sepsis', ic: 'siren', ch: 'alarm', label: 'Sepsis dan syok sepsis', sub: 'Antibiotik ≤1 jam, cairan 30 mL/kg, norepinefrin' },
    { href: '#/alat/algoritma/anafilaksis', ic: 'syringe', ch: 'alarm', label: 'Anafilaksis', sub: 'Adrenalin IM, ulang tiap 5 menit, refrakter, observasi' },
    { href: '#/alat/algoritma/kad', ic: 'droplet', ch: 'alarm', label: 'Ketoasidosis diabetik (KAD)', sub: 'Cairan, kalium dulu, insulin 0,1 U/kg/jam, HHS' },
    { href: '#/alat/algoritma/asma', ic: 'wind', ch: 'alarm', label: 'Asma eksaserbasi akut', sub: 'Keparahan, SABA tiap 20 menit, MgSO₄, syarat pulang' },
    { href: '#/alat/algoritma/stroke', ic: 'brain', ch: 'alarm', label: 'Stroke akut', sub: 'BE-FAST, waktu awitan, CT, trombolisis, trombektomi, ICH' },
    { href: '#/alat/algoritma/hiperkalemia', ic: 'zap', ch: 'alarm', label: 'Hiperkalemia', sub: 'EKG, kalsium, insulin-glukosa, salbutamol, buang kalium' },
  ] },
  { title: 'Skor klinis', items: [
    { href: '#/alat/skor/gcs', ic: 'brain', label: 'GCS', sub: 'Tingkat kesadaran: mata, verbal, motorik' },
    { href: '#/alat/skor/qsofa', ic: 'siren', label: 'qSOFA', sub: 'Risiko luaran buruk pada curiga infeksi' },
    { href: '#/alat/skor/curb65', ic: 'wind', label: 'CURB-65', sub: 'Keparahan pneumonia komunitas' },
    { href: '#/alat/skor/wellspe', ic: 'activity', label: 'Wells emboli paru', sub: 'Probabilitas klinis EP, D-dimer atau CTPA' },
    { href: '#/alat/skor/heart', ic: 'heartpulse', label: 'HEART', sub: 'Nyeri dada curiga SKA tanpa STEMI' },
    { href: '#/alat/skor/cha2ds2va', ic: 'zap', label: 'CHA₂DS₂-VA', sub: 'Risiko stroke pada fibrilasi atrium (ESC 2024)' },
    { href: '#/alat/skor/apgar', ic: 'baby', label: 'APGAR', sub: 'Bayi baru lahir menit 1 dan 5' },
    { href: '#/alat/skor/centor', ic: 'thermometer', label: 'Centor (McIsaac)', sub: 'Faringitis streptokokus grup A' },
  ] },
  { title: 'Kalkulator IGD', items: [
    { href: '#/alat/anak', ic: 'baby', label: 'Dosis anak & resusitasi', sub: 'Per kg: resusitasi, kejang, asma/croup, antibiotik, ETT' },
    { href: '#/alat/drip', ic: 'syringe', label: 'Dosis drip', sub: 'Vasopresor dan inotropik: mcg/kg/menit ⇄ mL/jam' },
    { href: '#/alat/elektrolit', ic: 'testtube', label: 'Elektrolit', sub: 'Koreksi natrium, defisit air, Na-glukosa, kalsium' },
    { href: '#/alat/ginjal', ic: 'filter', label: 'Fungsi ginjal', sub: 'eGFR CKD-EPI 2021, Cockcroft-Gault, Schwartz' },
  ] },
  { title: 'Kalkulator', items: [
    { href: '#/alat/bmi', ic: 'scale', label: 'IMT / BMI', sub: 'Asia-Pasifik, WHO, Kemenkes, BB ideal, obesitas sentral' },
    { href: '#/alat/puyer', ic: 'pill', label: 'Dosis puyer', sub: 'Racikan anak per BB, jumlah tablet, resep d.t.d.' },
    { href: '#/alat/cairan', ic: 'droplet', label: 'Cairan Holliday-Segar', sub: 'Rumatan mL/jam, tetesan per menit, defisit dehidrasi' },
  ] },
];

function renderTools() {
  releaseUrls();
  view().innerHTML = `
    <header class="page-head"><h1>Alat</h1><p>Kalkulator dan alat bantu klinis. Semua jalan tanpa internet, kecuali draf AI.</p></header>
    <div class="searchbox al-cari">${icon('search')}<input id="al-q" type="search" placeholder="Cari alat: gcs, natrium, drip…" aria-label="Cari alat" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></div>
    ${TOOL_GROUPS.map((g) => `<section class="al-grup"><h2 class="glist-h">${g.title}</h2>
    <div class="glist">${g.items.map((t) => `<a class="glist-row" href="${t.href}" data-cari="${esc(normalize(`${t.label} ${t.sub} ${g.title}`))}"><span class="tile ch-${t.ch || 'tools'}" aria-hidden="true">${icon(t.ic)}</span><span class="grow"><b>${t.label}</b><small>${t.sub}</small></span>${icon('chevron')}</a>`).join('')}</div></section>`).join('')}
    <p class="empty small hidden" id="al-kosong">Tidak ada alat yang cocok. Coba kata lain, misalnya nama skor atau elektrolit.</p>`;
  // Saring daftar: semua kata harus ada di nama, keterangan, atau kelompok alat.
  $('#al-q').oninput = (e) => {
    const kata = normalize(e.target.value).split(/\s+/).filter(Boolean);
    let ada = 0;
    view().querySelectorAll('.al-grup').forEach((g) => {
      let n = 0;
      g.querySelectorAll('.glist-row').forEach((r) => { const ok = kata.every((k) => r.dataset.cari.includes(k)); r.hidden = !ok; n += ok; });
      g.hidden = !n; ada += n;
    });
    $('#al-kosong').classList.toggle('hidden', ada > 0);
  };
}

// Tombol salin & jadikan catatan untuk hasil kalkulator.
function bindCalcActions(text, title, tags) {
  $('#c-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('Hasil disalin'); } catch { toast('Gagal menyalin'); }
  };
  $('#c-note').onclick = () => {
    state.draft = { type: 'bebas', title, body: text, tags, stase: '', sources: [] };
    location.hash = '#/baru/bebas';
  };
}
const calcActionsHtml = `<div class="row"><button type="button" class="btn ghost" id="c-copy">${icon('copy')} Salin hasil</button><button type="button" class="btn ghost" id="c-note">${icon('filetext')} Jadikan catatan</button></div>`;
const unitInput = (id, label, unit, ph, val = '') => `<label class="field"><span>${label}</span><span class="unit"><input id="${id}" inputmode="decimal" placeholder="${ph}" value="${val}" autocomplete="off"><i>${unit}</i></span></label>`;

// ---------- Kalkulator puyer ----------
function renderPuyer() {
  releaseUrls();
  const rows = [{ ...PUYER_DRUGS[0], preset: PUYER_DRUGS[0].id }];
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Dosis puyer</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        ${unitInput('p-w', 'Berat badan', 'kg', '12')}
        <label class="field"><span>Frekuensi</span><select id="p-freq">${[2, 3, 4].map((f) => `<option value="${f}" ${f === 3 ? 'selected' : ''}>${f}× sehari</option>`).join('')}</select></label>
      </div>
      <div class="row">
        ${unitInput('p-days', 'Lama pemberian', 'hari', '3', '3')}
        ${unitInput('p-n', 'Jumlah bungkus', 'bks', 'otomatis')}
      </div>
      <label class="field"><span>Pembulatan jumlah tablet</span><select id="p-round"><option value="0.25">¼ tablet</option><option value="0.5">½ tablet</option><option value="0">Tanpa pembulatan</option></select></label>
      <h4 class="section">Obat dalam racikan</h4>
      <div id="p-rows" class="drug-rows"></div>
      <button type="button" class="btn ghost" id="p-add">${icon('plus')} Tambah obat</button>
    </form>
    <div id="p-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Dosis Acuan & Catatan</summary>
      <table>${PUYER_DRUGS.map((d) => `<tr><td>${esc(d.name)}</td><td>${fmtNum(d.range[0], 2)}${d.range[1] !== d.range[0] ? `–${fmtNum(d.range[1], 2)}` : ''} mg/kg/${d.mode === 'day' ? 'hari' : 'dosis'}${d.maxDose ? `; maks ${fmtNum(d.maxDose)} mg/kali` : ''}${d.maxDayKg ? `; maks ${fmtNum(d.maxDayKg, 2)} mg/kg/hari` : ''}${d.maxDay ? `; maks ${fmtNum(d.maxDay)} mg/hari` : ''}${d.note ? `<br><span class="hint">${esc(d.note)}</span>` : ''}</td></tr>`).join('')}</table>
      <h4>Catatan</h4>
      <ul>
        <li>Angka di atas adalah dosis acuan umum dan bisa diubah. Selalu cocokkan dengan formularium, rekomendasi IDAI, usia, dan fungsi ginjal/hati pasien.</li>
        <li>Jumlah tablet dihitung untuk seluruh bungkus lalu dibulatkan; dosis per bungkus yang tertulis sudah memakai hasil pembulatan.</li>
        <li>d.t.d. (<i>da tales doses</i>): dosis yang ditulis adalah isi tiap bungkus.</li>
      </ul>
    </details>`;

  const rowHtml = (r, i) => `
    <div class="drug-row" data-i="${i}">
      <div class="row">
        <label class="field grow2"><span>Obat</span><select data-k="preset">${PUYER_DRUGS.map((d) => `<option value="${d.id}" ${r.preset === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="" ${!r.preset ? 'selected' : ''}>Lainnya…</option></select></label>
        ${rows.length > 1 ? `<button type="button" class="iconbtn" data-k="del" aria-label="Hapus obat ini" title="Hapus">${icon('x')}</button>` : ''}
      </div>
      ${!r.preset ? `<label class="field"><span>Nama obat</span><input data-k="name" value="${esc(r.name || '')}" placeholder="Nama obat" autocomplete="off"></label>` : ''}
      <div class="row">
        <label class="field"><span>Dosis</span><span class="unit"><input data-k="dose" inputmode="decimal" value="${Number.isFinite(r.dose) ? r.dose : ''}" autocomplete="off"><i>mg/kg</i></span></label>
        <label class="field"><span>Per</span><select data-k="mode"><option value="dose" ${r.mode === 'dose' ? 'selected' : ''}>dosis (kali)</option><option value="day" ${r.mode === 'day' ? 'selected' : ''}>hari</option></select></label>
        <label class="field"><span>Sediaan</span><span class="unit"><input data-k="strength" inputmode="decimal" value="${Number.isFinite(r.strength) ? r.strength : ''}" autocomplete="off"><i>mg/tab</i></span></label>
      </div>
    </div>`;
  const drawRows = () => { $('#p-rows').innerHTML = rows.map(rowHtml).join(''); };

  const calc = () => {
    const out = $('#p-out');
    const w = parseNum($('#p-w').value);
    const freq = +$('#p-freq').value;
    const days = parseNum($('#p-days').value);
    const nIn = parseNum($('#p-n').value);
    const packets = Number.isFinite(nIn) ? Math.round(nIn) : Math.round(freq * days);
    $('#p-n').placeholder = Number.isFinite(days) ? String(Math.round(freq * days)) : 'otomatis';
    if (!$('#p-w').value.trim()) { out.innerHTML = '<p class="hint">Isi berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computePuyer({ weightKg: w, freq, packets, rounding: +$('#p-round').value, rows });
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi angkanya (BB 0–150 kg, jumlah bungkus 1–200, dosis dan sediaan terisi).</p>'; return; }
    out.innerHTML = `
      ${r.items.map((it) => `
        <div class="dose-card ${it.warn.length ? 'has-warn' : ''}">
          <div class="dose-name">${esc(it.name)}</div>
          <div class="dose-big">${fmtNum(it.actual, 2)} <small>mg / bungkus</small></div>
          <div class="dose-take">Ambil <b>${fmtTablets(it.tablets)} tablet</b> ${fmtNum(it.strength)} mg untuk ${r.packets} bungkus${r.rounding ? ` <span class="hint">(tepatnya ${fmtNum(it.exact, 2)})</span>` : ''}</div>
          <dl class="bmi-list">
            <div><dt>Dosis aktual</dt><dd>${fmtNum(it.perKgDose, 2)} mg/kg/dosis · ${fmtNum(it.perKgDay, 2)} mg/kg/hari · ${fmtNum(it.daily, 1)} mg/hari</dd></div>
            <div><dt>Target sebelum pembulatan</dt><dd>${fmtNum(it.target, 2)} mg/bungkus${Math.abs(it.deviation) >= 0.5 ? ` (selisih ${it.deviation > 0 ? '+' : ''}${fmtNum(it.deviation, 1)}%)` : ''}</dd></div>
          </dl>
          ${it.warn.map((x) => `<p class="warn-line">${icon('alert')} ${esc(x)}</p>`).join('')}
          ${it.note ? `<p class="hint">${esc(it.note)}</p>` : ''}
        </div>`).join('')}
      <pre class="recipe">${esc(puyerRecipe(r))}</pre>
      ${calcActionsHtml}`;
    bindCalcActions(puyerSummaryText(r), `Puyer ${r.items.map((x) => x.name).join(' + ')} BB ${fmtNum(w)} kg`, ['puyer', 'dosis-anak']);
  };

  $('#p-rows').addEventListener('input', (e) => {
    const i = +e.target.closest('.drug-row').dataset.i;
    const k = e.target.dataset.k;
    if (k === 'dose' || k === 'strength') rows[i][k] = parseNum(e.target.value);
    else if (k === 'name') rows[i].name = e.target.value;
    else if (k === 'mode') rows[i].mode = e.target.value;
    else return;
    calc();
  });
  $('#p-rows').addEventListener('change', (e) => {
    if (e.target.dataset.k !== 'preset') return;
    const i = +e.target.closest('.drug-row').dataset.i;
    const d = PUYER_DRUGS.find((x) => x.id === e.target.value);
    rows[i] = d ? { ...d, preset: d.id } : { preset: '', name: '', mode: 'dose', dose: NaN, strength: NaN };
    drawRows();
    calc();
  });
  $('#p-rows').addEventListener('click', (e) => {
    if (e.target.closest('[data-k="del"]')) { rows.splice(+e.target.closest('.drug-row').dataset.i, 1); drawRows(); calc(); }
  });
  $('#p-add').onclick = () => {
    const d = PUYER_DRUGS.find((x) => !rows.some((r) => r.preset === x.id)) || PUYER_DRUGS[0];
    rows.push({ ...d, preset: d.id });
    drawRows();
    calc();
  };
  ['#p-w', '#p-freq', '#p-days', '#p-n', '#p-round'].forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  drawRows();
  calc();
  if (!matchMedia('(pointer: coarse)').matches) $('#p-w').focus();
}

// ---------- Cairan rumatan Holliday-Segar ----------
function renderFluid() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Cairan Holliday-Segar</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        ${unitInput('f-w', 'Berat badan', 'kg', '15')}
        <label class="field"><span>Set infus</span><select id="f-drop"><option value="20">Makro 20 tetes/mL</option><option value="15">Makro 15 tetes/mL</option><option value="60">Mikro 60 tetes/mL</option></select></label>
      </div>
      <label class="field"><span>Defisit dehidrasi (opsional)</span><select id="f-def"><option value="0">Tidak ada (rumatan saja)</option><option value="3">3% (ringan)</option><option value="5">5% (ringan-sedang)</option><option value="7">7%</option><option value="10">10% (berat, setelah syok teratasi)</option></select></label>
    </form>
    <div id="f-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Rumus & Catatan</summary>
      <table>
        <tr><td>BB ≤ 10 kg</td><td>100 mL/kg/hari · 4 mL/kg/jam</td></tr>
        <tr><td>BB 10–20 kg</td><td>1.000 mL + 50 mL/kg di atas 10 kg · 40 mL/jam + 2 mL/kg</td></tr>
        <tr><td>BB &gt; 20 kg</td><td>1.500 mL + 20 mL/kg di atas 20 kg · 60 mL/jam + 1 mL/kg</td></tr>
        <tr><td>Tetes/menit</td><td>mL/jam × faktor tetes ÷ 60</td></tr>
        <tr><td>Defisit</td><td>BB × % dehidrasi × 10 mL; ½ dalam 8 jam pertama, ½ dalam 16 jam berikutnya, ditambah rumatan</td></tr>
      </table>
      <h4>Catatan</h4>
      <ul>
        <li>Dibatasi ${fmtNum(FLUID_CAP_DAY, 0)} mL/hari (±100 mL/jam) untuk BB besar.</li>
        <li>Syok/dehidrasi berat: resusitasi dulu (bolus kristaloid 10–20 mL/kg atau Rencana C WHO), bukan rumus ini. Diare akut dehidrasi ringan-sedang: utamakan oralit (Rencana B).</li>
        <li>Untuk rumatan anak, cairan isotonik (mis. RL atau NaCl 0,9% + dekstrosa) dianjurkan untuk mencegah hiponatremia (AAP 2018, NICE NG29).</li>
        <li>Kurangi bila ada risiko retensi cairan (gagal jantung, gagal ginjal, SIADH pada meningitis/pneumonia); tidak untuk neonatus &lt; 28 hari.</li>
      </ul>
    </details>`;
  const calc = () => {
    const out = $('#f-out');
    if (!$('#f-w').value.trim()) { out.innerHTML = '<p class="hint">Isi berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computeFluid({ weightKg: parseNum($('#f-w').value), deficitPct: +$('#f-def').value, dropFactor: +$('#f-drop').value });
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi berat badannya (0–200 kg).</p>'; return; }
    const tpm = r.dropFactor === 60 ? r.tpmMicro : r.tpmMacro;
    const d = r.deficit;
    out.innerHTML = `
      <div class="dose-card">
        <div class="dose-name">Rumatan</div>
        <div class="dose-big">${fmtNum(r.hour)} <small>mL/jam</small></div>
        <div class="dose-take"><b>${fmtNum(tpm)} tetes/menit</b> (${r.dropFactor} tetes/mL) · ${fmtNum(r.day, 0)} mL/hari${r.capped ? ` <span class="hint">(dibatasi dari ${fmtNum(r.dayRaw, 0)} mL)</span>` : ''}</div>
        <dl class="bmi-list">
          ${r.steps.map((s) => `<div><dt>${s.label}</dt><dd>${fmtNum(s.kg)} kg × ${s.perKg} mL = ${fmtNum(s.kg * s.perKg, 0)} mL</dd></div>`).join('')}
          ${r.dropFactor !== 60 ? `<div><dt>Set mikro (60 tetes/mL)</dt><dd>${fmtNum(r.tpmMicro)} tetes/menit</dd></div>` : ''}
        </dl>
      </div>
      ${d ? `
      <div class="dose-card">
        <div class="dose-name">Rumatan + defisit ${fmtNum(d.pct)}% (${fmtNum(d.ml, 0)} mL)</div>
        <dl class="bmi-list">
          <div><dt>8 jam pertama</dt><dd><b>${fmtNum(d.first)} mL/jam</b> · ${fmtNum(r.dropFactor === 60 ? d.first : d.tpmFirst)} tetes/menit</dd></div>
          <div><dt>16 jam berikutnya</dt><dd><b>${fmtNum(d.next)} mL/jam</b> · ${fmtNum(r.dropFactor === 60 ? d.next : d.tpmNext)} tetes/menit</dd></div>
          <div><dt>Total 24 jam</dt><dd>${fmtNum(d.total, 0)} mL</dd></div>
        </dl>
        ${d.pct >= 10 ? `<p class="warn-line">${icon('alert')} Dehidrasi berat/syok: lakukan resusitasi cairan dulu, lalu nilai ulang sebelum memakai rencana ini.</p>` : ''}
      </div>` : ''}
      ${calcActionsHtml}`;
    bindCalcActions(fluidSummaryText(r), `Cairan Holliday-Segar BB ${fmtNum(r.weightKg)} kg`, ['cairan', 'holliday-segar']);
  };
  ['#f-w', '#f-def', '#f-drop'].forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  calc();
  if (!matchMedia('(pointer: coarse)').matches) $('#f-w').focus();
}

// Skala warna IMT Asia-Pasifik untuk penanda posisi.
const BMI_SCALE = { min: 14, max: 36, stops: [[18.5, 'under'], [23, 'ok'], [25, 'warn'], [30, 'high'], [36, 'severe']] };

function bmiScaleHtml(bmi) {
  const span = BMI_SCALE.max - BMI_SCALE.min;
  let prev = BMI_SCALE.min;
  const segs = BMI_SCALE.stops.map(([to, tone]) => {
    const w = ((to - prev) / span) * 100; prev = to;
    return `<span class="seg tone-${tone}" style="width:${w}%"></span>`;
  }).join('');
  const pos = Math.min(100, Math.max(0, ((bmi - BMI_SCALE.min) / span) * 100));
  const ticks = [18.5, 23, 25, 30].map((t) => `<span class="tick" style="left:${((t - BMI_SCALE.min) / span) * 100}%">${String(t).replace('.', ',')}</span>`).join('');
  return `<div class="bmi-scale"><div class="bar">${segs}<span class="marker" style="left:${pos}%"></span></div><div class="ticks">${ticks}</div></div>`;
}

function renderBmi() {
  releaseUrls();
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Kalkulator IMT</span></div>
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        <label class="field"><span>Tinggi badan</span><span class="unit"><input id="b-h" inputmode="decimal" placeholder="165" autocomplete="off"><i>cm</i></span></label>
        <label class="field"><span>Berat badan</span><span class="unit"><input id="b-w" inputmode="decimal" placeholder="60" autocomplete="off"><i>kg</i></span></label>
      </div>
      <div class="row">
        <label class="field"><span>Jenis kelamin (opsional)</span><select id="b-sex"><option value="">–</option><option value="L">Laki-laki</option><option value="P">Perempuan</option></select></label>
        <label class="field"><span>Lingkar perut (opsional)</span><span class="unit"><input id="b-waist" inputmode="decimal" placeholder="85" autocomplete="off"><i>cm</i></span></label>
      </div>
    </form>
    <div id="b-out" class="calc-out"><p class="hint">Isi tinggi dan berat badan untuk melihat hasilnya.</p></div>
    <details class="calc-ref">
      <summary>Tabel Kategori dan Catatan</summary>
      ${Object.values(BMI_SYSTEMS).map((sys) => {
        let lo = null;
        const rows = sys.cats.map((c) => {
          const f = (x) => x.toFixed(1).replace('.', ',');
          const range = lo === null ? `< ${f(round1Next(c.max))}` : c.max === Infinity ? `≥ ${f(lo)}` : `${f(lo)} – ${f(c.max)}`;
          lo = round1Next(c.max);
          return `<tr><td>${range}</td><td>${esc(c.name)}</td></tr>`;
        }).join('');
        return `<h4>${esc(sys.label)}</h4><table>${rows}</table>`;
      }).join('')}
      <h4>Catatan</h4>
      <ul>
        <li>Tidak untuk anak dan remaja &lt; 18 tahun (pakai kurva IMT/U WHO atau CDC), ibu hamil, atlet berotot, serta pasien dengan edema atau asites.</li>
        <li>BB ideal Broca modifikasi = (TB − 100) − 10%. Tanpa pengurangan 10% pada pria &lt; 160 cm dan wanita &lt; 150 cm.</li>
        <li>Obesitas sentral (kriteria Asia/IDF): lingkar perut ≥ 90 cm pada pria dan ≥ 80 cm pada wanita.</li>
      </ul>
    </details>`;
  const ids = ['#b-h', '#b-w', '#b-sex', '#b-waist'];
  const calc = () => {
    const input = { heightCm: parseNum($('#b-h').value), weightKg: parseNum($('#b-w').value), sex: $('#b-sex').value, waistCm: parseNum($('#b-waist').value) };
    const out = $('#b-out');
    if (!$('#b-h').value.trim() || !$('#b-w').value.trim()) { out.innerHTML = '<p class="hint">Isi tinggi dan berat badan untuk melihat hasilnya.</p>'; return; }
    const r = computeBmi(input);
    if (!r) { out.innerHTML = '<p class="hint">Periksa lagi angkanya (tinggi 50–250 cm, berat 2–400 kg).</p>'; return; }
    const a = r.cats.asia;
    out.innerHTML = `
      <div class="bmi-main tone-${a.tone}-soft">
        <div class="bmi-num">${r.bmiText}<small> kg/m²</small></div>
        <div class="bmi-cat">${esc(a.name)}</div>
        <div class="hint">Kategori Asia-Pasifik</div>
      </div>
      ${bmiScaleHtml(r.bmi)}
      <dl class="bmi-list">
        <div><dt>WHO</dt><dd>${esc(r.cats.who.name)}</dd></div>
        <div><dt>Kemenkes</dt><dd>${esc(r.cats.kemenkes.name)}</dd></div>
        <div><dt>BB normal untuk TB ini</dt><dd>${fmtKg(r.normalRange[0])} – ${fmtKg(r.normalRange[1])} kg${r.toNormal ? ` <span class="hint">(${r.toNormal > 0 ? 'kurang' : 'lebih'} ${fmtKg(Math.abs(r.toNormal))} kg)</span>` : ''}</dd></div>
        ${r.broca ? `<div><dt>BB ideal (Broca)</dt><dd>${fmtKg(r.broca)} kg · ${Math.round(r.brocaPct)}% BBI, ${esc(brocaStatus(r.brocaPct))}</dd></div>` : ''}
        ${r.waist ? `<div><dt>Lingkar perut</dt><dd>${r.waist.central ? '<b>Obesitas sentral</b>' : 'Normal'} (batas ${r.waist.cut} cm)</dd></div>` : ''}
      </dl>
      <p class="advice">${esc(r.advice)}</p>
      <div class="row"><button type="button" class="btn ghost" id="b-copy">${icon('copy')} Salin hasil</button><button type="button" class="btn ghost" id="b-note">${icon('filetext')} Jadikan catatan</button></div>`;
    const text = bmiSummaryText(input, r);
    $('#b-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(text); toast('Hasil disalin'); } catch { toast('Gagal menyalin'); }
    };
    $('#b-note').onclick = () => {
      state.draft = { type: 'bebas', title: `IMT ${r.bmiText} (${a.name})`, body: text + '\n\nInterpretasi:\n' + r.advice, tags: ['imt', 'bmi'], stase: '', sources: [] };
      location.hash = '#/baru/bebas';
    };
  };
  ids.forEach((id) => { $(id).addEventListener('input', calc); $(id).addEventListener('change', calc); });
  if (!matchMedia('(pointer: coarse)').matches) $('#b-h').focus();
}

// Batas bawah kategori berikutnya (mis. 18.4 -> 18.5) untuk tabel.
function round1Next(max) {
  return Math.round((max + 0.1) * 10) / 10;
}
export {
  bindCalcActions,
  calcActionsHtml,
  unitInput,
  renderBmi,
  renderFluid,
  renderPuyer,
  renderTools,
};
