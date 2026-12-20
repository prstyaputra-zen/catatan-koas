// Router: memilih tampilan dari alamat (#/...).
import { $, state } from './core.js';
import { renderHome } from './home.js';
import { setNav } from './shell.js';
import { renderNote } from './note.js';
import { renderEditor, renderNewPicker, saveEditor } from './editor.js';
import { renderPaste } from './tempel.js';
import { renderKuis } from './kuis.js';
import { renderLatihan, renderPengingat } from './latihan.js';
import { renderJaga } from './jaga.js';
import { renderTutor } from './tutor.js';
import { renderBmi, renderFluid, renderPuyer, renderTools } from './alat.js';
import { renderEkg } from './ekg.js';
import { renderTebakEkg } from './tebakekg.js';
import { renderTebakCxr } from './tebakcxr.js';
import { renderCxr } from './cxr.js';
import { renderLogbook } from './logbook.js';
import { renderSoap } from './soap.js';
import { renderAnak } from './anak.js';
import { renderAlgoritma } from './algoritma.js';
import { renderAbg, renderDrip, renderElektrolit, renderGinjal, renderSkor } from './klinik.js';
import { renderQuick, renderQuickInbox } from './quick.js';
import { renderSettings } from './settings.js';
import { renderAi, renderTaxonomy } from './ai.js';
import { openTanya } from './tanyaui.js';

// ---------- Router ----------

// #/alat/<alat>/<sub>: sub dipakai skor (#/alat/skor/gcs) dan elektrolit (#/alat/elektrolit/hipo).
const ALAT = { bmi: renderBmi, puyer: renderPuyer, cairan: renderFluid, ekg: renderEkg, agd: renderAbg, skor: renderSkor, elektrolit: renderElektrolit, ginjal: renderGinjal, drip: renderDrip, soap: renderSoap, anak: renderAnak, cxr: renderCxr, algoritma: renderAlgoritma };

async function route() {
  const inEditor = location.hash.startsWith('#/ubah') || location.hash.startsWith('#/baru/') || location.hash === '#/cepat/baru';
  // Keluar dari editor (mis. geser kembali di iPhone) tanpa menekan Simpan: simpan otomatis.
  if (state.editor && !inEditor) {
    if (state.editor.dirty && $('#e-body')) await saveEditor(false);
    state.editor = null;
  }
  const [page, arg, sub] = (location.hash.slice(2) || '').split('/');
  document.body.dataset.view = page || 'home';
  setNav(page, arg);
  window.scrollTo(0, 0);
  switch (page) {
    case 'catatan': return renderNote(arg);
    case 'baru': return arg ? renderEditor(null, arg) : renderNewPicker();
    case 'cepat': return arg === 'baru' ? renderEditor(null, 'bebas', true) : arg ? renderQuick(arg) : renderQuickInbox();
    case 'tempel': return renderPaste(arg);
    case 'alat': return (ALAT[arg] || renderTools)(sub);
    case 'tebak-ekg': return renderTebakEkg();
    case 'tebak-cxr': return renderTebakCxr();
    case 'logbook': return renderLogbook(arg);
    case 'ubah': return renderEditor(arg);
    case 'pengaturan': return renderSettings();
    case 'kuis': return renderKuis(arg === 'baru');
    case 'jaga': return renderJaga();
    case 'tutor': return renderTutor(arg);
    case 'pengingat': return renderPengingat();
    case 'latihan': return renderLatihan();
    case 'ai': return arg === 'jenis-stase' ? renderTaxonomy() : arg === 'tanya' ? (history.replaceState(null, '', '#/ai'), openTanya(), renderAi()) : renderAi();
    case 'cari':
      state.query = decodeURIComponent(arg || '');
      history.replaceState(null, '', '#/');
      return renderHome();
    default: return renderHome();
  }
}
export {
  route,
};
