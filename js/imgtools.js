// Alat gambar bersama untuk pembaca EKG dan CXR: memuat foto/PDF ke kanvas dan menutup identitas pasien dengan kotak hitam.
import { openPdf, renderPdfPageToBlob, closePdf } from './docs.js';

export async function fileToCanvas(file, maxSide = 3000) {
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    const url = URL.createObjectURL(file);
    im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('format tidak didukung')); };
    im.src = url;
  });
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * s);
  c.height = Math.round(img.naturalHeight * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export async function pdfToCanvas(file, maxSide = 3000) {
  const pdf = await openPdf(file);
  try {
    const blob = await renderPdfPageToBlob(pdf, 1, 2600, 0.92);
    return await fileToCanvas(new File([blob], 'halaman.jpg', { type: 'image/jpeg' }), maxSide);
  } finally { closePdf(pdf); }
}

// Seret di atas gambar untuk menambah kotak hitam; ketuk kotak untuk menghapusnya. rects diubah di tempat.
// Mengembalikan fungsi draw() untuk menggambar ulang setelah rects diubah dari luar.
export function mountRedact(stage, canvas, rects) {
  stage.append(canvas);
  stage.insertAdjacentHTML('beforeend', `<svg class="ekg-ov" viewBox="0 0 ${canvas.width} ${canvas.height}" preserveAspectRatio="none"></svg>`);
  const svg = stage.querySelector('svg');
  const draw = (tmp) => {
    svg.innerHTML = [...rects, ...(tmp ? [tmp] : [])].map((r, i) => `<rect class="redact" data-i="${i}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
  };
  let start = null;
  const toImg = (e) => {
    const b = svg.getBoundingClientRect();
    return [(e.clientX - b.left) / b.width * canvas.width, (e.clientY - b.top) / b.height * canvas.height];
  };
  const box = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) });
  svg.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('redact') && e.target.dataset.i < rects.length) {
      rects.splice(+e.target.dataset.i, 1); draw(); return;
    }
    start = toImg(e); svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => { if (start) draw(box(start, toImg(e))); });
  svg.addEventListener('pointerup', (e) => {
    if (!start) return;
    const r = box(start, toImg(e));
    start = null;
    if (r.w > canvas.width * 0.01 && r.h > canvas.height * 0.01) rects.push(r);
    draw();
  });
  draw();
  return draw;
}

// Salinan gambar dengan kotak hitam dibakar ke piksel, diperkecil bila perlu.
export function burnRedactions(src, rects, maxSide = 2400) {
  const s = Math.min(1, maxSide / Math.max(src.width, src.height));
  const o = document.createElement('canvas');
  o.width = Math.round(src.width * s); o.height = Math.round(src.height * s);
  const ctx = o.getContext('2d');
  ctx.drawImage(src, 0, 0, o.width, o.height);
  ctx.fillStyle = '#000';
  rects.forEach((r) => ctx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s));
  return { canvas: o, scale: s };
}

export const canvasToBlob = (c, q = 0.88) => new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', q));
export async function thumbOf(c) {
  const s = 360 / Math.max(c.width, c.height);
  const t = document.createElement('canvas');
  t.width = Math.round(c.width * s); t.height = Math.round(c.height * s);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return canvasToBlob(t, 0.7);
}
