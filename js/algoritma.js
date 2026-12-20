// Algoritma IGD interaktif: jawab pertanyaan di tiap langkah, jejak langkah tercatat dengan jam, bisa disalin atau dijadikan catatan.
import { ALGOS, algoById, stepCalc } from './algodata.js';
import { parseNum } from './tools.js';
import { bindCalcActions, calcActionsHtml, unitInput } from './alat.js';
import { icon } from './icons.js';
import { $, esc, releaseUrls, view } from './core.js';

// Jalannya tiap algoritma disimpan per sesi tab, supaya tetap ada saat membuka kalkulator lalu kembali.
const KEY = 'ck-algo';
let runs = {};
try { runs = JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { runs = {}; }
const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(runs)); } catch { /* penyimpanan sesi penuh/terkunci: jalan tetap ada di memori */ } };

const hhmm = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false }).replace('.', ':');
function dur(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m < 60 ? `${m} mnt` : `${Math.floor(m / 60)} j${m % 60 ? ` ${m % 60} mnt` : ''}`;
}

// Waktu awitan "HH:MM" dianggap hari ini; bila lebih dari sekarang, berarti kemarin.
function onsetMs(v, now = Date.now()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v || '');
  if (!m) return null;
  const d = new Date(now); d.setHours(+m[1], +m[2], 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

function onsetStatus(v, now = Date.now()) {
  const at = onsetMs(v, now);
  if (at == null) return null;
  const el = now - at, H = 3600000;
  let tone = 'ok', msg;
  if (el <= 4.5 * H) { msg = `Sisa jendela trombolisis ${dur(4.5 * H - el)}`; tone = 4.5 * H - el < H ? 'warn' : 'ok'; }
  else if (el <= 6 * H) { msg = `Lewat jendela trombolisis; trombektomi masih ${dur(6 * H - el)} (≤ 6 jam)`; tone = 'warn'; }
  else if (el <= 24 * H) { msg = 'Trombektomi 6–24 jam hanya dengan seleksi perfusi'; tone = 'warn'; }
  else { msg = 'Lewat 24 jam: tanpa reperfusi akut'; tone = 'high'; }
  return { at, el, tone, msg };
}

function renderList() {
  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">Algoritma IGD</span></div>
    <p class="ekg-help">Langkah demi langkah untuk kegawatan dewasa. Jawab tiap pertanyaan; jejak dan jamnya tercatat.</p>
    <div class="glist">${ALGOS.map((a) => `<a class="glist-row" href="#/alat/algoritma/${a.id}"><span class="tile ch-alarm" aria-hidden="true">${icon(a.ic)}</span><span class="grow"><b>${a.title}</b><small>${a.sub}</small></span>${icon('chevron')}</a>`).join('')}</div>`;
}

function logText(a, run) {
  const lines = [`Algoritma ${a.title}, mulai ${hhmm(run.path[0].at)}`];
  const st = a.onset && onsetStatus(run.onset);
  if (st) lines.push(`Terakhir terlihat normal ${run.onset} (${dur(st.el)} sebelum dicatat)`);
  if (run.kg) lines.push(`BB ${run.kg} kg`);
  run.path.forEach((s) => lines.push(`${hhmm(s.at)} ${a.nodes[s.id].t}${s.pick ? `: ${s.pick}` : ''}`));
  lines.push(`Sumber: ${a.src.join('; ')}`);
  return lines.join('\n');
}

function renderAlgoritma(id) {
  releaseUrls();
  const a = algoById(id);
  if (!a) return renderList();
  const run = runs[a.id] && runs[a.id].path?.every((s) => a.nodes[s.id]) ? runs[a.id] : (runs[a.id] = { path: [{ id: a.start, at: Date.now() }], onset: '', kg: '' });
  save();
  const cur = run.path[run.path.length - 1];
  const node = a.nodes[cur.id];
  const end = !node.choices;
  const trail = run.path.slice(0, -1);
  const text = logText(a, run);

  view().innerHTML = `
    <div class="topbar"><a href="#/alat" class="iconbtn" aria-label="Kembali" title="Kembali">${icon('back')}</a><span class="grow title">${a.title}</span></div>
    <section class="kc-monitor ag-mon" id="ag-mon" aria-live="polite"></section>
    <article class="ag-step${node.tone === 'alarm' ? ' is-alarm' : ''}">
      <p class="ag-n">${end ? 'Langkah terakhir' : `Langkah ${run.path.length}`}</p>
      <h2 id="ag-h" tabindex="-1">${esc(node.t)}</h2>
      <ul class="ag-body">${node.body.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
      ${node.onset || node.calc ? `<form class="editor calc ag-form" onsubmit="return false">
        ${node.onset ? `<label class="field ag-onset"><span>Terakhir terlihat normal, jam</span><input id="ag-onset" type="time" value="${esc(run.onset)}"></label>` : ''}
        ${node.calc ? `${unitInput('ag-kg', 'Berat badan', 'kg', '70', esc(run.kg))}<ul id="ag-calc-out" class="ag-calc-out" aria-live="polite"></ul>` : ''}
      </form>` : ''}
      ${node.links ? `<p class="ag-links">${node.links.map(([l, h]) => `<a class="chip" href="${h}">${icon('chevron')}${esc(l)}</a>`).join('')}</p>` : ''}
    </article>
    ${end ? `<div class="ag-done"><p>${icon('check')} Algoritma selesai. Salin jejak langkah ke rekam medis atau simpan sebagai catatan.</p>${calcActionsHtml}</div>`
    : `<div class="ag-choices" role="group" aria-label="Pilih jawaban">${node.choices.map(([l, n], i) => `<button type="button" class="ag-choice" data-i="${i}" data-next="${n}">${esc(l)}</button>`).join('')}</div>`}
    <div class="row ag-nav">
      <button type="button" class="btn ghost" id="ag-back" ${trail.length ? '' : 'disabled'}>${icon('back')} Mundur</button>
      <button type="button" class="btn ghost" id="ag-reset">${icon('refresh')} Ulang</button>
    </div>
    ${trail.length ? `<section class="ag-trail-wrap"><h3 class="glist-h">Jejak langkah</h3><ol class="ag-trail">${trail.map((s) => `<li><time>${hhmm(s.at)}</time><span><b>${esc(a.nodes[s.id].t)}</b>${s.pick ? `<small>${esc(s.pick)}</small>` : ''}</span></li>`).join('')}</ol></section>` : ''}
    <p class="warn-line ag-warn">${icon('alert')} <span>Alat bantu belajar dan pengingat. Ikuti protokol RS dan arahan DPJP; dosis untuk dewasa kecuali disebut lain.</span></p>
    <details class="calc-ref"><summary>Sumber</summary><ul>${a.src.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>`;

  // Monitor atas: lama berjalan sejak langkah pertama, dan jendela waktu stroke bila awitan diisi.
  const mon = $('#ag-mon');
  const paint = () => {
    if (!document.body.contains(mon)) return false;
    const now = Date.now();
    const st = a.onset && onsetStatus(run.onset, now);
    mon.dataset.tone = st ? st.tone : node.tone === 'alarm' ? 'warn' : 'idle';
    mon.innerHTML = `<div class="kc-mon-row"><span class="kc-mon-label">Berjalan</span><span class="kc-mon-big">${dur(now - run.path[0].at)}</span><span class="kc-mon-status">Mulai ${hhmm(run.path[0].at)} · langkah ini ${dur(now - cur.at)}</span></div>
      ${st ? `<p class="kc-mon-sum">Awitan ${esc(run.onset)}, ${dur(st.el)} lalu. ${st.msg}.</p>` : a.onset ? '<p class="kc-mon-sum">Isi jam terakhir terlihat normal untuk menghitung jendela terapi.</p>' : ''}`;
    return true;
  };
  paint();
  const timer = setInterval(() => { if (!paint()) clearInterval(timer); }, 15000);

  if (node.onset) $('#ag-onset').onchange = (e) => { run.onset = e.target.value; save(); paint(); };
  if (node.calc) {
    const out = () => {
      run.kg = $('#ag-kg').value.trim(); save();
      const r = stepCalc(node.calc, parseNum(run.kg));
      $('#ag-calc-out').innerHTML = r ? r.map((x) => `<li>${esc(x)}</li>`).join('') : '<li class="hint">Isi BB untuk menghitung dosis.</li>';
    };
    $('#ag-kg').oninput = out; out();
  }

  const go = () => { save(); renderAlgoritma(a.id); window.scrollTo(0, 0); $('#ag-h').focus({ preventScroll: true }); };
  view().querySelectorAll('.ag-choice').forEach((b) => {
    b.onclick = () => {
      cur.pick = node.choices[+b.dataset.i][0];
      run.path.push({ id: b.dataset.next, at: Date.now() });
      go();
    };
  });
  $('#ag-back').onclick = () => { if (run.path.length > 1) { run.path.pop(); delete run.path[run.path.length - 1].pick; go(); } };
  $('#ag-reset').onclick = () => { runs[a.id] = { path: [{ id: a.start, at: Date.now() }], onset: '', kg: run.kg }; go(); };
  if (end) bindCalcActions(text, `Algoritma ${a.title}`, ['algoritma', a.id]);
}

export { renderAlgoritma, onsetMs, onsetStatus };
