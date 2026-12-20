// Dosis anak dan resusitasi: isi BB (atau usia untuk perkiraan BB), lalu semua dosis dan volume sediaan langsung terhitung.
import { GROUPS, airway, computeDose, doseText, estimateWeight, perText } from './anakcalc.js';
import { parseNum } from './tools.js';
import { bindCalcActions, calcActionsHtml, unitInput } from './alat.js';
import { icon } from './icons.js';
import { $, esc, releaseUrls, view } from './core.js';

// Isian tetap ada saat berpindah tab kelompok obat, tapi tidak disimpan permanen (data pasien).
const last = { kg: '', y: '', m: '' };
const fmt = (x) => String(x).replace('.', ',');

function renderAnak(group) {
  releaseUrls();
  const g = GROUPS.find(([k]) => k === group) || GROUPS[0];
  const [gid, glabel, drugs] = g;
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Dosis anak & resusitasi</span></div>
    <form class="editor calc ak-form" onsubmit="return false">
      <div class="row">
        ${unitInput('a-kg', 'Berat badan', 'kg', '20', esc(last.kg))}
        ${unitInput('a-y', 'Usia', 'th', '5', esc(last.y))}
        <label class="field ak-mo"><span>Bulan</span><select id="a-m">${Array.from({ length: 12 }, (_, i) => `<option value="${i}" ${String(i) === last.m ? 'selected' : ''}>${i}</option>`).join('')}</select></label>
      </div>
      <p class="hint">Pakai BB hasil timbang bila ada. Bila kosong, BB diperkirakan dari usia (rumus APLS, 0-12 tahun).</p>
    </form>
    <section class="kc-monitor" id="a-sum" aria-live="polite"></section>
    <nav class="kc-seg" aria-label="Kelompok obat">${GROUPS.map(([k, l]) => `<a href="#/alat/anak/${k}" ${k === gid ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
    <p class="warn-line ak-warn">${icon('alert')} <span>Periksa ulang dengan formularium RS dan DPJP sebelum memberi obat. Sediaan bisa berbeda dari yang tertulis.</span></p>
    <ul class="ak-list" id="a-list"></ul>
    <div class="calc-out">${calcActionsHtml}</div>
    <details class="calc-ref">
      <summary>Sumber dan catatan</summary>
      <ul>
        <li>RCH Melbourne Clinical Practice Guidelines (kejang akut, anafilaksis, croup), ditinjau Des 2026.</li>
        <li>AHA PALS 2020; APLS (perkiraan BB, ETT, energi defibrilasi).</li>
        <li>WHO Pocket Book of Hospital Care for Children 2013 (antibiotik, zinc, oralit, dekstrosa).</li>
        <li>BNFc; rekomendasi IDAI (kejang demam, diare).</li>
        <li>Dosis dibatasi ke dosis maksimal per kali. Neonatus, malnutrisi berat, obesitas, dan gangguan ginjal/hati sering butuh penyesuaian.</li>
        <li>Perkiraan BB dari usia kurang akurat pada anak sangat kurus atau gemuk; pita Broselow atau BB timbang lebih baik.</li>
      </ul>
    </details>`;

  let text = '';
  const calc = () => {
    last.kg = $('#a-kg').value; last.y = $('#a-y').value; last.m = $('#a-m').value;
    const kgIn = parseNum(last.kg), y = parseNum(last.y), m = parseNum(last.m) || 0;
    const ageMonths = y >= 0 ? y * 12 + m : (last.y.trim() === '' && m > 0 ? m : NaN);
    const est = !(kgIn > 0) ? estimateWeight(ageMonths) : null;
    const kg = kgIn > 0 ? kgIn : est;
    const aw = airway(ageMonths);
    const sum = $('#a-sum');
    const ageTxt = ageMonths >= 0 ? (ageMonths < 12 ? `${ageMonths} bulan` : `${Math.floor(ageMonths / 12)} th${ageMonths % 12 ? ` ${ageMonths % 12} bln` : ''}`) : '';
    if (!(kg > 0)) {
      sum.dataset.tone = 'idle';
      sum.innerHTML = '<div class="kc-mon-row"><span class="kc-mon-label">Berat badan</span></div><p class="kc-mon-sum">Isi berat badan atau usia anak.</p>';
    } else {
      sum.dataset.tone = est ? 'warn' : 'ok';
      sum.innerHTML = `<div class="kc-mon-row"><span class="kc-mon-label">BB dipakai</span><span class="kc-mon-big">${fmt(Math.round(kg * 10) / 10)}</span><span class="ak-kg">kg</span><span class="kc-mon-status">${est ? 'Perkiraan dari usia' : 'BB timbang'}</span></div>
        ${aw ? `<dl class="ak-aw">
          <div><dt>ETT balon</dt><dd>${fmt(aw.cuffed)}</dd></div>
          <div><dt>Tanpa balon</dt><dd>${fmt(aw.uncuffed)}</dd></div>
          <div><dt>Dalam (oral)</dt><dd>${aw.depth} cm</dd></div>
          <div><dt>TDS minimal</dt><dd>${aw.sbpMin}</dd></div>
        </dl>` : '<p class="ak-aw-hint">Isi usia untuk ukuran ETT dan batas TD sistolik.</p>'}`;
    }
    const rows = drugs.map((d) => ({ d, r: computeDose(d, kg, ageMonths) }));
    $('#a-list').innerHTML = rows.map(({ d, r }) => `
      <li class="ak-row">
        <div class="ak-head"><b class="ak-name">${esc(d.name)}</b><span class="ak-dose">${r ? esc(doseText(d, r)) : '<i>–</i>'}</span></div>
        <div class="ak-meta">${esc(d.route)} · ${esc(perText(d))}${r?.capped ? ' <span class="kc-badge bad">dosis maks</span>' : ''}</div>
        ${d.prep ? `<div class="ak-meta">${esc(d.prep)}</div>` : ''}
        ${d.note ? `<p class="ak-note">${esc(d.note)}</p>` : ''}
      </li>`).join('');
    const head = `Dosis anak (${glabel.toLowerCase()})${kg > 0 ? `, BB ${fmt(Math.round(kg * 10) / 10)} kg${est ? ' (perkiraan)' : ''}` : ''}${ageTxt ? `, usia ${ageTxt}` : ''}`;
    const lines = rows.filter(({ r }) => r).map(({ d, r }) => `- ${d.name} (${d.route}): ${doseText(d, r)}${r.capped ? ' [dosis maks]' : ''}`);
    if (aw && gid === 'resus') lines.unshift(`- ETT berbalon ${fmt(aw.cuffed)}, tanpa balon ${fmt(aw.uncuffed)}, kedalaman oral ${aw.depth} cm; TD sistolik minimal ${aw.sbpMin} mmHg`);
    text = `${head}\n${lines.join('\n')}\nPeriksa ulang dengan formularium RS sebelum memberi obat.`;
    bindCalcActions(text, head, ['dosis-anak']);
  };
  $('.ak-form').addEventListener('input', calc);
  $('.ak-form').addEventListener('change', calc);
  calc();
}

export { renderAnak };
