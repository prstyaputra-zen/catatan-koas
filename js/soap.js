// SOAP & serah terima (SBAR) dengan NEWS2 otomatis dari tanda vital. Draf disimpan di perangkat agar tidak hilang saat jaga terputus.
import { AVPU, formatHandover, identityWarnings, news2 } from './soapcalc.js';
import { parseNum } from './tools.js';
import { unitInput } from './alat.js';
import { icon } from './icons.js';
import { $, STASE, esc, releaseUrls, state, toast, view } from './core.js';

const DRAFT_KEY = 'ck-soap';
const LEVEL_WORD = { ok: 'Aman', warn: 'Waspada', high: 'Bahaya' };
const MODES = [['soap', 'SOAP'], ['sbar', 'SBAR (serah terima)']];
const TEXT = {
  soap: [
    ['s', 'S, subjektif', 'Keluhan dan perjalanan sejak penilaian terakhir'],
    ['o', 'O, objektif tambahan', 'Pemeriksaan fisik dan penunjang (tanda vital diisi di atas)'],
    ['a', 'A, asesmen', 'Diagnosis kerja, masalah aktif, perkembangan'],
    ['p', 'P, rencana', 'Terapi, pemeriksaan, pemantauan, edukasi'],
  ],
  sbar: [
    ['s', 'S, situasi', 'Apa yang terjadi sekarang, mengapa melapor'],
    ['b', 'B, latar belakang', 'Diagnosis masuk, riwayat penting, terapi yang berjalan'],
    ['a', 'A, penilaian', 'Kesan kondisi pasien (tanda vital diisi di atas)'],
    ['r', 'R, rekomendasi', 'Yang diminta atau perlu dikerjakan shift berikutnya'],
  ],
};
const VITALS = ['v-sbp', 'v-dbp', 'v-hr', 'v-rr', 'v-temp', 'v-spo2'];
const PATIENT = ['p-inisial', 'p-usia', 'p-jk', 'p-bed', 'p-dx'];
const ALL_TEXT = ['t-s', 't-o', 't-a', 't-p', 't-b', 't-r'];

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {}; } catch { return {}; }
}
function saveDraft(d) {
  // ACVPU "A" adalah nilai bawaan, bukan isian.
  const filled = Object.entries(d).some(([k, x]) => x && !(k === 'v-avpu' && x === 'A'));
  try { filled ? localStorage.setItem(DRAFT_KEY, JSON.stringify(d)) : localStorage.removeItem(DRAFT_KEY); } catch { /* penyimpanan diblokir */ }
}

function renderSoap(mode) {
  releaseUrls();
  if (!MODES.some(([m]) => m === mode)) mode = 'soap';
  const d = loadDraft();
  const v = (k) => esc(d[k] ?? '');
  const area = ([key, label, ph]) => `<label class="field"><span>${label}</span><textarea id="t-${key}" rows="3" placeholder="${ph}" enterkeyhint="enter">${v('t-' + key)}</textarea></label>`;
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">SOAP & serah terima</span></div>
    <nav class="kc-seg" aria-label="Format">${MODES.map(([m, l]) => `<a href="#/alat/soap/${m}" ${m === mode ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
    <form class="editor calc soap" id="soap-form" onsubmit="return false">
      <fieldset class="soap-set"><legend>Pasien</legend>
        <p class="hint hint-ic">${icon('lock')} <span>Inisial dan usia saja, tanpa nama lengkap atau No. RM. Teks ini biasanya dikirim lewat chat.</span></p>
        <div class="row">
          <label class="field"><span>Inisial</span><input id="p-inisial" value="${v('p-inisial')}" maxlength="8" placeholder="Tn. S" autocomplete="off"></label>
          <label class="field"><span>Usia</span><span class="unit"><input id="p-usia" inputmode="numeric" value="${v('p-usia')}" placeholder="58" autocomplete="off"><i>th</i></span></label>
          <label class="field soap-jk"><span>JK</span><select id="p-jk"><option value="">–</option>${['L', 'P'].map((x) => `<option ${d['p-jk'] === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        </div>
        <div class="row">
          <label class="field"><span>Ruang/bed</span><input id="p-bed" value="${v('p-bed')}" maxlength="20" placeholder="IGD 3" autocomplete="off"></label>
          <label class="field"><span>Stase</span><select id="soap-stase"><option value="">–</option>${STASE.map((s) => `<option ${s === d.stase ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
        </div>
        <label class="field"><span>Diagnosis kerja</span><input id="p-dx" value="${v('p-dx')}" placeholder="STEMI anterior" autocomplete="off"></label>
      </fieldset>
      <fieldset class="soap-set"><legend>Tanda vital</legend>
        <div class="row">${unitInput('v-sbp', 'TD sistolik', 'mmHg', '120', v('v-sbp'))}${unitInput('v-dbp', 'TD diastolik', 'mmHg', '80', v('v-dbp'))}</div>
        <div class="row">${unitInput('v-hr', 'Nadi', 'x/mnt', '88', v('v-hr'))}${unitInput('v-rr', 'Laju napas', 'x/mnt', '20', v('v-rr'))}</div>
        <div class="row">${unitInput('v-temp', 'Suhu', '°C', '36,8', v('v-temp'))}${unitInput('v-spo2', 'SpO₂', '%', '97', v('v-spo2'))}</div>
        <div class="row">
          <label class="field"><span>Oksigen</span><select id="v-o2"><option value="">Udara ruang</option><option value="1" ${d['v-o2'] ? 'selected' : ''}>Oksigen tambahan</option></select></label>
          <label class="field"><span>Kesadaran (ACVPU)</span><select id="v-avpu">${AVPU.map(([k, l]) => `<option value="${k}" ${d['v-avpu'] === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        </div>
        <label class="field ${d['v-o2'] ? '' : 'hidden'}" id="v-o2txt-f"><span>Alat dan laju O₂</span><input id="v-o2txt" value="${v('v-o2txt')}" placeholder="nasal kanul 3 lpm" autocomplete="off"></label>
        <label class="kc-opt kc-chk soap-chk"><input type="checkbox" id="v-scale2" ${d['v-scale2'] ? 'checked' : ''}><span class="grow">Target SpO₂ 88–92% (gagal napas hiperkapnia, mis. PPOK), memakai skala 2</span></label>
      </fieldset>
      <section class="kc-monitor" id="soap-ews" aria-live="polite"></section>
      <fieldset class="soap-set"><legend>${mode === 'sbar' ? 'SBAR' : 'SOAP'}</legend>
        ${TEXT[mode].map(area).join('')}
        <p class="hint">Bisa diisi dengan dikte: ketuk ikon mikrofon di papan ketik HP.</p>
      </fieldset>
    </form>
    <div id="soap-warn"></div>
    <section class="soap-preview"><h2 class="glist-h">Pratinjau</h2><pre id="soap-out"></pre></section>
    <div class="calc-out">
      <div class="row">
        <button type="button" class="btn" id="soap-copy">${icon('copy')} Salin</button>
        ${navigator.share ? `<button type="button" class="btn ghost" id="soap-share">${icon('send')} Bagikan</button>` : ''}
      </div>
      <button type="button" class="btn ghost" id="soap-note">${icon('filetext')} Jadikan catatan Kasus</button>
      <button type="button" class="btn danger ghost" id="soap-clear">${icon('trash')} Kosongkan formulir</button>
    </div>
    <details class="calc-ref">
      <summary>Tentang NEWS2</summary>
      <ul>
        <li>National Early Warning Score 2 (Royal College of Physicians, 2017): laju napas, SpO₂, oksigen tambahan, TD sistolik, nadi, kesadaran, dan suhu.</li>
        <li>Hanya untuk dewasa ≥ 16 tahun dan bukan ibu hamil. Anak memakai PEWS, kehamilan memakai MEOWS.</li>
        <li>Skor 5–6 atau satu parameter bernilai 3 butuh penilaian dokter segera; skor ≥ 7 butuh respons darurat.</li>
        <li>Skala 2 SpO₂ hanya bila target 88–92% sudah ditetapkan dokter; selain itu pakai skala 1.</li>
        <li>NEWS2 membantu, tidak menggantikan penilaian klinis. Kekhawatiran perawat atau dokter tetap alasan sah untuk melapor.</li>
      </ul>
    </details>`;

  const form = $('#soap-form');
  let text = '', title = '';
  const read = () => {
    const out = {};
    [...PATIENT, ...VITALS, 'v-o2txt', 'v-avpu', 'v-o2'].forEach((k) => { if ($('#' + k)) out[k] = $('#' + k).value; });
    out['v-scale2'] = $('#v-scale2').checked;
    ALL_TEXT.forEach((k) => { out[k] = $('#' + k) ? $('#' + k).value : d[k] ?? ''; });
    out.stase = $('#soap-stase')?.value ?? d.stase ?? '';
    return out;
  };
  const calc = () => {
    const f = read();
    saveDraft(f);
    const num = (k) => parseNum(f[k]);
    const vit = { sbp: num('v-sbp'), dbp: num('v-dbp'), hr: num('v-hr'), rr: num('v-rr'), temp: num('v-temp'), spo2: num('v-spo2'), o2: !!f['v-o2'], o2txt: f['v-o2txt'].trim(), avpu: f['v-avpu'], scale2: f['v-scale2'] };
    $('#v-o2txt-f').classList.toggle('hidden', !vit.o2);
    const age = num('p-usia');
    const adult = !(age < 16);
    const s = adult ? news2(vit) : null;
    const box = $('#soap-ews');
    if (!adult) {
      box.dataset.tone = 'idle';
      box.innerHTML = '<div class="kc-mon-row"><span class="kc-mon-label">NEWS2</span></div><p class="kc-mon-sum">Tidak dihitung untuk usia di bawah 16 tahun. Gunakan PEWS sesuai protokol rumah sakit.</p>';
    } else if (!s) {
      box.dataset.tone = 'idle';
      box.innerHTML = '<div class="kc-mon-row"><span class="kc-mon-label">NEWS2</span></div><p class="kc-mon-sum">Isi tanda vital untuk menghitung skor peringatan dini.</p>';
    } else {
      box.dataset.tone = s.level;
      const bad = s.items.filter((x) => x.pts > 0);
      box.innerHTML = `<div class="kc-mon-row"><span class="kc-mon-label">NEWS2</span><span class="kc-mon-big">${s.total}</span><span class="kc-mon-status">${esc(s.risk)}<i class="sr-only">, tingkat ${LEVEL_WORD[s.level]}</i></span></div>
        <p class="kc-mon-sum">${esc(s.response)}</p>
        ${bad.length ? `<p class="soap-pts">${bad.map((x) => `${esc(x.label)} +${x.pts}`).join(' · ')}</p>` : ''}
        ${s.complete ? '' : `<p class="soap-pts">Belum diisi: ${esc(s.missing.join(', '))}. Skor bisa lebih tinggi.</p>`}`;
    }
    const pt = { inisial: f['p-inisial'], usia: f['p-usia'], jk: f['p-jk'], bed: f['p-bed'], dx: f['p-dx'] };
    const fields = Object.fromEntries(ALL_TEXT.map((k) => [k.slice(2), f[k]]));
    text = formatHandover(mode, pt, vit, fields, s);
    $('#soap-out').textContent = text;
    title = `${mode === 'sbar' ? 'Serah terima' : 'SOAP'} ${[pt.inisial, pt.dx].map((x) => x.trim()).filter(Boolean).join(', ') || new Date().toLocaleDateString('id-ID')}`;
    const w = identityWarnings(text);
    $('#soap-warn').innerHTML = w.map((x) => `<p class="warn-line">${icon('alert')} <span>${esc(x)}</span></p>`).join('');
  };
  form.addEventListener('input', calc);
  form.addEventListener('change', calc);
  $('#soap-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('Disalin'); } catch { toast('Gagal menyalin'); }
  };
  const share = $('#soap-share');
  if (share) share.onclick = async () => { try { await navigator.share({ text }); } catch { /* dibatalkan */ } };
  $('#soap-note').onclick = () => {
    state.draft = { type: 'kasus', title, body: text, tags: [mode === 'sbar' ? 'serah-terima' : 'soap'], stase: $('#soap-stase').value, sources: [] };
    location.hash = '#/baru/kasus';
  };
  $('#soap-clear').onclick = () => {
    if (!confirm('Kosongkan semua isian SOAP dan serah terima?')) return;
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* diblokir */ }
    renderSoap(mode);
    window.scrollTo(0, 0);
  };
  calc();
}

export { renderSoap };
