// Alat klinis IGD: analisis gas darah, skor klinis, elektrolit, fungsi ginjal, dosis drip.
// Hitungan ada di klinikcalc.js; file ini hanya tampilan.
import * as k from './klinikcalc.js';
import { fmtNum, parseNum } from './tools.js';
import { bindCalcActions, calcActionsHtml, unitInput } from './alat.js';
import { icon } from './icons.js';
import { $, esc, releaseUrls, view } from './core.js';

const topbar = (title, back = '#/alat') => `<div class="topbar"><a href="${back}" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">${title}</span></div>`;
const num = (id) => parseNum($(id)?.value);
const val = (id) => $(id)?.value ?? '';
const n1 = (x) => fmtNum(x, 1);
const n2 = (x) => fmtNum(x, 2);
const sexSelect = (id) => `<label class="field"><span>Jenis kelamin</span><select id="${id}"><option value="L">Laki-laki</option><option value="P">Perempuan</option></select></label>`;
const liveInputs = (ids, fn) => ids.forEach((id) => { const el = $(id); if (!el) return; el.addEventListener('input', fn); el.addEventListener('change', fn); });
const focusFirst = (id) => { if (!matchMedia('(pointer: coarse)').matches) $(id)?.focus(); };
const LEVEL_WORD = { ok: 'Aman', warn: 'Waspada', high: 'Bahaya' };

// ---------- Analisis gas darah ----------
const ABG_EXAMPLES = [
  { label: 'KAD', v: { 'a-ph': '7.10', 'a-pco2': '20', 'a-hco3': '6', 'a-na': '135', 'a-cl': '100', 'a-alb': '4' } },
  { label: 'PPOK eksaserbasi', v: { 'a-ph': '7.28', 'a-pco2': '70', 'a-hco3': '32', 'a-pao2': '55', 'a-fio2': '28', 'a-age': '68' } },
  { label: 'Muntah berulang', v: { 'a-ph': '7.52', 'a-pco2': '47', 'a-hco3': '38', 'a-na': '134', 'a-cl': '86' } },
  { label: 'Diare akut', v: { 'a-ph': '7.29', 'a-pco2': '29', 'a-hco3': '14', 'a-na': '138', 'a-cl': '114', 'a-alb': '4' } },
];
const ABG_FIELDS = ['a-ph', 'a-pco2', 'a-hco3', 'a-na', 'a-cl', 'a-alb', 'a-pao2', 'a-fio2', 'a-age'];

function renderAbg() {
  releaseUrls();
  view().innerHTML = `
    ${topbar('Analisis gas darah')}
    <form class="editor calc" onsubmit="return false">
      <div class="row">
        ${unitInput('a-ph', 'pH', '', '7,40')}
        ${unitInput('a-pco2', 'pCO₂', 'mmHg', '40')}
        ${unitInput('a-hco3', 'HCO₃', 'mmol/L', '24')}
      </div>
      <h3 class="kc-h">Elektrolit <small>untuk anion gap</small></h3>
      <div class="row">
        ${unitInput('a-na', 'Na', 'mmol/L', '140')}
        ${unitInput('a-cl', 'Cl', 'mmol/L', '104')}
        ${unitInput('a-alb', 'Albumin', 'g/dL', '4')}
      </div>
      <h3 class="kc-h">Oksigenasi <small>opsional</small></h3>
      <div class="row">
        ${unitInput('a-pao2', 'PaO₂', 'mmHg', '95')}
        ${unitInput('a-fio2', 'FiO₂', '%', '21')}
        ${unitInput('a-age', 'Usia', 'th', '30')}
      </div>
      <div class="kc-examples" role="group" aria-label="Isi contoh kasus"><span>Contoh:</span>${ABG_EXAMPLES.map((e, i) => `<button type="button" class="chip" data-ex="${i}">${e.label}</button>`).join('')}</div>
    </form>
    <div id="a-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Rumus</summary>
      <table>
        <tr><td>Winter</td><td>pCO₂ harapan = 1,5 × HCO₃ + 8 ± 2</td></tr>
        <tr><td>Alkalosis metabolik</td><td>pCO₂ harapan = 0,7 × HCO₃ + 21 ± 2</td></tr>
        <tr><td>Asidosis respiratorik</td><td>HCO₃ naik 1 (akut) atau 3,5–4 (kronis) per 10 mmHg pCO₂ di atas 40</td></tr>
        <tr><td>Alkalosis respiratorik</td><td>HCO₃ turun 2 (akut) atau 4–5 (kronis) per 10 mmHg pCO₂ di bawah 40</td></tr>
        <tr><td>Anion gap</td><td>Na − (Cl + HCO₃); koreksi + 2,5 × (4 − albumin)</td></tr>
        <tr><td>Rasio delta</td><td>(AG − 12) / (24 − HCO₃)</td></tr>
        <tr><td>A-a gradien</td><td>FiO₂ × 713 − pCO₂/0,8 − PaO₂; normal ≤ usia/4 + 4</td></tr>
      </table>
    </details>`;
  const calc = () => {
    const out = $('#a-out');
    const a = k.analyzeAbg({
      ph: num('#a-ph'), pco2: num('#a-pco2'), hco3: num('#a-hco3'), na: num('#a-na'), cl: num('#a-cl'), alb: num('#a-alb'),
      pao2: num('#a-pao2'), fio2: num('#a-fio2'), age: num('#a-age'),
    });
    if (!a) { out.innerHTML = '<p class="hint">Isi pH, pCO₂, dan HCO₃ dari hasil gas darah.</p>'; return; }
    const tone = a.status === 'normal' && a.disorders.length === 0 ? 'ok' : a.status === 'normal' ? 'warn' : 'high';
    out.innerHTML = `
      <section class="kc-monitor" data-tone="${tone}" aria-live="polite">
        <div class="kc-mon-row"><span class="kc-mon-label">pH</span><b class="kc-mon-big">${esc(val('#a-ph').replace('.', ','))}</b><span class="kc-mon-status">${a.status}</span></div>
        <p class="kc-mon-sum">${esc(a.summary)}</p>
      </section>
      ${a.flags.map((f) => `<p class="kc-flag">${icon('alert')}<span>${esc(f)}</span></p>`).join('')}
      <ol class="kc-steps">${a.steps.map((s) => `<li class="kc-card ${s.ok === false ? 'is-bad' : s.ok ? 'is-ok' : ''}"><h3>${esc(s.title)}${s.ok === false ? `<span class="kc-badge bad">${icon('alert')}Perhatikan</span>` : s.ok ? `<span class="kc-badge good">${icon('check')}Sesuai</span>` : ''}</h3><p>${esc(s.text)}</p></li>`).join('')}</ol>
      ${a.ddx.length ? `<section class="kc-card"><h3>Pikirkan penyebab</h3>${a.ddx.map(([t, d]) => `<p><b>${esc(t)}.</b> ${esc(d)}</p>`).join('')}</section>` : ''}
      ${calcActionsHtml}`;
    const text = [
      `Analisis gas darah: pH ${val('#a-ph')}, pCO2 ${val('#a-pco2')} mmHg, HCO3 ${val('#a-hco3')} mmol/L` + (a.ag != null ? `, AG ${n1(a.agc)}` : ''),
      `Kesimpulan: ${a.summary}.`,
      ...a.steps.map((s) => `- ${s.title}: ${s.text}`),
    ].join('\n');
    bindCalcActions(text, `AGD: ${a.summary}`, ['agd']);
  };
  liveInputs(ABG_FIELDS.map((f) => '#' + f), calc);
  view().querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    const ex = ABG_EXAMPLES[+b.dataset.ex];
    ABG_FIELDS.forEach((f) => { $('#' + f).value = (ex.v[f] || '').replace('.', ','); });
    calc();
  }));
  calc();
  focusFirst('#a-ph');
}

// ---------- Skor klinis ----------
function renderSkor(id) {
  releaseUrls();
  const def = k.scoreById(id);
  if (!def) { location.hash = '#/alat'; return; }
  const v = {};
  view().innerHTML = `
    ${topbar(def.name)}
    <header class="kc-head"><h1>${esc(def.full)}</h1><p>${esc(def.sub)}</p></header>
    <form class="kc-form" onsubmit="return false">
      ${def.items.map((it) => it.opts
        ? `<fieldset class="kc-q"><legend>${esc(it.label)}</legend>${it.opts.map(([lab, pts], i) => `<label class="kc-opt"><input type="radio" name="${it.key}" value="${pts}" data-i="${i}"><span class="grow">${esc(lab)}</span><b>${pts > 0 ? '+' : ''}${fmtNum(pts)}</b></label>`).join('')}</fieldset>`
        : `<label class="kc-opt kc-chk"><input type="checkbox" name="${it.key}"><span class="grow">${esc(it.label)}</span><b>+${fmtNum(it.pts)}</b></label>`).join('')}
    </form>
    <section class="kc-result" id="s-out" aria-live="polite"></section>
    ${def.note ? `<p class="kc-note">${esc(def.note)}</p>` : ''}
    <div class="calc-out"><div id="s-act"></div><button type="button" class="btn ghost" id="s-reset">Atur ulang</button></div>`;
  const form = view().querySelector('.kc-form');
  const calc = () => {
    for (const it of def.items) {
      if (it.opts) { const c = form.querySelector(`input[name="${it.key}"]:checked`); if (c) v[it.key] = +c.value; else delete v[it.key]; }
      else v[it.key] = form.querySelector(`input[name="${it.key}"]`).checked;
    }
    const r = k.scoreTotal(def, v);
    const out = $('#s-out');
    if (!r.complete) {
      out.dataset.tone = 'idle';
      out.innerHTML = `<div class="kc-res-num">${fmtNum(r.total)}</div><div class="kc-res-txt"><b>Belum lengkap</b><span>Pilih ${r.missing} bagian lagi.</span></div>`;
      $('#s-act').innerHTML = '';
      return;
    }
    const it = def.interpret(r.total, v);
    const lab = def.label ? def.label(r.total, v) + ' = ' : '';
    out.dataset.tone = it.level;
    out.innerHTML = `<div class="kc-res-num"><small>${esc(lab)}</small>${fmtNum(r.total)}</div><div class="kc-res-txt"><b>${esc(it.text)}</b>${it.more ? `<span>${esc(it.more)}</span>` : ''}<i class="sr-only">Tingkat: ${LEVEL_WORD[it.level]}</i></div>`;
    const lines = def.items.map((x) => {
      if (x.opts) { const o = x.opts.find(([, p]) => p === v[x.key]); return `- ${x.label}: ${o ? o[0] : '–'} (${fmtNum(v[x.key])})`; }
      return v[x.key] ? `- ${x.label} (+${fmtNum(x.pts)})` : null;
    }).filter(Boolean);
    const text = [`${def.full}: ${lab}${fmtNum(r.total)}. ${it.text}.${it.more ? ' ' + it.more : ''}`, ...lines].join('\n');
    $('#s-act').innerHTML = calcActionsHtml;
    bindCalcActions(text, `${def.name} ${lab}${fmtNum(r.total)}`, ['skor', def.id]);
  };
  form.addEventListener('change', calc);
  $('#s-reset').onclick = () => { form.reset(); calc(); window.scrollTo(0, 0); };
  calc();
}

// ---------- Elektrolit ----------
const ELEKTROLIT_MODES = [
  ['hipo', 'Hiponatremia'],
  ['hiper', 'Hipernatremia'],
  ['glukosa', 'Na & glukosa'],
  ['kalsium', 'Kalsium'],
];

function renderElektrolit(mode) {
  releaseUrls();
  if (!ELEKTROLIT_MODES.some(([m]) => m === mode)) mode = 'hipo';
  const seg = `<nav class="kc-seg" aria-label="Jenis hitungan">${ELEKTROLIT_MODES.map(([m, l]) => `<a href="#/alat/elektrolit/${m}" ${m === mode ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
  const patient = `<div class="row">${unitInput('e-w', 'Berat badan', 'kg', '60')}${unitInput('e-age', 'Usia', 'th', '40')}</div><div class="row">${sexSelect('e-sex')}</div>`;
  const infSelect = (sel) => `<label class="field"><span>Cairan</span><select id="e-inf">${k.INFUSATES.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${x.label} (Na ${x.na})</option>`).join('')}</select></label>`;
  let form = '', ref = '', ids = [], calc;
  if (mode === 'hipo' || mode === 'hiper') {
    const hipo = mode === 'hipo';
    form = `<div class="row">${unitInput('e-na', 'Na serum', 'mmol/L', hipo ? '118' : '160')}${infSelect(hipo ? 'nacl3' : 'd5')}</div>${patient}
      <div class="row">${unitInput('e-target', hipo ? 'Target naik' : 'Target turun', 'mmol/L', hipo ? '8' : '10', hipo ? '8' : '10')}${unitInput('e-hours', 'Dalam', 'jam', '24', '24')}</div>`;
    ids = ['#e-na', '#e-inf', '#e-w', '#e-age', '#e-sex', '#e-target', '#e-hours'];
    ref = hipo ? `<ul>
        <li>Batas koreksi: ≤ 10 mmol/L per 24 jam, ≤ 8 bila risiko demielinasi osmotik tinggi (Na ≤ 105, hipokalemia, alkoholisme, malnutrisi, penyakit hati).</li>
        <li>Gejala berat (kejang, penurunan kesadaran): NaCl 3% 150 mL IV dalam 20 menit, ulang 2–3 kali sampai Na naik 5 mmol/L (pedoman Eropa 2014).</li>
        <li>Rumus tidak menghitung urin dan cairan lain. Diuresis air setelah penyebab teratasi bisa menaikkan Na terlalu cepat: periksa Na tiap 2–4 jam.</li>
        <li>Koreksi berlebihan: hentikan cairan hipertonik, beri dekstrosa 5% atau desmopresin sesuai protokol.</li></ul>`
      : `<ul>
        <li>Hipernatremia kronis (> 48 jam): turunkan ≤ 10–12 mmol/L per 24 jam agar tidak terjadi edema serebral. Akut (< 48 jam): boleh lebih cepat.</li>
        <li>Defisit air bebas belum termasuk kehilangan yang berlanjut (urin, keringat, diare).</li>
        <li>Hipovolemia atau syok: pulihkan volume dulu dengan kristaloid isotonik.</li></ul>`;
    calc = () => {
      const na = num('#e-na'), w = num('#e-w'), age = num('#e-age'), sex = val('#e-sex');
      const inf = k.INFUSATES.find((x) => x.id === val('#e-inf'));
      const target = Math.abs(num('#e-target')) * (hipo ? 1 : -1);
      const hours = num('#e-hours') || 24;
      const r = k.adrogue({ na, weightKg: w, sex, age, infNa: inf.na, infK: inf.k || 0, target });
      const out = $('#e-out');
      if (!r) { out.innerHTML = '<p class="hint">Isi Na serum dan berat badan.</p>'; return; }
      const fw = hipo ? null : k.freeWaterDeficit({ na, weightKg: w, sex, age });
      const wrongDir = r.liters == null;
      const rate = r.liters != null ? Math.round((r.liters * 1000) / hours) : null;
      const fast = Math.abs(target) / hours * 24 > (hipo ? 10 : 12);
      out.innerHTML = `
        <div class="dose-card">
          <div class="dose-name">${esc(inf.label)} · per 1 L mengubah Na ${r.perL > 0 ? '+' : ''}${n1(r.perL)} mmol/L</div>
          ${wrongDir ? `<p class="warn-line">${icon('alert')} ${esc(inf.label)} tidak ${hipo ? 'menaikkan' : 'menurunkan'} Na pada kadar ini. Pilih cairan lain.</p>`
            : `<div class="dose-big">${fmtNum(rate, 0)} <small>mL/jam</small></div>
          <div class="dose-take">Total <b>${fmtNum(r.liters * 1000, 0)} mL</b> dalam ${fmtNum(hours, 0)} jam untuk ${hipo ? 'menaikkan' : 'menurunkan'} Na ${fmtNum(Math.abs(target))} mmol/L</div>`}
          <dl class="bmi-list">
            <div><dt>Air tubuh total</dt><dd>${n1(w)} kg × ${fmtNum(r.tbw.factor, 2)} = ${n1(r.tbw.liters)} L</dd></div>
            <div><dt>Adrogue-Madias</dt><dd>(${inf.na}${inf.k ? ` + ${inf.k}` : ''} − ${fmtNum(na)}) / (${n1(r.tbw.liters)} + 1) = ${n2(r.perL)} mmol/L per L</dd></div>
            ${fw ? `<div><dt>Defisit air bebas</dt><dd>${n1(r.tbw.liters)} × (${fmtNum(na)}/140 − 1) = <b>${n1(fw.liters)} L</b></dd></div>` : ''}
          </dl>
          ${fast ? `<p class="warn-line">${icon('alert')} Laju ini melebihi batas aman (${hipo ? '10' : '12'} mmol/L per 24 jam).</p>` : ''}
        </div>
        ${calcActionsHtml}`;
      const text = `${hipo ? 'Koreksi hiponatremia' : 'Koreksi hipernatremia'}: Na ${fmtNum(na)}, BB ${n1(w)} kg, TBW ${n1(r.tbw.liters)} L. ${inf.label}: ${n2(r.perL)} mmol/L per L.${rate != null ? ` ${fmtNum(r.liters * 1000, 0)} mL dalam ${fmtNum(hours, 0)} jam (${fmtNum(rate, 0)} mL/jam) untuk perubahan ${fmtNum(Math.abs(target))} mmol/L.` : ''}${fw ? ` Defisit air bebas ${n1(fw.liters)} L.` : ''} Periksa Na tiap 2–4 jam.`;
      bindCalcActions(text, hipo ? `Koreksi Na ${fmtNum(na)}` : `Hipernatremia Na ${fmtNum(na)}`, ['elektrolit', 'natrium']);
    };
  } else if (mode === 'glukosa') {
    form = `<div class="row">${unitInput('e-na', 'Na serum', 'mmol/L', '130')}${unitInput('e-glu', 'Glukosa', 'mg/dL', '600')}</div>`;
    ids = ['#e-na', '#e-glu'];
    ref = '<ul><li>Hiperglikemia menarik air ke luar sel sehingga Na terukur turun semu. Katz: 1,6 per 100 mg/dL glukosa di atas 100; Hillier: 2,4 (lebih akurat bila glukosa > 400).</li><li>Na koreksi yang naik saat glukosa turun pada terapi KAD/SHH menandakan defisit air bebas.</li></ul>';
    calc = () => {
      const r = k.correctedNa({ na: num('#e-na'), glucose: num('#e-glu') });
      const out = $('#e-out');
      if (!r) { out.innerHTML = '<p class="hint">Isi Na dan glukosa.</p>'; return; }
      out.innerHTML = `<div class="dose-card"><div class="dose-name">Na koreksi</div><div class="dose-big">${n1(r.katz)} <small>mmol/L (Katz)</small></div><div class="dose-take">Hillier: <b>${n1(r.hillier)} mmol/L</b></div></div>${calcActionsHtml}`;
      bindCalcActions(`Na koreksi glukosa: Na ${val('#e-na')}, glukosa ${val('#e-glu')} mg/dL -> Katz ${n1(r.katz)}, Hillier ${n1(r.hillier)} mmol/L.`, 'Na koreksi glukosa', ['elektrolit', 'natrium']);
    };
  } else {
    form = `<div class="row">${unitInput('e-ca', 'Kalsium total', 'mg/dL', '7,6')}${unitInput('e-alb', 'Albumin', 'g/dL', '2,5')}</div>`;
    ids = ['#e-ca', '#e-alb'];
    ref = '<ul><li>Ca koreksi = Ca + 0,8 × (4 − albumin). Normal 8,5–10,5 mg/dL.</li><li>Kalsium ion lebih akurat bila tersedia, terutama pada pasien kritis atau gangguan asam-basa.</li></ul>';
    calc = () => {
      const c = k.correctedCa({ ca: num('#e-ca'), alb: num('#e-alb') });
      const out = $('#e-out');
      if (c == null) { out.innerHTML = '<p class="hint">Isi kalsium dan albumin.</p>'; return; }
      const st = c < 8.5 ? 'hipokalsemia' : c > 10.5 ? 'hiperkalsemia' : 'normal';
      out.innerHTML = `<div class="dose-card"><div class="dose-name">Kalsium koreksi</div><div class="dose-big">${n1(c)} <small>mg/dL</small></div><div class="dose-take">${st === 'normal' ? 'Dalam rentang normal (8,5–10,5)' : `<b>${st}</b> (normal 8,5–10,5)`}</div></div>${calcActionsHtml}`;
      bindCalcActions(`Kalsium koreksi: Ca ${val('#e-ca')} mg/dL, albumin ${val('#e-alb')} g/dL -> ${n1(c)} mg/dL (${st}).`, 'Kalsium koreksi', ['elektrolit', 'kalsium']);
    };
  }
  view().innerHTML = `${topbar('Elektrolit')}${seg}
    <form class="editor calc" onsubmit="return false">${form}</form>
    <div id="e-out" class="calc-out"></div>
    <details class="calc-ref" open><summary>Catatan</summary>${ref}</details>`;
  liveInputs(ids, calc);
  calc();
  focusFirst(ids[0]);
}

// ---------- Fungsi ginjal ----------
function renderGinjal() {
  releaseUrls();
  view().innerHTML = `
    ${topbar('Fungsi ginjal')}
    <form class="editor calc" onsubmit="return false">
      <div class="row">${unitInput('g-scr', 'Kreatinin serum', 'mg/dL', '1,0')}${unitInput('g-age', 'Usia', 'th', '50')}</div>
      <div class="row">${sexSelect('g-sex')}${unitInput('g-w', 'Berat badan', 'kg', '60')}</div>
      <div class="row">${unitInput('g-h', 'Tinggi badan (anak)', 'cm', '120')}</div>
    </form>
    <div id="g-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Rumus & Catatan</summary>
      <table>
        <tr><td>CKD-EPI 2021</td><td>142 × min(Scr/κ, 1)<sup>α</sup> × max(Scr/κ, 1)<sup>−1,2</sup> × 0,9938<sup>usia</sup> × 1,012 (wanita); κ 0,7/0,9, α −0,241/−0,302 (wanita/pria); tanpa koefisien ras</td></tr>
        <tr><td>Cockcroft-Gault</td><td>(140 − usia) × BB / (72 × Scr), × 0,85 pada wanita</td></tr>
        <tr><td>Schwartz bedside</td><td>0,413 × TB (cm) / Scr, anak 1–17 tahun</td></tr>
      </table>
      <h4>Catatan</h4>
      <ul>
        <li>eGFR hanya sahih bila kreatinin stabil. Pada AKI, kreatinin tertinggal dari penurunan fungsi ginjal yang sebenarnya.</li>
        <li>Banyak label obat memakai Cockcroft-Gault untuk penyesuaian dosis. Pada obesitas, pertimbangkan BB ideal atau BB terkoreksi.</li>
        <li>Massa otot sangat kecil (amputasi, malnutrisi) atau sangat besar membuat eGFR berbasis kreatinin meleset; pertimbangkan sistatin C.</li>
      </ul>
    </details>`;
  const calc = () => {
    const scr = num('#g-scr'), age = num('#g-age'), sex = val('#g-sex'), w = num('#g-w'), h = num('#g-h');
    const out = $('#g-out');
    if (!(scr > 0) || !(age >= 0)) { out.innerHTML = '<p class="hint">Isi kreatinin dan usia.</p>'; return; }
    const cards = [], lines = [];
    if (age >= 18) {
      const e = k.ckdEpi2021({ scr, age, sex });
      const st = k.ckdStage(e);
      cards.push(`<div class="dose-card"><div class="dose-name">eGFR CKD-EPI 2021</div><div class="dose-big">${e} <small>mL/menit/1,73 m²</small></div><div class="dose-take">Kategori <b>${st.g}</b>: ${st.label}</div></div>`);
      lines.push(`eGFR CKD-EPI 2021: ${e} mL/menit/1,73 m² (${st.g}, ${st.label})`);
      const cg = k.cockcroftGault({ scr, age, sex, weightKg: w });
      cards.push(cg != null
        ? `<div class="dose-card"><div class="dose-name">Klirens kreatinin Cockcroft-Gault</div><div class="dose-big">${cg} <small>mL/menit</small></div><div class="dose-take">Untuk penyesuaian dosis obat</div></div>`
        : '<p class="hint">Isi berat badan untuk klirens kreatinin Cockcroft-Gault (dosis obat).</p>');
      if (cg != null) lines.push(`CrCl Cockcroft-Gault: ${cg} mL/menit`);
    } else {
      const s = k.schwartz({ scr, heightCm: h });
      cards.push(s != null
        ? `<div class="dose-card"><div class="dose-name">eGFR Schwartz bedside (anak)</div><div class="dose-big">${s} <small>mL/menit/1,73 m²</small></div><div class="dose-take">${age < 1 ? 'Kurang tepat untuk bayi < 1 tahun' : `Kategori <b>${k.ckdStage(s).g}</b>`}</div></div>`
        : '<p class="hint">Usia di bawah 18 tahun: isi tinggi badan untuk rumus Schwartz.</p>');
      if (s != null) lines.push(`eGFR Schwartz: ${s} mL/menit/1,73 m²`);
    }
    out.innerHTML = cards.join('') + (lines.length ? calcActionsHtml : '');
    if (lines.length) bindCalcActions(`Fungsi ginjal: kreatinin ${val('#g-scr')} mg/dL, usia ${fmtNum(age, 0)} th, ${sex === 'P' ? 'perempuan' : 'laki-laki'}.\n` + lines.join('\n'), `Fungsi ginjal Scr ${val('#g-scr')}`, ['ginjal']);
  };
  liveInputs(['#g-scr', '#g-age', '#g-sex', '#g-w', '#g-h'], calc);
  calc();
  focusFirst('#g-scr');
}

// ---------- Dosis drip ----------
function renderDrip() {
  releaseUrls();
  view().innerHTML = `
    ${topbar('Dosis drip')}
    <form class="editor calc" onsubmit="return false">
      <label class="field"><span>Obat</span><select id="d-drug">${k.DRIPS.map((d) => `<option value="${d.id}">${d.label}${d.mg ? ` (${fmtNum(d.mg)} mg/${d.ml} mL)` : ''}</option>`).join('')}</select></label>
      <div class="row">${unitInput('d-mg', 'Jumlah obat', 'mg', '4', '4')}${unitInput('d-ml', 'Diencerkan', 'mL', '50', '50')}</div>
      <div class="row">${unitInput('d-w', 'Berat badan', 'kg', '60')}</div>
      <div class="row">${unitInput('d-dose', 'Dosis', 'mcg/kg/mnt', '0,1')}${unitInput('d-rate', 'Kecepatan', 'mL/jam', '5')}</div>
      <p class="hint" id="d-range"></p>
    </form>
    <div id="d-out" class="calc-out"></div>
    <details class="calc-ref">
      <summary>Rumus & Catatan</summary>
      <table>
        <tr><td>Konsentrasi</td><td>mg × 1000 / mL = mcg/mL</td></tr>
        <tr><td>Kecepatan</td><td>dosis (mcg/kg/menit) × BB × 60 / konsentrasi = mL/jam</td></tr>
      </table>
      <ul>
        <li>Sediaan dan rentang dosis hanya pengingat. Ikuti protokol dan sediaan di RS-mu, dan cek ulang dengan perawat atau apoteker sebelum memberi.</li>
        <li>Vasopresor sebaiknya lewat kateter vena sentral. Jalur perifer besar boleh sementara dengan pemantauan ketat ekstravasasi.</li>
      </ul>
    </details>`;
  let last = 'dose';
  const drug = () => k.DRIPS.find((d) => d.id === val('#d-drug'));
  const calc = () => {
    const d = drug();
    $('#d-range').textContent = d.range ? `${d.label}: ${d.range} ${d.unit}.` : 'Isi jumlah obat dan volume pengencer sesuai sediaan.';
    const mg = num('#d-mg'), ml = num('#d-ml'), w = num('#d-w');
    const out = $('#d-out');
    if (!(mg > 0) || !(ml > 0) || !(w > 0)) { out.innerHTML = '<p class="hint">Isi jumlah obat, volume, dan berat badan.</p>'; return; }
    if (last === 'dose') { const r = k.dripRate({ dose: num('#d-dose'), weightKg: w, mg, ml }); $('#d-rate').value = r == null ? '' : n2(r); }
    else { const ds = k.dripDose({ rate: num('#d-rate'), weightKg: w, mg, ml }); $('#d-dose').value = ds == null ? '' : fmtNum(ds, 3); }
    const conc = (mg * 1000) / ml;
    const rows = d.steps.map((s) => `<tr><td>${fmtNum(s, 2)}</td><td><b>${n2(k.dripRate({ dose: s, weightKg: w, mg, ml }))}</b></td></tr>`).join('');
    out.innerHTML = `
      <div class="dose-card">
        <div class="dose-name">${esc(d.label)} · ${fmtNum(conc, 1)} mcg/mL</div>
        <div class="dose-big">${esc(val('#d-rate') || '–')} <small>mL/jam</small></div>
        <div class="dose-take">= ${esc(val('#d-dose') || '–')} mcg/kg/menit untuk BB ${n1(w)} kg</div>
        ${rows ? `<table class="kc-table"><thead><tr><th>mcg/kg/menit</th><th>mL/jam</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
      </div>
      ${calcActionsHtml}`;
    bindCalcActions(`${d.label} ${fmtNum(mg)} mg dalam ${fmtNum(ml)} mL (${fmtNum(conc, 1)} mcg/mL), BB ${n1(w)} kg: ${val('#d-dose')} mcg/kg/menit = ${val('#d-rate')} mL/jam.`, `Drip ${d.label}`, ['drip']);
  };
  $('#d-drug').addEventListener('change', () => {
    const d = drug();
    if (d.mg) { $('#d-mg').value = fmtNum(d.mg); $('#d-ml').value = fmtNum(d.ml); }
    // Dosis obat sebelumnya tidak berlaku untuk obat lain (mis. 0,1 norepinefrin vs 5 dobutamin).
    $('#d-dose').value = d.steps.length ? fmtNum(d.steps[Math.min(1, d.steps.length - 1)], 2) : '';
    last = 'dose';
    calc();
  });
  liveInputs(['#d-mg', '#d-ml', '#d-w'], calc);
  $('#d-dose').addEventListener('input', () => { last = 'dose'; calc(); });
  $('#d-rate').addEventListener('input', () => { last = 'rate'; calc(); });
  calc();
  focusFirst('#d-w');
}

export { renderAbg, renderDrip, renderElektrolit, renderGinjal, renderSkor };
