// Coretan & catatan kecil di gambar.
import { db } from './db.js';
import { icon } from './icons.js';
import { esc, state, toast, touch } from './core.js';
import { openLightbox } from './docviewer.js';
import { scheduleSync } from './syncui.js';

// ---------- Coretan & catatan kecil di gambar ----------
// Disimpan terpisah dari foto sebagai m.annot = { w: 1000, h, s: [{ c, z, p: [x, y, ...] }], t: [{ x, y, c, f, v }] }
// dalam satuan gambar selebar 1000. Foto asli tidak diubah, dan annot ikut sinkron/backup sebagai metadata media.
const ANNOT_COLORS = ['#e53935', '#1e88e5', '#2e7d32', '#f9a825', '#111111'];

function annotSvg(a, editing = false) {
  if (!a || (!a.s?.length && !a.t?.length)) return editing && a ? `<svg class="annot" viewBox="0 0 ${a.w} ${a.h}" preserveAspectRatio="xMidYMid slice"></svg>` : '';
  const paths = (a.s || []).map((st) => {
    const p = st.p;
    const d = p.length === 2 ? `M${p[0]} ${p[1]}h0.1` : 'M' + p.reduce((acc, v, i) => acc + (i % 2 ? ' ' + v : (i ? ' L' : '') + v), '');
    return `<path d="${d}" stroke="${st.c}" stroke-width="${st.z}"/>`;
  }).join('');
  const texts = (a.t || []).map((t) => `<text x="${t.x}" y="${t.y}" fill="${t.c}" font-size="${t.f}" stroke-width="${(t.f * 0.22).toFixed(1)}">${
    String(t.v).split('\n').map((line, i) => `<tspan x="${t.x}" dy="${i ? '1.2em' : '0.9em'}">${esc(line)}</tspan>`).join('')}</text>`).join('');
  return `<svg class="annot" viewBox="0 0 ${a.w} ${a.h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${paths}${texts}</svg>`;
}

// Lebar eksplisit agar gambar tanpa ukuran bawaan (mis. SVG yang hanya punya viewBox) tidak menciut di dalam
// pembungkus coretan, dengan batas tinggi maxH tanpa mengubah rasio (lapisan coretan harus pas menutupi gambar).
function fitImage(img, maxH) {
  const set = () => {
    const w = img.naturalWidth; const h = img.naturalHeight;
    img.style.width = w && h ? `min(${w}px, 100%, calc(${maxH} * ${(w / h).toFixed(4)}))` : '100%';
  };
  if (img.complete && img.naturalWidth) set(); else img.addEventListener('load', set, { once: true });
}

// Gambar dengan lapisan coretannya; ketuk untuk memperbesar (dan mencoret).
function annotatedImage(url, m, caption, note) {
  const wrap = document.createElement('span');
  wrap.className = 'annot-wrap';
  wrap.dataset.annotMid = m.id;
  wrap.innerHTML = `<img src="${url}" alt="${esc(caption || m.name || 'Gambar')}" loading="lazy">${annotSvg(m.annot)}`;
  fitImage(wrap.querySelector('img'), '70vh');
  wrap.onclick = () => openLightbox(url, caption, note, m.id);
  return wrap;
}

async function editAnnotation(note, mid) {
  const m = await db.getMedia(mid);
  if (!m?.blob) { toast('Gambar belum tersedia di perangkat ini'); return; }
  const annot = await annotateImage(m.blob, m.annot);
  if (annot === undefined) return; // batal
  const patch = { id: mid, annot };
  touch(note);
  const { mediaIds, ...stored } = note;
  try {
    await db.saveNote(stored, [], [patch]);
  } catch (e) {
    toast('Gagal menyimpan coretan: ' + (e?.message || e), 6000);
    return;
  }
  state.mediaMeta.set(mid, { ...state.mediaMeta.get(mid), ...patch });
  state.notes.set(note.id, note);
  document.querySelectorAll(`.annot-wrap[data-annot-mid="${mid}"]`).forEach((w) => {
    w.querySelector('svg.annot')?.remove();
    w.insertAdjacentHTML('beforeend', annotSvg(annot));
  });
  scheduleSync();
  toast(annot ? 'Coretan disimpan' : 'Coretan dihapus');
}

// Editor coretan. Mengembalikan annot baru, null bila semua coretan dihapus, atau undefined bila batal.
function annotateImage(blob, initial) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const ov = document.createElement('div');
    ov.className = 'cropper annotator';
    ov.innerHTML = `
      <div class="topbar"><button class="iconbtn" data-act="cancel" aria-label="Batal">${icon('x')}</button><span class="grow title">Coret & catatan</span><button class="btn small" data-act="ok">Simpan</button></div>
      <div class="annot-tools">
        <div class="seg"><button type="button" data-tool="pen" class="on">${icon('edit')} Pena</button><button type="button" data-tool="text">${icon('filetext')} Catatan</button><button type="button" data-tool="erase">${icon('x')} Hapus</button></div>
        <div class="swatches">${ANNOT_COLORS.map((c, i) => `<button type="button" data-color="${c}" class="${i ? '' : 'on'}" style="background:${c}" aria-label="Warna ${i + 1}"></button>`).join('')}</div>
        <div class="seg"><button type="button" data-size="1" class="on">Tipis</button><button type="button" data-size="2">Tebal</button></div>
        <div class="seg"><button type="button" data-act="undo" aria-label="Urungkan">↶ Urungkan</button><button type="button" data-act="clear">Hapus semua</button></div>
      </div>
      <p class="hint" data-hint>Gambar dengan jari/mouse di atas foto.</p>
      <div class="crop-stage annot-stage"><img src="${url}" alt="" draggable="false"></div>`;
    document.body.appendChild(ov);
    const img = ov.querySelector('img');
    const stage = ov.querySelector('.annot-stage');
    const hint = ov.querySelector('[data-hint]');
    const HINTS = { pen: 'Gambar dengan jari/mouse di atas foto.', text: 'Ketuk tempat catatan, ketik, lalu tekan Enter.', erase: 'Ketuk atau sapu coretan/catatan yang ingin dihapus.' };
    let a = null;
    let tool = 'pen'; let color = ANNOT_COLORS[0]; let size = 1;
    const history = [];
    const snap = () => history.push(JSON.stringify(a));
    const draw = () => { stage.querySelector('svg')?.remove(); stage.insertAdjacentHTML('beforeend', annotSvg(a, true)); };
    const ready = () => {
      const h = Math.max(1, Math.round(1000 * img.naturalHeight / img.naturalWidth));
      a = initial?.w ? structuredClone(initial) : { w: 1000, h, s: [], t: [] };
      a.s ||= []; a.t ||= [];
      draw();
    };
    fitImage(img, 'calc(100vh - 210px)');
    if (img.complete && img.naturalWidth) ready(); else img.addEventListener('load', ready, { once: true });
    const pt = (e) => {
      const r = img.getBoundingClientRect();
      return [Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * a.w), Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * a.h)];
    };
    const eraseAt = ([x, y]) => {
      const before = a.s.length + a.t.length;
      a.s = a.s.filter((st) => {
        const tol = Math.max(st.z, 14) ** 2;
        for (let i = 0; i < st.p.length; i += 2) if ((st.p[i] - x) ** 2 + (st.p[i + 1] - y) ** 2 <= tol) return false;
        return true;
      });
      const texts = [...stage.querySelectorAll('svg text')];
      a.t = a.t.filter((t, i) => {
        const b = texts[i]?.getBBox();
        return !b || !(x >= b.x - 6 && x <= b.x + b.width + 6 && y >= b.y - 6 && y <= b.y + b.height + 6);
      });
      if (a.s.length + a.t.length !== before) draw();
    };
    let cur = null; let erasing = false;
    stage.addEventListener('pointerdown', (e) => {
      if (!a || e.target.closest('input')) return;
      e.preventDefault();
      const p = pt(e);
      if (tool === 'text') { askText(p); return; }
      stage.setPointerCapture(e.pointerId);
      snap();
      if (tool === 'erase') { erasing = true; eraseAt(p); return; }
      cur = { c: color, z: size === 1 ? 6 : 14, p: [...p] };
      a.s.push(cur);
      draw();
    });
    stage.addEventListener('pointermove', (e) => {
      if (erasing) { eraseAt(pt(e)); return; }
      if (!cur) return;
      const [x, y] = pt(e);
      const n = cur.p.length;
      if ((cur.p[n - 2] - x) ** 2 + (cur.p[n - 1] - y) ** 2 < 9) return;
      cur.p.push(x, y);
      draw();
    });
    const end = () => {
      if (erasing && history.at(-1) === JSON.stringify(a)) history.pop();
      cur = null; erasing = false;
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    const askText = ([x, y]) => {
      stage.querySelector('input')?.blur();
      const inp = document.createElement('input');
      inp.className = 'annot-input';
      inp.placeholder = 'Catatan…';
      inp.style.cssText = `left:${(x / a.w) * 100}%;top:${(y / a.h) * 100}%;color:${color}`;
      stage.appendChild(inp);
      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        const v = inp.value.trim();
        inp.remove();
        if (!v) return;
        snap();
        a.t.push({ x, y, c: color, f: size === 1 ? 30 : 46, v });
        draw();
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') { inp.value = ''; commit(); } });
      inp.addEventListener('blur', commit);
      inp.focus(); // harus sinkron di dalam ketukan agar keyboard iPhone muncul
    };
    const done = (v) => { URL.revokeObjectURL(url); ov.remove(); resolve(v); };
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !a) { if (b?.dataset.act === 'cancel') done(undefined); return; }
      const sel = (attr) => { b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); return b.dataset[attr]; };
      if (b.dataset.tool) { tool = sel('tool'); hint.textContent = HINTS[tool]; stage.classList.toggle('erase', tool === 'erase'); }
      else if (b.dataset.color) color = sel('color');
      else if (b.dataset.size) size = +sel('size');
      else if (b.dataset.act === 'undo') { if (history.length) { a = JSON.parse(history.pop()); draw(); } }
      else if (b.dataset.act === 'clear') { if (a.s.length || a.t.length) { snap(); a.s = []; a.t = []; draw(); } }
      else if (b.dataset.act === 'cancel') done(undefined);
      else if (b.dataset.act === 'ok') { stage.querySelector('input')?.blur(); done(a.s.length || a.t.length ? a : null); }
    });
  });
}
export {
  annotSvg,
  annotatedImage,
  editAnnotation,
  fitImage,
};
